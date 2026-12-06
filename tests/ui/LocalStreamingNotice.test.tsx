import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LocalStreamingNotice } from '../../src/components/LocalStreamingNotice';

const realFetch = globalThis.fetch;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const plan = (overrides: Record<string, unknown> = {}) => ({
  success: true,
  state: 'running',
  plan: {
    model: 'Qwen3.8-Flash-Next-IQ3_XXS.gguf',
    context: 8192,
    gpuLayers: 48,
    cpuMoeLayers: 48,
    streaming: true,
    notes: ['Los expertos no caben en 64 GB de RAM: se sirven por mmap.'],
    ...overrides,
  },
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('LocalStreamingNotice', () => {
  test('muestra contexto acotado y expertos en CPU cuando el plan es streaming', async () => {
    const fetchMock = vi.fn(async () => json(plan()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <LocalStreamingNotice
        selectedModel="local/Qwen3.8-Flash-Next-IQ3_XXS.gguf"
        busy
        lang="es"
      />
    );

    const aviso = await screen.findByTestId('local-streaming-notice');
    expect(aviso).toHaveAttribute('role', 'status');
    expect(aviso).toHaveTextContent('Modo streaming');
    expect(screen.getByTestId('local-streaming-context')).toHaveTextContent('Contexto 8K');
    expect(screen.getByTestId('local-streaming-context')).toHaveAttribute('title', '8192 tokens');
    expect(screen.getByTestId('local-streaming-experts')).toHaveTextContent(
      'Expertos en CPU (48 capas)'
    );
    expect(aviso).toHaveTextContent('mmap');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/local-models/runtime',
      expect.objectContaining({ cache: 'no-store' })
    );
  });

  test('no se muestra cuando el runtime no está en modo streaming', async () => {
    const fetchMock = vi.fn(async () => json(plan({ streaming: false, context: 65536 })));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <LocalStreamingNotice selectedModel="local/chico.gguf" busy lang="es" />
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('local-streaming-notice')).toBeNull();
  });

  test('no anuncia un plan de otro modelo', async () => {
    const fetchMock = vi.fn(async () => json(plan({ model: 'otro.gguf' })));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<LocalStreamingNotice selectedModel="local/chico.gguf" busy lang="es" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('local-streaming-notice')).toBeNull();
  });

  test('no consulta el runtime cuando el modelo elegido no es local', async () => {
    const fetchMock = vi.fn(async () => json(plan()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<LocalStreamingNotice selectedModel="gemini-3.5-flash" busy lang="es" />);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('local-streaming-notice')).toBeNull();
  });

  test('el aviso se puede descartar', async () => {
    globalThis.fetch = vi.fn(async () => json(plan())) as unknown as typeof fetch;

    render(
      <LocalStreamingNotice
        selectedModel="local/Qwen3.8-Flash-Next-IQ3_XXS.gguf"
        busy
        lang="es"
      />
    );

    await screen.findByTestId('local-streaming-notice');
    fireEvent.click(screen.getByRole('button', { name: 'Descartar aviso' }));
    expect(screen.queryByTestId('local-streaming-notice')).toBeNull();
  });
});
