import type { SpecRuntimeStats } from './localLlamaRuntime';

/**
 * Contadores acumulados de `/metrics` del llama-server (`--metrics`). Los usa el
 * servidor para publicar los tokens por paso y la aceptación de la especulación
 * sin leer los logs del proceso.
 */
export interface LlamaMetricCounters {
  decoded: number;
  predicted: number;
  drafted: number;
  accepted: number;
}

const METRIC_COUNTERS: Array<[keyof LlamaMetricCounters, string]> = [
  ['decoded', 'n_decode_total'],
  ['predicted', 'tokens_predicted_total'],
  ['drafted', 'spec_decode_num_draft_tokens_total'],
  ['accepted', 'spec_decode_num_accepted_tokens_total'],
];

/** Extrae los contadores del texto Prometheus; `null` si falta alguno. */
export function parseLlamaMetrics(text: string): LlamaMetricCounters | null {
  const counters: LlamaMetricCounters = { decoded: 0, predicted: 0, drafted: 0, accepted: 0 };
  for (const [key, name] of METRIC_COUNTERS) {
    const match = text.match(new RegExp(`^llamacpp:${name}\\s+([0-9.eE+-]+)\\s*$`, 'm'));
    const value = match ? Number(match[1]) : NaN;
    if (!Number.isFinite(value)) return null;
    counters[key] = value;
  }
  return counters;
}

/**
 * Diferencia entre dos lecturas: con `--parallel 1` el delta es del turno.
 * `tokensPerStep` es lo que explica el tok/s (tokens por iteración de decode) y
 * `acceptancePct` sale de las propuestas del draft, no del texto generado.
 */
export function specStatsFromCounters(
  before: LlamaMetricCounters,
  after: LlamaMetricCounters,
  at = Date.now()
): SpecRuntimeStats {
  const tokens = Math.max(0, after.predicted - before.predicted);
  const decodeSteps = Math.max(0, after.decoded - before.decoded);
  const draftTokens = Math.max(0, after.drafted - before.drafted);
  const draftAccepted = Math.max(0, after.accepted - before.accepted);
  return {
    tokens,
    decodeSteps,
    tokensPerStep: decodeSteps > 0 ? tokens / decodeSteps : null,
    draftTokens,
    draftAccepted,
    acceptancePct: draftTokens > 0 ? (draftAccepted / draftTokens) * 100 : null,
    at,
  };
}
