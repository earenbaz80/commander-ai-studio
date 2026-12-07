import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  KV_PARK_MIN_NEW_TOKENS,
  shouldParkKvSlot,
  conversationSlotFile,
  conversationSlotFor,
  conversationSlotKey,
  pruneSlotFiles,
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
