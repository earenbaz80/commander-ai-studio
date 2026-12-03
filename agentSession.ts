/**
 * Sesiones de agente en el servidor (P1 #6).
 *
 * El bucle del agente (antes solo en el navegador, ver `src/agent/loop.ts`)
 * puede correr AQUÍ, en el servidor, y emitir su progreso por SSE. Ventajas:
 *   • La sesión sobrevive a que el cliente se desconecte (sigue corriendo).
 *   • Varios clientes pueden observar la misma sesión.
 *   • El cliente solo renderiza eventos; no ejecuta el bucle.
 *
 * Reutiliza toda la lógica existente sin duplicarla:
 *   • Tools  → `executeAgentTool` (mismo núcleo que /api/agent/run-tool).
 *   • LLM    → llamada interna a /api/{provider}/generate (mismos handlers).
 *   • Rules  → fs.read de AGENTS.md; MCP → mcpListTools.
 *
 * Las claves de los proveedores las pasa el cliente AL CREAR la sesión (igual
 * que hoy las envía en cada petición) y viven solo en memoria durante la sesión.
 */

import fs from 'node:fs';
import path from 'node:path';
import { uid } from './src/agent/id';
import { diffLines, toUnifiedDiff } from './src/utils/patch';
import { decide, needsHumanApproval } from './src/agent/permissionRules';
import { decideMcpToolPolicyForTarget, mcpToolDenial, mcpToolTarget } from './src/agent/mcpToolPolicy';
import { enforceTool, getPermissions, type Permissions } from './permissions';
import { createWorktree, removeWorktreeSafe, type WorktreeCleanupResult, type WorktreeResult } from './worktrees';
import { resolveSubagentPolicy } from './src/agent/subagentTemplates';
import { agentMaxTokens, canDisableThinking, sessionGenerateRoute, toolDialectForModel, toOpenAITools } from './src/agent/providers';
import { AGENT_RETRY_MAX_OUTPUT_TOKENS, isTruncatedTurn, truncatedTurnFailure } from './src/agent/outputBudget';
import { AGENT_FUNCTION_DECLARATIONS, mapFunctionCall } from './src/agent/fnTools';
import { spawnBatchHadFailure, spawnChildrenFromResults, spawnFailureClosingMessage } from './src/agent/spawnStreak';
import { resolveSubagentTimeout } from './src/agent/subagentTimeout';

// La guarda vive en `src/agent/spawnStreak` para que el CLI la importe sin
// arrastrar este módulo (y con él `browserSession`/`mcp`); se re-exporta para
// no romper a quien ya la importaba de aquí.
export { spawnBatchHadFailure, spawnChildrenFromResults } from './src/agent/spawnStreak';
import { PLAN_TOOL, normalizePlan } from './src/agent/plan';
import { TOOL_REGISTRY } from './src/agent/registry';
import { LoopGuard, type LoopCut } from './src/agent/identicalCalls';
import { refusalForClosing, VerifyGate } from './src/agent/verifyGate';
import {
  emptyProposalStats,
  normalizeProposals,
  proposalStatsFor,
  type ProposalDropStats,
} from './src/agent/proposals';
import { applyProposalToFile, type ApplyProposalResult } from './src/agent/applyProposal';
import { loadMCPServers, mcpListTools } from './src/agent/mcp';
import { executeAgentTool, isReadOnlyCall } from './agentTools';
import {
  DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
  MAX_PLUGIN_HOOK_TIMEOUT_MS,
  runAfterModelHooks,
  runBeforeModelHooks,
  runErrorHooks,
  runSessionEndHooks,
  runSessionStartHooks,
  runStopHooks,
  type PluginError,
  type PluginLifecycleRun,
} from './pluginsRuntime';
import { startSubAgent, finishSubAgent, summarizeCalls, summarizeStepTitles } from './subAgents';
import { getServerBaseUrl } from './serverRuntime';
import { GEMINI_DEFAULT_MODEL } from './src/config/geminiModels';
import {
  SESSION_SCHEMA_VERSION,
  normalizeSessionStatus,
  type ApprovalDecision,
  type ApprovalRequestV2,
  type CliEventPayload,
  type SessionPlanItemV2,
  type SessionCloseReason,
  type SessionProposalV2,
  type SessionStateV2,
  type SessionStopReason,
  type SessionStepV2,
  type SessionTurnV2,
  stopReasonForClose,
} from './src/agent/sessionTypes';
import { createSessionStore, isValidSessionId, type SessionStore } from './src/agent/sessionStore';
import { SessionEventBuffer, type SessionGoneReason } from './src/agent/sessionStream';
import { toolResultRefs } from './src/agent/toolResultRefs';

// ── Eventos SSE ──

export type AgentEvent =
  | { type: 'status'; status: string }
  | { type: 'thought'; title: string; content: string }
  | { type: 'plan'; plan: { id: string; text: string; done: boolean }[] }
  | { type: 'tool_call'; toolId: string; input: unknown }
  | { type: 'tool_result'; toolId: string; ok: boolean; data?: unknown; error?: string; input?: unknown }
  | { type: 'approval_request'; approval: ApprovalRequestV2 }
  | { type: 'approval_result'; approvalId: string; decision: ApprovalDecision; reason?: string }
  | { type: 'finish'; answer: string }
  | { type: 'error'; error: string };

function streamSummary(data: unknown): string {
  try {
    return (JSON.stringify(data ?? '') || '').slice(0, 500);
  } catch {
    return String(data ?? '').slice(0, 500);
  }
}

/** Traduce el evento legado del servidor al sobre v2 que consume el SSE. */
function toCliPayload(evt: AgentEvent): CliEventPayload | null {
  switch (evt.type) {
    case 'status':
      return { type: 'status', text: evt.status };
    case 'thought':
      return { type: 'thought', text: evt.content };
    case 'plan':
      // El evento interno puede venir de un plan viejo sin `status`; el sobre
      // v2 siempre publica el estado completo (F1-13).
      return { type: 'plan', plan: normalizePlan(evt.plan, []) };
    case 'tool_call':
      return { type: 'tool_call', tool: evt.toolId, input: evt.input };
    case 'tool_result': {
      // `refs` sale del resultado completo, no del `summary` truncado.
      const refs = evt.ok ? toolResultRefs(evt.data, evt.input) : [];
      return {
        type: 'tool_result',
        tool: evt.toolId,
        ok: evt.ok,
        summary: evt.ok ? streamSummary(evt.data) : (evt.error || 'error'),
        ...(refs.length > 0 ? { refs } : {}),
      };
    }
    case 'approval_request':
      return { type: 'approval_request', approval: evt.approval };
    case 'approval_result':
      return {
        type: 'approval_result',
        approvalId: evt.approvalId,
        decision: evt.decision,
        ...(evt.reason ? { reason: evt.reason } : {}),
      };
    case 'finish':
      return { type: 'answer', text: evt.answer };
    case 'error':
      return { type: 'error', text: evt.error };
    default:
      return null;
  }
}

function goneReasonForStatus(status: string): SessionGoneReason | null {
  if (status === 'done') return 'completed';
  if (status === 'error') return 'failed';
  if (status === 'stopped') return 'cancelled';
  return null;
}

/** El paso del servidor es exactamente el del contrato v2 (F1-01). */
export type AgentStep = SessionStepV2;

export type AgentPlanItem = SessionPlanItemV2;

/** Tope de pasos que se conservan; el store trunca al mismo número. */
const MAX_STEPS_IN_MEMORY = 200;

/** Tiempo máximo que una tool peligrosa espera una decisión (F1-04). */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 5 * 60_000;

/** Tope de decisiones recordadas para idempotencia; una sesión no crece sin fin. */
const MAX_RESOLVED_APPROVALS = 200;

const WRITE_TOOLS = new Set(['fs.write', 'fs.edit', 'git.commit']);

interface ApprovalOutcome {
  approved: boolean;
  decision: ApprovalDecision;
  id: string;
  reason?: string;
}

interface PendingApproval {
  request: ApprovalRequestV2;
  /** Entrada original: la regla de `allow-session` necesita el patrón real. */
  input: unknown;
  resolve: (outcome: ApprovalOutcome) => void;
  timer: ReturnType<typeof setTimeout> | null;
  /** Cargada de disco: no hay promesa esperando ni timer en este proceso. */
  detached?: boolean;
}

interface ResumedApproval {
  id: string;
  decision: ApprovalDecision;
  reason?: string;
  expiresAt: number;
}

interface ResolvedApproval {
  decision: ApprovalDecision;
  body: Record<string, unknown>;
}

interface ToolCallResult {
  tool: string;
  ok: boolean;
  data?: unknown;
  error?: string;
  /** Código estable de un fallo de política, visible para el modelo. */
  code?: string;
  hint?: string;
  approval?: { id: string; decision: ApprovalDecision; reason?: string };
  /** Repetía una llamada idéntica: el bucle hay que cerrarlo, no seguir. */
  loopCut?: LoopCut;
}

function isApprovalDecision(value: unknown): value is ApprovalDecision {
  return value === 'allow' || value === 'deny' || value === 'allow-session';
}

/** Oculta credenciales antes de mostrar/persistir una aprobación. */
function redactApprovalValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[recortado]';
  if (typeof value === 'string') {
    return value
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
      .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)\s*[:=]\s*)[^\s,;"']+/gi, '$1[redacted]')
      .slice(0, 20_000);
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((entry) => redactApprovalValue(entry, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
    if (/^(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)$/i.test(key)) {
      out[key] = '[redacted]';
    } else {
      out[key] = redactApprovalValue(entry, depth + 1);
    }
  }
  return out;
}

/**
 * Diff unificado (contexto 3) para que el usuario vea qué va a cambiar.
 *
 * Usa el mismo motor que el escritorio (`src/utils/patch.ts`), así que una
 * `fs.edit` con varias regiones produce hunks separados y el CLI puede
 * enseñarlos con números de línea.
 */
function approvalDiff(rel: string, before: string, after: string, exists = true): string {
  const result = diffLines(before, after, 3);
  return toUnifiedDiff(rel, result, { exists }).slice(0, 20_000);
}

function approvalPreview(tool: string, input: any, cwd: string): { diff?: string; hunks?: unknown[] } {
  if (tool !== 'fs.write' && tool !== 'fs.edit') return {};
  try {
    const raw = String(input?.path || '').slice(0, 500);
    if (!raw) return {};
    const abs = path.resolve(cwd, raw);
    const rel = path.relative(cwd, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return {};
    const exists = fs.existsSync(abs);
    const before = exists ? fs.readFileSync(abs, 'utf8').slice(0, 40_000) : '';
    let after = '';
    const hunks: unknown[] = [];
    if (tool === 'fs.write') {
      after = String(input?.content || '').slice(0, 40_000);
    } else {
      after = before;
      const edits = Array.isArray(input?.replacements) && input.replacements.length > 0
        ? input.replacements.slice(0, 50)
        : [{ oldString: input?.oldString, newString: input?.newString, replaceAll: input?.replaceAll }];
      for (const edit of edits) {
        const oldString = String(edit?.oldString || '');
        const newString = String(edit?.newString || '');
        if (!oldString) continue;
        hunks.push({ oldString: oldString.slice(0, 4_000), newString: newString.slice(0, 4_000) });
        after = edit?.replaceAll === true
          ? after.split(oldString).join(newString)
          : after.replace(oldString, () => newString);
      }
    }
    if (before === after) return hunks.length > 0 ? { hunks } : {};
    return { diff: approvalDiff(rel, before, after, exists), ...(hunks.length > 0 ? { hunks } : {}) };
  } catch {
    return {};
  }
}

/** Texto estable que representa el alcance de una regla `allow-session`. */
function approvalTarget(tool: string, input: any, cwd: string): string {
  if (tool === 'shell.run') return String(input?.command || '').trim().slice(0, 2_000);
  if (tool === 'fs.write' || tool === 'fs.edit') {
    const raw = String(input?.path || '').trim().replace(/\\/g, '/');
    if (!raw) return '';
    const abs = path.resolve(cwd, raw);
    const rel = path.relative(cwd, abs).replace(/\\/g, '/');
    return rel && !rel.startsWith('..') ? rel : raw;
  }
  if (tool === 'github.comment') {
    return JSON.stringify({ repo: input?.repo, url: input?.url, number: input?.number }).slice(0, 2_000);
  }
  return '*';
}

/** Serialización estable: el orden de las claves no cambia la identidad. */
function stableApprovalValue(value: unknown, depth = 0): string {
  if (depth > 12) return '"[recortado]"';
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableApprovalValue(entry, depth + 1)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableApprovalValue(record[key], depth + 1)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Una aprobación sólo vale para la llamada exacta: misma tool y mismos args. */
function approvalCallKey(tool: string, input: unknown): string {
  return `${tool}\u0000${stableApprovalValue(input)}`;
}

/** Motivo de cierre válido: lo restaurado de disco puede traer cualquier cosa. */
function normalizeCloseReason(value: unknown): SessionCloseReason | null {
  return value === 'model' || value === 'cap' || value === 'budget' ||
    value === 'no-progress' || value === 'gate' || value === 'error' ||
    value === 'stopped'
    ? value
    : null;
}

/**
 * Cierre de una sesión guardada antes de que el estado lo registrara.
 *
 * Sólo se usa cuando el archivo no trae `closeReason`: un `done` sin más
 * detalle se lee como cierre del modelo, que era el camino normal.
 */
function legacyCloseReason(status: SessionStatus): SessionCloseReason | null {
  if (status === 'done') return 'model';
  if (status === 'error') return 'error';
  if (status === 'stopped') return 'stopped';
  return null;
}

/** Estado v2 → estado interno legado (la UI y el SSE siguen esperando éste). */
function legacyStatus(status: SessionStateV2['status']): SessionStatus {
  switch (status) {
    case 'completed': return 'done';
    case 'failed': return 'error';
    case 'cancelled': return 'stopped';
    default: return status;
  }
}

/**
 * Pendientes que declara un cliente, saneadas para publicarlas.
 *
 * Sin caducadas y sin duplicados por `id`: una aprobación vencida no se anuncia
 * aunque el checkpoint la repita, y la que el servidor ya conoce manda.
 */
function clientApprovalViews(state: SessionStateV2): ApprovalRequestV2[] {
  const list = state.pendingApprovals?.length
    ? state.pendingApprovals
    : state.pendingApproval
      ? [state.pendingApproval]
      : [];
  const now = Date.now();
  return list
    .filter((item) => typeof item?.id === 'string' && item.id !== '' && item.expiresAt > now)
    .slice(0, 10)
    .map((item) => ({ ...item }));
}

export interface AgentKeys {
  OPENROUTER_API_KEY?: string;
  OLLAMA_HOST?: string;
  CUSTOM_BASE_URL?: string;
  CUSTOM_API_KEY?: string;
  OPENCODE_API_KEY?: string;
  CUSTOM_MODEL?: string;
}

export interface TaskToolInput {
  /** Objetivo específico del subagente. */
  goal: string;
  /** Instrucciones adicionales (opcional). */
  instructions?: string;
  /** Modelo a usar (por defecto el de la sesión padre). */
  model?: string;
  /** Tools permitidas (null = todas las del padre). */
  allowedTools?: string[] | null;
  /** Ejecuta al subagente en un git worktree aislado. */
  worktree?: boolean;
  /** Conserva el worktree al terminar (por defecto se limpia). */
  keepWorktree?: boolean;
  /** Timeout del hijo en ms (10 000–300 000; por defecto 180 000). */
  timeoutMs?: number;
  /** Modo del subagente (build/plan/readonly). */
  mode?: 'build' | 'plan' | 'readonly';
  /** Límite de pasos. */
  maxSteps?: number;
  /** Plantilla de subagente (file-explorer, researcher, reviewer, planner, coder, tester). */
  template?: string;
}

export interface SessionConfig {
  goal: string;
  cwd: string;
  model?: string;
  keys?: AgentKeys;
  maxSteps?: number;
  /** Modo del agente (build/plan/readonly). */
  mode?: 'build' | 'plan' | 'readonly';
  /** Tools permitidas (null = todas). */
  allowedTools?: string[] | null;
  /**
   * Persistir el estado en `.commander/agent-sessions` (write-through).
   * Sólo lo piden el servidor y las sesiones que nacen de una petición HTTP:
   * los subagentes y las pruebas directas no deben llenar el disco.
   */
  persist?: boolean;
  /** Timeout de aprobaciones; 5 min por defecto (F1-04). */
  approvalTimeoutMs?: number;
  /**
   * Timeout por defecto de los subagentes que lance esta sesión.
   * `executeTask` lo usa cuando el hijo no pide uno propio; T10 fija 240 s.
   */
  subagentTimeoutMs?: number;
  /** Timeout de cada hook de plugin; 5 s por defecto. */
  pluginHookTimeoutMs?: number;
  /**
   * Instrucciones que el padre dio al subagente (`task`/`spawn_agents`).
   * Viajan en el prompt del hijo: antes se aceptaban y se descartaban.
   */
  instructions?: string;
  /** Contrato de cierre fijo del subagente; lo pone `executeTask`, no el padre. */
  closingContract?: string;
  /**
   * Sesión nacida en un worktree: sus escrituras quedan encerradas en `cwd`.
   * Lo pone `executeTask`; no es configurable desde el modelo.
   */
  confineWrites?: boolean;
}

/**
 * Cierre obligatorio de un subagente.
 *
 * Es texto fijo del producto, no del modelo padre: el dogfooding de G1 mostró
 * que los hijos cerraban con «Objetivo completado.» sin decir qué habían hecho
 * ni qué tool se les había denegado, así que el padre se quedaba sin el dato
 * aunque el `tool_result` de la denegación lo tuviera el hijo.
 */
export const SUBAGENT_CLOSING_CONTRACT =
  'CIERRE OBLIGATORIO: al terminar, responde en dos líneas y sin frases genéricas. ' +
  'Línea 1: «Archivos:» seguido de las rutas que escribiste, o «ninguno» si no escribiste. ' +
  'Línea 2: «Denegado:» seguido de la tool que el sistema te rechazó y el motivo tal como lo devolvió, ' +
  'o «ninguna» si no hubo ninguna.';

/** Recordatorio corto que `spawn_agents` añade al encargo de cada hijo. */
export const SUBAGENT_CLOSING_REMINDER =
  'Al terminar, informa en el cierre qué archivos escribiste y qué tool se te denegó, con el motivo; si no hubo denegación, dilo.';

/** Añade el recordatorio de cierre a las instrucciones del padre, sin duplicarlo. */
export function reinforceClosingContract(instructions?: string): string {
  const base = String(instructions ?? '').trim();
  if (base === '') return SUBAGENT_CLOSING_REMINDER;
  if (base.includes(SUBAGENT_CLOSING_REMINDER)) return base;
  return `${base}\n\n${SUBAGENT_CLOSING_REMINDER}`;
}

/** Encargo y contrato del hijo, listos para pegarse al prompt de sistema. */
function childDirectives(cfg: SessionConfig): string {
  const parts: string[] = [];
  if (cfg.instructions && cfg.instructions.trim() !== '') {
    parts.push(`INSTRUCCIONES DEL PADRE:\n${cfg.instructions.trim()}`);
  }
  if (cfg.closingContract) parts.push(cfg.closingContract);
  return parts.length === 0 ? '' : `\n\n${parts.join('\n\n')}`;
}

/** `idle`: sesión creada como contexto padre y nunca arrancada (no gasta tokens). */
export type SessionStatus = 'idle' | 'running' | 'done' | 'error' | 'stopped';

const ALLOWED_TOOLS = ['fs.read', 'fs.write', 'fs.edit', 'fs.glob', 'fs.list', 'fs.grep', 'shell.run', 'shell.pty', 'read_diagnostics', 'git.status', 'git.diff', 'git.log', 'git.commit', 'web.fetch', 'web.search', 'code.run', 'browser', 'preview', 'mcp.call', 'mcp.list', 'task', 'spawn_agents', 'skill', 'github.comment'];

// ── LLM en el servidor (llamada interna a los endpoints existentes) ──

async function callLlmNative(
  cfg: SessionConfig,
  ctx: { goal: string; cwd: string; plan: AgentPlanItem[]; recentSteps: any[]; toolSchema: string; agentsMd: string; turns: { role: string; text: string }[]; systemExtra?: string; visibleTools?: string[] | null }
  , signal?: AbortSignal,
  opts: { finalTurn?: boolean } = {}
): Promise<{ thought: string; calls: { name: string; args: any }[]; answeredBy: 'provider' | 'local' }> {
  const model = cfg.model || GEMINI_DEFAULT_MODEL;
  const dialect = toolDialectForModel(model);
  const turns = ctx.turns || [];
  const finalTurn = opts.finalTurn === true;
  const toolsSection = finalTurn ? '' : `\n\nTOOLS:\n${ctx.toolSchema}`;
  const user = `OBJETIVO: ${ctx.goal}\nCWD: ${ctx.cwd}\n\nPLAN ACTUAL:\n${JSON.stringify(ctx.plan, null, 2)}\n\nULTIMOS PASOS:\n${JSON.stringify(ctx.recentSteps.slice(-10), null, 2)}\n\nHISTORIAL:\n${turns.slice(-8).map((t) => `${t.role.toUpperCase()}: ${t.text.slice(0, 1200)}`).join('\n\n')}${toolsSection}${ctx.systemExtra ? `\n${ctx.systemExtra}` : ''}`;
  const systemInstruction = `Eres un agente autónomo de código. Razona brevemente en texto y llama herramientas para avanzar hacia: ${ctx.goal}. Si el objetivo está cumplido, responde SOLO texto final sin llamar herramientas. Antes de editar, localiza el código con fs.glob/fs.grep y léelo con fs.read para tener el texto exacto: los cambios pequeños van con fs.edit y un oldString idéntico al del archivo.${ctx.agentsMd ? `\nREGLAS DEL REPO:\n${ctx.agentsMd.slice(0, 4000)}` : ''}${childDirectives(cfg)}${finalTurn ? '\nÚLTIMO TURNO: no llames herramientas. Escribe ahora el cierre obligatorio, con lo que hiciste y lo que se te denegó.' : ''}`;

  if (dialect === 'json-text') return { thought: '', calls: [], answeredBy: 'provider' };

  const route = sessionGenerateRoute(model);

  const payload: Record<string, unknown> = {
    contents: user,
    prompt: user,
    systemInstruction,
    model: model.startsWith('custom/') ? (cfg.keys?.CUSTOM_MODEL || model) : model,
    temperature: 0.2,
    // Con 2 048 los modelos que razonan se cortan en `finish_reason: length` y
    // devuelven contenido vacío (`G1-EMPTY-TURN`).
    maxTokens: agentMaxTokens(model),
    // El turno de cierre pide un formato fijo: razonar ahí compite con el
    // presupuesto de la respuesta. Sólo se manda a los modelos que lo aceptan.
    ...(finalTurn && canDisableThinking(model) ? { disableThinking: true } : {}),
    openrouterApiKey: cfg.keys?.OPENROUTER_API_KEY || undefined,
    ollamaHost: cfg.keys?.OLLAMA_HOST || undefined,
    baseURL: cfg.keys?.CUSTOM_BASE_URL || undefined,
    apiKey: cfg.keys?.CUSTOM_API_KEY || cfg.keys?.OPENCODE_API_KEY || undefined,
  };
  // La sesión corre en el servidor, sin usuario al otro lado: `ask_user` no
  // puede resolverse aquí y no se le ofrece al modelo.
  // La misma allowlist manda en las declaraciones nativas: si la tool no está
  // permitida, no se le ofrece al proveedor y el modelo no la llama.
  const visible = ctx.visibleTools ?? null;
  const declarations = AGENT_FUNCTION_DECLARATIONS.filter((d) => {
    if (d.name === 'ask_user') return false;
    if (!visible) return true;
    const tool = mapFunctionCall(d.name, {})?.tool;
    return tool != null && visible.includes(tool);
  });
  if (!finalTurn) {
    if (dialect === 'gemini') payload.tools = [{ functionDeclarations: declarations }];
    else payload.tools = toOpenAITools(declarations);
  }

  const request = () =>
    fetch(`${getServerBaseUrl()}${route}`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  let res = await request();
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  let data = await res.json();
  // Un turno cortado por presupuesto llega como error de la ruta (`success:false`)
  // o como `finish_reason: length` sin texto ni tool calls. Esta ruta no lo
  // reintentaba: el hijo moría en el primer corte aunque hubiera margen.
  if (isTruncatedTurn(data)) {
    payload.maxTokens = AGENT_RETRY_MAX_OUTPUT_TOKENS;
    res = await request();
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
    data = await res.json();
    // Un solo reintento: si el corte persiste, falla con el motivo en vez de
    // encadenar peticiones que también se van a cortar.
    if (isTruncatedTurn(data)) {
      throw new Error(truncatedTurnFailure(AGENT_RETRY_MAX_OUTPUT_TOKENS));
    }
  }
  // Un turno truncado por presupuesto llega como error del servidor: leerlo
  // como texto vacío lo disfrazaba de turno sin salida.
  if (data?.success === false || data?.ok === false) {
    throw new Error(String(data?.error || 'el proveedor no devolvió respuesta'));
  }
  // La ruta de Gemini marca `engine: 'local'` cuando respondió el motor local:
  // el cliente no tiene que adivinarlo del aviso que trae el texto.
  const answeredBy: 'provider' | 'local' = data?.engine === 'local' ? 'local' : 'provider';
  if (dialect === 'gemini') {
    const calls = (data.functionCalls || []).map((fc: any) => ({ name: fc.name, args: fc.args || {} }));
    return { thought: data.text || '', calls, answeredBy };
  }
  const calls = (data.toolCalls || []).map((tc: any) => ({ name: tc.name, args: tc.args || {} }));
  return { thought: data.text || data.choices?.[0]?.message?.content || '', calls, answeredBy };
}

async function callLlmJson(
  cfg: SessionConfig,
  ctx: { goal: string; cwd: string; plan: AgentPlanItem[]; recentSteps: any[]; toolSchema: string; agentsMd: string; history: { role: string; content: string }[]; visibleTools?: string[] | null }, signal?: AbortSignal,
  opts: { finalTurn?: boolean } = {}
): Promise<{ thought?: string; plan?: { id: string; text: string; done: boolean }[]; toolCalls?: { id: string; tool: string; input: unknown }[]; answer?: string; finish?: boolean; answeredBy?: 'provider' | 'local' }> {
  const model = cfg.model || GEMINI_DEFAULT_MODEL;
  const finalTurn = opts.finalTurn === true;
  const system = `Eres un agente autónomo pragmático para ingeniería de código.

REGLAS:
- Responde ÚNICAMENTE con JSON válido. Sin markdown. Sin texto fuera.
- Objetivo: cumplir ${ctx.goal} en ${ctx.cwd}.
- Puedes usar herramientas: ${ALLOWED_TOOLS.join(', ')}.
- Si necesitas leer archivos, usar fs.glob/fs.grep primero. Para docs web usa web.search/web.fetch.
- Tras editar código, usa read_diagnostics para verificar que no introdujiste errores de tipos o compilación (TypeScript, Python, Go o Rust según el proyecto).
- Puedes proponer VARIAS toolCalls independientes a la vez (se ejecutan en paralelo).
- Si vas a editar, lee el archivo completo para obtener contexto exacto.
- Para cambios pequeños usa fs.edit con oldString EXACTO. Para crear archivos usa fs.write.
- Si el comando shell es potencialmente destructivo, lo marcarás pero ejecutará solo con aprobación.
- Sé minimalista. Un tool_call a la vez si es incierto.
- Si ya cumpliste el objetivo, responde con {"finish": true, "answer": "..."}.
${ctx.agentsMd ? `\nREGLAS DEL REPO (AGENTS.md):\n${ctx.agentsMd.slice(0, 4000)}\n` : ''}${childDirectives(cfg)}${finalTurn ? '\nÚLTIMO TURNO: no propongas toolCalls. Responde SOLO {"finish": true, "answer": "..."} con el cierre obligatorio, con lo que hiciste y lo que se te denegó.' : ''}

FORMATO JSON:
{
  "thought": "razonamiento breve",
  "plan": [{"id":"p1","text":"...","done":false}],
  "toolCalls": [{"id":"t1","tool":"fs.read","input":{"path":"..."}}],
  "answer": "respuesta final si terminas",
  "finish": false
}`;

  const user = `OBJETIVO: ${ctx.goal}
CWD: ${ctx.cwd}

PLAN ACTUAL:
${JSON.stringify(ctx.plan, null, 2)}

ULTIMOS PASOS:
${JSON.stringify(ctx.recentSteps.slice(-10), null, 2)}

HISTORIAL BREVE:
${JSON.stringify(ctx.history.slice(-6).map((m) => ({ role: m.role, content: m.content.slice(0, 4000) })), null, 2)}${finalTurn ? '' : `

TOOLS:
${ctx.toolSchema}`}`;

  const route = sessionGenerateRoute(model);

  const payload = {
    model: model.startsWith('custom/') ? (cfg.keys?.CUSTOM_MODEL || model) : model,
    contents: `${system}\n\n${user}`,
    prompt: `${system}\n\n${user}`,
    temperature: 0.2,
    maxTokens: agentMaxTokens(model),
    openrouterApiKey: cfg.keys?.OPENROUTER_API_KEY || undefined,
    ollamaHost: cfg.keys?.OLLAMA_HOST || undefined,
    baseURL: cfg.keys?.CUSTOM_BASE_URL || undefined,
    apiKey: cfg.keys?.CUSTOM_API_KEY || cfg.keys?.OPENCODE_API_KEY || undefined,
  };

  const res = await fetch(`${getServerBaseUrl()}${route}`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const data = await res.json();
  if (data?.success === false || data?.ok === false) {
    throw new Error(String(data?.error || 'el proveedor no devolvió respuesta'));
  }
  const text = data.text || data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  const cleaned = text.replace(/```json|```/g, '').trim();
  const answeredBy: 'provider' | 'local' = data?.engine === 'local' ? 'local' : 'provider';
  try {
    return { ...JSON.parse(cleaned), answeredBy };
  } catch {
    const retry = await fetch(`${getServerBaseUrl()}${route}`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model.startsWith('custom/') ? (cfg.keys?.CUSTOM_MODEL || model) : model,
        contents: `Tu respuesta anterior no fue JSON válido. Reemite EXACTAMENTE este JSON corregido, sin markdown ni texto extra:\n${cleaned.slice(0, 4000)}`,
        prompt: `Reemite solo JSON válido: ${cleaned.slice(0, 4000)}`,
        temperature: 0,
        maxTokens: agentMaxTokens(model),
        openrouterApiKey: cfg.keys?.OPENROUTER_API_KEY || undefined,
        ollamaHost: cfg.keys?.OLLAMA_HOST || undefined,
        baseURL: cfg.keys?.CUSTOM_BASE_URL || undefined,
        apiKey: cfg.keys?.CUSTOM_API_KEY || cfg.keys?.OPENCODE_API_KEY || undefined,
      }),
    });
    if (!retry.ok) throw new Error(`LLM HTTP ${retry.status}`);
    const rdata = await retry.json();
    const rtext = (rdata.text || '{}').replace(/```json|```/g, '').trim();
    return { ...JSON.parse(rtext), answeredBy: rdata?.engine === 'local' ? 'local' : 'provider' };
  }
}

// ── Sesión ──

/**
 * Causa de una parada a partir del detalle guardado.
 *
 * Acepta el código corto (`timeout`/`user`) y las frases que se escribían
 * antes: sin esto, una sesión parada por plazo volvía como cancelación al
 * recargarse.
 */
function stopRequestFromDetail(detail: string | null): 'user' | 'timeout' | null {
  if (!detail) return null;
  if (detail === 'timeout' || /tiempo/i.test(detail)) return 'timeout';
  if (detail === 'user' || /usuario/i.test(detail)) return 'user';
  return null;
}

export class AgentSession {
  readonly id: string;
  /** Cuándo se creó: `listSessions` lo devolvía como 0, que no ordena nada. */
  readonly createdAt: number;
  private cfg: SessionConfig;
  private maxSteps: number;
  private status: SessionStatus = 'idle';
  private steps: AgentStep[] = [];
  private plan: AgentPlanItem[] = [];
  private turns: SessionTurnV2[] = [];
  /** Write-through al store; false en subagentes y sesiones de prueba. */
  private readonly persistEnabled: boolean;
  private answer = '';
  private lastError = '';
  /** Motivo del último cierre; se publica en `toState()` y en la API. */
  private closeReason: SessionCloseReason | null = null;
  /**
   * Código corto del cierre (`timeout`/`user`), no una frase: el texto ya está
   * en el paso o en `error`, y así una parada por plazo se puede releer.
   */
  private closeDetail: string | null = null;
  /** Quién produjo el último turno: el proveedor o el motor local de respaldo. */
  private answeredBy: 'provider' | 'local' | null = null;
  /** Causa del último corte por llamadas idénticas, si lo hubo. */
  private loopCut: LoopCut | null = null;
  private proposals: SessionProposalV2[] = [];
  private proposalStats = emptyProposalStats();
  private updatedAt: number;
  private agentsMd = '';
  private mcpSchema = '';
  private listeners = new Set<(evt: AgentEvent) => void>();
  /** Buffer reanudable del SSE (F1-03); sobrevive a las desconexiones. */
  private readonly eventStream: SessionEventBuffer;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Aborta la petición al proveedor que esté en vuelo. Sin esto `stop()` sólo
   * se notaba al volver de la llamada: decenas de segundos gastando tokens
   * después de haber pulsado «cancelar».
   */
  private abortCtrl = new AbortController();
  /**
   * Quién pidió parar: el usuario (cancelación) o el plazo.
   *
   * No confundir con el `stopReason` público del estado, que es la etiqueta del
   * cierre: éste sólo explica una parada y vive mientras corre la corrida.
   */
  private stopRequest: 'user' | 'timeout' | null = null;
  /** Turnos vacíos ya reintentados; sólo se usa en el camino del subagente. */
  private emptyTurnRetries = 0;
  /** Tandas seguidas de `spawn_agents` en las que fallaron todos los hijos. */
  private spawnFailureStreak = 0;
  /** Gate de verificación: sin verde posterior a la última edición no se cierra. */
  private verifyGate = new VerifyGate();
  /** Escrituras repetidas y lecturas sin progreso; ver `src/agent/identicalCalls`. */
  private readonly loopGuard = new LoopGuard();
  /** Aprobaciones pendientes por id (F1-04); puede haber varias en paralelo. */
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  /**
   * Aprobaciones que anuncia un cliente que ejecuta el bucle en su proceso.
   *
   * En ese modo la promesa que espera la decisión vive en el CLI, así que el
   * servidor no las tiene en `pendingApprovals`. Se aceptan como información
   * —no se pueden resolver desde aquí— y sólo mientras la sesión corre.
   */
  private clientApprovals: ApprovalRequestV2[] = [];
  /** Decisiones ya resueltas, para que repetir la misma petición sea idempotente. */
  private readonly resolvedApprovals = new Map<string, ResolvedApproval>();
  /** Reglas `allow-session` de esta instancia; nunca se escriben en disco. */
  private readonly sessionApprovalRules = new Set<string>();
  /**
   * Decisiones tomadas tras un reinicio para aprobaciones que ya no tienen
   * bucle esperando. Son de un solo uso y sólo valen para la llamada idéntica.
   */
  private readonly resumedApprovals = new Map<string, ResumedApproval>();
  private readonly approvalTimeoutMs: number;
  /** Tope de cada hook de plugin; se aplica también a los hooks de tool. */
  private readonly pluginHookTimeoutMs: number;
  /** Errores de lifecycle de la última corrida, para diagnóstico. */
  private pluginErrors: PluginError[] = [];
  /** Número de llamadas al modelo en esta corrida, para el contexto de hooks. */
  private modelCalls = 0;
  /** Evita disparar hooks terminales antes de que exista una corrida. */
  private lifecycleEnded = true;
  /** Cola de hooks de lifecycle: `sessionStart` precede a los terminales. */
  private lifecycleTail: Promise<void> = Promise.resolve();

  constructor(cfg: SessionConfig, restored?: SessionStateV2) {
    this.cfg = cfg;
    this.maxSteps = cfg.maxSteps ?? 20;
    this.persistEnabled = cfg.persist === true;
    const requestedTimeout = Number(cfg.approvalTimeoutMs);
    this.approvalTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
      ? Math.min(requestedTimeout, DEFAULT_APPROVAL_TIMEOUT_MS)
      : DEFAULT_APPROVAL_TIMEOUT_MS;
    const requestedPluginTimeout = Number(cfg.pluginHookTimeoutMs);
    this.pluginHookTimeoutMs = Number.isFinite(requestedPluginTimeout) && requestedPluginTimeout > 0
      ? Math.min(Math.floor(requestedPluginTimeout), MAX_PLUGIN_HOOK_TIMEOUT_MS)
      : DEFAULT_PLUGIN_HOOK_TIMEOUT_MS;
    if (restored) {
      this.id = restored.id;
      this.createdAt = restored.createdAt || Date.now();
      this.updatedAt = restored.updatedAt || this.createdAt;
      this.status = legacyStatus(restored.status);
      this.steps = restored.steps.map((step) => ({ ...step }));
      // Migración tolerante: un estado viejo sólo trae `done` y aquí nace con
      // `status`/`done` coherentes antes de exponerse o persistirse.
      this.plan = normalizePlan(restored.plan, []);
      this.turns = restored.turns.map((turn) => ({ ...turn }));
      this.answer = restored.answer ?? '';
      this.lastError = restored.error ?? '';
      this.closeReason = normalizeCloseReason(restored.closeReason);
      this.closeDetail = restored.closeDetail ?? null;
      // Una parada por plazo tiene que seguir siendo `timeout` tras recargar:
      // el código del detalle es lo único que la distingue de una cancelación.
      this.stopRequest = stopRequestFromDetail(this.closeDetail);
      this.proposals = normalizeProposals(restored.proposals ?? []);
      this.proposalStats = proposalStatsFor(this.proposals, restored.proposalStats);
    } else {
      this.id = uid('sess');
      this.createdAt = Date.now();
      this.updatedAt = this.createdAt;
    }

    // Aprobaciones que quedaron pendientes cuando el proceso anterior murió:
    // se restauran sin promesa ni timer (nadie las espera en este proceso).
    let expiredOnLoad = 0;
    if (restored) {
      const restoredPending = restored.pendingApprovals && restored.pendingApprovals.length > 0
        ? restored.pendingApprovals
        : restored.pendingApproval
          ? [restored.pendingApproval]
          : [];
      const now = Date.now();
      for (const request of restoredPending.slice(0, 10)) {
        if (!request?.id || this.pendingApprovals.has(request.id)) continue;
        if (!(request.expiresAt > now)) {
          // La ventana venció mientras el servidor estaba caído: se cierra como
          // timeout y no se rearma nunca con una fecha nueva.
          this.resolvedApprovals.set(request.id, {
            decision: 'deny',
            body: { success: true, approvalId: request.id, decision: 'deny', reason: 'timeout' },
          });
          expiredOnLoad += 1;
          continue;
        }
        this.pendingApprovals.set(request.id, {
          request,
          input: request.input,
          resolve: () => {},
          timer: null,
          detached: true,
        });
      }
    }

    this.eventStream = new SessionEventBuffer(this.id);
    // Quita del disco las vencidas que se acaban de resolver.
    if (expiredOnLoad > 0) this.touch();
  }

  getStatus(): SessionStatus { return this.status; }
  /** Errores de hooks de la última corrida; un hook roto nunca la tumba. */
  getPluginErrors(): PluginError[] { return [...this.pluginErrors]; }
  /** Espera los hooks de lifecycle ya encolados (los tests y el cierre lo usan). */
  whenLifecycleSettled(): Promise<void> { return this.lifecycleTail; }
  getEventBuffer(): SessionEventBuffer { return this.eventStream; }
  getSteps(): AgentStep[] { return this.steps; }
  getPlan(): AgentPlanItem[] { return this.plan; }
  getGoal(): string { return this.cfg.goal; }
  getModel(): string { return this.cfg.model || GEMINI_DEFAULT_MODEL; }
  getConfig(): SessionConfig { return this.cfg; }
  getStopReason(): 'user' | 'timeout' | null { return this.stopRequest; }
  setMode(mode: 'build' | 'plan' | 'readonly') { this.cfg.mode = mode; }
  setAllowedTools(tools: string[] | null) { this.cfg.allowedTools = tools; }

  /**
   * Permisos efectivos de la sesión: la política del proyecto nunca se relaja
   * y la sesión sólo puede endurecerla con su modo y su allowlist (F1-12).
   */
  private effectivePermissions(): Permissions {
    const project = getPermissions(this.cfg.cwd);
    const mode = project.mode === 'build' ? (this.cfg.mode ?? 'build') : project.mode;
    return {
      ...project,
      mode,
      allowedTools: this.cfg.allowedTools ?? project.allowedTools,
    };
  }

  /** Aprobaciones que esperan una decisión (para clientes y pruebas). */
  getPendingApprovals(): ApprovalRequestV2[] {
    return [...this.pendingApprovals.values()].map((pending) => pending.request);
  }

  /** ¿Hay un bucle en curso? `message` lo usa para responder 409. */
  isRunning(): boolean { return this.running; }

  /**
   * Añade un turno de usuario. No arranca: el endpoint decide si ejecuta, así
   * que una sesión persistida se puede seguir sin lanzar nada sola.
   */
  addMessage(text: string): SessionTurnV2 {
    const turn: SessionTurnV2 = {
      role: 'user',
      text: text.slice(0, 20_000),
      ts: Date.now(),
    };
    this.turns.push(turn);
    if (this.turns.length > 20) this.turns = this.turns.slice(-20);
    this.touch();
    return turn;
  }

  /** Proyección v2 del estado; es lo que devuelve `GET /sessions/:id`. */
  toState(): SessionStateV2 {
    const pending = this.pendingApprovalViews();
    // Un estado guardado antes de este campo lo deriva del status: si no, las
    // sesiones viejas no se leerían con la misma etiqueta que las nuevas.
    const closeReason = this.closeReason ?? legacyCloseReason(this.status);
    const stopReason = this.stopReasonForState(closeReason);
    return {
      schemaVersion: SESSION_SCHEMA_VERSION,
      id: this.id,
      goal: this.cfg.goal,
      cwd: this.cfg.cwd,
      model: this.getModel(),
      mode: this.cfg.mode ?? 'build',
      status: normalizeSessionStatus(this.status),
      turns: this.turns.map((turn) => ({ ...turn })),
      steps: this.steps.map((step) => ({ ...step })),
      plan: this.plan.map((item) => ({ ...item })),
      pendingApproval: pending[0] ?? null,
      ...(pending.length > 1 ? { pendingApprovals: pending } : {}),
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      ...(this.answer ? { answer: this.answer } : {}),
      ...(this.lastError ? { error: this.lastError } : {}),
      ...(closeReason ? { closeReason } : {}),
      ...(this.closeDetail ? { closeDetail: this.closeDetail } : {}),
      ...(stopReason ? { stopReason } : {}),
      ...(this.modelCalls ? { modelCalls: this.modelCalls } : {}),
      ...(this.answeredBy ? { answeredBy: this.answeredBy } : {}),
      ...(this.loopCut ? { loopCut: this.loopCut } : {}),
      ...(this.proposals.length ? { proposals: this.proposals.map((p) => ({ ...p })) } : {}),
      ...(this.hasProposalStats() ? { proposalStats: { ...this.proposalStats } } : {}),
    };
  }

  /**
   * Aplica una propuesta guardada. No hay llamada al modelo: el diff se
   * reconstruye y se valida contra `baseHash`/`afterHash` antes de escribir.
   * Reintentar una propuesta ya aplicada devuelve éxito sin tocar disco.
   */
  applyProposal(proposalId: string, opts: { dryRun?: boolean } = {}): ApplyProposalResult {
    if (this.running) {
      return {
        ok: false,
        code: 'SESSION_RUNNING',
        error: 'No se puede aplicar una propuesta con la sesión en ejecución.',
      };
    }
    const index = this.proposals.findIndex((proposal) => proposal.proposalId === proposalId);
    if (index < 0) {
      return {
        ok: false,
        code: 'PROPOSAL_NOT_FOUND',
        error: `Propuesta no encontrada: ${proposalId}`,
      };
    }

    const wasApplied = this.proposals[index].applied;
    const result = applyProposalToFile(this.proposals[index], {
      root: this.cfg.cwd,
      dryRun: opts.dryRun === true,
    });
    if (result.ok && result.proposal) {
      this.proposals[index] = result.proposal;
      if (!wasApplied && result.applied) {
        this.proposalStats.applied += 1;
      }
      this.touch();
    }
    return result;
  }

  /**
   * Reemplaza el estado con un checkpoint de un cliente.
   *
   * El CLI ejecuta el bucle en su proceso (para conservar streaming) y
   * sincroniza aquí cada avance. El servidor sigue siendo el dueño del estado:
   * sólo se aceptan turnos/pasos/plan, nunca un cambio de objetivo o cwd. Si el
   * bucle autoritativo está corriendo, el llamador debe responder 409.
   */
  replaceState(state: SessionStateV2): void {
    if (this.running) throw new Error('la sesión está en ejecución');
    const nextStatus = normalizeSessionStatus(state.status);
    // Un checkpoint puede anunciar la aprobación que el CLI tiene abierta: es la
    // única forma de que `GET /state` —y con él el escritorio o un `attach`— sepa
    // que hay un prompt esperando. En cuanto la sesión deja de correr se descarta:
    // ya no hay nada que decidir.
    this.clientApprovals = nextStatus === 'running' ? clientApprovalViews(state) : [];
    this.status = legacyStatus(nextStatus);
    this.steps = state.steps.slice(-MAX_STEPS_IN_MEMORY).map((step) => ({ ...step }));
    // El CLI ejecuta las tools y sincroniza el estado: sus propuestas viajan
    // aquí para sobrevivir al proceso y poder aplicarse después.
    const drops: ProposalDropStats = { duplicates: 0, perFileCap: 0, totalCap: 0 };
    this.proposals = normalizeProposals(state.proposals ?? [], drops);
    const stats = proposalStatsFor(this.proposals, state.proposalStats);
    stats.duplicatesDropped += drops.duplicates;
    stats.perFileCapDropped += drops.perFileCap;
    stats.totalCapDropped += drops.totalCap;
    this.proposalStats = stats;
    this.plan = state.plan.slice(-100).map((item) => ({ ...item }));
    this.turns = state.turns.slice(-20).map((turn) => ({ ...turn }));
    this.answer = state.answer ?? '';
    this.lastError = state.error ?? '';
    this.loopCut = state.loopCut ?? null;
    this.closeReason = normalizeCloseReason(state.closeReason);
    this.closeDetail = state.closeDetail ?? null;
    this.stopRequest = stopRequestFromDetail(this.closeDetail);
    this.updatedAt = Date.now();
    this.touch();
    if (nextStatus === 'completed') this.eventStream.markGone('completed');
    else if (nextStatus === 'failed') this.eventStream.markGone('failed');
    else if (nextStatus === 'cancelled') this.eventStream.markGone('cancelled');
    else this.eventStream.reopen();
  }

  /**
   * Write-through: el estado se guarda en cada cambio relevante. Si el disco
   * falla no se tumba el bucle; la sesión sigue viviendo en memoria.
   */
  private touch(): void {
    this.updatedAt = Date.now();
    if (!this.persistEnabled) return;
    try {
      this.stateStore().save(this.toState());
    } catch { /* disco no disponible: queda en memoria */ }
  }

  private stateStore(): SessionStore {
    return createSessionStore();
  }

  private hasProposalStats(): boolean {
    return Object.values(this.proposalStats).some((value) => value > 0);
  }

  addListener(fn: (evt: AgentEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(evt: AgentEvent) {
    const payload = toCliPayload(evt);
    if (payload) this.eventStream.publish(payload);
    for (const fn of this.listeners) {
      try { fn(evt); } catch { /* listener roto */ }
    }
    // Cada evento refleja un avance (estado, plan, tool…): se persiste aquí y
    // no en cada sitio que cambia el estado.
    this.touch();
    if (evt.type === 'status') {
      const reason = goneReasonForStatus(evt.status);
      if (reason) this.eventStream.markGone(reason);
      this.queueTerminalHooks();
    } else if (evt.type === 'error') {
      this.eventStream.markGone('failed');
      // `fail()` ya dejó `status='error'`; el hook sale de esa transición.
      this.queueTerminalHooks();
    }
  }

  private pluginContext(): { sessionId: string; root: string; goal: string; model: string } {
    return {
      sessionId: this.id,
      root: this.cfg.cwd,
      goal: this.cfg.goal,
      model: this.getModel(),
    };
  }

  private notePluginErrors(result: PluginLifecycleRun): void {
    if (result.errors.length === 0) return;
    this.pluginErrors.push(...result.errors);
    if (this.pluginErrors.length > 50) this.pluginErrors = this.pluginErrors.slice(-50);
  }

  /**
   * Encola `sessionStart` y lo convierte en la cabeza de la cola de lifecycle.
   * Así un `stop()` que llega mientras arranca no adelanta al hook de inicio.
   */
  private async runSessionStart(): Promise<void> {
    try {
      this.notePluginErrors(await runSessionStartHooks(this.cfg.cwd, this.pluginContext(), {
        timeoutMs: this.pluginHookTimeoutMs,
      }));
    } catch { /* un lifecycle roto no rompe la corrida */ }
  }

  /**
   * Envuelve una llamada al modelo con `beforeModel`/`afterModel`.
   *
   * Los hooks son observacionales: su fallo o timeout no altera la respuesta ni
   * impide la llamada. `afterModel` también corre cuando el proveedor falla.
   */
  private async runModelCall<T>(call: () => Promise<T>): Promise<T> {
    const turn = ++this.modelCalls;
    const base = { ...this.pluginContext(), turn };
    try {
      this.notePluginErrors(await runBeforeModelHooks(this.cfg.cwd, { ...base, phase: 'before' }, {
        timeoutMs: this.pluginHookTimeoutMs,
      }));
    } catch { /* sigue al modelo */ }
    try {
      const result = await call();
      try {
        this.notePluginErrors(await runAfterModelHooks(this.cfg.cwd, { ...base, phase: 'after', ok: true }, {
          timeoutMs: this.pluginHookTimeoutMs,
        }));
      } catch { /* la respuesta ya está */ }
      return result;
    } catch (error: any) {
      try {
        this.notePluginErrors(await runAfterModelHooks(this.cfg.cwd, {
          ...base,
          phase: 'after',
          ok: false,
          error: String(error?.message || error),
        }, {
          timeoutMs: this.pluginHookTimeoutMs,
        }));
      } catch { /* el error original manda */ }
      throw error;
    }
  }

  /**
   * Dispara el hook terminal una sola vez por corrida.
   *
   * `sessionEnd` es el cierre normal; `stop` y `error` son las causas
   * alternativas. La instantánea se toma al encolar para que un reinicio
   * posterior de la sesión no cambie el hook que se estaba ejecutando.
   */
  private queueTerminalHooks(): void {
    if (this.lifecycleEnded) return;
    if (this.status !== 'done' && this.status !== 'stopped' && this.status !== 'error') return;
    this.lifecycleEnded = true;
    const snapshot = {
      status: this.status,
      answer: this.answer,
      error: this.lastError,
      stopReason: this.stopRequest,
    } as const;
    this.lifecycleTail = this.lifecycleTail
      .then(() => this.runTerminalHooks(snapshot))
      .catch(() => { /* la cola nunca debe romper la sesión */ });
  }

  private async runTerminalHooks(snapshot: {
    status: 'done' | 'stopped' | 'error';
    answer: string;
    error: string;
    stopReason: 'user' | 'timeout' | null;
  }): Promise<void> {
    const base = this.pluginContext();
    const opts = { timeoutMs: this.pluginHookTimeoutMs };
    if (snapshot.status === 'done') {
      this.notePluginErrors(await runSessionEndHooks(this.cfg.cwd, {
        ...base,
        answer: snapshot.answer,
      }, opts));
      return;
    }
    if (snapshot.status === 'stopped') {
      this.notePluginErrors(await runStopHooks(this.cfg.cwd, {
        ...base,
        reason: snapshot.stopReason ?? 'user',
      }, opts));
      return;
    }
    this.notePluginErrors(await runErrorHooks(this.cfg.cwd, {
      ...base,
      error: snapshot.error || 'error',
    }, opts));
  }

  private addStep(step: Omit<AgentStep, 'id' | 'ts'>): AgentStep {
    const full: AgentStep = { ...step, id: uid('step'), ts: Date.now() };
    this.steps.push(full);
    if (this.steps.length > MAX_STEPS_IN_MEMORY) {
      this.steps = this.steps.slice(-MAX_STEPS_IN_MEMORY);
    }
    this.touch();
    return full;
  }

  /**
   * Allowlist efectiva de la sesión; `null` = todas las del proyecto.
   *
   * Es la misma lista con la que `enforceTool` deniega. El catálogo salía del
   * registro entero, así que un hijo con `allowedTools:['fs.read','fs.write']`
   * seguía viendo —y llamando— `fs.list`, `fs.glob`, `git.status` o
   * `shell.run`: cada llamada se denegaba y el hijo gastaba sus pasos antes de
   * llegar al turno de cierre (G1-T10-06: 21 pasos en tools denegadas y un
   * cierre con «Llamando a fs.glob…»).
   */
  private visibleToolIds(): string[] | null {
    return this.effectivePermissions().allowedTools ?? null;
  }

  private toolSchema(): string {
    const visible = this.visibleToolIds();
    const tools = Object.values(TOOL_REGISTRY)
      .filter((t) => !visible || visible.includes(t.id))
      .map((t) => ({ id: t.id, description: t.description, danger: t.danger }));
    // El esquema MCP sólo se anuncia si la sesión puede usar sus tools.
    const conMcp = Boolean(this.mcpSchema) && (!visible || visible.includes('mcp.call') || visible.includes('mcp.list'));
    return JSON.stringify(tools, null, 2) + (conMcp ? `\n${this.mcpSchema}` : '');
  }

  async start() {
    if (this.running) return;
    // Un turno nuevo reabre el stream; el `seq` sigue desde el último emitido.
    this.eventStream.reopen();
    // Síncrono a propósito: dos `message` concurrentes ven el segundo como 409.
    this.running = true;
    // Sin esto la sesión corría pero `getStatus()` seguía diciendo `idle`: la
    // distinción entre «creada como padre» y «trabajando» se perdía.
    this.status = 'running';
    this.stopRequest = null;
    this.answeredBy = null;
    this.lastError = '';
    this.loopCut = null;
    this.closeReason = null;
    this.closeDetail = null;
    this.pluginErrors = [];
    this.modelCalls = 0;
    this.lifecycleEnded = false;
    // Cada corrida verifica lo suyo: la evidencia de una no cubre la siguiente.
    this.verifyGate = new VerifyGate();
    if (this.turns.length === 0) {
      this.turns.push({ role: 'user', text: this.cfg.goal, ts: Date.now() });
    }
    this.emit({ type: 'status', status: 'running' });
    const startHooks = this.lifecycleTail.then(() => this.runSessionStart());
    this.lifecycleTail = startHooks.catch(() => { /* aislado */ });
    await startHooks;
    try {
      await this.loadContext();
      this.addStep({ type: 'thought', title: 'Inicio', content: `Objetivo: ${this.cfg.goal}\nCWD: ${this.cfg.cwd}`, status: 'completed' });
      await this.step();
    } catch (e: any) {
      // Cortado a mitad (cancelación o timeout): el aborto no es un fallo propio.
      if (this.stopRequest) return;
      this.fail(e?.message || String(e));
    }
  }

  private async loadContext() {
    const candidates = ['AGENTS.md', '.cursorrules', 'CLAUDE.md', '.github/muse-instructions.md'];
    for (const f of candidates) {
      try {
        const r = await executeAgentTool('fs.read', { path: f, root: this.cfg.cwd });
        const text = r?.data?.content;
        if (r.ok && text) { this.agentsMd = String(text).slice(0, 4000); break; }
      } catch { /* sigue */ }
    }
    try {
      const servers = loadMCPServers().filter((s) => s.enabled).slice(0, 5);
      const parts: string[] = [];
      for (const s of servers) {
        try {
          const tools = await mcpListTools(s.url, (s as any).token);
          const names = tools.slice(0, 20).map((t) => t.name).join(', ');
          if (names) parts.push(`MCP ${s.url}: ${names} (usa mcp.call {serverUrl, tool, args})`);
        } catch { /* servidor caído */ }
      }
      this.mcpSchema = parts.join('\n').slice(0, 2000);
    } catch { /* sin MCP */ }
  }

  /**
   * Gate de verificación del bucle del servidor.
   *
   * Hasta ahora esta regla sólo vivía en el bucle del CLI: una sesión abierta
   * desde la app podía responder «listo» sin haber corrido nada después de
   * editar. Devuelve `true` cuando el cierre queda bloqueado —el modelo recibe
   * el motivo y el bucle sigue— o cuando, agotados los rechazos, la sesión falla.
   */
  private blockClosingForVerification(): boolean {
    // Los subagentes tienen su propio contrato de cierre y ya no editan el
    // árbol principal: el gate es del trabajo del usuario, no del hijo.
    if (this.cfg.closingContract) return false;
    const decision = refusalForClosing(this.verifyGate);
    if (decision.allow) return false;
    const text = String(decision.text ?? '');
    this.addStep({ type: 'thought', title: 'Gate de verificación', content: text, status: 'failed' });
    if (decision.fatal) {
      this.markClose('gate');
      this.fail(text);
      return true;
    }
    this.turns.push({ role: 'user', text: `SISTEMA: ${text}`, ts: Date.now() });
    if (this.turns.length > 10) this.turns = this.turns.slice(-10);
    return true;
  }

  /**
   * El primer motivo manda: `stop()` cae en todos los cierres y no debe pisar
   * el tope o el fallo con un genérico `stopped`.
   */
  private markClose(reason: SessionCloseReason, detail?: string) {
    if (this.closeReason) return;
    this.closeReason = reason;
    if (detail) this.closeDetail = detail;
  }

  /**
   * Etiqueta del cierre para leer una corrida sin abrir el log: `completed`
   * sólo si cerró el modelo, `cancelled` si la paró el usuario y `timeout` si
   * la cortó el plazo. Los cortes del bucle (`cap`, `budget`, `no-progress`,
   * `gate`) cuentan como `error`: la corrida no terminó por su objetivo.
   */
  private stopReasonForState(reason: SessionCloseReason | null): SessionStopReason | null {
    return stopReasonForClose(reason, this.stopRequest);
  }

  /** Recuerda quién contestó el turno: el proveedor o el motor local. */
  private noteAnsweredBy(value: 'provider' | 'local' | undefined) {
    if (value === 'provider' || value === 'local') this.answeredBy = value;
  }

  private fail(msg: string) {
    this.markClose('error');
    this.denyAllPending('failed');
    this.status = 'error';
    this.running = false;
    this.lastError = msg.slice(0, 4_000);
    this.emit({ type: 'error', error: msg });
  }

  /**
   * Cierra la sesión si una tool se cortó por repetir una edición aplicada.
   * El motivo queda en `lastError`, así la UI y el estado guardado dicen por qué.
   */
  private async failOnLoopCut(results: ToolCallResult[], recentSteps: any[]): Promise<boolean> {
    const result = results.find((r) => r.loopCut);
    if (!result?.loopCut) return false;
    this.loopCut = result.loopCut;
    const motivo = result.error || `Bucle de ${result.tool}: llamadas idénticas repetidas.`;
    this.addStep({ type: 'thought', title: 'Bucle de tool detectado', content: motivo, status: 'failed' });
    // Un hijo con contrato de cierre no puede terminar en `error`: el guard ya
    // le quitó los pasos para trabajar, pero todavía puede informar qué hizo y
    // qué se le denegó. Se gasta un turno sin tools en vez de fallar (T10).
    if (this.cfg.closingContract) {
      await this.finalizeChild(recentSteps);
      return true;
    }
    this.markClose('no-progress');
    this.fail(motivo);
    return true;
  }

  stop(reason: 'user' | 'timeout' = 'user') {
    this.stopRequest = reason;
    this.markClose('stopped', reason);
    this.running = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    try { this.abortCtrl.abort(); } catch { /* ya abortado */ }
    // Ninguna tool puede quedar esperando una decisión que ya no llegará.
    this.denyAllPending(reason === 'timeout' ? 'timeout' : 'cancelled');
    // Las del CLI tampoco sobreviven a una parada: su promesa está en otro proceso.
    this.clientApprovals = [];
    // Cancelar una sesión idle también deja constancia; done/error se respetan.
    if (this.status !== 'done' && this.status !== 'error') this.status = 'stopped';
    this.emit({ type: 'status', status: this.status });
  }

  private toolBudget(): number {
    return Math.floor((this.maxSteps - this.steps.length) / 2);
  }

  private pendingApprovalViews(): ApprovalRequestV2[] {
    const propias = [...this.pendingApprovals.values()].map((pending) => ({ ...pending.request }));
    // Las del CLI sólo se anuncian mientras la sesión corre y dentro de su plazo.
    if (this.status !== 'running' || this.clientApprovals.length === 0) return propias;
    const ids = new Set(propias.map((item) => item.id));
    const now = Date.now();
    return [
      ...propias,
      ...this.clientApprovals.filter((item) => item.expiresAt > now && !ids.has(item.id)),
    ];
  }

  /** ¿Esta llamada necesita una decisión humana? */
  private requiresApproval(tool: string, input: any): boolean {
    const def = TOOL_REGISTRY[tool];
    if (!def) return false;
    if (WRITE_TOOLS.has(tool)) return true;
    try {
      return def.requiresApproval(input, {
        cwd: this.cfg.cwd,
        approve: async () => ({ approved: false, reason: 'aprobación anidada no soportada' }),
        log: () => {},
      });
    } catch {
      // Si una definición futura falla, no se ejecuta sin preguntar.
      return def.danger === true;
    }
  }

  private isAllowedForSession(tool: string, input: any): boolean {
    return this.sessionApprovalRules.has(`${tool}\u0000${approvalTarget(tool, input, this.cfg.cwd)}`);
  }

  /** Crea la petición, la publica y espera hasta que el cliente responda. */
  private requestApproval(tool: string, input: any): Promise<ApprovalOutcome> {
    // Si el modelo repite la llamada que quedó pendiente antes del reinicio, se
    // reengancha esa misma aprobación en vez de crear una segunda.
    const reusable = this.findDetachedApproval(tool, input);
    if (reusable) return this.awaitDetachedApproval(reusable);
    const now = Date.now();
    const request: ApprovalRequestV2 = {
      id: uid('apr'),
      sessionId: this.id,
      tool,
      input: redactApprovalValue(input),
      ...approvalPreview(tool, input, this.cfg.cwd),
      createdAt: now,
      expiresAt: now + this.approvalTimeoutMs,
    };

    return new Promise<ApprovalOutcome>((resolve) => {
      const pending: PendingApproval = { request, input, resolve, timer: null };
      this.pendingApprovals.set(request.id, pending);
      pending.timer = setTimeout(() => {
        this.finishApproval(pending, 'deny', 'timeout');
      }, Math.max(1, this.approvalTimeoutMs));
      // En Node, un timer de 5 min no debe mantener vivo el proceso de tests.
      (pending.timer as any)?.unref?.();
      this.emit({ type: 'approval_request', approval: request });
    });
  }

  /** ¿Hay una aprobación restaurada que corresponda a esta llamada exacta? */
  private findDetachedApproval(tool: string, input: any): PendingApproval | null {
    const key = approvalCallKey(tool, input);
    for (const pending of [...this.pendingApprovals.values()]) {
      if (!pending.detached) continue;
      if (approvalCallKey(pending.request.tool, pending.input) !== key) continue;
      if (!(pending.request.expiresAt > Date.now())) {
        this.finishApproval(pending, 'deny', 'timeout');
        continue;
      }
      pending.detached = false;
      return pending;
    }
    return null;
  }

  /**
   * Reengancha el bucle a una aprobación cargada de disco: vuelve a haber una
   * promesa esperando y corre el resto del timeout original.
   */
  private awaitDetachedApproval(pending: PendingApproval): Promise<ApprovalOutcome> {
    return new Promise<ApprovalOutcome>((resolve) => {
      pending.resolve = resolve;
      pending.timer = setTimeout(() => {
        this.finishApproval(pending, 'deny', 'timeout');
      }, Math.max(1, pending.request.expiresAt - Date.now()));
      (pending.timer as any)?.unref?.();
      this.emit({ type: 'approval_request', approval: pending.request });
    });
  }

  /** Consume la decisión de un solo uso para la llamada exacta, si existe. */
  private takeResumedApproval(
    tool: string,
    input: unknown
  ): { id: string; decision: ApprovalDecision; reason?: string } | null {
    const key = approvalCallKey(tool, input);
    const entry = this.resumedApprovals.get(key);
    if (!entry) return null;
    this.resumedApprovals.delete(key);
    if (!(entry.expiresAt > Date.now())) {
      // La ventana venció mientras la sesión estaba parada: fail closed.
      return { id: entry.id, decision: 'deny', reason: 'timeout' };
    }
    return {
      id: entry.id,
      decision: entry.decision,
      ...(entry.reason ? { reason: entry.reason } : {}),
    };
  }

  private finishApproval(
    pending: PendingApproval,
    decision: ApprovalDecision,
    reason?: string
  ): Record<string, unknown> {
    const id = pending.request.id;
    const existing = this.resolvedApprovals.get(id);
    if (existing) return existing.body;
    if (!this.pendingApprovals.delete(id)) {
      return this.resolvedApprovals.get(id)?.body || { success: false, error: 'aprobación no encontrada' };
    }
    if (pending.timer) { clearTimeout(pending.timer); pending.timer = null; }

    if (decision === 'allow-session') {
      const target = approvalTarget(pending.request.tool, pending.input, this.cfg.cwd);
      this.sessionApprovalRules.add(`${pending.request.tool}\u0000${target}`);
    }

    const cleanReason = typeof reason === 'string' && reason.trim()
      ? reason.trim().slice(0, 500)
      : undefined;
    // Una aprobación restaurada no tiene bucle esperando: la decisión se guarda
    // como permiso (o denegación) de un solo uso para la llamada exacta.
    const expiredOnResolve = pending.detached === true && !(pending.request.expiresAt > Date.now());
    if (pending.detached && !expiredOnResolve && (decision === 'allow' || decision === 'deny')) {
      this.resumedApprovals.set(approvalCallKey(pending.request.tool, pending.input), {
        id,
        decision,
        ...(cleanReason ? { reason: cleanReason } : {}),
        expiresAt: pending.request.expiresAt,
      });
    }
    const body: Record<string, unknown> = {
      success: true,
      approvalId: id,
      decision,
      ...(cleanReason ? { reason: cleanReason } : {}),
    };
    this.resolvedApprovals.set(id, { decision, body });
    while (this.resolvedApprovals.size > MAX_RESOLVED_APPROVALS) {
      const oldest = this.resolvedApprovals.keys().next().value as string | undefined;
      if (!oldest) break;
      this.resolvedApprovals.delete(oldest);
    }

    pending.resolve({
      approved: decision !== 'deny',
      decision,
      id,
      ...(cleanReason ? { reason: cleanReason } : {}),
    });
    this.emit({
      type: 'approval_result',
      approvalId: id,
      decision,
      ...(cleanReason ? { reason: cleanReason } : {}),
    });
    return body;
  }

  /** Deniega todas las pendientes; se usa al cancelar/fallar/borrar la sesión. */
  denyAllPending(reason: 'cancelled' | 'timeout' | 'failed'): void {
    for (const pending of [...this.pendingApprovals.values()]) {
      this.finishApproval(pending, 'deny', reason);
    }
  }

  /**
   * Resolución HTTP de una aprobación. Devuelve el status y el cuerpo exacto
   * para que el endpoint no tenga que inventar mensajes ni filtrar input.
   */
  resolveApproval(
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string
  ): { status: number; body: Record<string, unknown> } {
    if (!isApprovalDecision(decision)) {
      return { status: 400, body: { success: false, error: 'decisión inválida' } };
    }
    const pending = this.pendingApprovals.get(approvalId);
    if (pending) {
      if (pending.detached && !(pending.request.expiresAt > Date.now())) {
        const body = this.finishApproval(pending, 'deny', 'timeout');
        return decision === 'deny'
          ? { status: 200, body }
          : { status: 409, body: { success: false, error: 'la aprobación expiró' } };
      }
      const body = this.finishApproval(pending, decision, reason);
      return { status: 200, body };
    }
    const resolved = this.resolvedApprovals.get(approvalId);
    if (!resolved) {
      return { status: 404, body: { success: false, error: 'aprobación no encontrada' } };
    }
    if (resolved.decision !== decision) {
      return {
        status: 409,
        body: { success: false, error: 'la aprobación ya fue resuelta con otra decisión' },
      };
    }
    return { status: 200, body: resolved.body };
  }

  private async runOne(call: { tool: string; input: any }): Promise<ToolCallResult> {
    // Antes de aprobar o ejecutar: repetir una edición ya aplicada no avanza y
    // cada llamada gasta un paso del presupuesto de la sesión.
    // Clave por ruta resuelta: relativa y absoluta del mismo archivo son una
    // sola lectura (T2, 2026-11-30).
    const repeat = this.loopGuard.repeat(call.tool, call.input, this.cfg.cwd);
    if (repeat) {
      if (repeat.action === 'cut') {
        return {
          tool: call.tool,
          ok: false,
          error: repeat.message,
          data: { skipped: 'loop', ...repeat.cut },
          loopCut: repeat.cut,
        };
      }
      // La primera repetición avisa al modelo; las siguientes son un fallo
      // explícito. En ambos casos se evita ejecutar y volver a pedir aprobación.
      return repeat.action === 'warn'
        ? { tool: call.tool, ok: true, data: { skipped: 'duplicate', message: repeat.message } }
        : { tool: call.tool, ok: false, error: repeat.message };
    }
    let approval: ToolCallResult['approval'];
    // Reglas del escritorio (F1-07): `deny` corta aquí y en el motor de tools;
    // `allow` evita el prompt y `ask` lo fuerza aunque la tool no sea peligrosa.
    const projectPermissions = getPermissions(this.cfg.cwd);
    const projectRule = decide(call.tool, call.input, projectPermissions.rules);
    // La política MCP es más específica (servidor + tool), pero nunca puede
    // rebajar un `deny` de la regla general: la denegación gana siempre.
    const mcpTarget = mcpToolTarget(call.tool, call.input);
    const mcpRule = mcpTarget
      ? decideMcpToolPolicyForTarget(mcpTarget, projectPermissions.mcpToolRules)
      : null;
    const rule = projectRule === 'deny' || mcpRule === 'deny'
      ? 'deny'
      : (mcpRule ?? projectRule);
    if (rule === 'deny') {
      if (mcpRule === 'deny' && mcpTarget) {
        return { tool: call.tool, ...mcpToolDenial(mcpTarget) };
      }
      return {
        tool: call.tool,
        ok: false,
        error: `Denegado por regla de permisos del proyecto: ${call.tool}`,
      };
    }
    // Allowlist y modo del subagente (F1-12): una tool fuera de política falla
    // cerrado antes de mostrar cualquier aprobación.
    const sessionErr = enforceTool(this.effectivePermissions(), call.tool, {
      readOnly: isReadOnlyCall(call.tool, call.input),
    });
    if (sessionErr) return { tool: call.tool, ok: false, error: sessionErr };
    const needsApproval = needsHumanApproval(
      rule,
      this.requiresApproval(call.tool, call.input),
      this.isAllowedForSession(call.tool, call.input)
    );
    if (needsApproval) {
      if (this.stopRequest) {
        return { tool: call.tool, ok: false, error: 'Aprobación denegada: cancelled' };
      }
      // Una aprobación que quedó pendiente al reiniciar el servidor se aplica
      // sólo a la llamada idéntica (tool + input) y una sola vez.
      const resumed = this.takeResumedApproval(call.tool, call.input);
      if (resumed) {
        approval = {
          id: resumed.id,
          decision: resumed.decision,
          ...(resumed.reason ? { reason: resumed.reason } : {}),
        };
        if (resumed.decision === 'deny') {
          return {
            tool: call.tool,
            ok: false,
            error: `Aprobación denegada: ${resumed.reason || 'sin motivo'}`,
            approval,
          };
        }
      } else {
        const outcome = await this.requestApproval(call.tool, call.input);
        approval = {
          id: outcome.id,
          decision: outcome.decision,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        };
        if (!outcome.approved) {
          return {
            tool: call.tool,
            ok: false,
            error: `Aprobación denegada: ${outcome.reason || 'sin motivo'}`,
            approval,
          };
        }
      }
    }

    try {
      // `task` y `spawn_agents` los lanza la app, no el modelo: el padre debe
      // ir inyectado y las claves de la sesión tienen que llegar al hijo. Sin
      // esto el subagente nacía sin proveedor y `spawn_agents` siempre fallaba
      // con «parentSessionId requerido».
      const toolInput: Record<string, unknown> = { ...call.input, root: this.cfg.cwd };
      if (this.cfg.confineWrites) toolInput.confineToRoot = true;
      if (call.tool === 'task' || call.tool === 'spawn_agents') {
        toolInput.parentSessionId = this.id;
        if (this.cfg.keys) toolInput.keys = this.cfg.keys;
      }
      const result = await executeAgentTool(
        call.tool,
        toolInput,
        {
          signal: this.abortCtrl.signal,
          sessionId: this.id,
          pluginTimeoutMs: this.pluginHookTimeoutMs,
        }
      );
      // Sólo un resultado bueno marca el input: una edición fallida se puede
      // reintentar con el mismo texto sin que eso sea un bucle.
      if (result.ok) this.loopGuard.succeeded(call.tool, call.input, this.cfg.cwd);
      return {
        tool: call.tool,
        ok: result.ok,
        data: result.data,
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
        ...(result.hint ? { hint: result.hint } : {}),
        ...(approval ? { approval } : {}),
      };
    } catch (error: any) {
      return {
        tool: call.tool,
        ok: false,
        error: String(error?.message || error),
        ...(approval ? { approval } : {}),
      };
    }
  }

  private async runParallel(calls: { tool: string; input: any }[]): Promise<ToolCallResult[]> {
    const results = await Promise.allSettled(calls.map((call) => this.runOne(call)));
    return calls.map((call, index) => {
      const result = results[index];
      if (result.status === 'fulfilled') return result.value;
      return { tool: call.tool, ok: false, error: String((result.reason as any)?.message || result.reason) };
    });
  }

  private async step() {
    if (!this.running) return;
    const recentSteps = this.steps.slice(-12).map((s) => ({
      id: s.id, type: s.type, toolId: s.toolId, title: s.title,
      content: (s.content || '').slice(0, 500), status: s.status, ts: s.ts,
    }));

    if (this.steps.length >= this.maxSteps) {
      // Un hijo con contrato de cierre no se rinde en «Límite»: gasta un turno
      // sin tools, igual que cuando se acaba el presupuesto de tools. Antes
      // `maxSteps` lo mataba con `done` sin `Finalizado` y el padre recibía un
      // hijo fallido aunque hubiera trabajo hecho (G1-T10-05, hijo A).
      if (this.cfg.closingContract) {
        try {
          await this.finalizeChild(recentSteps);
        } catch (e: any) {
          if (this.stopRequest) return;
          const msg = String(e?.message || e);
          this.addStep({ type: 'thought', title: 'Error', content: msg, status: 'failed' });
          this.fail(msg);
        }
        return;
      }
      this.markClose('cap');
      this.addStep({ type: 'thought', title: 'Límite', content: `maxSteps=${this.maxSteps} alcanzado.`, status: 'completed' });
      this.status = 'done';
      this.running = false;
      this.emit({ type: 'status', status: 'done' });
      return;
    }

    try {
      if (toolDialectForModel(this.cfg.model) !== 'json-text') {
        await this.stepNative(recentSteps);
      } else {
        await this.stepJson(recentSteps);
      }
    } catch (e: any) {
      if (this.stopRequest) return;
      this.addStep({ type: 'thought', title: 'Error', content: e?.message || String(e), status: 'failed' });
      this.fail(e?.message || 'Error en el paso');
      return;
    }

    if (this.running) {
      this.timer = setTimeout(() => this.step(), 150);
    }
  }

  /**
   * Último turno del hijo cuando ya no tiene presupuesto para tools o pasos.
   *
   * No se sintetiza una respuesta: se pide al modelo un turno SIN tools para
   * que emita el cierre obligatorio. Cubre los dos presupuestos que cerraban
   * en `done` sin `Finalizado` (y que `executeTask` convertía en «sin respuesta
   * final»): el de tools (G1-T10-01) y el de `maxSteps`, que cortaba en `Límite`
   * antes de pedir el cierre (G1-T10-05, hijo A). Los hijos con dialecto
   * json-text también cierran: `callLlmJson` acepta el mismo `finalTurn`.
   */
  private async finalizeChild(recentSteps: any[]) {
    let answer = await this.closingTurn(recentSteps);
    if (!answer) {
      // Un cierre vacío no es presupuesto agotado: el turno volvió sin texto (y
      // los `tool_calls` llegan con `content` vacío). Se pide una vez más, con el
      // recordatorio explícito, antes de dar al hijo por fallido (T10, 2026-12-03).
      this.addStep({
        type: 'thought',
        title: 'Cierre vacío',
        content: 'El turno de cierre volvió sin texto. Se repite una vez con el contrato.',
        status: 'failed',
      });
      this.turns.push({
        role: 'user',
        text: 'El turno de cierre llegó vacío. Responde ahora SOLO el cierre obligatorio: una línea «Archivos:» y una línea «Denegado:», sin llamar herramientas.',
        ts: Date.now(),
      });
      if (this.turns.length > 10) this.turns = this.turns.slice(-10);
      answer = await this.closingTurn(recentSteps);
    }
    if (!answer) {
      this.fail('El turno de cierre del subagente llegó vacío: el proveedor no devolvió texto ni cierre.');
      return;
    }
    this.answer = answer;
    this.turns.push({ role: 'assistant', text: answer, ts: Date.now() });
    if (this.turns.length > 10) this.turns = this.turns.slice(-10);
    this.markClose('budget');
    this.addStep({ type: 'thought', title: 'Finalizado', content: answer, status: 'completed' });
    this.emit({ type: 'finish', answer });
    this.status = 'done';
    this.running = false;
    this.emit({ type: 'status', status: 'done' });
  }

  /**
   * Un turno de cierre: sin tools, sólo el texto del contrato.
   *
   * Separado para que `finalizeChild` pueda repetirlo una vez cuando el
   * proveedor devuelve el turno vacío. Cada intento es una llamada completa
   * (con sus hooks) y no consume `maxSteps`: el hijo ya no tiene tools.
   */
  private async closingTurn(recentSteps: any[]): Promise<string> {
    if (toolDialectForModel(this.cfg.model) === 'json-text') {
      const final = await this.runModelCall(() => callLlmJson(this.cfg, {
        goal: this.cfg.goal, cwd: this.cfg.cwd, plan: this.plan, recentSteps,
        toolSchema: this.toolSchema(),
        visibleTools: this.visibleToolIds(), agentsMd: this.agentsMd,
        history: this.turns.map((turn) => ({ role: turn.role, content: turn.text })),
      }, this.abortCtrl.signal, { finalTurn: true }));
      this.noteAnsweredBy(final.answeredBy);
      return String(final.answer ?? final.thought ?? '').trim();
    }
    const final = await this.runModelCall(() => callLlmNative(this.cfg, {
      goal: this.cfg.goal, cwd: this.cfg.cwd, plan: this.plan, recentSteps,
      toolSchema: this.toolSchema(),
      visibleTools: this.visibleToolIds(), agentsMd: this.agentsMd, turns: this.turns,
    }, this.abortCtrl.signal, { finalTurn: true }));
    this.noteAnsweredBy(final.answeredBy);
    return String(final.thought || '').trim();
  }

  private async stepNative(recentSteps: any[]) {
    const budget = this.toolBudget();
    // El presupuesto se comprueba antes de pedir otro turno con tools: si el
    // hijo ya no puede ejecutar ninguna, se gasta directamente su turno de
    // cierre sin tools. Antes se hacía una llamada con tools que se descartaba.
    if (this.cfg.closingContract && budget <= 0) {
      await this.finalizeChild(recentSteps);
      return;
    }

    let native;
    try {
      native = await this.runModelCall(() => callLlmNative(this.cfg, {
        goal: this.cfg.goal, cwd: this.cfg.cwd, plan: this.plan, recentSteps,
        toolSchema: this.toolSchema(),
        visibleTools: this.visibleToolIds(), agentsMd: this.agentsMd, turns: this.turns,
      }, this.abortCtrl.signal));
      this.noteAnsweredBy(native.answeredBy);
    } catch (e: any) {
      // Abortado: reintentar en modo JSON volvería a pedirle al proveedor justo
      // lo que el usuario acaba de cancelar.
      if (this.stopRequest) return;
      const msg = String(e?.message || e);
      // Truncado por presupuesto: reintentar en JSON volvería a cortarse y
      // taparía la causa. Se cierra con el motivo en vez de fingir un cierre.
      if (/truncada por max_tokens/.test(msg)) {
        this.addStep({ type: 'thought', title: 'Respuesta truncada', content: msg, status: 'failed' });
        this.fail(msg);
        return;
      }
      this.addStep({ type: 'thought', title: 'Tool-use falló', content: `${msg}. Reintentando en modo JSON.`, status: 'failed' });
      return this.stepJson(recentSteps);
    }

    if (native.thought) {
      this.addStep({ type: 'thought', title: 'Razonamiento', content: native.thought.slice(0, 2000), status: 'completed' });
      this.emit({ type: 'thought', title: 'Razonamiento', content: native.thought.slice(0, 2000) });
    }

    // `update_plan` es una pseudo-tool: mueve el plan visible y no se ejecuta.
    // Se descartaba en el filtro, así que un turno que sólo planificaba se daba
    // por respuesta final («Objetivo completado.») sin tocar el workspace.
    const calls = native.calls || [];
    const planCalls = calls.filter((c) => c.name === PLAN_TOOL);
    if (planCalls.length > 0) {
      const next = planCalls.reduce(
        (acc, c) => normalizePlan((c.args as any)?.items, acc),
        this.plan
      );
      this.plan = next;
      this.emit({ type: 'plan', plan: next });
    }

    // El proveedor devuelve los nombres con guion bajo (`fs_write`), pero aquí
    // los tools son ids con punto (`fs.write`). Sin esta traducción el filtro
    // descartaba TODAS las llamadas: la sesión las veía como «sin salida» y
    // cerraba con «Objetivo completado» sin ejecutar ni una tool.
    const mapped = calls
      .filter((c) => c.name !== PLAN_TOOL)
      .map((c) => {
        const call = mapFunctionCall(c.name, c.args);
        return call ? { name: call.tool, args: call.input } : null;
      })
      .filter((c): c is { name: string; args: any } => c !== null)
      .filter((c) => ALLOWED_TOOLS.includes(c.name))
      .slice(0, 5);

    if (mapped.length === 0) {
      // Un turno vacío del proveedor (sin pensamiento, sin llamadas, sin plan)
      // no es un cierre. En el subagente caía en la respuesta de relleno y el
      // padre contaba al hijo como terminado bien (G1-D5-07).
      if (this.cfg.closingContract && planCalls.length === 0 && !String(native.thought ?? '').trim()) {
        if (this.emptyTurnRetries < 2) {
          this.emptyTurnRetries += 1;
          this.addStep({
            type: 'thought',
            title: 'Turno vacío',
            content: this.emptyTurnRetries === 1
              ? 'El proveedor devolvió el turno sin pensamiento ni llamadas. Reintentando una vez.'
              : 'El proveedor volvió a devolver el turno vacío. Segundo reintento, con aviso explícito.',
            status: 'failed',
          });
          // El segundo intento no repite la misma petición: el aviso le dice al
          // modelo qué hacer si ya terminó, en vez de esperar otra salida vacía.
          this.turns.push({
            role: 'user',
            text: 'El turno anterior llegó vacío. Continúa el objetivo; si ya terminaste, emite el cierre obligatorio con «Archivos:» y «Denegado:».',
            ts: Date.now(),
          });
          if (this.turns.length > 10) this.turns = this.turns.slice(-10);
          // Salir sin cerrar: el bucle pide otro turno.
          return;
        }
        const motivo = 'El proveedor devolvió turnos vacíos: el subagente no produjo respuesta ni llamadas.';
        this.addStep({ type: 'thought', title: 'Finalizado sin respuesta', content: motivo, status: 'failed' });
        // Termina como error, no como `done`: `executeTask` resuelve ok:false y
        // la fila del hijo queda fallida en vez de inventarse una respuesta.
        this.fail(motivo);
        return;
      }

      // Un turno que sólo actualizó el plan no es la respuesta final.
      if (planCalls.length > 0) {
        this.turns.push({ role: 'assistant', text: native.thought || '(plan actualizado)', ts: Date.now() });
        if (this.turns.length > 10) this.turns = this.turns.slice(-10);
        return;
      }
      this.turns.push({ role: 'assistant', text: native.thought || '(sin salida)', ts: Date.now() });
      if (this.turns.length > 10) this.turns = this.turns.slice(-10);
      // El razonamiento de un turno sin llamadas no es el cierre del hijo: el
      // contrato pide «Archivos:/Denegado:» y ese fragmento llegaba al padre
      // como respuesta final. El hijo gasta su turno de cierre, igual que en
      // el dialecto JSON.
      if (this.cfg.closingContract) {
        await this.finalizeChild(recentSteps);
        return;
      }
      // Sin verificación posterior a la última edición no hay respuesta final.
      if (this.blockClosingForVerification()) return;
      const finalAnswer = native.thought || 'Objetivo completado.';
      this.markClose('model');
      this.answer = finalAnswer;
      this.addStep({ type: 'thought', title: 'Finalizado', content: finalAnswer, status: 'completed' });
      this.emit({ type: 'finish', answer: finalAnswer });
      this.status = 'done';
      this.running = false;
      this.emit({ type: 'status', status: 'done' });
      return;
    }

    if (budget <= 0) {
      this.markClose('budget');
      this.turns.push({ role: 'assistant', text: native.thought || '(sin salida)', ts: Date.now() });
      this.status = 'done';
      this.running = false;
      this.emit({ type: 'status', status: 'done' });
      return;
    }
    const executable = mapped.slice(0, budget);

    this.turns.push({ role: 'assistant', text: `${native.thought || ''}\nCalls: ${executable.map((m) => m.name).join(', ')}`.slice(0, 2000), ts: Date.now() });
    if (this.turns.length > 10) this.turns = this.turns.slice(-10);

    for (const call of executable) {
      this.emit({ type: 'tool_call', toolId: call.name, input: call.args });
    }
    const results = await this.runParallel(executable.map((m) => ({ tool: m.name, input: m.args })));
    // Cancelado mientras corrían las tools: no se anotan resultados ni se sigue.
    if (this.stopRequest) return;
    this.turns.push({ role: 'tool', text: `Resultados:\n${JSON.stringify(results).slice(0, 3000)}`, ts: Date.now() });
    if (this.turns.length > 10) this.turns = this.turns.slice(-10);

    for (const r of results) {
      const entrada = executable.find((e) => e.name === r.tool)?.args as any;
      // Gate de verificación: una edición invalida la evidencia anterior y una
      // ejecución posterior la renueva. El número de paso es el del momento,
      // igual que en el bucle del CLI.
      if (r.ok && (r.tool === 'fs.edit' || r.tool === 'fs.write')) {
        this.verifyGate.noteEdit(entrada?.path, this.steps.length);
      }
      if (r.tool === 'shell.run' && typeof entrada?.command === 'string') {
        this.verifyGate.noteRun(entrada.command, r, this.steps.length);
      }
      this.addStep({
        type: 'tool_result', toolId: r.tool, title: r.tool,
        content: r.ok ? JSON.stringify(r.data ?? {}).slice(0, 2000) : (r.error || 'error'),
        input: executable.find((e) => e.name === r.tool)?.args, output: r.data, status: r.ok ? 'completed' : 'failed',
        ...(r.approval ? { approval: r.approval } : {}),
      });
      this.emit({
        type: 'tool_result',
        toolId: r.tool,
        ok: r.ok,
        data: r.data,
        error: r.error,
        input: executable.find((e) => e.name === r.tool)?.args,
      });
    }
    const fails = results.filter((r) => !r.ok);
    if (fails.length > 0) {
      this.addStep({ type: 'thought', title: 'Tools con fallo', content: fails.map((f) => `${f.tool}: ${f.error}`).join('\n').slice(0, 1000), status: 'completed' });
    }
    if (await this.failOnLoopCut(results, recentSteps)) return;

    // El modelo puede re-lanzar `spawn_agents` cuando falla algún hijo: en
    // G1-D5-08 fallaron todos y en G1-D5-10 falló uno solo; en los dos casos
    // repitió la tanda sin cerrar. A la segunda tanda seguida con algún hijo
    // fallido se cierra informando, en vez de repetir.
    const spawnRuns = results.filter((r) => r.tool === 'spawn_agents');
    if (spawnRuns.length > 0) {
      const hijos = spawnChildrenFromResults(spawnRuns);
      this.spawnFailureStreak = spawnBatchHadFailure(hijos) ? this.spawnFailureStreak + 1 : 0;
      if (this.spawnFailureStreak >= 2) {
        // Texto compartido con el CLI: ver `spawnFailureClosingMessage`.
        const finalAnswer = spawnFailureClosingMessage(hijos);
        this.answer = finalAnswer;
        this.turns.push({ role: 'assistant', text: finalAnswer, ts: Date.now() });
        if (this.turns.length > 10) this.turns = this.turns.slice(-10);
        this.addStep({ type: 'thought', title: 'Finalizado', content: finalAnswer, status: 'completed' });
        this.emit({ type: 'finish', answer: finalAnswer });
        this.markClose('cap');
        this.status = 'done';
        this.running = false;
        this.emit({ type: 'status', status: 'done' });
      }
    }
  }

  private async stepJson(recentSteps: any[]) {
    const llmRes = await this.runModelCall(() => callLlmJson(this.cfg, {
      goal: this.cfg.goal, cwd: this.cfg.cwd, plan: this.plan, recentSteps,
      toolSchema: this.toolSchema(),
      visibleTools: this.visibleToolIds(), agentsMd: this.agentsMd,
      // Los resultados de tools viven en `turns`; el resumen de `recentSteps`
      // no lleva su contenido y el modelo acababa releyendo los archivos.
      history: this.turns.map((turn) => ({ role: turn.role, content: turn.text })),
    }, this.abortCtrl.signal));
    this.noteAnsweredBy(llmRes.answeredBy);

    if (llmRes.plan && llmRes.plan.length > 0) {
      const p = normalizePlan(llmRes.plan, this.plan);
      this.plan = p;
      this.emit({ type: 'plan', plan: p });
    }
    if (llmRes.thought) {
      this.addStep({ type: 'thought', title: 'Razonamiento', content: llmRes.thought, status: 'completed' });
      this.emit({ type: 'thought', title: 'Razonamiento', content: llmRes.thought });
      this.turns.push({ role: 'assistant', text: llmRes.thought, ts: Date.now() });
    }
    if (llmRes.finish) {
      if (llmRes.answer) {
        // Mismo gate que en el camino nativo: el cierre del JSON tampoco pasa
        // sin una verificación posterior a la última edición de código.
        if (this.blockClosingForVerification()) return;
        this.markClose('model');
        this.answer = llmRes.answer;
        this.addStep({ type: 'thought', title: 'Finalizado', content: llmRes.answer, status: 'completed' });
        this.emit({ type: 'finish', answer: llmRes.answer });
        this.turns.push({ role: 'assistant', text: llmRes.answer, ts: Date.now() });
        this.status = 'done';
        this.running = false;
        this.emit({ type: 'status', status: 'done' });
        return;
      }
      // Un `finish` sin texto no es una respuesta final. En el camino del hijo
      // cerraba en `done` sin `Finalizado` y `executeTask` lo devolvía al padre
      // como «El subagente terminó sin respuesta final» (G1-D5-09, hijo A): el
      // contrato de cierre se cumple pidiendo el turno obligatorio, no
      // inventando ni descartando la respuesta.
      if (this.cfg.closingContract) {
        await this.finalizeChild(recentSteps);
        return;
      }
      this.markClose('error');
      this.status = 'done';
      this.running = false;
      this.emit({ type: 'status', status: 'done' });
      return;
    }

    const calls = (llmRes.toolCalls || []).filter((tc) => ALLOWED_TOOLS.includes(tc.tool)).slice(0, 5);
    const budget = this.toolBudget();
    if (budget <= 0) {
      // El hijo cierra igual que en la vía nativa: un `done` sin `Finalizado`
      // llega al padre como hijo fallido aunque haya trabajo hecho.
      if (this.cfg.closingContract) {
        await this.finalizeChild(recentSteps);
        return;
      }
      this.markClose('budget');
      this.status = 'done';
      this.running = false;
      this.emit({ type: 'status', status: 'done' });
      return;
    }
    const executable = calls.slice(0, budget);

    if (executable.length > 0) {
      for (const call of executable) {
        this.emit({ type: 'tool_call', toolId: call.tool, input: call.input });
      }
      const results = await this.runParallel(executable.map((tc) => ({ tool: tc.tool, input: tc.input })));
      if (this.stopRequest) return;
      this.turns.push({ role: 'tool', text: `Resultados:\n${JSON.stringify(results).slice(0, 3000)}`, ts: Date.now() });
      if (this.turns.length > 10) this.turns = this.turns.slice(-10);
      for (const r of results) {
        const entrada = executable.find((e) => e.tool === r.tool)?.input as any;
        // El gate también mira el camino JSON: editar y cerrar sin verificar no
        // depende del dialecto del modelo.
        if (r.ok && (r.tool === 'fs.edit' || r.tool === 'fs.write')) {
          this.verifyGate.noteEdit(entrada?.path, this.steps.length);
        }
        if (r.tool === 'shell.run' && typeof entrada?.command === 'string') {
          this.verifyGate.noteRun(entrada.command, r, this.steps.length);
        }
        this.addStep({
          type: 'tool_result', toolId: r.tool, title: r.tool,
          content: r.ok ? JSON.stringify(r.data ?? {}).slice(0, 2000) : (r.error || 'error'),
          input: executable.find((e) => e.tool === r.tool)?.input, output: r.data, status: r.ok ? 'completed' : 'failed',
          ...(r.approval ? { approval: r.approval } : {}),
        });
        this.emit({
          type: 'tool_result',
          toolId: r.tool,
          ok: r.ok,
          data: r.data,
          error: r.error,
          input: executable.find((e) => e.tool === r.tool)?.input,
        });
      }
      const fails = results.filter((r) => !r.ok);
      if (fails.length > 0) {
        this.addStep({ type: 'thought', title: 'Tools con fallo', content: fails.map((f) => `${f.tool} error: ${f.error}`).join('\n').slice(0, 1000), status: 'completed' });
      }
      if (await this.failOnLoopCut(results, recentSteps)) return;
    } else {
      // Sin toolCalls y sin finish el modelo no cerró: el hijo gasta su turno
      // de cierre en vez de terminar en `done` sin respuesta que entregar.
      if (this.cfg.closingContract) {
        await this.finalizeChild(recentSteps);
        return;
      }
      this.addStep({ type: 'thought', title: 'Sin acción', content: 'LLM no propuso toolCalls ni finish. Forzando detención segura.', status: 'completed' });
      this.status = 'done';
      this.running = false;
      this.emit({ type: 'status', status: 'done' });
    }
  }
}

// ── Gestor de sesiones ──

const sessions = new Map<string, AgentSession>();

/** Tope del registro en memoria: una sesión padre por tarea se acumularía. */
const MAX_SESSIONS = 100;

function evictOldest(keepId?: string): void {
  if (sessions.size <= MAX_SESSIONS) return;
  const oldest = sessions.keys().next().value;
  if (oldest && oldest !== keepId) {
    const session = sessions.get(oldest);
    session?.denyAllPending('cancelled');
    session?.getEventBuffer().markGone('deleted');
    sessions.delete(oldest);
  }
}

export function createSession(cfg: SessionConfig): AgentSession {
  const s = new AgentSession(cfg);
  sessions.set(s.id, s);
  evictOldest(s.id);
  if (cfg.persist) {
    // Sin esto una sesión ejecutable no existiría en disco hasta su primer
    // cambio: un `GET` justo después de crearla daría 404 tras un reinicio.
    try { createSessionStore().save(s.toState()); } catch { /* disco no disponible */ }
  }
  return s;
}

/**
 * Bifurca una sesión existente en una sesión nueva.
 *
 * La copia conserva historial, pasos y plan —para que el nuevo hilo tenga
 * contexto— pero nace `idle`, sin respuesta ni error y con id propio. La sesión
 * origen no se toca: bifurcar es una lectura, no una mutación. Las claves viven
 * sólo en memoria y se heredan, igual que la configuración de ejecución.
 */
export function forkSession(sourceId: string): AgentSession | undefined {
  const source = getOrLoadSession(sourceId);
  if (!source) return undefined;
  const sourceCfg = source.getConfig();
  // JSON es suficiente: el estado v2 sólo tiene datos planos.
  const state = JSON.parse(JSON.stringify(source.toState())) as SessionStateV2;
  const now = Date.now();
  state.id = uid('sess');
  state.status = 'idle';
  state.pendingApproval = null;
  state.createdAt = now;
  state.updatedAt = now;
  delete state.answer;
  delete state.error;

  const session = new AgentSession(
    {
      goal: state.goal,
      cwd: state.cwd,
      model: state.model || sourceCfg.model,
      mode: state.mode,
      keys: sourceCfg.keys,
      maxSteps: sourceCfg.maxSteps,
      allowedTools: sourceCfg.allowedTools,
      approvalTimeoutMs: sourceCfg.approvalTimeoutMs,
      persist: true,
    },
    state
  );
  sessions.set(session.id, session);
  evictOldest(session.id);
  try { createSessionStore().save(session.toState()); } catch { /* disco no disponible */ }
  return session;
}

export function getSession(id: string): AgentSession | undefined {
  return sessions.get(id);
}

/**
 * Sesión en memoria o, si no está, cargada de disco.
 *
 * Carga lazy por id: no arranca nada solo. El estado persistido se reconstruye
 * en una `AgentSession` normal, así que `message`, `cancel` y `GET` funcionan
 * igual tras reiniciar el servidor.
 */
export function getOrLoadSession(id: string): AgentSession | undefined {
  const inMemory = sessions.get(id);
  if (inMemory) return inMemory;
  if (!isValidSessionId(id)) return undefined;
  let state: SessionStateV2 | null = null;
  try { state = createSessionStore().load(id); } catch { state = null; }
  if (!state) return undefined;
  const session = new AgentSession(
    {
      goal: state.goal,
      cwd: state.cwd,
      model: state.model || undefined,
      mode: state.mode,
      persist: true,
      maxSteps: 20,
    },
    state
  );
  sessions.set(session.id, session);
  evictOldest(session.id);
  return session;
}

export function listSessions(): Array<{ id: string; goal: string; model: string; status: SessionStatus; steps: number; createdAt: number }> {
  return Array.from(sessions.values()).map((s) => ({
    id: s.id, goal: s.getGoal(), model: s.getModel(), status: s.getStatus(), steps: s.getSteps().length, createdAt: s.createdAt,
  }));
}

/**
 * Sesión más reciente, tenga o no registro en memoria.
 *
 * El registro en memoria sólo guarda lo que creó este proceso: tras reiniciar
 * el servidor está vacío aunque el store persistido tenga sesiones, y elegir
 * «la más reciente» mirando sólo la memoria respondía 409 con sesiones en
 * disco. Se miran los dos y gana la de `updatedAt` más nuevo.
 */
export function latestSessionId(): string | undefined {
  const candidates: Array<{ id: string; at: number }> = [];
  try {
    for (const state of createSessionStore().list()) {
      candidates.push({ id: state.id, at: Number(state.updatedAt) || 0 });
    }
  } catch {
    /* disco no disponible: queda lo que haya en memoria */
  }
  for (const s of sessions.values()) {
    let at = s.createdAt;
    try { at = Number(s.toState().updatedAt) || s.createdAt; } catch { /* estado ilegible */ }
    candidates.push({ id: s.id, at });
  }
  candidates.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  return candidates[0]?.id;
}

export function stopSession(id: string): boolean {
  const s = getOrLoadSession(id);
  if (!s) return false;
  s.stop();
  return true;
}

/** Ejecuta un subagente (task tool) y devuelve su respuesta final. */
export async function executeTask(
  parentSessionId: string,
  input: TaskToolInput,
  parentKeys?: AgentKeys,
  parentCwd?: string
): Promise<{ ok: boolean; answer?: string; error?: string; status?: number; worktreeCleanup?: WorktreeCleanupResult }> {
  const parent = getSession(parentSessionId);
  if (!parent) return { ok: false, error: `Sesión padre no encontrada: ${parentSessionId}` };

  const model = input.model || parent.getModel();
  const projectPath = parent.getConfig().cwd;
  let cwd = parentCwd || projectPath;

  // La plantilla, la allowlist y el modo se validan contra el registro antes de
  // crear nada: una tool desconocida o fuera del modo no se ignora en silencio.
  const resolved = resolveSubagentPolicy({
    template: input.template,
    allowedTools: input.allowedTools,
    mode: input.mode,
    maxSteps: input.maxSteps,
  });
  if (!resolved.ok) return { ok: false, error: resolved.error, status: 400 };
  const { allowedTools, mode, maxSteps } = resolved.policy;
  const timeoutMs = resolveSubagentTimeout(input.timeoutMs ?? parent.getConfig().subagentTimeoutMs);

  // `worktree` aísla al hijo en una copia git: escribe en su rama y el árbol
  // principal no se toca. Se limpia al terminar salvo `keepWorktree`, también
  // cuando la sesión falla o se cancela.
  let worktree: WorktreeResult | undefined;
  if (input.worktree) {
    try {
      worktree = createWorktree(uid('sub'), projectPath);
      cwd = worktree.worktreePath;
    } catch (error: any) {
      return {
        ok: false,
        error: `No se pudo crear el worktree: ${String(error?.message || error)}`,
        status: 500,
      };
    }
  }

  let session: ReturnType<typeof createSession>;
  try {
    session = createSession({
      goal: input.goal,
      cwd,
      model,
      keys: parentKeys,
      maxSteps,
      instructions: input.instructions,
      closingContract: SUBAGENT_CLOSING_CONTRACT,
      // El worktree sólo aísla de verdad si las tools no pueden apuntar fuera
      // de él con una ruta absoluta (`G1-T10-09`, fuga de hijo-b.txt).
      confineWrites: !!worktree,
    });
  } catch (error: any) {
    if (worktree && !input.keepWorktree) {
      const cleanup = removeWorktreeSafe(worktree.worktreePath, projectPath, true, worktree.branch);
      if (!cleanup.ok) console.warn(`[subagente] worktree sin limpiar: ${cleanup.error}`);
      else if (cleanup.recovered) console.warn(`[subagente] worktree limpiado con poda tras un fallo: ${worktree.worktreePath}`);
    }
    return {
      ok: false,
      error: `No se pudo crear la sesión del subagente: ${String(error?.message || error)}`,
      status: 500,
    };
  }

  session.setMode(mode);
  if (allowedTools !== null) session.setAllowedTools(allowedTools);

  const resultPromise = new Promise<{ ok: boolean; answer?: string; error?: string; cancelled?: boolean }>((resolve) => {
    // El timeout se cancela al resolver: si quedaba armado, el temporizador de
    // 120 s mantenía vivo el proceso del servidor (y cualquier runner de tests)
    // aunque el subagente hubiera terminado en milisegundos.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = (r: { ok: boolean; answer?: string; error?: string; cancelled?: boolean }) => {
      if (timer) { clearTimeout(timer); timer = null; }
      resolve(r);
    };
    const cleanup = session.addListener((evt) => {
      if (evt.type === 'finish') {
        cleanup();
        done({ ok: true, answer: evt.answer });
      } else if (evt.type === 'error') {
        cleanup();
        done({ ok: false, error: evt.error });
      } else if (evt.type === 'status' && evt.status === 'stopped') {
        // Cancelado (o cortado por el timeout de abajo). Sin esta rama la
        // promesa no se resolvía hasta el límite de 120 s: el hijo ya no
        // trabajaba, pero el `spawn_agents` seguía esperando y la UI también.
        cleanup();
        const porTimeout = session.getStopReason() === 'timeout';
        done({
          ok: false,
          cancelled: !porTimeout,
          error: porTimeout ? `Subagente excedió tiempo límite (${Math.round(timeoutMs / 1000)} s)` : 'Cancelado',
        });
      } else if (evt.type === 'status' && evt.status === 'done') {
        // `done` sin `finish` no es una respuesta: llega al agotar `maxSteps` o el
        // presupuesto de tools. Antes se inventaba un texto («Subagente
        // completado sin respuesta explícita») y el padre lo contaba como hijo
        // terminado bien; ahora queda incompleto con su motivo.
        const last = session.getSteps().find((s) => s.type === 'thought' && s.title === 'Finalizado');
        const respuesta = String(last?.content ?? '').trim();
        cleanup();
        done(respuesta
          ? { ok: true, answer: respuesta }
          : { ok: false, error: 'El subagente terminó sin respuesta final' });
      }
    });
    // Timeout de seguridad
    timer = setTimeout(() => {
      cleanup();
      session.stop('timeout');
      done({ ok: false, error: `Subagente excedió tiempo límite (${Math.round(timeoutMs / 1000)} s)` });
    }, timeoutMs);
  });

  // La UI consulta esto mientras corre (y después, para ver cómo acabó): el
  // registro de sesiones borra al hijo al terminar, así que sin esta anotación
  // el panel vería la lista vacía justo cuando llega el resultado.
  startSubAgent({ id: session.id, parentSessionId, goal: input.goal, model });

  void session.start();
  let result!: { ok: boolean; answer?: string; error?: string; cancelled?: boolean };
  let worktreeCleanup: WorktreeCleanupResult | undefined;
  try {
    result = await resultPromise;
  } finally {
    // El hijo es efímero: si se quedara en el registro, cada subagente dejaría
    // una sesión que nadie consulta y, al pasar de MAX_SESSIONS, el desalojo
    // podría tirar a la padre y dejar sin padre a los siguientes spawn_agents.
    removeSession(session.id);
    if (worktree && !input.keepWorktree) {
      // Se verifica el registro (remove + prune), no sólo el comando: un
      // worktree huérfano no debe tapar el resultado, pero tampoco quedar sin
      // explicación. El fallo viaja en el resultado del hijo y en el log.
      worktreeCleanup = removeWorktreeSafe(worktree.worktreePath, projectPath, true, worktree.branch);
      if (!worktreeCleanup.ok) {
        console.warn(`[subagente ${session.id}] worktree sin limpiar: ${worktreeCleanup.error}`);
      } else if (worktreeCleanup.recovered) {
        // El registro se podó tras un fallo del primer `remove`: quedó limpio,
        // pero sin este aviso la recuperación no dejaba rastro. El motivo se
        // conserva en `cause` aunque ya esté resuelto.
        const cause = worktreeCleanup.cause ? ` · ${worktreeCleanup.cause}` : '';
        console.warn(`[subagente ${session.id}] worktree limpiado con poda tras un fallo${cause}: ${worktree.worktreePath}`);
      }
    }
  }
  finishSubAgent(session.id, {
    ok: result.ok,
    answer: result.answer,
    error: result.error,
    steps: session.getSteps().length,
    cancelled: result.cancelled,
    // La sesión hija se borra justo después: si no se resume aquí, la
    // evidencia de qué tools llamó (y cuál le denegaron) se pierde y
    // `/subagents` no puede responder a la medición de T10.
    calls: summarizeCalls(session.getSteps()),
    // Los títulos separan un cierre que decidió no llamar tools de un turno
    // vacío del proveedor: con sólo `calls:[]` los dos se veían iguales.
    stepTitles: summarizeStepTitles(session.getSteps()),
    worktreeCleanup,
  });
  return { ...result, worktreeCleanup };
}

export function removeSession(id: string): void {
  // Cierra el SSE antes de sacar la sesión del registro: el cliente recibe
  // `gone` y no se queda esperando eventos que ya no van a llegar.
  const session = sessions.get(id);
  session?.denyAllPending('cancelled');
  session?.getEventBuffer().markGone('deleted');
  sessions.delete(id);
  // El borrado es también durable: si no, un `GET` posterior recargaría la
  // sesión desde disco y parecería que el DELETE no hizo nada.
  if (isValidSessionId(id)) {
    try { createSessionStore().remove(id); } catch { /* sin archivo */ }
  }
}


