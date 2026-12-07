/**
 * Runtime nativo de llama.cpp para Commander.
 *
 * Commander descarga el binario de llama.cpp y arranca `llama-server` contra un
 * GGUF de `local_models/`. El resto de la app habla con el endpoint OpenAI que
 * expone ese proceso, así que un modelo descargado desde la app no necesita
 * Ollama, LM Studio, Bionic ni Strata.
 *
 * Los modelos grandes (MoE tipo Qwen3.8 o Qwen3.6-35B-A3B) se ejecutan aquí
 * con la misma técnica que usa Strata: expertos en RAM (`--n-cpu-moe`), capas
 * densas en GPU, plantilla Jinja, flash attention y caché KV cuantizada. Por
 * eso el manager no se limita a `-m/-c/-ngl`: expone esos ajustes como estado
 * del proceso y los reconstruye al arrancar.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  KV_SLOTS_MAX_TOTAL_BYTES,
  KV_SLOTS_MAX_TOTAL_LIMIT,
  KV_SLOTS_MIN_TOTAL_BYTES,
  type KvRuntimeStats,
} from './localKvSlots';

export interface LlamaBinaries {
  server?: string;
  cli?: string;
}

/** Ajustes de llama.cpp pensados para modelos grandes y tool calling. */
export interface LocalRuntimeTuning {
  /** `--jinja`: usa la plantilla de chat del GGUF (tool calling moderno). */
  jinja?: boolean;
  /** `--flash-attn`: atención flash; requisito de la caché KV cuantizada. */
  flashAttention?: boolean;
  /** `--n-cpu-moe`: capas de expertos MoE que quedan en CPU/RAM. */
  cpuMoeLayers?: number;
  /** `--cache-type-k`: tipo de la caché KV de claves (`q8_0`, `f16`…). */
  cacheTypeK?: string;
  /** `--cache-type-v`: tipo de la caché KV de valores. */
  cacheTypeV?: string;
  /** `--tensor-split`: proporción por GPU, por ejemplo `1,1`. */
  tensorSplit?: string;
  /**
   * `--cache-reuse N`: tokens mínimos para reaprovechar la caché KV
   * desplazada entre turnos del agente. 0 desactiva el flag.
   *
   * Medido con la build 12375: no cambia nada en la práctica, así que no vale
   * la pena volver a investigarlo. La reutilización de prefijo ya la hace
   * `cache_prompt` (activo por defecto) y el shift de caché nunca ocurre:
   * cuando el prompt excede la ventana el servidor responde HTTP 400 en vez
   * de desplazar el KV. Compactando ~370 tokens de cola al final de un turno,
   * sin el flag fueron 73 reusados / 896 computados / 2158 ms y con
   * `--cache-reuse 256`, 73 / 896 / 2209 ms: la diferencia es ruido.
   */
  cacheReuse?: number;

  /** `--spec-type`: decodificación especulativa (ngram o draft). */
  specType?: string;
  /** `--spec-draft-model`: GGUF del draft para `draft-simple`. */
  specDraftModel?: string;
  /** `--spec-draft-ngl`: capas del draft en GPU. */
  specDraftGpuLayers?: number;
  /** `--spec-ngram-mod-n-match`: longitud del n-grama buscado en ngram-mod. */
  specNgramMatch?: number;
  /** `--spec-ngram-mod-n-min`: drafts mínimos por paso en ngram-mod. */
  specNgramMin?: number;
  /** `--spec-ngram-mod-n-max`: drafts máximos por paso en ngram-mod. */
  specNgramMax?: number;
  /** `-b`: lote lógico máximo del servidor. */
  batchSize?: number;
  /** `-ub`: lote físico máximo del servidor. */
  ubatchSize?: number;
  /** `-t`: hilos de generación. */
  threads?: number;
  /** `--slot-save-path`: carpeta donde aparcar el KV del slot entre turnos. */
  slotSavePath?: string;
  /** Tope de disco (bytes) de todos los slots KV; no es un flag de llama.cpp. */
  kvSlotsMaxBytes?: number;
}

/** Ajustes ya validados y listos para construir argumentos o comparar procesos. */
export interface NormalizedLocalRuntimeTuning {
  jinja: boolean;
  flashAttention: boolean;
  cpuMoeLayers?: number;
  cacheTypeK?: string;
  cacheTypeV?: string;
  tensorSplit?: string;
  cacheReuse: number;
  specType?: string;
  specDraftModel?: string;
  specDraftGpuLayers?: number;
  specNgramMatch?: number;
  specNgramMin?: number;
  specNgramMax?: number;
  batchSize?: number;
  ubatchSize?: number;
  threads?: number;
  slotSavePath?: string;
  kvSlotsMaxBytes: number;
}

export interface LocalRuntimeStatus {
  state: 'stopped' | 'starting' | 'running' | 'stopping' | 'error';
  model?: string;
  modelPath?: string;
  context?: number;
  gpuLayers?: number;
  port?: number;
  baseUrl?: string;
  pid?: number;
  error?: string;
  logs?: string;
  binary?: string;
  /** Ajustes con los que se arrancó el proceso actual. */
  jinja?: boolean;
  flashAttention?: boolean;
  cpuMoeLayers?: number;
  cacheTypeK?: string;
  cacheTypeV?: string;
  tensorSplit?: string;
  cacheReuse?: number;
  specType?: string;
  /** GGUF del draft cargado para especulación. */
  specDraftModel?: string;
  specDraftGpuLayers?: number;
  specNgramMatch?: number;
  specNgramMin?: number;
  specNgramMax?: number;
  batchSize?: number;
  ubatchSize?: number;
  threads?: number;
  slotSavePath?: string;
  kvSlotsMaxBytes?: number;
  /** Estado del aparcado que arma el servidor; el manager no lo calcula. */
  kv?: KvRuntimeStats;
  /** Tokens por paso y aceptación del draft en el último turno. */
  spec?: SpecRuntimeStats | null;
}

/**
 * Lo que la especulación aportó en el último turno, medido con los contadores
 * acumulados de `/metrics` del llama-server (`--metrics`): con `--parallel 1`
 * el delta entre el arranque y el fin de la generación es de ese turno.
 */
export interface SpecRuntimeStats {
  tokens: number;
  decodeSteps: number;
  /** Tokens generados por paso de decode; `null` si no hubo pasos. */
  tokensPerStep: number | null;
  draftTokens: number;
  draftAccepted: number;
  /** Aceptación del draft en porcentaje; `null` sin propuestas. */
  acceptancePct: number | null;
  at: number;
}

export interface LocalRuntimeResult extends LocalRuntimeStatus {
  success: boolean;
}

type SpawnFn = (command: string, args: string[], options: Record<string, unknown>) => ChildProcess;

interface RuntimeDeps {
  spawn: SpawnFn;
  fetch: typeof fetch;
  findBinaries: () => LlamaBinaries;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  timeoutMs: number;
  pollMs: number;
  stopTimeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_POLL_MS = 500;
const DEFAULT_STOP_TIMEOUT_MS = 15_000;

/** Tipos de caché KV que entiende la build instalada (`-ctk/-ctv`). */
export const KV_CACHE_TYPES = [
  'f32',
  'f16',
  'bf16',
  'f8_e4m3',
  'q8_0',
  'q5_1',
  'q5_0',
  'q4_1',
  'q4_0',
  'iq4_nl',
] as const;

/** Tipos de caché KV que no son de coma flotante: exigen flash-attn. */
export const QUANTIZED_KV_TYPES = new Set<string>([
  'f8_e4m3',
  'q8_0',
  'q5_1',
  'q5_0',
  'q4_1',
  'q4_0',
  'iq4_nl',
]);

/** Tipos de especulación que entiende la build instalada (`--spec-type`). */
export const SPEC_TYPES = [
  'none',
  'draft-simple',
  'draft-eagle3',
  'draft-mtp',
  'draft-dflash',
  'draft-dspark',
  'ngram-simple',
  'ngram-map-k',
  'ngram-map-k4v',
  'ngram-mod',
  'ngram-cache',
] as const;

const BATCH_MAX = 8_192;
const THREADS_MAX = 128;
const NGRAM_MAX = 128;

/**
 * Valida y completa los ajustes. Jinja y flash attention van activos por
 * defecto: sin ellos un MoE grande pierde tool calling o no arranca con caché
 * cuantizada, que es justo lo que el usuario no quiere descubrir al cargar.
 */
export function normalizeLocalRuntimeTuning(
  input: LocalRuntimeTuning = {}
): NormalizedLocalRuntimeTuning {
  const jinja = input.jinja !== false;
  const flashAttention = input.flashAttention !== false;
  const rawMoe = input.cpuMoeLayers;
  const cpuMoeLayers =
    rawMoe === undefined || rawMoe === null || String(rawMoe).trim() === ''
      ? undefined
      : Math.round(Number(rawMoe));
  if (
    cpuMoeLayers !== undefined &&
    (!Number.isFinite(cpuMoeLayers) || cpuMoeLayers < 0 || cpuMoeLayers > 999)
  ) {
    throw new Error('Capas MoE en CPU inválidas (0–999)');
  }

  const readCacheType = (value: unknown, label: string): string | undefined => {
    const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!raw) return undefined;
    if (!(KV_CACHE_TYPES as readonly string[]).includes(raw)) {
      throw new Error(`${label} inválida (${KV_CACHE_TYPES.join(', ')})`);
    }
    return raw;
  };
  const cacheTypeK = readCacheType(input.cacheTypeK, 'Caché KV de claves');
  const cacheTypeV = readCacheType(input.cacheTypeV, 'Caché KV de valores');

  const tensorSplitRaw = typeof input.tensorSplit === 'string' ? input.tensorSplit.trim() : '';
  if (tensorSplitRaw && !/^\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?){0,15}$/.test(tensorSplitRaw)) {
    throw new Error('tensor-split inválido (proporciones por GPU, por ejemplo 1,1)');
  }

  // Sin valor se usa 256 (el default del binario es 0). Ver la nota del
  // campo `cacheReuse`: con la build medida el flag no cambia la caché real,
  // pero se manda explícito para que el ajuste quede visible y persistido.
  const rawCacheReuse = input.cacheReuse;
  const cacheReuse =
    rawCacheReuse === undefined || rawCacheReuse === null || String(rawCacheReuse).trim() === ''
      ? 256
      : Math.round(Number(rawCacheReuse));
  if (!Number.isFinite(cacheReuse) || cacheReuse < 0 || cacheReuse > 8192) {
    throw new Error('cache-reuse inválido (0–8192 tokens)');
  }

  const readInt = (value: unknown, label: string, max: number): number | undefined => {
    if (value === undefined || value === null || String(value).trim() === '') return undefined;
    const number = Math.round(Number(value));
    if (!Number.isFinite(number) || number < 1 || number > max) {
      throw new Error(`${label} inválido (1–${max})`);
    }
    return number;
  };
  const specDraftModelRaw =
    typeof input.specDraftModel === 'string' ? input.specDraftModel.trim() : '';
  if (
    specDraftModelRaw &&
    (specDraftModelRaw.length > 500 ||
      /[\u0000-\u001f]/.test(specDraftModelRaw) ||
      !/\.gguf$/i.test(specDraftModelRaw))
  ) {
    throw new Error('Modelo draft inválido (ruta a un .gguf)');
  }
  const specDraftGpuLayers = readInt(input.specDraftGpuLayers, 'spec-draft-ngl', 999);
  if (specDraftGpuLayers !== undefined && !specDraftModelRaw) {
    throw new Error('spec-draft-ngl requiere --spec-draft-model');
  }
  const batchSize = readInt(input.batchSize, 'batch-size', BATCH_MAX);
  const ubatchSize = readInt(input.ubatchSize, 'ubatch-size', BATCH_MAX);
  if (batchSize !== undefined && ubatchSize !== undefined && ubatchSize > batchSize) {
    throw new Error('ubatch-size no puede superar batch-size');
  }
  const threads = readInt(input.threads, 'threads', THREADS_MAX);
  const slotSavePathRaw = typeof input.slotSavePath === 'string' ? input.slotSavePath.trim() : '';
  if (slotSavePathRaw && (slotSavePathRaw.length > 500 || /[\u0000-\u001f]/.test(slotSavePathRaw))) {
    throw new Error('slot-save-path inválido');
  }
  const specNgramMatch = readInt(input.specNgramMatch, 'ngram-mod n-match', NGRAM_MAX);
  const specNgramMin = readInt(input.specNgramMin, 'ngram-mod n-min', NGRAM_MAX);
  const specNgramMax = readInt(input.specNgramMax, 'ngram-mod n-max', NGRAM_MAX);
  if (specNgramMin !== undefined && specNgramMax !== undefined && specNgramMin > specNgramMax) {
    throw new Error('ngram-mod n-min no puede superar n-max');
  }
  const specTypeRaw = typeof input.specType === 'string' ? input.specType.trim().toLowerCase() : '';
  const specTypes = specTypeRaw
    ? [...new Set(specTypeRaw.split(',').map((type) => type.trim()).filter(Boolean))]
    : [];
  const unknownSpec = specTypes.find((type) => !(SPEC_TYPES as readonly string[]).includes(type));
  if (unknownSpec) {
    throw new Error(`spec-type inválido (${unknownSpec}); usá ${SPEC_TYPES.join(', ')}`);
  }

  const rawKvCap = input.kvSlotsMaxBytes;
  const kvSlotsMaxBytes =
    rawKvCap === undefined || rawKvCap === null || String(rawKvCap).trim() === ''
      ? KV_SLOTS_MAX_TOTAL_BYTES
      : Math.round(Number(rawKvCap));
  if (
    !Number.isFinite(kvSlotsMaxBytes) ||
    kvSlotsMaxBytes < KV_SLOTS_MIN_TOTAL_BYTES ||
    kvSlotsMaxBytes > KV_SLOTS_MAX_TOTAL_LIMIT
  ) {
    throw new Error('Tope KV inválido (1 MiB–1 TiB)');
  }

  const quantized = [cacheTypeK, cacheTypeV].some((type) => !!type && QUANTIZED_KV_TYPES.has(type));
  if (quantized && !flashAttention) {
    throw new Error('La caché KV cuantizada requiere flash-attn');
  }

  return {
    jinja,
    flashAttention,
    ...(cpuMoeLayers ? { cpuMoeLayers } : {}),
    ...(cacheTypeK ? { cacheTypeK } : {}),
    ...(cacheTypeV ? { cacheTypeV } : {}),
    ...(tensorSplitRaw ? { tensorSplit: tensorSplitRaw } : {}),
    // Sin `--spec-type` el draft queda inerte (el default es `none`): con un
    // modelo draft y ningún tipo pedido se activa draft-simple. Un `none`
    // explícito se respeta y sigue apagando la especulación.
    ...(specTypes.length
      ? { specType: specTypes.join(',') }
      : specDraftModelRaw
        ? { specType: 'draft-simple' }
        : {}),
    ...(specDraftModelRaw ? { specDraftModel: specDraftModelRaw } : {}),
    ...(specDraftGpuLayers ? { specDraftGpuLayers } : {}),
    ...(specNgramMatch ? { specNgramMatch } : {}),
    ...(specNgramMin ? { specNgramMin } : {}),
    ...(specNgramMax ? { specNgramMax } : {}),
    ...(batchSize ? { batchSize } : {}),
    ...(ubatchSize ? { ubatchSize } : {}),
    ...(threads ? { threads } : {}),
    ...(slotSavePathRaw ? { slotSavePath: slotSavePathRaw } : {}),
    cacheReuse,
    kvSlotsMaxBytes,
  };
}

export interface LlamaServerArgsInput extends NormalizedLocalRuntimeTuning {
  modelPath: string;
  context: number;
  gpuLayers: number;
  port: number;
}

/**
 * Argumentos de `llama-server`. El orden es estable para que el proceso se
 * pueda comparar (y reiniciar) cuando cambia cualquier ajuste.
 */
export function buildLlamaServerArgs(input: LlamaServerArgsInput): string[] {
  return [
    '-m',
    input.modelPath,
    '-c',
    String(input.context),
    '-ngl',
    String(input.gpuLayers),
    '--host',
    '127.0.0.1',
    '--port',
    String(input.port),
    '--parallel',
    '1',
    // Contadores de decode y de especulación en /metrics: de ahí salen los
    // tokens por paso y la aceptación que muestra el panel.
    '--metrics',
    // Jinja viene activado por defecto en la build instalada: para apagarlo
    // hace falta el negativo explícito, igual que con flash-attn, que exige
    // valor ('on'|'off'|'auto') y si no se come el argumento siguiente.
    ...(input.jinja ? ['--jinja'] : ['--no-jinja']),
    ...(input.flashAttention ? ['--flash-attn', 'on'] : ['--flash-attn', 'off']),
    ...(input.cpuMoeLayers ? ['--n-cpu-moe', String(input.cpuMoeLayers)] : []),
    ...(input.cacheTypeK ? ['--cache-type-k', input.cacheTypeK] : []),
    ...(input.cacheTypeV ? ['--cache-type-v', input.cacheTypeV] : []),
    ...(input.tensorSplit ? ['--tensor-split', input.tensorSplit] : []),
    ...(input.cacheReuse > 0 ? ['--cache-reuse', String(input.cacheReuse)] : []),
    ...(input.batchSize ? ['--batch-size', String(input.batchSize)] : []),
    ...(input.ubatchSize ? ['--ubatch-size', String(input.ubatchSize)] : []),
    ...(input.threads ? ['--threads', String(input.threads)] : []),
    ...(input.specType ? ['--spec-type', input.specType] : []),
    ...(input.specDraftModel ? ['--spec-draft-model', input.specDraftModel] : []),
    ...(input.specDraftModel && input.specDraftGpuLayers
      ? ['--spec-draft-ngl', String(input.specDraftGpuLayers)]
      : []),
    ...(input.specNgramMatch ? ['--spec-ngram-mod-n-match', String(input.specNgramMatch)] : []),
    ...(input.specNgramMin ? ['--spec-ngram-mod-n-min', String(input.specNgramMin)] : []),
    ...(input.specNgramMax ? ['--spec-ngram-mod-n-max', String(input.specNgramMax)] : []),
    ...(input.slotSavePath ? ['--slot-save-path', input.slotSavePath] : []),
  ];
}

/**
 * Busca `llama-server` y `llama-cli` dentro del runtime gestionado y en PATH.
 * Prefiere server: el CLI de una sola pasada no sirve para chat multi-turno.
 */
export function findLlamaBinaries(
  runtimeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform
): LlamaBinaries {
  const serverNames = platform === 'win32' ? ['llama-server.exe', 'llama-server'] : ['llama-server'];
  const cliNames = platform === 'win32' ? ['llama-cli.exe', 'llama-cli'] : ['llama-cli'];
  const result: LlamaBinaries = {};

  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!result.server && serverNames.includes(entry.name)) result.server = full;
      if (!result.cli && cliNames.includes(entry.name)) result.cli = full;
    }
  };
  walk(runtimeDir, 0);

  const dirs = String(env.PATH || env.Path || '')
    .split(path.delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean);
  for (const dir of dirs) {
    for (const name of serverNames) {
      if (!result.server && fs.existsSync(path.join(dir, name))) result.server = path.join(dir, name);
    }
    for (const name of cliNames) {
      if (!result.cli && fs.existsSync(path.join(dir, name))) result.cli = path.join(dir, name);
    }
  }
  return result;
}

function tail(value: string, max = 4_000): string {
  return value.length > max ? `…${value.slice(-max)}` : value;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('No se pudo reservar un puerto'))));
    });
  });
}

function sameTuning(
  current: LocalRuntimeStatus,
  tuning: NormalizedLocalRuntimeTuning
): boolean {
  return (
    current.jinja === tuning.jinja &&
    current.flashAttention === tuning.flashAttention &&
    (current.cpuMoeLayers ?? undefined) === tuning.cpuMoeLayers &&
    (current.cacheTypeK ?? undefined) === tuning.cacheTypeK &&
    (current.cacheTypeV ?? undefined) === tuning.cacheTypeV &&
    (current.tensorSplit ?? undefined) === tuning.tensorSplit &&
    (current.cacheReuse ?? undefined) === tuning.cacheReuse &&
    (current.specType ?? undefined) === tuning.specType &&
    (current.specDraftModel ?? undefined) === tuning.specDraftModel &&
    (current.specDraftGpuLayers ?? undefined) === tuning.specDraftGpuLayers &&
    (current.specNgramMatch ?? undefined) === tuning.specNgramMatch &&
    (current.specNgramMin ?? undefined) === tuning.specNgramMin &&
    (current.specNgramMax ?? undefined) === tuning.specNgramMax &&
    (current.batchSize ?? undefined) === tuning.batchSize &&
    (current.ubatchSize ?? undefined) === tuning.ubatchSize &&
    (current.threads ?? undefined) === tuning.threads &&
    (current.slotSavePath ?? undefined) === tuning.slotSavePath
  );
}

type LocalRuntimeStartOptions = {
  modelPath: string;
  modelName?: string;
  context?: number;
  gpuLayers?: number;
  port?: number;
} & LocalRuntimeTuning;

/**
 * Guardar o restaurar un slot de varios GB en un disco lento puede pasar de
 * 30 s; abortar a mitad deja el `.bin` truncado y el restore siguiente falla.
 */
export const SLOT_ACTION_TIMEOUT_MS = 120_000;

export class LocalLlamaRuntimeManager {
  private readonly deps: RuntimeDeps;
  private child: ChildProcess | null = null;
  private busy = false;
  /** Puerta entre generaciones y operaciones de slot (ver `acquireSlotLock`). */
  private gate: Promise<void> = Promise.resolve();
  /** Saves/restores de slot en vuelo: `doStop` los espera antes de matar. */
  private readonly slotActions = new Set<Promise<unknown>>();
  /** Secuencia de temporales de save: dos guardados no comparten archivo. */
  private slotSaveSeq = 0;
  private status: LocalRuntimeStatus = { state: 'stopped' };

  constructor(deps: Partial<RuntimeDeps> = {}) {
    this.deps = {
      spawn: spawn as SpawnFn,
      fetch,
      findBinaries: () => findLlamaBinaries(path.join(process.cwd(), 'runtime', 'llama')),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      timeoutMs: DEFAULT_TIMEOUT_MS,
      pollMs: DEFAULT_POLL_MS,
      stopTimeoutMs: DEFAULT_STOP_TIMEOUT_MS,
      ...deps,
    };
  }

  getStatus(): LocalRuntimeStatus {
    return { ...this.status };
  }

  getAvailability(): { available: boolean; server?: string; cli?: string } {
    const binaries = this.deps.findBinaries();
    return {
      available: Boolean(binaries.server),
      ...(binaries.server ? { server: binaries.server } : {}),
      ...(binaries.cli ? { cli: binaries.cli } : {}),
    };
  }

  async start(options: LocalRuntimeStartOptions): Promise<LocalRuntimeResult> {
    if (this.busy) return this.failure('Hay otra operación del runtime en curso');
    this.busy = true;
    try {
      return await this.doStart(options);
    } catch (error: any) {
      return this.failure(error?.message || 'No se pudo arrancar llama.cpp');
    } finally {
      this.busy = false;
    }
  }

  async stop(): Promise<LocalRuntimeResult> {
    if (this.busy) return this.failure('Hay otra operación del runtime en curso');
    this.busy = true;
    try {
      return await this.doStop();
    } catch (error: any) {
      return this.failure(error?.message || 'No se pudo detener llama.cpp');
    } finally {
      this.busy = false;
    }
  }

  private failure(error: string): LocalRuntimeResult {
    this.status = { ...this.status, state: 'error', error };
    return { success: false, ...this.status };
  }

  private async doStart(options: LocalRuntimeStartOptions): Promise<LocalRuntimeResult> {
    const modelPath = path.resolve(String(options.modelPath || ''));
    if (!modelPath || !fs.existsSync(modelPath) || !/\.gguf$/i.test(modelPath)) {
      throw new Error('Modelo GGUF no encontrado');
    }
    const context = Math.round(Number(options.context) || 8_192);
    if (!Number.isInteger(context) || context < 512 || context > 1_048_576) {
      throw new Error('Contexto inválido (512–1048576)');
    }
    const gpuLayers = Math.round(Number(options.gpuLayers ?? 99));
    if (!Number.isFinite(gpuLayers) || gpuLayers < 0 || gpuLayers > 999) {
      throw new Error('Capas GPU inválidas (0–999)');
    }
    const tuning = normalizeLocalRuntimeTuning(options);
    // La carpeta de slots tiene que existir antes de lanzar el servidor: el flag
    // no la crea y un save fallaría al escribir.
    if (tuning.slotSavePath) {
      const dir = path.resolve(tuning.slotSavePath);
      fs.mkdirSync(dir, { recursive: true });
      tuning.slotSavePath = dir;
    }
    if (tuning.specDraftModel) {
      const draft = path.resolve(tuning.specDraftModel);
      if (!fs.existsSync(draft)) throw new Error(`Modelo draft no encontrado: ${draft}`);
      tuning.specDraftModel = draft;
    }

    const current = this.status;
    if (
      current.state === 'running' &&
      current.modelPath === modelPath &&
      current.context === context &&
      current.gpuLayers === gpuLayers &&
      sameTuning(current, tuning) &&
      this.child
    ) {
      return { success: true, ...this.status };
    }

    await this.doStop();

    const binaries = this.deps.findBinaries();
    if (!binaries.server) {
      throw new Error(
        'No se encontró llama-server. Descarga el runtime de llama.cpp desde Commander o instálalo en el PATH.'
      );
    }

    const port = Number(options.port) > 0 ? Math.round(Number(options.port)) : await freePort();
    this.status = {
      state: 'starting',
      model: options.modelName || path.basename(modelPath),
      modelPath,
      context,
      gpuLayers,
      port,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      binary: binaries.server,
      ...tuning,
    };

    const args = buildLlamaServerArgs({ modelPath, context, gpuLayers, port, ...tuning });
    const child = this.deps.spawn(binaries.server, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    let logs = '';
    const append = (chunk: Buffer | string) => {
      logs = tail(`${logs}${String(chunk)}`);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    let spawnError: Error | null = null;
    child.once('error', (error) => {
      spawnError = error;
      append(String(error?.message || error));
    });
    child.once('exit', (code, signal) => {
      if (this.status.state === 'starting') {
        this.status = {
          ...this.status,
          state: 'error',
          error: `llama-server terminó antes de cargar el modelo (código ${code ?? '?'}${signal ? `, ${signal}` : ''})`,
          logs,
        };
      } else if (this.status.state === 'running' || this.status.state === 'stopping') {
        this.status = { ...this.status, state: 'stopped' };
      }
      if (this.child === child) this.child = null;
    });

    const deadline = this.deps.now() + this.deps.timeoutMs;
    while (this.deps.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) {
        throw new Error(`llama-server terminó antes de estar listo: ${tail(logs)}`);
      }
      try {
        const response = await this.deps.fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(1_000),
        });
        if (response.ok) {
          await response.body?.cancel().catch(() => {});
          this.status = {
            ...this.status,
            state: 'running',
            pid: child.pid,
          };
          return { success: true, ...this.status };
        }
        await response.body?.cancel().catch(() => {});
      } catch {
        /* todavía cargando */
      }
      await this.deps.sleep(this.deps.pollMs);
    }

    try {
      child.kill();
    } catch {
      /* ya terminó */
    }
    throw new Error(
      `llama-server no respondió en ${Math.round(this.deps.timeoutMs / 1000)} s. ${tail(logs)}`
    );
  }

  private async doStop(): Promise<LocalRuntimeResult> {
    const child = this.child;
    if (!child) {
      this.status = { state: 'stopped' };
      return { success: true, ...this.status };
    }
    // Matar llama-server a mitad de un save del KV deja el `.bin` truncado y el
    // cliente que lo pidió colgado hasta su timeout. Se marca `stopping` para
    // que ningún save nuevo arranque y se espera a los que ya están en vuelo.
    this.status = { ...this.status, state: 'stopping' };
    await this.settleSlotActions();
    // El listener se registra antes del kill: en Windows el proceso puede
    // emitir `exit` de forma síncrona y `once()` llegaría tarde.
    const exited = new Promise<boolean>((resolve) => {
      if (child.exitCode !== null) return resolve(true);
      child.once('exit', () => resolve(true));
    });
    try {
      child.kill();
    } catch {
      /* puede haber terminado entre la comprobación y el kill */
    }
    const timeout = this.deps.sleep(this.deps.stopTimeoutMs).then(() => false);
    const didExit = await Promise.race([exited, timeout]);
    if (!didExit) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* sin más opciones portables */
      }
    }
    if (this.child === child) this.child = null;
    this.status = { state: 'stopped' };
    return { success: true, ...this.status };
  }

  /** Espera a que terminen los saves/restores de slot que ya están en vuelo. */
  private async settleSlotActions(): Promise<void> {
    while (this.slotActions.size > 0) {
      await Promise.allSettled([...this.slotActions]);
    }
  }

  async saveSlot(filename: string): Promise<LocalRuntimeSlotResult> {
    return this.slotAction('save', filename);
  }

  /**
   * Save con la puerta ya tomada por la generación que lo pide: no la vuelve a
   * pedir y corre antes de que otra generación pueda empezar.
   */
  async saveSlotHeld(filename: string): Promise<LocalRuntimeSlotResult> {
    if (this.busy) return { success: false, error: 'Hay otra operación del runtime en curso' };
    return this.slotActionHeld('save', filename);
  }

  async restoreSlot(filename: string): Promise<LocalRuntimeSlotResult> {
    return this.slotAction('restore', filename);
  }

  /**
   * Puerta entre generaciones y operaciones de slot: mientras una generación
   * corre, save/restore esperan a que libere en vez de tocar el KV a la vez.
   */
  private async acquireSlotLock(): Promise<() => void> {
    const previous = this.gate;
    let release!: () => void;
    this.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
    };
  }

  /** Marca el inicio de una generación; la función devuelta la cierra. */
  async beginGeneration(): Promise<() => void> {
    return this.acquireSlotLock();
  }

  /**
   * `POST /slots/0?action=save|restore` de llama-server. El runtime tiene que
   * haber arrancado con `--slot-save-path`; el nombre se aplana antes de usarlo.
   */
  private async slotAction(
    action: 'save' | 'restore',
    filename: string
  ): Promise<LocalRuntimeSlotResult> {
    if (this.busy) return { success: false, error: 'Hay otra operación del runtime en curso' };
    const release = await this.acquireSlotLock();
    try {
      // El arranque o la parada pudieron empezar mientras se esperaba la puerta.
      if (this.busy) return { success: false, error: 'Hay otra operación del runtime en curso' };
      return await this.slotActionHeld(action, filename);
    } finally {
      release();
    }
  }

  /** Cuerpo de `POST /slots/0`; el llamador ya tiene la puerta tomada. */
  private async slotActionHeld(
    action: 'save' | 'restore',
    filename: string
  ): Promise<LocalRuntimeSlotResult> {
    const status = this.status;
    if (status.state !== 'running' || !status.port) {
      return { success: false, error: 'El runtime no está cargado' };
    }
    if (!status.slotSavePath) {
      return { success: false, error: 'El runtime no arrancó con --slot-save-path' };
    }
    const name = slotFileName(filename);
    if (!name) {
      return { success: false, error: 'Nombre de slot inválido (letras, números, . _ -)' };
    }
    // Se registra antes de tocar la red: `doStop` espera estos saves/restores
    // en vez de matar llama-server a mitad del archivo.
    const task = this.requestSlotAction(action, name, status.port, status.slotSavePath);
    this.slotActions.add(task);
    try {
      return await task;
    } finally {
      this.slotActions.delete(task);
    }
  }

  /**
   * Nombre del temporal donde escribe el save. No termina en `.bin` para que
   * la poda y el restore nunca lo confundan con el slot de una conversación.
   */
  private temporarySlotName(name: string): string {
    this.slotSaveSeq += 1;
    return `${name}.${process.pid}-${this.slotSaveSeq}.tmp`;
  }

  /** Renombra el temporal al nombre definitivo; false si no se pudo. */
  private commitSlotSave(temporaryPath: string, targetPath: string): boolean {
    try {
      fs.renameSync(temporaryPath, targetPath);
      return true;
    } catch {
      // Windows no reemplaza un destino bloqueado: se quita y se reintenta una vez.
      removeFile(targetPath);
      try {
        fs.renameSync(temporaryPath, targetPath);
        return true;
      } catch {
        removeFile(temporaryPath);
        return false;
      }
    }
  }

  /** Petición `POST /slots/0` ya validada; el llamador la registra en vuelo. */
  private async requestSlotAction(
    action: 'save' | 'restore',
    name: string,
    port: number,
    slotSavePath: string
  ): Promise<LocalRuntimeSlotResult> {
    const saving = action === 'save';
    const targetPath = path.join(slotSavePath, name);
    // El save escribe en un temporal y se renombra al terminar: un timeout o un
    // cierre brusco jamás deja un `.bin` parcial con el nombre de la conversación.
    const requestName = saving ? this.temporarySlotName(name) : name;
    const temporaryPath = path.join(slotSavePath, requestName);
    try {
      const response = await this.deps.fetch(
        `http://127.0.0.1:${port}/slots/0?action=${action}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: requestName }),
          signal: AbortSignal.timeout(SLOT_ACTION_TIMEOUT_MS),
        }
      );
      const detail = await response.text().catch(() => '');
      if (!response.ok) {
        if (saving) removeFile(temporaryPath);
        return {
          success: false,
          error: `llama-server HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`,
        };
      }
      let body: any = null;
      try {
        body = detail ? JSON.parse(detail) : null;
      } catch {
        /* respuesta sin JSON: sin tokens, el siguiente turno volverá a guardar */
      }
      const tokens =
        typeof body?.n_saved === 'number'
          ? body.n_saved
          : typeof body?.n_restored === 'number'
            ? body.n_restored
            : undefined;
      if (saving && !this.commitSlotSave(temporaryPath, targetPath)) {
        return { success: false, error: `No se pudo renombrar el slot ${name}` };
      }
      return {
        success: true,
        path: targetPath,
        ...(tokens === undefined ? {} : { tokens }),
      };
    } catch (error: any) {
      if (saving) removeFile(temporaryPath);
      return { success: false, error: error?.message || `No se pudo ${action} el slot` };
    }
  }
}

export interface LocalRuntimeSlotResult {
  success: boolean;
  path?: string;
  /** Tokens que tenía el slot al guardar/restaurar (`n_saved`/`n_restored`). */
  tokens?: number;
  error?: string;
}

/** Borra un archivo de slot sin romper si llama-server todavía lo tiene abierto. */
function removeFile(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* queda el temporal: nunca ocupa el nombre de la conversación */
  }
}

/**
 * Nombre de archivo de slot: plano y seguro. `path.basename` corta cualquier
 * separador antes de validar, así que `../x` o `a/b` no llegan a la carpeta.
 */
export function slotFileName(value: unknown): string | null {
  const base = typeof value === 'string' ? path.basename(value.trim().replace(/\\/g, '/')) : '';
  if (!base || base.length > 120 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(base)) return null;
  return base;
}

export function localModelPath(root: string, filename: unknown): string | null {
  const base = path.basename(String(filename || '').replace(/\\/g, '/'));
  if (!base || base === '.' || base === '..' || !/\.gguf$/i.test(base)) return null;
  return path.join(root, base);
}
