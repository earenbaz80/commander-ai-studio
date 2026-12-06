/**
 * Persistencia de los ajustes del runtime nativo: sobreviven al reinicio y una
 * entrada inválida no tumba el arranque.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  LOCAL_RUNTIME_SETTINGS_ENV,
  localKvSlotsDefaultDir,
  localRuntimeSettingsPath,
  readLocalContextFor,
  readLocalContexts,
  readLocalRuntimeTuning,
  sanitizeLocalRuntimeTuning,
  writeLocalContextFor,
  writeLocalRuntimeTuning,
} from '../../src/lib/localRuntimeSettings';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-runtime-settings-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env[LOCAL_RUNTIME_SETTINGS_ENV];
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('ajustes persistidos del runtime', () => {
  test('la carpeta por defecto del aparcado vive junto a los ajustes', () => {
    const root = tempDir();
    expect(localKvSlotsDefaultDir(root)).toBe(path.join(root, '.commander', 'kv-slots'));
  });

  test('guarda y relee el último set, incluido jinja apagado', () => {
    const root = tempDir();
    const written = writeLocalRuntimeTuning(
      {
        jinja: false,
        flashAttention: true,
        cpuMoeLayers: 33,
        cacheTypeK: 'q8_0',
        cacheTypeV: 'q8_0',
        tensorSplit: '1,1',
      },
      root
    );

    expect(written.jinja).toBe(false);
    expect(written.cpuMoeLayers).toBe(33);
    const file = localRuntimeSettingsPath(root);
    expect(fs.existsSync(file)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(onDisk).toMatchObject({ jinja: false, cpuMoeLayers: 33, cacheTypeK: 'q8_0' });
    expect(readLocalRuntimeTuning(root)).toEqual(written);
  });

  test('sin archivo, corrupto o con otra forma devuelve los valores por defecto', () => {
    const root = tempDir();
    expect(readLocalRuntimeTuning(root)).toEqual({});

    const file = localRuntimeSettingsPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{no-json', 'utf8');
    expect(readLocalRuntimeTuning(root)).toEqual({});

    fs.writeFileSync(file, JSON.stringify(['jinja']), 'utf8');
    expect(readLocalRuntimeTuning(root)).toEqual({});
  });

  test('conserva batch, hilos y especulación al reescribir ajustes', () => {
    const root = tempDir();
    const written = writeLocalRuntimeTuning(
      {
        specType: 'ngram-mod',
        specNgramMatch: 24,
        specNgramMax: 16,
        batchSize: 2_048,
        ubatchSize: 1_024,
        threads: 8,
        slotSavePath: 'C:/commander-slots',
      },
      root
    );
    expect(written).toMatchObject({
      specType: 'ngram-mod',
      specNgramMatch: 24,
      specNgramMax: 16,
      batchSize: 2_048,
      ubatchSize: 1_024,
      threads: 8,
      slotSavePath: 'C:/commander-slots',
    });
    expect(readLocalRuntimeTuning(root)).toEqual(written);
    // Un valor inválido se suelta solo; el resto del archivo se conserva.
    expect(
      sanitizeLocalRuntimeTuning({
        specType: 'draft-magic',
        batchSize: 512,
        ubatchSize: 4_096,
        threads: 999,
      })
    ).toEqual({ batchSize: 512 });
  });

  test('descarta sólo los campos inválidos', () => {
    const root = tempDir();
    const file = localRuntimeSettingsPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        jinja: false,
        flashAttention: true,
        cpuMoeLayers: 5_000,
        cacheTypeK: 'q3_k',
        tensorSplit: '1;1',
      }),
      'utf8'
    );

    expect(readLocalRuntimeTuning(root)).toEqual({ jinja: false, flashAttention: true });
  });

  test('una caché KV cuantizada sin flash-attn se descarta', () => {
    expect(
      sanitizeLocalRuntimeTuning({ flashAttention: false, cacheTypeK: 'q8_0', cacheTypeV: 'q8_0' })
    ).toEqual({ flashAttention: false });
  });

  test('conserva el tope de KV configurable dentro del rango', () => {
    const gib = 1024 ** 3;
    expect(sanitizeLocalRuntimeTuning({ kvSlotsMaxBytes: 4 * gib })).toEqual({
      kvSlotsMaxBytes: 4 * gib,
    });
    expect(sanitizeLocalRuntimeTuning({ kvSlotsMaxBytes: 512 })).toEqual({});
    expect(sanitizeLocalRuntimeTuning({ kvSlotsMaxBytes: 2 * 1024 * gib })).toEqual({});
  });

  test('conserva cache-reuse dentro del rango y descarta el resto', () => {
    expect(sanitizeLocalRuntimeTuning({ cacheReuse: 512 })).toEqual({ cacheReuse: 512 });
    expect(sanitizeLocalRuntimeTuning({ cacheReuse: 0 })).toEqual({ cacheReuse: 0 });
    expect(sanitizeLocalRuntimeTuning({ cacheReuse: -1 })).toEqual({});
    expect(sanitizeLocalRuntimeTuning({ cacheReuse: 'mucho' as any })).toEqual({});
  });

  test('guarda el contexto por modelo junto a los ajustes y lo relee', () => {
    const root = tempDir();
    writeLocalRuntimeTuning({ cpuMoeLayers: 40, cacheTypeK: 'q8_0', cacheTypeV: 'q8_0' }, root);
    writeLocalContextFor('Qwen3.gguf', 8_192, root);
    writeLocalContextFor('otro.gguf', 16_384, root);

    // La clave es el nombre de archivo: el panel manda el mismo modelo al arrancar.
    expect(readLocalContextFor('Qwen3.gguf', root)).toBe(8_192);
    expect(readLocalContextFor('C:\\modelos\\Qwen3.gguf', root)).toBe(8_192);
    expect(readLocalContexts(root)).toEqual({ 'Qwen3.gguf': 8_192, 'otro.gguf': 16_384 });
    expect(readLocalContextFor('desconocido.gguf', root)).toBeUndefined();
    // El contexto no pisa los ajustes del motor.
    expect(readLocalRuntimeTuning(root)).toMatchObject({ cpuMoeLayers: 40, cacheTypeK: 'q8_0' });
  });

  test('guardar los ajustes del motor no pierde los contextos por modelo', () => {
    const root = tempDir();
    writeLocalContextFor('Qwen3.gguf', 8_192, root);
    writeLocalRuntimeTuning({ jinja: false, cpuMoeLayers: 41 }, root);

    expect(readLocalContextFor('Qwen3.gguf', root)).toBe(8_192);
    expect(readLocalRuntimeTuning(root)).toMatchObject({ jinja: false, cpuMoeLayers: 41 });
  });

  test('descarta contextos fuera de rango', () => {
    const root = tempDir();
    writeLocalContextFor('Qwen3.gguf', 100, root);
    writeLocalContextFor('Qwen3.gguf', 2_000_000, root);
    expect(readLocalContextFor('Qwen3.gguf', root)).toBeUndefined();

    const file = localRuntimeSettingsPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ contexts: { ok: 8_192, texto: 'no', corto: 8 } }),
      'utf8'
    );
    expect(readLocalContexts(root)).toEqual({ ok: 8_192 });
  });

  test('COMMANDER_LOCAL_RUNTIME_SETTINGS aísla la ruta del archivo', () => {
    const root = tempDir();
    const override = path.join(tempDir(), 'custom', 'runtime.json');
    process.env[LOCAL_RUNTIME_SETTINGS_ENV] = override;

    expect(localRuntimeSettingsPath(root)).toBe(path.resolve(override));
    writeLocalRuntimeTuning({ cpuMoeLayers: 12 }, root);

    expect(fs.existsSync(override)).toBe(true);
    expect(readLocalRuntimeTuning(root).cpuMoeLayers).toBe(12);
  });
});
