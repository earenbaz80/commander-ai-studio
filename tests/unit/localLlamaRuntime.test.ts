import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  LocalLlamaRuntimeManager,
  SLOT_ACTION_TIMEOUT_MS,
  buildLlamaServerArgs,
  findLlamaBinaries,
  localModelPath,
  normalizeLocalRuntimeTuning,
  slotFileName,
} from '../../src/lib/localLlamaRuntime';

class FakeChild extends EventEmitter {
  pid = 5151;
  exitCode: number | null = null;
  stdout = new EventEmitter();
  stderr = new EventEmitter();

  kill() {
    if (this.exitCode === null) {
      this.exitCode = 0;
      this.emit('exit', 0, null);
    }
    return true;
  }
}

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-llama-runtime-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('runtime nativo de llama.cpp', () => {
  test('encuentra llama-server en un directorio anidado y prefiere server', () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'build', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'build', 'bin', 'llama-server.exe'), '');
    fs.writeFileSync(path.join(dir, 'build', 'bin', 'llama-cli.exe'), '');
    const binaries = findLlamaBinaries(dir, { PATH: '' }, 'win32');
    expect(binaries.server).toContain('llama-server.exe');
    expect(binaries.cli).toContain('llama-cli.exe');
  });

  test('localModelPath sólo acepta un GGUF plano', () => {
    expect(localModelPath('C:/models', 'modelo.gguf')).toBe(path.join('C:/models', 'modelo.gguf'));
    expect(localModelPath('C:/models', '../modelo.gguf')).toBe(path.join('C:/models', 'modelo.gguf'));
    expect(localModelPath('C:/models', 'modelo.txt')).toBeNull();
  });

  test('arranca llama-server con contexto, GPU y puerto, y lo detiene', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    const calls: string[][] = [];
    const child = new FakeChild();
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: ((command: string, args: string[]) => {
        calls.push([command, ...args]);
        return child;
      }) as any,
      fetch: (async () => new Response('{}', { status: 200 })) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });

    const started = await manager.start({
      modelPath: model,
      modelName: 'modelo.gguf',
      context: 16_384,
      gpuLayers: 42,
      port: 4567,
    });
    expect(started.success).toBe(true);
    expect(started.state).toBe('running');
    expect(started.baseUrl).toBe('http://127.0.0.1:4567/v1');
    expect(calls[0]).toEqual([
      'C:/llama/llama-server.exe',
      '-m',
      model,
      '-c',
      '16384',
      '-ngl',
      '42',
      '--host',
      '127.0.0.1',
      '--port',
      '4567',
      '--parallel',
      '1',
      '--metrics',
      '--jinja',
      '--flash-attn',
      'on',
      '--cache-reuse',
      '256',
    ]);

    const stopped = await manager.stop();
    expect(stopped.success).toBe(true);
    expect(stopped.state).toBe('stopped');
  });

  test('un modelo grande arranca con expertos MoE en CPU y caché KV cuantizada', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'Qwen3.8-Flash-Next-IQ2_XS.gguf');
    fs.writeFileSync(model, 'GGUF');
    const calls: string[][] = [];
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: ((command: string, args: string[]) => {
        calls.push([command, ...args]);
        return new FakeChild();
      }) as any,
      fetch: (async () => new Response('{}', { status: 200 })) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });

    const tuning = {
      context: 32_768,
      gpuLayers: 99,
      cpuMoeLayers: 24,
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
      tensorSplit: '1,1',
    };
    const started = await manager.start({ modelPath: model, port: 4568, ...tuning });
    expect(started.success).toBe(true);
    expect(started.cpuMoeLayers).toBe(24);
    expect(started.cacheTypeK).toBe('q8_0');
    expect(calls[0]).toEqual([
      'C:/llama/llama-server.exe',
      '-m',
      model,
      '-c',
      '32768',
      '-ngl',
      '99',
      '--host',
      '127.0.0.1',
      '--port',
      '4568',
      '--parallel',
      '1',
      '--metrics',
      '--jinja',
      '--flash-attn',
      'on',
      '--n-cpu-moe',
      '24',
      '--cache-type-k',
      'q8_0',
      '--cache-type-v',
      'q8_0',
      '--tensor-split',
      '1,1',
      '--cache-reuse',
      '256',
    ]);

    // Los mismos ajustes reutilizan el proceso vivo.
    await manager.start({ modelPath: model, ...tuning });
    expect(calls).toHaveLength(1);

    // Cambiar el reparto MoE recrea el proceso con los argumentos nuevos.
    await manager.start({ modelPath: model, ...tuning, cpuMoeLayers: 12 });
    expect(calls).toHaveLength(2);
    expect(calls[1][calls[1].indexOf('--n-cpu-moe') + 1]).toBe('12');
  });

  test('apagar jinja o flash-attn manda la forma negativa, no omite la bandera', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    const calls: string[][] = [];
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: ((command: string, args: string[]) => {
        calls.push([command, ...args]);
        return new FakeChild();
      }) as any,
      fetch: (async () => new Response('{}', { status: 200 })) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });

    const started = await manager.start({
      modelPath: model,
      port: 4570,
      jinja: false,
      flashAttention: false,
    });
    expect(started.success).toBe(true);
    expect(calls[0]).toContain('--no-jinja');
    expect(calls[0][calls[0].indexOf('--flash-attn') + 1]).toBe('off');
  });

  test('reaprovecha el prompt con --cache-reuse 256 y permite apagarlo con 0', () => {
    expect(normalizeLocalRuntimeTuning({}).cacheReuse).toBe(256);
    expect(normalizeLocalRuntimeTuning({ cacheReuse: 0 }).cacheReuse).toBe(0);
    expect(() => normalizeLocalRuntimeTuning({ cacheReuse: 99_999 })).toThrow('cache-reuse');
  });

  test('el tope de disco del KV es configurable y arranca en 8 GiB', () => {
    expect(normalizeLocalRuntimeTuning({}).kvSlotsMaxBytes).toBe(8 * 1024 ** 3);
    expect(normalizeLocalRuntimeTuning({ kvSlotsMaxBytes: 4 * 1024 ** 3 }).kvSlotsMaxBytes).toBe(
      4 * 1024 ** 3
    );
    expect(() => normalizeLocalRuntimeTuning({ kvSlotsMaxBytes: 512 })).toThrow('Tope KV');
  });

  test('pasa batch, hilos y especulación ngram a llama-server', () => {
    const args = buildLlamaServerArgs({
      modelPath: 'modelo.gguf',
      context: 8_192,
      gpuLayers: 99,
      port: 4_569,
      ...normalizeLocalRuntimeTuning({
        batchSize: 2_048,
        ubatchSize: 1_024,
        threads: 8,
        specType: 'ngram-mod',
        specNgramMatch: 24,
        specNgramMin: 8,
        specNgramMax: 16,
        slotSavePath: 'C:/commander-slots',
      }),
    });
    expect(args.slice(args.indexOf('--batch-size'))).toEqual([
      '--batch-size',
      '2048',
      '--ubatch-size',
      '1024',
      '--threads',
      '8',
      '--spec-type',
      'ngram-mod',
      '--spec-ngram-mod-n-match',
      '24',
      '--spec-ngram-mod-n-min',
      '8',
      '--spec-ngram-mod-n-max',
      '16',
      '--slot-save-path',
      'C:/commander-slots',
    ]);
    expect(() => normalizeLocalRuntimeTuning({ ubatchSize: 2_048, batchSize: 512 })).toThrow(
      'ubatch-size'
    );
    expect(() => normalizeLocalRuntimeTuning({ specType: 'draft-magic' })).toThrow('spec-type');
    expect(() => normalizeLocalRuntimeTuning({ specNgramMin: 32, specNgramMax: 16 })).toThrow(
      'n-min'
    );
    expect(() => normalizeLocalRuntimeTuning({ threads: 0 })).toThrow('threads');
  });

  test('el draft cargado no desactiva el aparcado del KV', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    const draft = path.join(dir, 'draft.gguf');
    fs.writeFileSync(model, 'GGUF');
    fs.writeFileSync(draft, 'GGUF');
    const slots = path.join(dir, 'slots');
    const calls: string[][] = [];
    const slotCalls: { url: string; body?: string }[] = [];
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: ((command: string, args: string[]) => {
        calls.push([command, ...args]);
        return new FakeChild();
      }) as any,
      fetch: (async (url: string, init?: RequestInit) => {
        if (String(url).includes('/slots/0')) {
          slotCalls.push({ url: String(url), body: init?.body as string });
          if (String(url).includes('action=save')) {
            const { filename } = JSON.parse(String(init?.body || '{}'));
            fs.writeFileSync(path.join(slots, filename), 'KV');
          }
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });

    const started = await manager.start({
      modelPath: model,
      port: 4571,
      specType: 'draft-simple',
      specDraftModel: draft,
      specDraftGpuLayers: 99,
      slotSavePath: slots,
    });
    expect(started.success).toBe(true);
    // El draft y el aparcado conviven en la misma línea de argumentos.
    expect(calls[0].slice(calls[0].indexOf('--spec-type'))).toEqual([
      '--spec-type',
      'draft-simple',
      '--spec-draft-model',
      draft,
      '--spec-draft-ngl',
      '99',
      '--slot-save-path',
      slots,
    ]);
    // El estado que lee el panel conserva las dos cosas: con el draft montado el
    // pid sigue siendo el mismo, así que la medición del turno no se descarta.
    const status = manager.getStatus();
    expect(status.specDraftModel).toBe(draft);
    expect(status.slotSavePath).toBe(slots);
    expect(status.pid).toBe(5151);

    // Guardar y restaurar siguen yendo al slot 0 del motor.
    expect((await manager.saveSlot('conv-draft.bin')).success).toBe(true);
    expect((await manager.restoreSlot('conv-draft.bin')).success).toBe(true);
    expect(slotCalls.map((call) => call.url.split('?')[1])).toEqual(['action=save', 'action=restore']);
  });

  test('aparca y restaura el KV del slot, aplana el nombre y espera la generación', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    const slots = path.join(dir, 'slots');
    const calls: { url: string; body?: string }[] = [];
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: (() => new FakeChild()) as any,
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), body: init?.body as string });
        // llama-server escribe el archivo que pide el body del save.
        if (String(url).includes('action=save')) {
          const { filename } = JSON.parse(String(init?.body || '{}'));
          fs.writeFileSync(path.join(slots, filename), 'KV');
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });

    // Sin runtime cargado no hay slot que aparcar.
    expect((await manager.saveSlot('conv.bin')).success).toBe(false);

    const started = await manager.start({ modelPath: model, slotSavePath: slots });
    expect(started.success).toBe(true);
    expect(fs.existsSync(slots)).toBe(true);

    // Un save de varios GB no cabe en 30 s: el timeout tiene que ser holgado.
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const saved = await manager.saveSlot('conv-1.bin');
    expect(saved.success).toBe(true);
    expect(saved.path).toBe(path.join(slots, 'conv-1.bin'));
    // El contenido llegó por el temporal y terminó bajo el nombre definitivo.
    expect(fs.readFileSync(path.join(slots, 'conv-1.bin'), 'utf8')).toBe('KV');
    expect(fs.readdirSync(slots)).toEqual(['conv-1.bin']);
    expect((await manager.restoreSlot('conv-1.bin')).success).toBe(true);
    expect(SLOT_ACTION_TIMEOUT_MS).toBe(120_000);
    expect(timeout).toHaveBeenCalledWith(SLOT_ACTION_TIMEOUT_MS);

    const slotCalls = calls.filter((call) => call.url.includes('/slots/0'));
    expect(slotCalls.map((call) => call.url.split('?')[1])).toEqual(['action=save', 'action=restore']);
    // El save pide un temporal; el restore lee el nombre de la conversación.
    expect(JSON.parse(slotCalls[0].body || '{}').filename).toMatch(/^conv-1\.bin\.\d+-\d+\.tmp$/);
    expect(JSON.parse(slotCalls[1].body || '{}')).toEqual({ filename: 'conv-1.bin' });

    // El nombre se aplana: una ruta no escapa de la carpeta, y un nombre raro se rechaza.
    expect(slotFileName('../x.bin')).toBe('x.bin');
    expect(slotFileName('..')).toBeNull();
    expect((await manager.saveSlot('a b.bin')).success).toBe(false);

    // Una generación en vuelo bloquea el slot hasta que se libera la puerta.
    const releaseGeneration = await manager.beginGeneration();
    let resolved = false;
    const waiting = manager.saveSlot('conv-2.bin').then((result) => {
      resolved = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(resolved).toBe(false);
    releaseGeneration();
    expect((await waiting).success).toBe(true);
  });

  test('el save con la puerta tomada corre antes de liberar y frena la generación siguiente', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    const slots = path.join(dir, 'slots');
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: (() => new FakeChild()) as any,
      fetch: (async (url: string, init?: RequestInit) => {
        if (String(url).includes('action=save')) {
          const { filename } = JSON.parse(String(init?.body || '{}'));
          fs.writeFileSync(path.join(slots, filename), 'KV');
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });
    await manager.start({ modelPath: model, slotSavePath: slots });

    const release = await manager.beginGeneration();
    // Sin volver a pedir la puerta: si la pidiera, este await no resolvería.
    expect((await manager.saveSlotHeld('conv-3.bin')).success).toBe(true);

    let nextStarted = false;
    const next = manager.beginGeneration().then((releaseNext) => {
      nextStarted = true;
      return releaseNext;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(nextStarted).toBe(false);

    release();
    const releaseNext = await next;
    expect(nextStarted).toBe(true);
    releaseNext();
  });

  test('stop espera el save del aparcado en vuelo antes de matar el motor', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    const slots = path.join(dir, 'slots');
    let finishSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    const child = new FakeChild();
    let kills = 0;
    const kill = child.kill.bind(child);
    child.kill = () => {
      kills += 1;
      return kill();
    };
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: (() => child) as any,
      fetch: (async (url: string, init?: RequestInit) => {
        if (String(url).includes('/slots/0')) {
          await saveGate;
          const { filename } = JSON.parse(String(init?.body || '{}'));
          fs.writeFileSync(path.join(slots, filename), 'KV');
          return new Response(JSON.stringify({ n_saved: 321 }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });
    await manager.start({ modelPath: model, slotSavePath: slots });

    // El park corre con la puerta de la generación tomada, como en el turno real.
    const release = await manager.beginGeneration();
    const park = manager.saveSlotHeld('conv-stop.bin');
    await new Promise((resolve) => setTimeout(resolve, 10));

    let stopped = false;
    const stopping = manager.stop().then((result) => {
      stopped = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // El save sigue en vuelo: el proceso no se mató ni stop terminó.
    expect(kills).toBe(0);
    expect(stopped).toBe(false);
    expect(manager.getStatus().state).toBe('stopping');

    finishSave();
    expect(await park).toEqual({
      success: true,
      path: path.join(slots, 'conv-stop.bin'),
      tokens: 321,
    });
    const result = await stopping;
    expect(result.success).toBe(true);
    expect(result.state).toBe('stopped');
    expect(kills).toBe(1);
    release();
  });

  test('un save abortado no deja un .bin parcial con el nombre del turno', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    const slots = path.join(dir, 'slots');
    const requested: string[] = [];
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: (() => new FakeChild()) as any,
      fetch: (async (url: string, init?: RequestInit) => {
        if (!String(url).includes('/slots/0')) return new Response('{}', { status: 200 });
        const { filename } = JSON.parse(String(init?.body || '{}'));
        requested.push(filename);
        // llama-server alcanzó a escribir medio archivo y el cliente abortó.
        fs.writeFileSync(path.join(slots, filename), 'parcial');
        throw new Error('The operation was aborted due to timeout');
      }) as typeof fetch,
      sleep: async () => undefined,
      timeoutMs: 1_000,
    });
    await manager.start({ modelPath: model, slotSavePath: slots });

    const result = await manager.saveSlot('conv-fallida.bin');
    expect(result.success).toBe(false);
    expect(result.error).toContain('timeout');
    // Escribió bajo un temporal y ese temporal se limpia: el nombre de la
    // conversación nunca existe a medias y el restore no ve basura.
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatch(/^conv-fallida\.bin\.\d+-\d+\.tmp$/);
    expect(fs.existsSync(path.join(slots, 'conv-fallida.bin'))).toBe(false);
    expect(fs.readdirSync(slots)).toEqual([]);
  });

  test('pasa el draft de especulación y valida su modelo', () => {
    const tuning = normalizeLocalRuntimeTuning({ specDraftModel: 'draft.gguf', specDraftGpuLayers: 99 });
    expect(tuning.specDraftModel).toBe('draft.gguf');
    // Sin tipo pedido el draft no puede quedar en `none`: se activa draft-simple.
    expect(tuning.specType).toBe('draft-simple');
    const args = buildLlamaServerArgs({
      modelPath: 'modelo.gguf',
      context: 8_192,
      gpuLayers: 99,
      port: 4_591,
      ...tuning,
    });
    const specAt = args.indexOf('--spec-type');
    expect(args.slice(specAt, specAt + 2)).toEqual(['--spec-type', 'draft-simple']);
    const at = args.indexOf('--spec-draft-model');
    expect(args.slice(at, at + 4)).toEqual(['--spec-draft-model', 'draft.gguf', '--spec-draft-ngl', '99']);
    // Un tipo explícito (o `none`) manda sobre el default del draft.
    expect(
      normalizeLocalRuntimeTuning({ specDraftModel: 'draft.gguf', specType: 'ngram-mod' }).specType
    ).toBe('ngram-mod');
    expect(
      normalizeLocalRuntimeTuning({ specDraftModel: 'draft.gguf', specType: 'none' }).specType
    ).toBe('none');
    // Sin modelo draft no se inventa un tipo de especulación.
    expect(normalizeLocalRuntimeTuning({}).specType).toBeUndefined();
    expect(() => normalizeLocalRuntimeTuning({ specDraftModel: 'draft.txt' })).toThrow('draft');
    expect(() => normalizeLocalRuntimeTuning({ specDraftGpuLayers: 12 })).toThrow('spec-draft-ngl');
  });

  test('acepta todos los tipos de caché KV de la build instalada', () => {
    for (const type of [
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
    ]) {
      expect(normalizeLocalRuntimeTuning({ cacheTypeK: type, cacheTypeV: type }).cacheTypeK).toBe(type);
    }
  });

  test('rechaza ajustes incoherentes antes de lanzar llama-server', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    let spawns = 0;
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({ server: 'C:/llama/llama-server.exe' }),
      spawn: (() => {
        spawns += 1;
        return new FakeChild();
      }) as any,
      sleep: async () => undefined,
    });

    const badCache = await manager.start({ modelPath: model, cacheTypeK: 'q3_k' });
    expect(badCache.success).toBe(false);
    expect(badCache.error).toContain('Caché KV');

    const withoutFlash = await manager.start({
      modelPath: model,
      cacheTypeK: 'q8_0',
      flashAttention: false,
    });
    expect(withoutFlash.success).toBe(false);
    expect(withoutFlash.error).toContain('flash-attn');

    const badSplit = await manager.start({ modelPath: model, tensorSplit: '1;1' });
    expect(badSplit.success).toBe(false);
    expect(badSplit.error).toContain('tensor-split');

    const missingDraft = await manager.start({
      modelPath: model,
      specDraftModel: path.join(dir, 'draft.gguf'),
    });
    expect(missingDraft.success).toBe(false);
    expect(missingDraft.error).toContain('draft');

    expect(spawns).toBe(0);
  });

  test('falla claro si no hay llama-server', async () => {
    const dir = tempDir();
    const model = path.join(dir, 'modelo.gguf');
    fs.writeFileSync(model, 'GGUF');
    const manager = new LocalLlamaRuntimeManager({
      findBinaries: () => ({}),
      sleep: async () => undefined,
    });
    const result = await manager.start({ modelPath: model });
    expect(result.success).toBe(false);
    expect(result.error).toContain('llama-server');
  });
});
