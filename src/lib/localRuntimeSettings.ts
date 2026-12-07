/**
 * Persistencia de los ajustes del runtime nativo de llama.cpp.
 *
 * Vive en `.commander/local-runtime.json` (ignorado por git), igual que
 * `permissions.json`. Los valores se sanean al leer: una entrada vieja o
 * corrupta no debe impedir arrancar el modelo, sólo perder el ajuste inválido.
 */
import fs from 'node:fs';
import path from 'node:path';
import { KV_SLOTS_MAX_TOTAL_LIMIT, KV_SLOTS_MIN_TOTAL_BYTES } from './localKvSlots';
import {
  KV_CACHE_TYPES,
  QUANTIZED_KV_TYPES,
  SPEC_TYPES,
  normalizeLocalRuntimeTuning,
  type LocalRuntimeTuning,
} from './localLlamaRuntime';

/** Permite aislar tests y despliegues del `.commander` del proyecto. */
export const LOCAL_RUNTIME_SETTINGS_ENV = 'COMMANDER_LOCAL_RUNTIME_SETTINGS';

const SETTINGS_DIR = '.commander';
const SETTINGS_FILE = 'local-runtime.json';

export function localRuntimeSettingsPath(root = process.cwd()): string {
  const override = process.env[LOCAL_RUNTIME_SETTINGS_ENV]?.trim();
  if (override) return path.resolve(override);
  return path.join(root, SETTINGS_DIR, SETTINGS_FILE);
}

/**
 * Carpeta por defecto del aparcado de KV: `kv-slots` junto a los ajustes, que
 * en una instalación normal es `.commander/kv-slots`. Existe para que el tope
 * del panel pode sin que nadie configure `slotSavePath` a mano.
 */
export function localKvSlotsDefaultDir(root = process.cwd()): string {
  return path.join(path.dirname(localRuntimeSettingsPath(root)), 'kv-slots');
}

/** Contexto (tokens) elegido por modelo; sobrevive a un reinicio del runtime. */
export type LocalContextMap = Record<string, number>;

const MIN_CONTEXT = 512;
const MAX_CONTEXT = 1_048_576;

/** Contenido crudo del archivo: los contextos por modelo viven junto a los ajustes. */
function readRawSettings(root = process.cwd()): Record<string, unknown> {
  try {
    const raw = fs.readFileSync(localRuntimeSettingsPath(root), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Deja sólo los modelos con un contexto válido; el resto se descarta en silencio. */
export function sanitizeLocalContextMap(raw: unknown): LocalContextMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const map: LocalContextMap = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const context = Math.round(Number(value));
    if (!name || !Number.isFinite(context) || context < MIN_CONTEXT || context > MAX_CONTEXT) continue;
    map[name] = context;
  }
  return map;
}

export function readLocalContexts(root = process.cwd()): LocalContextMap {
  return sanitizeLocalContextMap(readRawSettings(root).contexts);
}

/** Contexto guardado para un modelo (acepta una ruta o el nombre de archivo). */
export function readLocalContextFor(model: string, root = process.cwd()): number | undefined {
  const name = path.basename(String(model || '').replace(/\\/g, '/'));
  return name ? readLocalContexts(root)[name] : undefined;
}

/**
 * Guarda el contexto de un modelo sin tocar los ajustes del motor ni los de
 * otros modelos. Un fallo de escritura no rompe el arranque: el valor sigue en
 * uso hasta que se cierre el proceso.
 */
export function writeLocalContextFor(model: string, context: number, root = process.cwd()): void {
  const name = path.basename(String(model || '').replace(/\\/g, '/'));
  const value = Math.round(Number(context));
  if (!name || !Number.isFinite(value) || value < MIN_CONTEXT || value > MAX_CONTEXT) return;
  const file = localRuntimeSettingsPath(root);
  try {
    const current = readRawSettings(root);
    const contexts = { ...sanitizeLocalContextMap(current.contexts), [name]: value };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ ...current, contexts }, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* sin permisos de escritura: el contexto vive hasta que se cierre el proceso */
  }
}

const TENSOR_SPLIT_RE = /^\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?){0,15}$/;

/**
 * Deja sólo los ajustes conocidos y válidos. Los que fallan se descartan en
 * silencio: es preferible arrancar con los valores por defecto de ese campo que
 * rechazar todo el archivo.
 */
export function sanitizeLocalRuntimeTuning(raw: unknown): LocalRuntimeTuning {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const tuning: LocalRuntimeTuning = {};
  if (typeof record.jinja === 'boolean') tuning.jinja = record.jinja;
  const reuse = record.cacheReuse;
  if (typeof reuse === 'number' && Number.isFinite(reuse) && reuse >= 0 && reuse <= 8192) {
    tuning.cacheReuse = Math.round(reuse);
  }
  if (typeof record.flashAttention === 'boolean') tuning.flashAttention = record.flashAttention;

  const intIn = (value: unknown, min: number, max: number): number | undefined => {
    const number = Math.round(Number(value));
    return Number.isFinite(number) && number >= min && number <= max ? number : undefined;
  };
  const batchSize = intIn(record.batchSize, 1, 8_192);
  const ubatchSize = intIn(record.ubatchSize, 1, 8_192);
  const threads = intIn(record.threads, 1, 128);
  const specNgramMatch = intIn(record.specNgramMatch, 1, 128);
  const specNgramMin = intIn(record.specNgramMin, 1, 128);
  const specNgramMax = intIn(record.specNgramMax, 1, 128);
  if (batchSize) tuning.batchSize = batchSize;
  if (ubatchSize && (!batchSize || ubatchSize <= batchSize)) tuning.ubatchSize = ubatchSize;
  if (threads) tuning.threads = threads;
  if (specNgramMatch) tuning.specNgramMatch = specNgramMatch;
  if (specNgramMin && (!specNgramMax || specNgramMin <= specNgramMax)) tuning.specNgramMin = specNgramMin;
  if (specNgramMax) tuning.specNgramMax = specNgramMax;
  if (typeof record.specType === 'string') {
    const types = record.specType
      .split(',')
      .map((type) => type.trim().toLowerCase())
      .filter((type) => (SPEC_TYPES as readonly string[]).includes(type));
    const unique = [...new Set(types)];
    if (unique.length) tuning.specType = unique.join(',');
  }

  const specDraftModel =
    typeof record.specDraftModel === 'string' ? record.specDraftModel.trim() : '';
  if (
    specDraftModel &&
    specDraftModel.length <= 500 &&
    !/[\u0000-\u001f]/.test(specDraftModel) &&
    /\.gguf$/i.test(specDraftModel)
  ) {
    tuning.specDraftModel = specDraftModel;
  }
  const specDraftGpuLayers = intIn(record.specDraftGpuLayers, 1, 999);
  if (specDraftGpuLayers && tuning.specDraftModel) tuning.specDraftGpuLayers = specDraftGpuLayers;

  const moe = Number(record.cpuMoeLayers);
  if (Number.isFinite(moe) && moe > 0 && moe <= 999) tuning.cpuMoeLayers = Math.round(moe);

  const cacheType = (value: unknown): string | undefined => {
    const type = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return (KV_CACHE_TYPES as readonly string[]).includes(type) ? type : undefined;
  };
  const cacheTypeK = cacheType(record.cacheTypeK);
  const cacheTypeV = cacheType(record.cacheTypeV);
  const tensorSplit = typeof record.tensorSplit === 'string' ? record.tensorSplit.trim() : '';
  if (tensorSplit && TENSOR_SPLIT_RE.test(tensorSplit)) tuning.tensorSplit = tensorSplit;

  const kvSlotsMaxBytes = intIn(
    record.kvSlotsMaxBytes,
    KV_SLOTS_MIN_TOTAL_BYTES,
    KV_SLOTS_MAX_TOTAL_LIMIT
  );
  if (kvSlotsMaxBytes) tuning.kvSlotsMaxBytes = kvSlotsMaxBytes;

  const slotSavePath = typeof record.slotSavePath === 'string' ? record.slotSavePath.trim() : '';
  if (slotSavePath && slotSavePath.length <= 500 && !/[\u0000-\u001f]/.test(slotSavePath)) {
    tuning.slotSavePath = slotSavePath;
  }

  // llama.cpp rechaza la caché KV cuantizada sin flash-attn: si el archivo trae
  // esa combinación, se conserva el ajuste de atención y se sueltan los tipos.
  const quantized = [cacheTypeK, cacheTypeV].some(
    (type) => !!type && QUANTIZED_KV_TYPES.has(type)
  );
  if (!quantized || tuning.flashAttention !== false) {
    if (cacheTypeK) tuning.cacheTypeK = cacheTypeK;
    if (cacheTypeV) tuning.cacheTypeV = cacheTypeV;
  }
  return tuning;
}

export function readLocalRuntimeTuning(root = process.cwd()): LocalRuntimeTuning {
  try {
    const raw = fs.readFileSync(localRuntimeSettingsPath(root), 'utf8');
    return sanitizeLocalRuntimeTuning(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * Guarda los ajustes normalizados y devuelve lo que quedó persistido. Un fallo
 * de escritura no rompe el arranque: el ajuste sigue vivo en memoria.
 */
export function writeLocalRuntimeTuning(
  tuning: LocalRuntimeTuning,
  root = process.cwd()
): LocalRuntimeTuning {
  const persisted: LocalRuntimeTuning = normalizeLocalRuntimeTuning(
    sanitizeLocalRuntimeTuning(tuning)
  );
  try {
    const file = localRuntimeSettingsPath(root);
    // Los contextos por modelo no son ajustes del motor: se conservan tal cual.
    const contexts = sanitizeLocalContextMap(readRawSettings(root).contexts);
    const payload = Object.keys(contexts).length ? { ...persisted, contexts } : persisted;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* sin permisos de escritura: el ajuste vive hasta que se cierre el proceso */
  }
  return persisted;
}
