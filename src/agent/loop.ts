import { uid } from './id';
import type { SessionCloseReason } from './sessionTypes';
import { RunPluginLifecycle, type PluginCloseOutcome, type PluginLifecycleContext } from './pluginLifecycle';
import type { AgentOrchestrator } from './orchestrator';
import type { AgentTask } from './types';
import { callAgentLLM, callAgentLLMTools } from './llm';
import { mapFunctionCall } from './fnTools';
import { PLAN_TOOL, normalizePlan } from './plan';
import { refusalForClosing, VerifyGate } from './verifyGate';
import { refusalForWork, WorkGate } from './workGate';
import { modelSupportsTools, getContextWindow } from './providers';
import * as serverPersistence from './persistence';
import { TOOL_REGISTRY } from './registry';
import { loadMCPServers, mcpListTools, listRegistryServers, listRegistryServerTools } from './mcp';
import { RESULT_TURN_CHARS, TURN_CHARS, TURNS_BUDGET_CHARS, clipMiddle, compactTurns, serializeResults, createReadIndex, recordRead, ReadIndex } from './contextBudget';
import { inputPath, resolveToolPath } from './identicalCalls';

/**
 * Tools que este bucle acepta ejecutar.
 *
 * Sale del registro y no de una lista escrita a mano: antes era una copia
 * paralela y se quedó sin `shell.job`, `browser`, `preview`, las `git.*`
 * avanzadas y las `code.*` — el modelo las veía en el esquema y el bucle las
 * descartaba como «no permitidas», sin ningún error que lo explicara. Una sola
 * fuente de verdad hace imposible esa deriva.
 */
const ALLOWED_TOOLS = Object.keys(TOOL_REGISTRY);

/**
 * Huella estable de una toolCall: misma tool y mismos argumentos (el orden de
 * las claves no cuenta).
 */
export function callSignature(tool: string, input: unknown, root?: string): string {
  // La misma ruta en forma relativa y absoluta es una sola llamada: sin esto
  // el modelo "descubre" dos veces el mismo archivo y gasta pasos (T2).
  const normalized =
    tool.startsWith('fs.') && input && typeof input === 'object' &&
    typeof (input as any).path === 'string'
      ? { ...(input as any), path: resolveToolPath((input as any).path, root) }
      : input;
  const stable = (value: any): any => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') {
      const sorted: Record<string, any> = {};
      for (const key of Object.keys(value).sort()) sorted[key] = stable(value[key]);
      return sorted;
    }
    return value;
  };
  return `${tool} ${JSON.stringify(stable(normalized ?? {}))}`;
}

/**
 * Pasos de aviso de repetición: llevan el mensaje al modelo y a la UI, pero no
 * consumen `maxSteps`. Contarlos era gastar el presupuesto que la propia guardia
 * intenta ahorrar (T2, 2026-11-30: 4 de 32 pasos eran avisos).
 */
const REPEAT_NOTICE_TITLES = new Set(['Llamada repetida', 'Lectura repetida']);

/**
 * Veces que se tolera repetir una llamada idéntica. A la tercera el bucle deja
 * de ejecutarla: en `pipeline-agujereado` el modelo releyó el mismo fichero
 * siete veces sin editar nunca, y cada relectura gastaba un paso más.
 */
export const BLOCK_AFTER_REPEATS = 3;

/**
 * Detector de llamadas repetidas.
 *
 * Un modelo que no encuentra lo que busca tiende a releer exactamente lo mismo
 * una y otra vez: gasta pasos y no avanza. El bucle se lo dice en vez de dejarlo
 * girar —y, a partir de la tercera, tampoco la ejecuta—. Una escritura limpia la
 * cuenta: después de editar, volver a leer el mismo sitio es legítimo.
 * También recuerda qué archivos escribió la sesión: releer uno de ellos no
 * comprueba nada, porque el resultado de la edición ya confirmó lo aplicado, y
 * el aviso manda a la verificación que sí importa.
 */

export class RepeatGuard {
  private counts = new Map<string, number>();
  /** Rutas que esta sesión escribió con `fs.write`/`fs.edit` (resueltas). */
  private written = new Set<string>();

  /**
   * `true` cuando esta llamada idéntica ya se ejecutó `BLOCK_AFTER_REPEATS`
   * veces: el resultado ya está en contexto y repetirla no aporta nada.
   * Se consulta después de `track`, que es quien cuenta.
   */
  exhausted(call: { tool: string; input: unknown }, root?: string): boolean {
    return (
      (this.counts.get(callSignature(call.tool, call.input, root)) ?? 0) >= BLOCK_AFTER_REPEATS
    );
  }

  /** Cuenta las llamadas y devuelve las que repiten una firma ya vista. */
  track(
    calls: Array<{ tool: string; input: unknown }>,
    root?: string
  ): Array<{ tool: string; times: number }> {
    const repeated: Array<{ tool: string; times: number }> = [];
    for (const call of calls) {
      const key = callSignature(call.tool, call.input, root);
      const times = (this.counts.get(key) ?? 0) + 1;
      this.counts.set(key, times);
      if (times > 1) repeated.push({ tool: call.tool, times });
    }
    if (calls.some((call) => call.tool === 'fs.write' || call.tool === 'fs.edit')) this.reset();
    return repeated;
  }

  /**
   * La tool terminó bien: si escribió un archivo, queda recordado para que una
   * relectura suya no se confunda con una lectura nueva.
   */
  noteWrite(tool: string, input: unknown, root?: string): void {
    if (tool !== 'fs.write' && tool !== 'fs.edit') return;
    const rawPath = inputPath(input);
    if (rawPath) this.written.add(resolveToolPath(rawPath, root));
  }

  /** Ruta original de la lectura si apunta a un archivo que la sesión escribió. */
  ownWritePath(call: { tool: string; input: unknown }, root?: string): string | undefined {
    const rawPath = inputPath(call.input);
    return rawPath && this.written.has(resolveToolPath(rawPath, root)) ? rawPath : undefined;
  }

  /** Vacía la ventana de repeticiones; las rutas escritas siguen valiendo en la corrida. */
  reset(): void {
    this.counts.clear();
  }

  /** Corrida nueva: además de los contadores, olvida qué archivos escribió. */
  clear(): void {
    this.reset();
    this.written.clear();
  }
}

/** Capa LLM inyectable: permite tests deterministas sin red ni API keys. */
export interface AgentLLMClient {
  callJson: typeof callAgentLLM;
  callTools: typeof callAgentLLMTools;
}

/** Construye el lifecycle de una corrida; la app pasa el emisor HTTP. */
export type AgentLifecycleFactory = (context: PluginLifecycleContext) => RunPluginLifecycle;

export const defaultAgentLLMClient: AgentLLMClient = {
  callJson: callAgentLLM,
  callTools: callAgentLLMTools,
};

/**
 * Motivo del cierre de una corrida.
 *
 * Vive en `sessionTypes` porque el servidor lo publica en el estado de la
 * sesión; aquí se re-exporta con el nombre con el que lo consume el arnés.
 */
export type AgentCloseReason = SessionCloseReason;

export class AgentLoop {
  private orchestrator: AgentOrchestrator;
  private task: AgentTask | null = null;
  private running = false;
  private model?: string;
  private skills: string[] = [];
  private llm: AgentLLMClient;
  private agentsMd = '';
  private mcpSchema = '';
  /** Allowlist del proyecto (`allowedTools`), leída por HTTP en `prepare`. */
  private projectAllowedTools: string[] | null = null;
  private turns: { role: string; text: string }[] = [];
  private readIndex: ReadIndex = createReadIndex();
  private noProgressSteps = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private repeats = new RepeatGuard();
  /**
   * Gate de verificación del bucle de escritorio. Antes sólo existía en el
   * bucle del CLI: acá se podía cerrar «listo» sin correr nada tras editar.
   */
  private verifyGate = new VerifyGate();
  /** Corrección del objetivo que deja un rechazo del gate de trabajo. */
  private goalCorrection: string | null = null;
  /** Gate opt-in de trabajo aplicado: sin contrato no interviene. */
  private workGate = new WorkGate();
  private lifecycleFactory?: AgentLifecycleFactory;
  private lifecycle: RunPluginLifecycle | null = null;
  private lifecycleTail: Promise<void> = Promise.resolve();
  private lifecycleClosing: PluginCloseOutcome | null = null;
  private modelTurns = 0;
  /** Motivo real del último cierre; se lee después de que la corrida para. */
  private closeReason: AgentCloseReason | null = null;
  private closeDetail: string | null = null;
  private closeAnswer = '';

  /** `null` mientras la corrida siga en marcha. */
  getCloseReason(): AgentCloseReason | null {
    return this.closeReason;
  }

  /** Detalle legible del cierre: el mismo texto de su paso. */
  getCloseDetail(): string | null {
    return this.closeDetail;
  }

  /** Respuesta final del modelo; vacía si el cierre no fue suyo. */
  getAnswer(): string {
    return this.closeAnswer;
  }

  /**
   * El primer motivo manda: `stop()` cae en todos los cierres y no debe pisar
   * el tope o el fallo con un genérico `stopped`.
   */
  private markClose(reason: AgentCloseReason, detail?: string, answer?: string) {
    if (this.closeReason) return;
    this.closeReason = reason;
    this.closeDetail = detail ?? null;
    if (answer !== undefined) this.closeAnswer = answer;
  }

  constructor(
    orchestrator: AgentOrchestrator,
    model?: string,
    llmClient: AgentLLMClient = defaultAgentLLMClient,
    lifecycleFactory?: AgentLifecycleFactory,
  ) {
    this.orchestrator = orchestrator;
    this.model = model;
    this.llm = llmClient;
    this.lifecycleFactory = lifecycleFactory;
  }

  /**
   * Sección TOOLS del prompt: catálogo del registro acotado a la allowlist del
   * proyecto (`allowedTools` de `.commander/permissions.json`) más MCP.
   *
   * Antes salía el registro entero: el modelo veía y pedía tools que
   * `enforceTool` iba a denegar al ejecutar, y gastaba pasos ahí. Con la lista
   * recortada el prompt y la puerta de ejecución dicen lo mismo.
   */
  toolSchema(): string {
    const allowed = this.projectAllowedTools;
    const tools = Object.values(TOOL_REGISTRY)
      .filter((t) => !allowed || allowed.includes(t.id))
      .map((t) => ({
        id: t.id,
        description: t.description,
        danger: t.danger,
        endsAgentStep: t.endsAgentStep !== false,
      }));
    // El esquema MCP sólo se anuncia si la sesión puede usar sus tools.
    const conMcp = Boolean(this.mcpSchema) && (!allowed || allowed.includes('mcp.call') || allowed.includes('mcp.list'));
    return JSON.stringify(tools, null, 2) + (conMcp ? `\n${this.mcpSchema}` : '');
  }

  /**
   * Allowlist del proyecto tal como la ve el servidor.
   *
   * El bucle corre en el navegador y la política vive en el proyecto, así que
   * se pide por HTTP: es la misma lista con la que `enforceTool` rechaza las
   * llamadas. Sin servidor (o con un root sin permisos) queda `null` y el
   * prompt ofrece el catálogo completo: el prompt es una ayuda, la puerta
   * sigue siendo la del servidor.
   */
  private async loadProjectAllowlist(): Promise<string[] | null> {
    const root = this.task?.cwd;
    try {
      const q = root ? `?root=${encodeURIComponent(root)}` : '';
      const r = await fetch(`/api/permissions${q}`);
      if (!r.ok) return null;
      const data: any = await r.json();
      const list = data?.permissions?.allowedTools;
      return Array.isArray(list) ? list.map(String) : null;
    } catch {
      return null;
    }
  }

  /**
   * Pre-vuelo compartido por `start` y `resume`: reglas del repo, tools MCP y
   * skills. No toca el log de pasos, así que no consume presupuesto de maxSteps.
   */
  private async prepare(): Promise<{ rules: { file: string; text: string } | null; mcpParts: string[] }> {
    const rules = await this.loadRepoRules();
    const mcpParts = await this.loadMCPTools();
    this.agentsMd = rules?.text ?? '';
    this.mcpSchema = mcpParts.join('\n').slice(0, 2000);
    // La allowlist del proyecto manda en el schema, no sólo en la ejecución.
    this.projectAllowedTools = await this.loadProjectAllowlist();
    // Skills disponibles (no bloqueante).
    try {
      const r = await fetch('/api/skills');
      if (r.ok) {
        const data = await r.json();
        this.skills = (data.skills || []).map((s: any) => s.id || s.name).filter(Boolean).slice(0, 50);
      }
    } catch { /* ignore */ }
    return { rules, mcpParts };
  }

  async start(task: AgentTask) {
    this.task = task;
    this.running = true;
    this.turns = [];
    this.repeats.clear();
    // El contador vive en el loop, que se reutiliza entre corridas del mismo
    // modelo: sin reiniciarlo, una corrida nueva hereda los fallos de la anterior.
    this.noProgressSteps = 0;
    this.verifyGate = new VerifyGate();
    this.goalCorrection = null;
    this.workGate.configure(task.workContract, task.cwd);
    this.modelTurns = 0;
    this.lifecycleClosing = null;
    this.closeReason = null;
    this.closeDetail = null;
    this.closeAnswer = '';
    await this.beginLifecycle(task);
    try {
      // Sin hilo propio cuando la corrida ya pertenece a una conversación (la
      // auditoría del chat): crear uno por corrida llenaba el historial de sesiones
      // tituladas con el prompt entero, una por pulsación.
      if (task.persistThread !== false) {
        void (async () => {
          try {
            await serverPersistence.createThread({ id: task.id, projectPath: task.cwd, title: task.goal.slice(0, 80), model: this.model });
            await serverPersistence.appendMessage(task.id, { requestId: `goal-${task.id}`, role: 'user', parts: { goal: task.goal, cwd: task.cwd }, ts: Date.now() });
          } catch { /* ignore */ }
        })();
      }
      // Pre-vuelo ANTES de orchestrator.start() (que reinicia el log de steps).
      const { rules, mcpParts } = await this.prepare();
      this.orchestrator.start(task, task.plan);
      this.orchestrator.addThought('Inicio', `Objetivo: ${task.goal}\nCWD: ${task.cwd}`);
      if (rules) {
        this.orchestrator.addThought('Reglas repo', `Cargado ${rules.file} (${rules.text.length} chars)`);
      }
      if (mcpParts.length > 0) {
        this.orchestrator.addThought('MCP', `Servidores activos: ${mcpParts.length}`);
      }
      await this.runStepSafely();
    } catch (error: any) {
      // Un fallo de pre-vuelo después de `sessionStart` también cierra.
      if (this.lifecycle) this.failLifecycle(error);
      throw error;
    } finally {
      await this.whenLifecycleSettled();
    }
  }

  /**
   * Retoma una corrida interrumpida (app cerrada, recarga, servidor caído)
   * conservando sus pasos y su plan.
   *
   * El presupuesto se renueva: los pasos ya ejecutados no deben comerse el de
   * esta continuación, o el bucle moriría en el primer turno.
   */
  async resume(task: AgentTask) {
    // Mismo criterio que el resto del bucle: los avisos de repetición no
    // consumen maxSteps, así que tampoco alargan el presupuesto al reanudar.
    const used = this.budgetedStepCount();
    this.task = { ...task, maxSteps: (task.maxSteps ?? 40) + used };
    this.running = true;
    this.turns = [];
    this.repeats.clear();
    this.noProgressSteps = 0;
    this.verifyGate = new VerifyGate();
    this.goalCorrection = null;
    this.workGate.configure(task.workContract, task.cwd);
    const { rules, mcpParts } = await this.prepare();
    this.modelTurns = 0;
    this.lifecycleClosing = null;
    this.closeReason = null;
    this.closeDetail = null;
    this.closeAnswer = '';
    // Si el usuario detuvo la corrida durante el pre-vuelo, no hay nada que
    // reanudar y tampoco se emite `sessionStart`.
    if (!this.running) return;
    if (!this.orchestrator.resume()) {
      this.running = false;
      return;
    }
    await this.beginLifecycle(this.task);
    try {
      this.orchestrator.addThought('Continuación', `Retomando «${task.goal}» tras una interrupción (${used} pasos previos)`);
      if (rules) {
        this.orchestrator.addThought('Reglas repo', `Cargado ${rules.file} (${rules.text.length} chars)`);
      }
      if (mcpParts.length > 0) {
        this.orchestrator.addThought('MCP', `Servidores activos: ${mcpParts.length}`);
      }
      await this.runStepSafely();
    } catch (error: any) {
      if (this.lifecycle) this.failLifecycle(error);
      throw error;
    } finally {
      await this.whenLifecycleSettled();
    }
  }

  stop() {
    this.markClose('stopped');
    this.running = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.orchestrator.stop();
    const outcome = this.lifecycleClosing ?? { kind: 'stopped' as const, reason: 'user' as const };
    this.lifecycleClosing = null;
    this.closeLifecycle(outcome);
  }

  /** Construye y arranca el lifecycle de una corrida. */
  private async beginLifecycle(task: AgentTask): Promise<void> {
    const lifecycle = this.lifecycleFactory
      ? this.lifecycleFactory({
          sessionId: task.id,
          root: task.cwd,
          goal: task.goal,
          model: this.model || '',
        })
      : null;
    this.lifecycle = lifecycle;
    if (!lifecycle) return;
    // El arranque espera al cierre de una corrida anterior: `resume` puede
    // ocurrir mientras el terminal previo todavía está en vuelo.
    const started = this.lifecycleTail.then(() => lifecycle.start());
    this.lifecycleTail = started.catch(() => { /* nunca rompe la corrida */ });
    await started;
  }

  /** `stop()` es síncrono: el cierre se encola y nunca bloquea la UI. */
  private closeLifecycle(outcome: PluginCloseOutcome): void {
    const lifecycle = this.lifecycle;
    if (!lifecycle) return;
    this.lifecycle = null;
    // Se encadena, no se reemplaza: si el cierre anterior sigue en vuelo, este
    // espera su turno y `whenLifecycleSettled()` espera a los dos.
    this.lifecycleTail = this.lifecycleTail
      .then(() => lifecycle.close(outcome))
      .catch(() => { /* nunca rompe la corrida */ });
  }

  /** Espera al hook terminal (tests y cierre ordenado). */
  async whenLifecycleSettled(): Promise<void> {
    await this.lifecycleTail;
  }

  /** Un fallo inesperado del paso también cierra el lifecycle. */
  private async runStepSafely(): Promise<void> {
    try {
      await this.step();
    } catch (error: any) {
      this.failLifecycle(error);
      throw error;
    }
  }

  private failLifecycle(error: unknown): void {
    // `runStepSafely` relanza y `start` vuelve a llamar: el cierre se registra
    // una sola vez, con su paso y su turno.
    if (!this.running) return;
    const text = String((error as any)?.message || error);
    this.markClose('error', text);
    this.lifecycleClosing = { kind: 'error', error: text };
    this.addClosingThought('Fallo del turno', text);
    this.pushTurn('user', `CORTE: el turno falló (${text}). La corrida se detiene.`);
    this.stop();
  }

  /** Envuelve una llamada al modelo con `beforeModel`/`afterModel`. */
  private async modelCall<T>(call: () => Promise<T>): Promise<T> {
    const turn = ++this.modelTurns;
    await this.lifecycle?.beforeModel(turn);
    try {
      const result = await call();
      await this.lifecycle?.afterModel(turn, true);
      return result;
    } catch (error: any) {
      await this.lifecycle?.afterModel(turn, false, String(error?.message || error));
      throw error;
    }
  }

  /** `callTools` con su par beforeModel/afterModel pegado a la llamada real. */
  private callToolsWithLifecycle(
    ...args: Parameters<AgentLLMClient['callTools']>
  ): ReturnType<AgentLLMClient['callTools']> {
    return this.modelCall(() => this.llm.callTools(...args));
  }

  /** `callJson` con su par beforeModel/afterModel pegado a la llamada real. */
  private callJsonWithLifecycle(
    ...args: Parameters<AgentLLMClient['callJson']>
  ): ReturnType<AgentLLMClient['callJson']> {
    return this.modelCall(() => this.llm.callJson(...args));
  }

  private async loadRepoRules(): Promise<{ file: string; text: string } | null> {
    const candidates = ['AGENTS.md', '.cursorrules', 'CLAUDE.md', '.github/muse-instructions.md'];
    for (const f of candidates) {
      try {
        const r = await this.orchestrator.runTool('fs.read', { path: f });
        const text = (r as any)?.data?.content;
        if (r.ok && text) return { file: f, text: String(text).slice(0, 4000) };
      } catch { /* sigue */ }
    }
    return null;
  }

  private async loadMCPTools(): Promise<string[]> {
    const parts: string[] = [];
    // 1) Servidores MCP remotos por URL (localStorage, flujo original).
    try {
      const servers = loadMCPServers().filter((s) => s.enabled).slice(0, 5);
      for (const s of servers) {
        try {
          const tools = await mcpListTools(s.url, (s as any).token);
          const names = tools.slice(0, 20).map((t) => t.name).join(', ');
          if (names) parts.push(`MCP ${s.url}: ${names} (usa mcp.call {serverUrl, tool, args})`);
        } catch { /* servidor caído */ }
      }
    } catch { /* sin servidores URL */ }

    // 2) Servidores MCP del registro (commander.json → tools.mcp.servers),
    //    locales por comando. Se discovery vía backend stdio.
    try {
      const regs = await listRegistryServers();
      for (const r of regs.slice(0, 5)) {
        try {
          const tools = await listRegistryServerTools(r.name);
          const names = tools.slice(0, 20).map((t) => t.name).join(', ');
          if (names) parts.push(`MCP ${r.name} (local): ${names} (usa mcp.call {server:"${r.name}", tool, args})`);
        } catch { /* servidor local caído */ }
      }
    } catch { /* backend sin /api/mcp */ }

    return parts;
  }

  private pushTurn(role: string, text: string) {
    // Los turnos con resultados llevan el código que el modelo va a editar:
    // recortarlos al presupuesto de razonamiento lo dejaba leyendo a ciegas.
    const cap = role === 'user' ? RESULT_TURN_CHARS : TURN_CHARS;
    this.turns.push({ role, text: clipMiddle(text, cap) });
    // Persistencia durable (fire-and-forget).
    if (this.task && this.task.persistThread !== false) {
      void serverPersistence.appendMessage(this.task.id, { role, parts: { text: clipMiddle(text, cap) }, ts: Date.now() }).catch(() => { /* ignore */ });
    }
    // Puerta dura: solo compactamos cuando el contexto supera el 80% de la
    // ventana del modelo; por debajo, se conserva todo (sin resumir).
    const threshold = Math.floor(getContextWindow(this.model) * 4 * 0.8);
    const current = this.turns.reduce((a, t) => a + (t.text?.length || 0), 0);
    if (current > threshold) {
      const maxChars = Math.min(TURNS_BUDGET_CHARS, threshold);
      this.turns = compactTurns(this.turns, { maxChars, readIndex: this.readIndex });
    }
  }

  /** Turn-spend breaker: si N pasos seguidos no producen ningún cambio, se corta. */
  private trackProgress(results: Array<{ tool: string; ok: boolean }>) {
    const progressed = results.some((r) => r.ok);
    if (progressed) {
      this.noProgressSteps = 0;
    } else {
      this.noProgressSteps += 1;
      if (this.noProgressSteps >= 8) {
        this.addClosingThought('Límite de pasos', '8 pasos seguidos sin cambios: se detiene para evitar bucle.');
        this.pushTurn('user', 'CORTE: llevas 8 pasos sin producir ningún cambio en el workspace. Detente y reporta qué bloquea el avance, o pide instrucciones al usuario.');
        this.markClose('no-progress', '8 pasos seguidos sin cambios: se detiene para evitar bucle.');
        this.lifecycleClosing = {
          kind: 'error',
          error: '8 pasos seguidos sin cambios: se detiene para evitar bucle.',
        };
        this.stop();
      }
    }
  }

  /** Registra en el índice de lecturas los fs.read exitosos, para que sobrevivan a la compactación. */
  private recordReads(calls: Array<{ tool: string; input: unknown }>, results: Array<{ tool: string; ok: boolean; data?: unknown; error?: unknown }>) {
    for (let i = 0; i < calls.length; i++) {
      const c = calls[i];
      const r = results[i];
      if (!r?.ok || c.tool !== 'fs.read') continue;
      const input = (c.input || {}) as { path?: string };
      const data = (r.data || {}) as { startLine?: number; endLine?: number; totalLines?: number };
      if (!input.path) continue;
      recordRead(this.readIndex, String(input.path), Number(data.startLine) || 1, Number(data.endLine) || 0, Number(data.totalLines) || 0);
    }
  }

  /** Recuerda las escrituras que terminaron bien: releerlas no confirma el cambio. */
  private noteWrites(calls: Array<{ tool: string; input: unknown }>, results: Array<{ ok: boolean }>) {
    for (let i = 0; i < calls.length; i++) {
      if (!results[i]?.ok) continue;
      this.repeats.noteWrite(calls[i].tool, calls[i].input, this.task?.cwd);
    }
  }

  /** Turno con el lote de resultados, ya recortado al presupuesto del turno. */
  private pushResults(results: Array<{ tool: string; ok: boolean; data?: unknown; error?: unknown }>) {
    const prefix = 'Resultados:\n';
    this.pushTurn('user', prefix + serializeResults(results, RESULT_TURN_CHARS - prefix.length));
  }

  /**
   * Deja fuera las llamadas que ya no aportan nada. A la tercera lectura
   * idéntica se le dice al modelo que el resultado lo tiene arriba y que edite
   * o termine, en vez de dejarlo gastar otro paso releyendo lo mismo.
   */
  private dropExhausted(calls: Array<{ tool: string; input: unknown }>) {
    const blocked = calls.filter((call) => this.repeats.exhausted(call, this.task?.cwd));
    if (blocked.length === 0) return calls;
    const tools = blocked.map((call) => call.tool).join(', ');
    const writtenPaths = [
      ...new Set(
        blocked
          .map((call) => this.repeats.ownWritePath(call, this.task?.cwd))
          .filter((value): value is string => Boolean(value))
      ),
    ];
    this.addThoughtCapped(
      'Lectura repetida',
      `No se reejecutó ${tools}: el resultado ya está en contexto` +
        (writtenPaths.length > 0 ? `; sin cambios en ${writtenPaths.join(', ')}, que escribiste en esta sesión` : '')
    );
    this.pushTurn(
      'user',
      `BLOQUEADO: ya leíste exactamente eso (${tools}) y el resultado sigue en el historial. ` +
        (writtenPaths.length > 0
          ? `Sin cambios en ${writtenPaths.join(', ')}: lo escribiste en esta sesión y el resultado de la edición ya confirmó lo aplicado. ` +
            'No lo releas para comprobarlo: verifica con shell.run o read_diagnostics; ' +
            'si el cambio no quedó como esperabas, lee sólo el rango que falte.'
          : 'Releerlo no añade nada: si te falta un dato, lee OTRO rango u otro fichero; ' +
            'si ya lo sabes, haz la edición con fs.edit o termina con una respuesta.')
    );
    return calls.filter((call) => !this.repeats.exhausted(call, this.task?.cwd));
  }

  /**
   * ToolCalls ejecutables con el presupuesto restante (cada call consume 2
   * steps: llamada + resultado). Los avisos de repetición no cuentan: informan
   * al modelo por el turno, pero no son progreso ni deben comerse el
   * presupuesto que la guardia intenta ahorrar (T2, 2026-11-30).
   */
  private toolBudget(): number {
    const max = this.task?.maxSteps ?? 0;
    return Math.floor((max - this.budgetedStepCount()) / 2);
  }

  /**
   * Pasos que consumen `maxSteps`. Los avisos de repetición se registran para
   * que el modelo y la UI los vean, pero no gastan presupuesto: contarlos era
   * comerse justo lo que la guardia intenta ahorrar (T2, 2026-11-30).
   */
  private budgetedStepCount(): number {
    return this.orchestrator
      .getState()
      .steps.filter((step) => !REPEAT_NOTICE_TITLES.has(String((step as any)?.title ?? ''))).length;
  }

  /** Aviso al modelo: repetir la misma lectura no aporta y gasta pasos. */
  private warnRepeats(repeated: Array<{ tool: string; times: number }>) {
    if (repeated.length === 0) return;
    const detail = repeated.map((item) => `${item.tool} (${item.times}ª vez)`).join(', ');
    this.addThoughtCapped('Llamada repetida', `Repitió una llamada idéntica: ${detail}`);
    this.pushTurn(
      'user',
      `AVISO: repetiste exactamente la misma tool con los mismos argumentos (${detail}). ` +
        'Ya tienes ese resultado: no vuelvas a leerlo, usa lo que sabes y da el siguiente paso.'
    );
  }

  /**
   * addThought que nunca rompe el invariante de pasos facturables: los avisos
   * de repetición cuentan en `steps` pero no en `budgetedStepCount`, que es el
   * número que se compara con `maxSteps` aquí, en `toolBudget` y al reanudar.
   */
  private addThoughtCapped(title: string, content: string) {
    const max = this.task?.maxSteps ?? Infinity;
    if (this.budgetedStepCount() < max) {
      this.orchestrator.addThought(title, content);
    }
  }

  /**
   * Paso de cierre que **no** se pierde por el tope.
   *
   * `addThoughtCapped` descarta cualquier paso cuando ya no queda presupuesto,
   * y justo entonces es cuando importa el motivo: el tope, el presupuesto de
   * tools, el rechazo del gate o el fallo del turno. Sin este paso, la corrida
   * termina en el último pensamiento del modelo y parece que nadie cortó.
   */
  private addClosingThought(title: string, content: string) {
    try {
      this.orchestrator.addThought(title, content);
    } catch {
      /* el cierre ya quedó registrado en el lifecycle */
    }
  }

  /** Alimenta el gate con lo que hizo esta tanda: ediciones y verificaciones. */
  private noteVerification(
    calls: Array<{ tool: string; input: unknown }>,
    results: Array<{ tool: string; ok: boolean; data?: unknown; error?: unknown }>
  ): void {
    const paso = this.orchestrator.getState().steps.length;
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const entrada = calls[i]?.input as any;
      if (r.ok && (r.tool === 'fs.edit' || r.tool === 'fs.write')) {
        this.verifyGate.noteEdit(entrada?.path, paso);
        this.workGate.noteApplied(entrada?.path);
      }
      if (r.tool === 'shell.run' && typeof entrada?.command === 'string') {
        this.verifyGate.noteRun(entrada.command, r, paso);
      }
    }
  }

  /**
   * Gate opt-in de trabajo: una tarea con `workContract` no cierra hasta que
   * haya una edición aplicada en cada ruta exigida. Devuelve `true` si bloqueó
   * el cierre (el modelo recibe el motivo o la corrida termina incompleta).
   */
  private blockClosingForWork(): boolean {
    const decision = refusalForWork(this.workGate);
    if (decision.allow) return false;
    const text = String(decision.text ?? '');
    this.addClosingThought('Gate de trabajo', text);
    if (decision.fatal) {
      this.markClose('gate', text);
      this.lifecycleClosing = { kind: 'error', error: text };
      this.stop();
      return true;
    }
    // El rechazo no compite con el objetivo: lo corrige. El turno `system` da
    // el aviso en el historial y la corrección viaja en el propio OBJETIVO del
    // prompt, que es lo que el modelo lee primero y donde pedía cerrar.
    this.goalCorrection = text;
    this.pushTurn('system', text);
    return true;
  }

  /**
   * Objetivo que ve el modelo. Tras un rechazo del gate de trabajo lleva la
   * corrección anexada: repetir el enunciado original invitaba a cerrar igual.
   */
  private promptGoal(): string {
    const base = this.task?.goal ?? '';
    if (!this.goalCorrection) return base;
    return `${base}\n\nCORRECCIÓN DEL OBJETIVO (gate de trabajo, prevalece sobre el enunciado anterior): ${this.goalCorrection}`;
  }

  /**
   * Mismo gate que el CLI y el servidor: sin verificación posterior a la última
   * edición de código no hay `Finalizado`. Devuelve `true` si bloqueó el cierre
   * (el modelo recibe el motivo y el bucle sigue, o la corrida se detiene tras
   * agotar los rechazos).
   */
  private blockClosingForVerification(): boolean {
    const decision = refusalForClosing(this.verifyGate);
    if (decision.allow) return false;
    const text = String(decision.text ?? '');
    this.addClosingThought('Gate de verificación', text);
    if (decision.fatal) {
      this.markClose('gate', text);
      this.lifecycleClosing = { kind: 'error', error: text };
      this.stop();
      return true;
    }
    this.pushTurn('user', `SISTEMA: ${text}`);
    return true;
  }

  private async stepOnce() {
    if (!this.running || !this.task) return;
    // Una intención de cierre de un turno que fue bloqueado no sobrevive al
    // siguiente: el gate de verificación puede devolver el control al modelo.
    this.lifecycleClosing = null;
    if (this.budgetedStepCount() >= this.task.maxSteps) {
      const text = `Se alcanzó el límite de ${this.task.maxSteps} pasos sin respuesta final.`;
      this.addClosingThought('Límite de pasos', text);
      this.pushTurn('user', `CORTE: ${text} Detente y reporta en qué quedó la tarea.`);
      this.markClose('cap', text);
      this.lifecycleClosing = { kind: 'error', error: text };
      this.stop();
      return;
    }

    const state = this.orchestrator.getState();
    const recentSteps = state.steps.slice(-12).map((s) => ({
      id: s.id,
      type: s.type,
      toolId: s.toolId,
      title: s.title,
      content: (s.content || '').slice(0, 500),
      status: s.status,
      ts: s.ts,
    }));

    // Vía nativa (function calling) para modelos con dialecto Gemini/OpenAI;
    // JSON-texto como fallback para Pollinations/HF (sin tool-calling nativo).
    if (modelSupportsTools(this.model)) {
      await this.stepNative(recentSteps, state.plan);
    } else {
      await this.stepJson(recentSteps, state.plan);
    }

    if (this.running) {
      // Los pasos programados no pasan por `start()`: sin este cierre, un fallo
      // del modelo en el segundo turno dejaba la corrida y el lifecycle abiertos.
      this.timer = setTimeout(() => {
        void this.runStepSafely().catch(() => { /* el cierre ya quedó registrado */ });
      }, 400);
    }
  }
  private async runParallel(calls: { tool: string; input: unknown }[]) {
    const results = await Promise.allSettled(
      calls.map((c) => this.orchestrator.runTool(c.tool, c.input))
    );
    return calls.map((c, i) => {
      const r = results[i];
      if (r.status === 'fulfilled') return { tool: c.tool, ok: r.value.ok, data: r.value.data, error: r.value.error };
      return { tool: c.tool, ok: false, error: String((r.reason as any)?.message || r.reason) };
    });
  }

  private async stepNative(recentSteps: any[], plan: any[]) {
    if (!this.task) return;
    let native;
    try {
      native = await this.callToolsWithLifecycle(
        {
          goal: this.promptGoal(),
          cwd: this.task.cwd,
          history: [],
          toolSchema: this.toolSchema(),
          recentSteps,
          plan,
          agentsMd: this.agentsMd,
          turns: this.turns,
          skills: this.skills,
        },
        { model: this.model }
      );
    } catch (e: any) {
      this.addThoughtCapped('Tool-use falló', `${e?.message || e}. Reintentando en modo JSON.`);
      return this.stepJson(recentSteps, plan);
    }

    if (native.thought) {
      this.orchestrator.addThought('Razonamiento', native.thought.slice(0, 2000));
    }

    // El modelo pedido no respondió: queda como paso visible, no como un aviso
    // escondido en el texto de la respuesta.
    if (native.fallback) {
      this.addThoughtCapped(
        'Modelo sustituido',
        `${native.fallback.from} no respondió; respondió ${native.fallback.to}`
      );
    }

    // `update_plan` es una pseudo-tool: la consume el bucle y nunca llega al
    // registro ni al backend. En la vía nativa el modelo no tiene campo `plan`,
    // así que ésta es su única forma de mover el plan que ve la UI.
    const calls = native.calls || [];
    const planCalls = calls.filter((c) => c.name === PLAN_TOOL);
    if (planCalls.length > 0) {
      const next = planCalls.reduce(
        (acc, c) => normalizePlan((c.args as any)?.items, acc),
        this.orchestrator.getState().plan
      );
      this.orchestrator.setPlan(next);
    }

    const mapped = calls
      .map((c) => mapFunctionCall(c.name, c.args))
      .filter((m): m is { tool: string; input: unknown } => !!m && !!m.input && ALLOWED_TOOLS.includes(m.tool))
      .slice(0, 5);

    if (mapped.length === 0) {
      // Un turno que sólo actualizó el plan no es la respuesta final.
      if (planCalls.length > 0) {
        this.pushTurn('model', native.thought || '(plan actualizado)');
        return;
      }
      // Sin calls = respuesta final, salvo que falte verificar la última edición.
      this.pushTurn('model', native.thought || '(sin salida)');
      if (this.blockClosingForWork()) return;
      if (this.blockClosingForVerification()) return;
      const answer = native.thought || 'Objetivo completado.';
      this.markClose('model', undefined, answer);
      this.lifecycleClosing = { kind: 'done', answer };
      this.addClosingThought('Finalizado', answer);
      this.stop();
      return;
    }

    // Presupuesto: no ejecutar tools si no caben call+result dentro de maxSteps
    const budget = this.toolBudget();
    if (budget <= 0) {
      const text = 'Se agotó el presupuesto de pasos antes de ejecutar las tools.';
      this.pushTurn('model', native.thought || '(sin salida)');
      this.addClosingThought(
        'Presupuesto agotado',
        `No quedan pasos para ejecutar ${mapped.map((m) => m.tool).join(', ')}: ${text}`
      );
      this.pushTurn('user', `CORTE: ${text} La tarea queda sin completar.`);
      this.markClose('budget', text);
      this.lifecycleClosing = { kind: 'error', error: text };
      this.stop();
      return;
    }
    const executable = mapped.slice(0, budget);
    if (executable.length < mapped.length) {
      this.addThoughtCapped('Límite', `Recortando a ${executable.length} toolCall(s) por maxSteps=${this.task.maxSteps}`);
    }

    this.pushTurn('model', `${native.thought || ''}\nCalls: ${executable.map((m) => m.tool).join(', ')}`.slice(0, 2000));
    const repeated = this.repeats.track(executable, this.task?.cwd);
    const executed = this.dropExhausted(executable);
    const results = await this.runParallel(executed);
    this.recordReads(executed, results);
    this.noteWrites(executed, results);
    this.noteVerification(executed, results);
    const fails = results.filter((r) => !r.ok);
    if (results.length > 0) this.pushResults(results);
    this.trackProgress(results);
    this.warnRepeats(repeated.filter((item) => item.times < BLOCK_AFTER_REPEATS));
    if (fails.length > 0) {
      this.addThoughtCapped('Tools con fallo', fails.map((f) => `${f.tool}: ${f.error}`).join('\n').slice(0, 1000));
    }
  }

  private async stepJson(recentSteps: any[], plan: any[]) {
    if (!this.task) return;
    const llmRes = await this.callJsonWithLifecycle(
      {
        goal: this.promptGoal(),
        cwd: this.task.cwd,
        // En JSON no hay canal de resultados aparte: el historial es lo que
        // lleva el contenido de las tools. Sin esto el modelo relee el archivo
        // porque sólo ve el resumen de pasos, no lo que devolvió fs.read.
        history: this.turns.map((turn) => ({ role: turn.role, content: turn.text })) as any,
        toolSchema: this.toolSchema(),
        recentSteps,
        plan,
        agentsMd: this.agentsMd,
        skills: this.skills,
      },
      { model: this.model }
    );

    if (llmRes.plan && llmRes.plan.length > 0) {
      const p = llmRes.plan.map((x) => ({
        id: x.id || uid('plan'),
        text: x.text,
        done: x.done ?? false,
      }));
      this.orchestrator.setPlan(p);
    }

    if (llmRes.thought) {
      this.orchestrator.addThought('Razonamiento', llmRes.thought);
      this.pushTurn('model', llmRes.thought);
    }

    if (llmRes.finish) {
      // Los gates van antes de marcar `model`: si falta trabajo o verificación,
      // el cierre no es del modelo y debe poder rechazarse también cuando el
      // turno llega sin `answer`. Antes `markClose` ocurría primero y un finish
      // vacío se saltaba la verificación entera.
      if (this.blockClosingForWork()) return;
      if (this.blockClosingForVerification()) return;
      const answer = llmRes.answer || '';
      this.markClose('model', undefined, answer);
      this.lifecycleClosing = { kind: 'done', answer };
      if (answer) {
        this.addClosingThought('Finalizado', answer);
        this.pushTurn('model', answer);
      } else {
        // Un cierre sin respuesta también deja su paso y su turno: si no, la
        // corrida termina en el último pensamiento y parece que nadie cerró.
        this.addClosingThought('Finalizado', '(sin respuesta)');
        this.pushTurn('model', '(sin respuesta)');
      }
      this.stop();
      return;
    }

    const calls = (llmRes.toolCalls || [])
      .filter((tc) => ALLOWED_TOOLS.includes(tc.tool))
      .slice(0, 5)
      .map((tc) => ({ tool: tc.tool, input: tc.input }));
    const rejected = (llmRes.toolCalls || []).filter((tc) => !ALLOWED_TOOLS.includes(tc.tool));
    if (rejected.length > 0) {
      this.addThoughtCapped('Tool rechazado', `No permitido: ${rejected.map((r) => String(r.tool).slice(0, 80)).join(', ')}`);
    }

    // Presupuesto: no ejecutar tools si no caben call+result dentro de maxSteps
    const budget = this.toolBudget();
    if (budget <= 0) {
      const text = 'Se agotó el presupuesto de pasos antes de ejecutar las tools.';
      this.addClosingThought(
        'Presupuesto agotado',
        `No quedan pasos para ejecutar ${calls.map((c) => c.tool).join(', ')}: ${text}`
      );
      this.pushTurn('user', `CORTE: ${text} La tarea queda sin completar.`);
      this.markClose('budget', text);
      this.lifecycleClosing = { kind: 'error', error: text };
      this.stop();
      return;
    }
    const executable = calls.slice(0, budget);
    if (executable.length < calls.length) {
      this.addThoughtCapped('Límite', `Recortando a ${executable.length} toolCall(s) por maxSteps=${this.task.maxSteps}`);
    }

    if (executable.length > 0) {
      const repeated = this.repeats.track(executable, this.task?.cwd);
      const executed = this.dropExhausted(executable);
      const results = await this.runParallel(executed);
      this.recordReads(executed, results);
      this.noteWrites(executed, results);
      this.noteVerification(executed, results);
      if (results.length > 0) this.pushResults(results);
      this.trackProgress(results);
      this.warnRepeats(repeated.filter((item) => item.times < BLOCK_AFTER_REPEATS));
      const fails = results.filter((r) => !r.ok);
      if (fails.length > 0) {
        this.addThoughtCapped('Tool falló', fails.map((f) => `${f.tool} error: ${f.error}`).join('\n').slice(0, 1000));
      }
    } else {
      this.addThoughtCapped('Sin acción', 'LLM no propuso toolCalls ni finish. Forzando detención segura.');
      this.markClose('error', 'LLM no propuso toolCalls ni finish.');
      this.lifecycleClosing = { kind: 'error', error: 'LLM no propuso toolCalls ni finish.' };
      this.stop();
      return;
    }
  }

  private async step() {
    return this.stepOnce();
  }
}