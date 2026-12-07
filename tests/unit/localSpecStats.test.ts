import { describe, expect, test } from 'vitest';
import { parseLlamaMetrics, specStatsFromCounters } from '../../src/lib/localSpecStats';

/**
 * Salida real de `llama-server --metrics` tras un turno con `draft-simple`
 * (64 tokens generados, 35 de 57 propuestas aceptadas): sirve de golden para el
 * parseo y para la aritmética que muestra el panel.
 */
const METRICS = `# HELP llamacpp:n_decode_total Number of decode calls performed
# TYPE llamacpp:n_decode_total counter
llamacpp:prompt_tokens_total 62
llamacpp:tokens_predicted_total 64
llamacpp:n_decode_total 31
llamacpp:spec_decode_num_draft_tokens_total 57
llamacpp:spec_decode_num_accepted_tokens_total 35
llamacpp:spec_decode_num_drafts_total 19
llamacpp:requests_processing 0
`;

describe('parseLlamaMetrics', () => {
  test('lee los cuatro contadores de la salida Prometheus', () => {
    expect(parseLlamaMetrics(METRICS)).toEqual({
      decoded: 31,
      predicted: 64,
      drafted: 57,
      accepted: 35,
    });
  });

  test('sin los contadores de especulación no hay medición', () => {
    const sinSpec = METRICS.replace(/^llamacpp:spec_decode.*$/gm, '');
    expect(parseLlamaMetrics(sinSpec)).toBeNull();
  });
});

describe('specStatsFromCounters', () => {
  test('el delta da tokens por paso y aceptación del turno', () => {
    const stats = specStatsFromCounters(
      { decoded: 0, predicted: 0, drafted: 0, accepted: 0 },
      { decoded: 31, predicted: 64, drafted: 57, accepted: 35 },
      7
    );
    expect(stats.tokens).toBe(64);
    expect(stats.decodeSteps).toBe(31);
    expect(stats.tokensPerStep).toBeCloseTo(2.06, 2);
    expect(stats.acceptancePct).toBeCloseTo(61.4, 1);
    expect(stats.at).toBe(7);
  });

  test('descuenta el turno anterior: los contadores son acumulados', () => {
    const stats = specStatsFromCounters(
      { decoded: 10, predicted: 20, drafted: 9, accepted: 4 },
      { decoded: 15, predicted: 30, drafted: 18, accepted: 9 }
    );
    expect(stats.tokens).toBe(10);
    expect(stats.decodeSteps).toBe(5);
    expect(stats.tokensPerStep).toBe(2);
    expect(stats.draftTokens).toBe(9);
    expect(stats.acceptancePct).toBeCloseTo(55.6, 1);
  });

  test('sin draft queda el tok/s pero no hay aceptación', () => {
    const stats = specStatsFromCounters(
      { decoded: 0, predicted: 0, drafted: 0, accepted: 0 },
      { decoded: 12, predicted: 12, drafted: 0, accepted: 0 }
    );
    expect(stats.tokensPerStep).toBe(1);
    expect(stats.acceptancePct).toBeNull();
    expect(stats.draftTokens).toBe(0);
  });
});
