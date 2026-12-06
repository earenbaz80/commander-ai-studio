import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  LOCAL_FIRST_KEY,
  pickLocalGgufModel,
  pickLocalModel,
  probeLocalFirstModel,
} from '../../src/utils/localFirstModel';
import type { LiveCatalog } from '../../src/data/catalog';

const live = (providers: LiveCatalog['providers'], models: LiveCatalog['models'] = []): LiveCatalog => ({
  success: true,
  providers,
  models,
});

const lm = (id = 'qwen2.5-7b-instruct') => ({ id: `lmstudio/${id}`, provider: 'lmstudio' as const });
const ol = (id = 'llama3.2') => ({ id: `ollama/${id}`, provider: 'ollama' as const });

function stubFetch(payload: unknown, ok = true) {
  const fetchMock = vi.fn(async () => ({ ok, json: async () => payload }) as Response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('arranque local-first', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('prefiere LM Studio, después Ollama y al final Strata con modelo cargado', () => {
    expect(
      pickLocalModel(
        live(
          {
            lmstudio: { available: true, count: 1 },
            ollama: { available: true, count: 1 },
          },
          [ol(), lm()]
        )
      )
    ).toBe('lmstudio/qwen2.5-7b-instruct');

    expect(
      pickLocalModel(live({ lmstudio: { available: false }, ollama: { available: true } }, [ol()]))
    ).toBe('ollama/llama3.2');

    expect(
      pickLocalModel(
        live(
          { 'strata-local': { available: true, loaded: true } },
          [{ id: 'strata-local/qwen3-8b', provider: 'strata-local' as const }]
        )
      )
    ).toBe('strata-local/qwen3-8b');
  });

  test('no preselecciona modelos de la caché ni servidores apagados', () => {
    expect(
      pickLocalModel(
        live(
          { lmstudio: { available: true, cached: true }, ollama: { available: false } },
          [lm(), ol()]
        )
      )
    ).toBeNull();

    expect(
      pickLocalModel(
        live({ 'strata-local': { available: true, loaded: false } }, [
          { id: 'strata-local/qwen3-8b', provider: 'strata-local' as const },
        ])
      )
    ).toBeNull();
  });

  test('un GGUF cargado en el runtime local cuenta como local levantado', () => {
    expect(pickLocalGgufModel({ state: 'running', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' })).toBe(
      'local/Qwen2.5-7B-Instruct-Q4_K_M.gguf'
    );
    expect(pickLocalGgufModel({ state: 'stopped', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' })).toBeNull();
    expect(pickLocalGgufModel({ state: 'running' })).toBeNull();
    expect(pickLocalGgufModel(null)).toBeNull();
  });

  test('prefiere el id real del catálogo aunque el archivo esté en una subcarpeta', () => {
    const catalog = live({ local: { available: true } }, [
      { id: 'local/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf', provider: 'local' as const, name: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' },
    ]);

    expect(
      pickLocalGgufModel({ state: 'running', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' }, catalog)
    ).toBe('local/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf');
  });

  test('no inventa un id cuando el catálogo no tiene ese archivo', () => {
    const catalog = live({ local: { available: true } }, [
      { id: 'local/otro-modelo.gguf', provider: 'local' as const, name: 'otro-modelo.gguf' },
    ]);

    expect(
      pickLocalGgufModel({ state: 'running', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' }, catalog)
    ).toBeNull();
  });

  test('si el catálogo falló y sólo respondió el runtime, usa el id canónico', () => {
    expect(
      pickLocalGgufModel({ state: 'running', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' }, null)
    ).toBe('local/Qwen2.5-7B-Instruct-Q4_K_M.gguf');
  });

  test('si LM Studio/Ollama no responden pero el runtime GGUF está cargado, gana el id del catálogo', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/local-models/runtime')) {
        return { ok: true, json: async () => ({ success: true, state: 'running', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' }) } as Response;
      }
      return {
        ok: true,
        json: async () =>
          live({ local: { available: true } }, [
            { id: 'local/Qwen2.5-7B-Instruct-Q4_K_M.gguf', provider: 'local' as const, name: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' },
          ]),
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(probeLocalFirstModel()).resolves.toBe('local/Qwen2.5-7B-Instruct-Q4_K_M.gguf');
    expect(localStorage.getItem(LOCAL_FIRST_KEY)).toBe('1');
  });

  test('la sonda usa el id del catálogo también cuando el GGUF está en una subcarpeta', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/local-models/runtime')) {
        return { ok: true, json: async () => ({ success: true, state: 'running', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' }) } as Response;
      }
      return {
        ok: true,
        json: async () =>
          live({ local: { available: true } }, [
            { id: 'local/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf', provider: 'local' as const, name: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' },
          ]),
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(probeLocalFirstModel()).resolves.toBe('local/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf');
  });

  test('con la selección en el default y un local levantado, devuelve ese modelo y marca el arranque', async () => {
    stubFetch(live({ lmstudio: { available: true } }, [lm()]));

    await expect(probeLocalFirstModel()).resolves.toBe('lmstudio/qwen2.5-7b-instruct');
    expect(localStorage.getItem(LOCAL_FIRST_KEY)).toBe('1');
  });

  test('un modelo elegido a propósito no se pisa y no se vuelve a sondear', async () => {
    localStorage.setItem('ai_studio_selected_model', JSON.stringify('nvidia/nvidia/nemotron-3.5-lightning-30b-a3b'));
    const fetchMock = stubFetch(live({ lmstudio: { available: true } }, [lm()]));

    await expect(probeLocalFirstModel()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(LOCAL_FIRST_KEY)).toBe('1');
  });

  test('tras el primer arranque no se repite aunque el default siga guardado', async () => {
    localStorage.setItem(LOCAL_FIRST_KEY, '1');
    const fetchMock = stubFetch(live({ lmstudio: { available: true } }, [lm()]));

    await expect(probeLocalFirstModel()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('sin servidor local devuelve null y no repite la sonda', async () => {
    stubFetch(live({ lmstudio: { available: false }, ollama: { available: false } }, []));

    await expect(probeLocalFirstModel()).resolves.toBeNull();
    expect(localStorage.getItem(LOCAL_FIRST_KEY)).toBe('1');
  });

  test('si la sonda falla no marca el arranque: se reintenta la próxima vez', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('sin servidor'); }));

    await expect(probeLocalFirstModel()).resolves.toBeNull();
    expect(localStorage.getItem(LOCAL_FIRST_KEY)).toBeNull();
  });
});
