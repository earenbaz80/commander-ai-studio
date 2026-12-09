import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  KV_PARK_MIN_NEW_TOKENS,
  shouldParkKvSlot,
  clearSlotDir,
  conversationSlotFile,
  conversationSlotFor,
  conversationSlotKey,
  markSlotRestored,
  pruneSlotFiles,
  readSlotMeta,
  removeSlotFilesForModel,
  slotRestoreMarks,
  summarizeSlots,
  writeSlotMeta,
} from '../../src/lib/localKvSlots';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-kv-slots-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('slot KV por conversación', () => {
  test('la clave es estable y cambia con modelo, system o primer mensaje', () => {
    const base = { model: 'modelo.gguf', system: 'reglas', firstUser: 'hola' };
    expect(conversationSlotKey(base)).toBe(conversationSlotKey({ ...base }));
    expect(conversationSlotKey(base)).toMatch(/^[0-9a-f]{16}$/);
    expect(conversationSlotKey({ ...base, firstUser: 'otra' })).not.toBe(conversationSlotKey(base));
    expect(conversationSlotKey({ ...base, model: 'otro.gguf' })).not.toBe(conversationSlotKey(base));
    expect(conversationSlotFile('abc')).toBe('kv-abc.bin');
  });

  test('arma el archivo desde el cuerpo del chat (messages o prompt suelto)', () => {
    const fromMessages = conversationSlotFor({
      model: 'modelo.gguf',
      messages: [
        { role: 'system', content: 'reglas' },
        { role: 'user', content: 'hola' },
      ],
    });
    const fromFields = conversationSlotFor({
      model: 'modelo.gguf',
      systemInstruction: 'reglas',
      prompt: 'hola',
    });
    expect(fromMessages).toBe(fromFields);
    expect(fromMessages).toMatch(/^kv-[0-9a-f]{16}\.bin$/);
  });

  test('sólo aparca si cambió el runtime o hay tokens nuevos suficientes', () => {
    expect(shouldParkKvSlot({ currentTokens: 1200, lastTokens: 1100, lastPid: 7, pid: 7 })).toBe(false);
    expect(
      shouldParkKvSlot({
        currentTokens: 1200,
        lastTokens: 1200 - KV_PARK_MIN_NEW_TOKENS,
        lastPid: 7,
        pid: 7,
      }),
    ).toBe(true);
    expect(shouldParkKvSlot({ currentTokens: 1200, lastTokens: 1100, lastPid: 6, pid: 7 })).toBe(true);
    expect(shouldParkKvSlot({ currentTokens: 1200, pid: 7 })).toBe(true);
    // Sin datos de uso no se puede saber el delta: se aparca (lado seguro).
    expect(shouldParkKvSlot({ currentTokens: 0, lastTokens: 1100, lastPid: 7, pid: 7 })).toBe(true);
  });

  test('poda también por tamaño total, sin borrar el más reciente', () => {
    const dir = tempDir();
    const now = 1_700_000_000_000;
    for (const [index, name] of ['a', 'b', 'c', 'd'].entries()) {
      const file = path.join(dir, `kv-${name}.bin`);
      fs.writeFileSync(file, Buffer.alloc(1000));
      const when = (now - index * 1000) / 1000;
      fs.utimesSync(file, when, when);
    }

    // 4 × 1 000 B: con tope de 2 500 B caen los dos más viejos.
    const removed = pruneSlotFiles(dir, {
      keep: 10,
      maxAgeMs: 30 * 24 * 60 * 60 * 1000,
      maxTotalBytes: 2500,
      now,
    });
    expect(removed.sort()).toEqual(['kv-c.bin', 'kv-d.bin']);
    expect(fs.readdirSync(dir).sort()).toEqual(['kv-a.bin', 'kv-b.bin']);
  });

  test('el slot más reciente sobrevive aunque él solo supere el tope', () => {
    const dir = tempDir();
    const now = 1_700_000_000_000;
    fs.writeFileSync(path.join(dir, 'kv-new.bin'), Buffer.alloc(5000));
    fs.writeFileSync(path.join(dir, 'kv-old.bin'), Buffer.alloc(1000));
    const oldWhen = (now - 1000) / 1000;
    fs.utimesSync(path.join(dir, 'kv-old.bin'), oldWhen, oldWhen);

    const removed = pruneSlotFiles(dir, {
      keep: 10,
      maxAgeMs: 24 * 60 * 60 * 1000,
      maxTotalBytes: 1000,
      now,
    });
    expect(removed).toEqual(['kv-old.bin']);
    expect(fs.existsSync(path.join(dir, 'kv-new.bin'))).toBe(true);
  });

  test('poda los .tmp viejos de saves abortados y respeta los recientes', () => {
    const dir = tempDir();
    const now = 1_700_000_000_000;
    const hour = 60 * 60 * 1000;
    fs.writeFileSync(path.join(dir, 'kv-a.bin'), Buffer.alloc(1000));
    for (const [name, age] of [
      ['kv-b.bin.123-1.tmp', 2 * hour],
      ['kv-c.bin.123-2.tmp', hour / 2],
    ] as const) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, Buffer.alloc(1000));
      const when = (now - age) / 1000;
      fs.utimesSync(file, when, when);
    }

    const removed = pruneSlotFiles(dir, { now });
    expect(removed).toEqual(['kv-b.bin.123-1.tmp']);
    expect(fs.readdirSync(dir).sort()).toEqual(['kv-a.bin', 'kv-c.bin.123-2.tmp']);
  });

  test('el id de conversación desambigua chats con el mismo arranque', () => {
    const base = { model: 'modelo.gguf', system: 'reglas', firstUser: 'hola' };
    expect(conversationSlotKey({ ...base, conversationId: 'tab-1' })).not.toBe(
      conversationSlotKey({ ...base, conversationId: 'tab-2' })
    );
    // Sin id se mantiene la clave de siempre.
    expect(conversationSlotKey(base)).toBe(conversationSlotKey({ ...base }));
    expect(
      conversationSlotFor({
        model: 'modelo.gguf',
        messages: [{ role: 'user', content: 'hola' }],
        conversationId: 'tab-1',
      })
    ).not.toBe(
      conversationSlotFor({ model: 'modelo.gguf', messages: [{ role: 'user', content: 'hola' }] })
    );
  });

  test('los metadatos ordenan la poda por valor y se borran con el modelo', () => {
    const dir = tempDir();
    const now = 1_700_000_000_000;
    const write = (name: string, tokens: number, age: number) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, Buffer.alloc(100));
      writeSlotMeta(dir, name, { model: 'modelo.gguf', tokens, savedAt: now - age, pid: 7 });
      const when = (now - age) / 1000;
      fs.utimesSync(file, when, when);
    };
    write('kv-small.bin', 100, 1_000);
    write('kv-big.bin', 5_000, 5_000);
    write('kv-mid.bin', 200, 3_000);

    expect(readSlotMeta(dir, 'kv-big.bin')).toMatchObject({ model: 'modelo.gguf', tokens: 5_000 });
    // keep 2: entra el recién aparcado y el de más tokens; sale el intermedio.
    expect(pruneSlotFiles(dir, { keep: 2, now })).toEqual(['kv-mid.bin']);
    expect(fs.readdirSync(dir).sort()).toEqual([
      'kv-big.bin',
      'kv-big.bin.json',
      'kv-small.bin',
      'kv-small.bin.json',
    ]);

    expect(removeSlotFilesForModel(dir, 'otro.gguf')).toEqual([]);
    expect(removeSlotFilesForModel(dir, 'modelo.gguf').sort()).toEqual(['kv-big.bin', 'kv-small.bin']);
    expect(fs.existsSync(path.join(dir, 'kv-big.bin'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'kv-big.bin.json'))).toBe(false);
  });

  test('el restore anota restoredPid/restoredAt y conserva el pid del aparcado', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'kv-a.bin'), 'x');
    writeSlotMeta(dir, 'kv-a.bin', {
      model: 'modelo.gguf',
      tokens: 1_200,
      pid: 7,
      savedAt: 1_700_000_000_000,
    });

    const meta = markSlotRestored(dir, 'kv-a.bin', { tokens: 1_196, pid: 42 });
    expect(meta).toMatchObject({
      model: 'modelo.gguf',
      tokens: 1_196,
      pid: 7,
      savedAt: 1_700_000_000_000,
      restoredPid: 42,
    });
    expect(meta.restoredAt).toBeGreaterThan(0);
    // Persistido: el restore sobrevive a un reinicio de la app.
    expect(readSlotMeta(dir, 'kv-a.bin')).toMatchObject({ pid: 7, restoredPid: 42, tokens: 1_196 });

    // Sin metadatos previos no inventa `pid` ni `savedAt`.
    const fresh = markSlotRestored(dir, 'kv-b.bin', { tokens: 10, pid: 42, model: 'modelo.gguf' });
    expect(fresh).toMatchObject({ model: 'modelo.gguf', tokens: 10, restoredPid: 42 });
    expect(fresh.pid).toBeUndefined();
    expect(fresh.savedAt).toBeUndefined();

    // Un restore sin tokens conserva los que ya tenía el archivo.
    const zero = markSlotRestored(dir, 'kv-a.bin', { tokens: 0, pid: 43 });
    expect(zero.tokens).toBe(1_196);
    expect(zero.restoredPid).toBe(43);
  });

  test('slotRestoreMarks publica restoredPid/restoredAt y no el pid del aparcado', () => {
    const dir = tempDir();
    writeSlotMeta(dir, 'kv-a.bin', {
      model: 'modelo.gguf',
      tokens: 1_200,
      pid: 7,
      savedAt: 1_700_000_000_000,
    });
    expect(slotRestoreMarks(readSlotMeta(dir, 'kv-a.bin'))).toEqual({});

    markSlotRestored(dir, 'kv-a.bin', { tokens: 1_196, pid: 42 });
    const marks = slotRestoreMarks(readSlotMeta(dir, 'kv-a.bin'));
    expect(marks).toMatchObject({ restoredPid: 42 });
    expect(marks.restoredAt).toBeGreaterThan(0);
    // El pid del que aparcó sigue fuera de las marcas.
    expect(Object.keys(marks).sort()).toEqual(['restoredAt', 'restoredPid']);
    expect(slotRestoreMarks(null)).toEqual({});
  });

  test('vaciar el aparcado borra .bin, metadatos y temporales', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'kv-a.bin'), 'x');
    fs.writeFileSync(path.join(dir, 'kv-a.bin.json'), '{}');
    fs.writeFileSync(path.join(dir, 'kv-a.bin.1-1.tmp'), 'x');
    fs.writeFileSync(path.join(dir, 'notas.txt'), 'x');
    expect(clearSlotDir(dir).sort()).toEqual(['kv-a.bin', 'kv-a.bin.1-1.tmp', 'kv-a.bin.json']);
    expect(fs.readdirSync(dir)).toEqual(['notas.txt']);
    expect(summarizeSlots(dir)).toEqual({ count: 0, bytes: 0 });
  });

  test('poda conserva los más recientes y borra los viejos', () => {
    const dir = tempDir();
    const now = 1_700_000_000_000;
    const day = 24 * 60 * 60 * 1000;
    for (let index = 0; index < 4; index += 1) {
      const file = path.join(dir, `kv-${index}.bin`);
      fs.writeFileSync(file, 'x');
      const when = (now - (index + 1) * day) / 1000;
      fs.utimesSync(file, when, when);
    }
    fs.writeFileSync(path.join(dir, 'notas.txt'), 'x');

    // Conserva 2 recientes; el resto se borra aunque no sea viejo.
    const removed = pruneSlotFiles(dir, { keep: 2, maxAgeMs: 30 * day, now });
    expect(removed.sort()).toEqual(['kv-2.bin', 'kv-3.bin']);
    expect(fs.readdirSync(dir).sort()).toEqual(['kv-0.bin', 'kv-1.bin', 'notas.txt']);

    // Un archivo dentro de keep pero más viejo que maxAge también se va.
    const removedOld = pruneSlotFiles(dir, { keep: 10, maxAgeMs: day / 2, now });
    expect(removedOld.sort()).toEqual(['kv-0.bin', 'kv-1.bin']);
    expect(fs.existsSync(path.join(dir, 'notas.txt'))).toBe(true);
  });
});
