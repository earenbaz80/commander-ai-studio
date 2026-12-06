/**
 * Arranque local-first: si hay un servidor local levantado, se preselecciona su
 * modelo; si no, queda el default de la app (Gemini).
 *
 * Reglas:
 *  - Sólo actúa una vez por navegador (flag en `localStorage`): una elección
 *    posterior del usuario no se revierte.
 *  - Sólo cambia la selección si sigue siendo el default (o no hay ninguna).
 *    Un modelo elegido a propósito nunca se pisa.
 *  - Sólo cuenta un servidor que respondió ahora. Los modelos de la caché
 *    (`cached: true`) quedan listados en el selector pero no se preseleccionan:
 *    la app arrancaría apuntando a un servidor apagado.
 *  - Si la sonda falla (sin servidor todavía, sin red, sin `/api/models/live`),
 *    no se marca el flag y se reintenta en el próximo arranque.
 */
import type { LiveCatalog } from '../data/catalog';
import type { LocalRuntimeStatus } from '../lib/localLlamaRuntime';
import { DEFAULT_MODEL } from './defaultModel';

export const LOCAL_FIRST_KEY = 'ai_studio_local_first_v1';
const SELECTED_MODEL_KEY = 'ai_studio_selected_model';
const PROBE_TIMEOUT_MS = 4_000;

/**
 * Orden de preferencia. LM Studio primero porque puede cargar el modelo solo y
 * el host local es el de este equipo; Ollama después; Strata al final porque
 * sólo sirve si ya tiene un modelo cargado.
 */
const LOCAL_PROVIDERS = ['lmstudio', 'ollama', 'strata-local'] as const;

/** Elige el primer modelo de un servidor local realmente disponible. */
export function pickLocalModel(live: LiveCatalog | null | undefined): string | null {
  if (!live || !Array.isArray(live.models)) return null;
  const statuses = live.providers || {};

  for (const provider of LOCAL_PROVIDERS) {
    const status = statuses[provider];
    // `available` puede ser true con la lista de la caché: eso no es un
    // servidor levantado y no debe ganar la preselección.
    if (!status || status.available !== true || status.cached === true) continue;
    if (provider === 'strata-local' && status.loaded === false) continue;

    const model = live.models.find(
      (entry) => entry.provider === provider && typeof entry.id === 'string' && entry.id.length > 0
    );
    if (model?.id) return model.id;
  }

  return null;
}

/**
 * Modelo GGUF que el runtime de llama.cpp tiene cargado ahora. Se arranca desde
 * el panel de modelos locales, no desde LM Studio/Ollama, así que se consulta
 * aparte.
 *
 * El id lo manda el catálogo: un id inventado (`local/<archivo>`) puede no
 * existir en el selector si el archivo vive en otra ruta o el nombre no
 * coincide. Se busca la entrada real por nombre de archivo; sólo sin catálogo
 * se usa el id canónico como último recurso.
 */
export function pickLocalGgufModel(
  status: LocalRuntimeStatus | null | undefined,
  live?: LiveCatalog | null
): string | null {
  if (!status || status.state !== 'running') return null;
  const name = typeof status.model === 'string' ? status.model.trim() : '';
  const base = name.split(/[\\/]/).pop();
  if (!base) return null;

  const catalog = Array.isArray(live?.models) ? live.models : [];
  const localEntries = catalog.filter(
    (entry) => entry.provider === 'local' || String(entry.id || '').startsWith('local/')
  );
  const sameFile = (id: unknown) =>
    String(id || '')
      .split(/[\\/]/)
      .pop()
      ?.toLowerCase() === base.toLowerCase();
  const match = localEntries.find((entry) => sameFile(entry.id));
  if (match?.id) return match.id;

  // Sin catálogo (la sonda falló) el nombre del archivo es la única pista y el
  // id canónico es el que usaría `/api/models/live`. Con catálogo conocido y
  // sin entrada para este archivo, no se preselecciona algo fuera del selector.
  return live ? null : `local/${base}`;
}

/** Lee la selección guardada; acepta el string plano y el JSON de `saveToStorage`. */
function savedSelection(): string | null {
  try {
    const raw = localStorage.getItem(SELECTED_MODEL_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === 'string' ? parsed : null;
    } catch {
      return raw;
    }
  } catch {
    return null;
  }
}

/**
 * Sonda de arranque. Devuelve el modelo local a preseleccionar, o `null` si no
 * corresponde cambiar nada. No escribe la selección: eso lo hace el store, que
 * es el dueño del estado y de su persistencia.
 */
export async function probeLocalFirstModel(
  fetcher: typeof fetch | undefined = typeof fetch === 'function' ? fetch : undefined
): Promise<string | null> {
  try {
    if (localStorage.getItem(LOCAL_FIRST_KEY)) return null;

    const saved = savedSelection();
    if (saved && saved !== DEFAULT_MODEL) {
      // El usuario ya eligió: no se vuelve a sondear nunca.
      localStorage.setItem(LOCAL_FIRST_KEY, '1');
      return null;
    }

    if (!fetcher) return null;

    // Las dos sondas en paralelo: la del catálogo vivo (LM Studio/Ollama/Strata)
    // y la del runtime GGUF, que vive en otro endpoint.
    const json = async <T,>(url: string): Promise<T | null> => {
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(PROBE_TIMEOUT_MS)
          : undefined;
        const res = await fetcher(url, signal ? { signal } : undefined);
        if (!res?.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      }
    };
    const [live, runtime] = await Promise.all([
      json<LiveCatalog>('/api/models/live'),
      json<LocalRuntimeStatus>('/api/local-models/runtime'),
    ]);

    // Alguna sonda respondió: aunque no haya ningún local, no se repite en cada
    // arranque. Si las dos fallaron, el flag no se toca y se reintenta.
    if (!live && !runtime) return null;
    localStorage.setItem(LOCAL_FIRST_KEY, '1');
    return pickLocalModel(live) ?? pickLocalGgufModel(runtime, live);
  } catch {
    return null;
  }
}
