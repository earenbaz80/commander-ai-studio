/**
 * Panel de modelos locales: al bajar el contexto a 8K el reparto de expertos se
 * recalcula (una capa más en GPU) y el arranque no lleva un --n-cpu-moe viejo.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LocalModelHubPanel } from '../../src/components/LocalModelHubPanel';

const MODEL = 'Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf';
const realFetch = globalThis.fetch;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const record = {
  id: `local/${MODEL}`,
  name: MODEL,
  filename: MODEL,
  repoId: `local/${MODEL}`,
  sizeBytes: 47_000_000_000,
  sizeMb: 44_800,
  quantization: 'IQ3_XXS',
  downloadedAt: '2026-12-06',
};

const proposal = (context: number, cpuMoeLayers: number) => ({
  success: true,
  model: MODEL,
  profile: { moe: true },
  hardware: {
    vramTotalMb: 16_311,
    vramFreeMb: 15_412,
    ramTotalGb: 64,
    gpuName: 'RTX 5060 Ti',
  },
  saved: {
    jinja: true,
    flashAttention: true,
    cpuMoeLayers: 48,
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
    cacheReuse: 256,
  },
  proposed: {
    context,
    gpuLayers: 48,
    jinja: true,
    flashAttention: true,
    cpuMoeLayers,
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
  },
  streaming: false,
  notes: [
    `Con 15412 MB de VRAM libre y ${context} tokens de contexto entran ${
      48 - cpuMoeLayers
    } de 48 capas con expertos en GPU: se proponen ${cpuMoeLayers} en RAM (--n-cpu-moe ${cpuMoeLayers}).`,
  ],
});

/** Servidor falso: la propuesta se recalcula con el contexto que pide el panel. */
function setup(options: { clampContextTo?: number } = {}) {
  const starts: any[] = [];
  const fetchMock = vi.fn(async (input: any, init?: any) => {
    const url = String(input);
    if (url.startsWith('/api/local-models/hub/search')) return json({ success: true, models: [] });
    if (url === '/api/local-models') return json({ success: true, library: [record], downloads: [] });
    if (url === '/api/local-models/jobs') return json({ success: true, jobs: [] });
    if (url === '/api/local-models/runtime') {
      return json({ success: true, state: 'stopped', availability: { available: true } });
    }
    if (url.startsWith('/api/local-models/runtime/proposal')) {
      const asked = new URL(url, 'http://local').searchParams.get('context');
      const requested = Number(asked) || 32_768;
      // Como el servidor real: acota el contexto pedido (máximo del GGUF o 8K
      // en streaming) y devuelve el efectivo, no el pedido.
      const context = asked && options.clampContextTo
        ? Math.min(requested, options.clampContextTo)
        : requested;
      return json(proposal(context, context === 8_192 ? 40 : 41));
    }
    if (url === '/api/local-models/runtime/start') {
      starts.push(JSON.parse(String(init?.body || '{}')));
      return json({ success: true, state: 'running', context: 8_192, gpuLayers: 48, cpuMoeLayers: 40 });
    }
    return json({ success: false });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;

  render(
    <LocalModelHubPanel
      selectedModel={`local/${MODEL}`}
      onSelectModel={() => {}}
      onAddDownloadedModel={() => {}}
      onRemoveDownloadedModel={() => {}}
    />
  );
  return { starts, fetchMock };
}

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('LocalModelHubPanel y el contexto pedido', () => {
  test('al pedir 8K recalcula el reparto y arranca sin fijar --n-cpu-moe', async () => {
    const { starts } = setup();
    const ctx = await screen.findByLabelText('CTX');
    await waitFor(() => expect(ctx).toHaveValue('32768'));

    fireEvent.click(screen.getByRole('button', { name: /AJUSTES DE MODELO GRANDE/ }));
    const moe = screen.getByLabelText('MoE CPU');
    expect(moe).toHaveValue('41');

    fireEvent.change(ctx, { target: { value: '8192' } });
    await waitFor(() => expect(moe).toHaveValue('40'), { timeout: 3_000 });
    // El panel muestra el reparto que corresponde al contexto pedido.
    expect(screen.getByText(/8 de 48 capas/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'START' }));
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0].model).toBe(MODEL);
    expect(starts[0].context).toBe(8_192);
    // Sin valor manual, el servidor deriva --n-cpu-moe con el KV de 8K.
    expect('cpuMoeLayers' in starts[0]).toBe(false);
  });

  test('si el usuario fija --n-cpu-moe a mano, se respeta al cambiar el contexto', async () => {
    const { starts } = setup();
    const ctx = await screen.findByLabelText('CTX');
    await waitFor(() => expect(ctx).toHaveValue('32768'));

    fireEvent.click(screen.getByRole('button', { name: /AJUSTES DE MODELO GRANDE/ }));
    const moe = screen.getByLabelText('MoE CPU');
    fireEvent.change(moe, { target: { value: '45' } });
    fireEvent.change(ctx, { target: { value: '8192' } });

    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(moe).toHaveValue('45');

    fireEvent.click(screen.getByRole('button', { name: 'START' }));
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(String(starts[0].cpuMoeLayers)).toBe('45');
    expect(starts[0].context).toBe(8_192);
  });

  test('si el servidor acota el contexto, no vuelve a pedir la propuesta en bucle', async () => {
    // En streaming el servidor acota a 8K: se piden 16K y devuelve 8K.
    const { fetchMock } = setup({ clampContextTo: 8_192 });
    const ctx = await screen.findByLabelText('CTX');
    await waitFor(() => expect(ctx).toHaveValue('32768'));

    const asked = () =>
      fetchMock.mock.calls.filter(([input]) => String(input).includes('context=16384')).length;

    fireEvent.change(ctx, { target: { value: '16384' } });
    await waitFor(() => expect(screen.getByText(/8 de 48 capas/)).toBeTruthy(), {
      timeout: 3_000,
    });
    expect(asked()).toBe(1);

    // Comparar contra el contexto devuelto (8K) en vez del pedido (16K) pedía la
    // propuesta cada 250 ms para siempre; con el guard por contexto pedido, una.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(asked()).toBe(1);
  });
});
