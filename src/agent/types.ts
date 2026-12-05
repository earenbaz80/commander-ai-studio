import type { ApprovalDecision } from './sessionTypes';

export type ToolId =
  | 'fs.read'
  | 'fs.write'
  | 'fs.edit'
  | 'fs.glob'
  | 'fs.list'
  | 'fs.grep'
  | 'fs.propose.write'
  | 'fs.propose.edit'
  | 'shell.run'
  | 'shell.job'
  | 'shell.pty'
  | 'browser'
  | 'preview'
  | 'read_diagnostics'
  | 'task'
  | 'spawn_agents'
  | 'skill'
  | 'git.status'
  | 'git.diff'
  | 'git.log'
  | 'git.commit'
  | 'git.worktree'
  | 'git.rebase'
  | 'git.conflict'
  | 'code.run'
  | 'web.fetch'
  | 'web.search'
  | 'run_file_change_hooks'
  | 'code.analyze'
  | 'code.refactor'
  | 'code.fix'
  | 'worktree.create'
  | 'ask_user'
  | 'github.pr'
  | 'github.comment'
  | 'linear';

export interface ToolContext {
  cwd: string;
  approve: (req: ApprovalRequest) => Promise<ApprovalResult>;
  log: (entry: ToolLogEntry) => void;
}

export interface ApprovalRequest {
  id: string;
  toolId: ToolId;
  title: string;
  description: string;
  danger: boolean;
  meta?: Record<string, any>;
}

export interface ApprovalResult {
  approved: boolean;
  reason?: string;
  /** Respuesta del usuario cuando la aprobación era una pregunta (`ask_user`). */
  answer?: string;
  /**
   * Patch unificado que el usuario revisó y aprobó. Se conserva para que el
   * artifact de verificación tenga el diff real, sin regenerarlo después.
   */
  diff?: string;
  /**
   * Si la UI modificó la propuesta (p.ej. el usuario aplicó sólo algunos hunks
   * del diff), se ejecuta esta tool con estos inputs en lugar del original.
   */
  override?: { toolId: string; input: unknown };
}

export interface ToolLogEntry {
  id: string;
  ts: number;
  toolId: ToolId;
  input: unknown;
  output?: unknown;
  error?: string;
  durationMs: number;
  approved?: boolean;
}

export interface ToolResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  meta?: Record<string, any>;
}

export interface ToolDefinition<Input = unknown, Output = unknown> {
  id: ToolId;
  description: string;
  danger: boolean;
  /** Si true (default), la tool fuerza el siguiente paso del agente. Tools de solo lectura/consulta pueden marcar false. */
  endsAgentStep?: boolean;
  schema?: unknown;
  /** Metadatos extra para el modal (p.ej. una pregunta de `ask_user`). */
  approvalMeta?: (input: Input) => Record<string, any>;
  requiresApproval: (input: Input, ctx: ToolContext) => boolean;
  run: (input: Input, ctx: ToolContext) => Promise<ToolResult<Output>>;
}

export interface AgentStep {
  id: string;
  type: 'thought' | 'tool_call' | 'tool_result' | 'plan' | 'subagent';
  toolId?: ToolId;
  title: string;
  content: string;
  input?: unknown;
  output?: unknown;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  durationMs?: number;
  ts: number;
  /** Aprobación humana que permitió o denegó esta tool (F1-04). */
  approval?: {
    id: string;
    decision: ApprovalDecision;
    reason?: string;
    /** Tiempo desde que se pidió la aprobación hasta que se decidió. */
    latencyMs?: number;
    /** Patch revisado en el modal; sólo existe para tools que escriben. */
    diff?: string;
  };
}

export interface AgentPlanItem {
  id: string;
  text: string;
  done: boolean;
}

/**
 * Contrato opt-in de trabajo aplicado.
 *
 * Las rutas son relativas a `cwd` (o absolutas) y deben aparecer en una
 * edición aplicada con `fs.edit`/`fs.write` antes de aceptar el cierre. Sin
 * contrato, el gate no interviene: una tarea de revisión puede cerrar sin
 * tocar archivos.
 */
export interface WorkContract {
  requiredPaths: string[];
}

export interface AgentTask {
  id: string;
  goal: string;
  cwd: string;
  maxSteps: number;
  /** Plan de ejecución (opcional, para sincronizar UI con orquestador). */
  plan?: Array<{ id: string; text: string; done: boolean }>;
  /**
   * `false` = la corrida no crea hilo propio en el historial del servidor.
   * Lo usa la auditoría lanzada desde el chat: su conversación ya vive en la
   * pestaña (cuyo `sessionId` es el hilo) y antes cada pulsación dejaba una
   * sesión nueva titulada con el prompt entero.
   */
  persistThread?: boolean;
  /** Gate opt-in: rutas que deben haberse editado antes de cerrar. */
  workContract?: WorkContract;
}

export interface AgentState {
  task: AgentTask | null;
  plan: AgentPlanItem[];
  steps: AgentStep[];
  thinking: boolean;
  running: boolean;
  error?: string;
  currentStepId?: string;
  /** Checkpoint creado antes de la primera mutación del run (para rollback). */
  runCheckpointId?: string | null;
}

export interface OrchestratorOptions {
  cwd: string;
  maxSteps?: number;
  onStep: (step: AgentStep) => void;
  onPlanChange: (plan: AgentPlanItem[]) => void;
  onStateChange: (state: AgentState) => void;
  approve: (req: ApprovalRequest) => Promise<ApprovalResult>;
}

/** Git worktree checkpoint for true time-travel */
export interface GitWorktreeCheckpoint {
  id: string;
  worktreePath: string;
  branch: string;
  commit: string;
  timestamp: number;
  label: string;
}

/** Sub-agent configuration */
export interface SubAgentConfig {
  id: string;
  name: string;
  role: 'researcher' | 'coder' | 'reviewer' | 'planner' | 'custom';
  goal: string;
  cwd: string;
  tokensBudget: number;
  parentId: string;
  tokensUsed: number;
  status: 'idle' | 'running' | 'completed' | 'failed' | 'paused';
  progress: number;
  currentTask: string;
  tasksCompleted: number;
  tasksTotal: number;
  startTime: number;
  endTime?: number;
  logs: SubAgentLog[];
  color: string;
}

export interface SubAgentLog {
  id: string;
  timestamp: number;
  type: 'info' | 'success' | 'error' | 'warning' | 'tool' | 'thought';
  message: string;
  tool?: string;
  duration?: number;
}

/** Task decomposition result */
export interface DecomposedTask {
  id: string;
  title: string;
  description: string;
  role: 'researcher' | 'coder' | 'reviewer' | 'planner';
  estimatedTokens: number;
  dependsOn: string[];
  priority: number;
}