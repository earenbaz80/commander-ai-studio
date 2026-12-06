/**
 * El tope de disco del KV se aplica en el acto: al arrancar el server y al
 * cambiarlo por HTTP, sin esperar a que el runtime aparque otro slot.
 *
 * Este archivo levanta su propio server (arnés `spawnServer`, puerto efímero)
 * porque necesita un `COMMANDER_LOCAL_RUNTIME_SETTINGS` temporal: el server
 * compartido escribe en los settings reales del repo. Los slots van a la
 * carpeta por defecto, junto a esos ajustes, sin declarar `slotSavePath`.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KV_SLOTS_MIN_TOTAL_BYTES } from '../src/lib/localKvSlots.js';
import { spawnServer, type ServerHarness } from './helpers/serverHarness.js';

const MIB = 1024 ** 2;
let srv: ServerHarness;
let dir: string;
let slots: string;
let settings: string;

function makeSlot(name: string, mtimeMs: number): void {
  const file = path.join(slots, name);
  fs.writeFileSync(file, '');
  fs.truncateSync(file, MIB);
  fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-kv-cap-'));
  // Sin `slotSavePath`: la poda tiene que usar `kv-slots` junto a los ajustes.
  slots = path.join(dir, 'kv-slots');
  settings = path.join(dir, 'local-runtime.json');
  fs.mkdirSync(slots);
  // 4 slots de 1 MiB; kv-0 es el más viejo y kv-3 el más reciente.
  const now = Date.now();
  for (let index = 0; index < 4; index += 1) {
    makeSlot(`kv-${index}.bin`, now - (4 - index) * 60_000);
  }
  // Tope de 3 MiB: al arrancar debe caer el más viejo.
  fs.writeFileSync(settings, JSON.stringify({ kvSlotsMaxBytes: 3 * MIB }), 'utf8');
  srv = await spawnServer({ env: { COMMANDER_LOCAL_RUNTIME_SETTINGS: settings } });
});

after(async () => {
  await srv?.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('al arrancar poda la carpeta por defecto con el tope guardado', () => {
  assert.deepEqual(fs.readdirSync(slots).sort(), ['kv-1.bin', 'kv-2.bin', 'kv-3.bin']);
});

test('POST /api/local-models/runtime/settings baja el tope y poda en el acto', async () => {
  const res = await srv.request('POST', '/api/local-models/runtime/settings', {
    kvSlotsMaxBytes: 2 * MIB,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.kvSlotsMaxBytes, 2 * MIB);
  assert.equal(res.body.removed, 1);
  assert.deepEqual(fs.readdirSync(slots).sort(), ['kv-2.bin', 'kv-3.bin']);
  assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).kvSlotsMaxBytes, 2 * MIB);
});

test('GET /api/local-models/runtime publica el tope vigente', async () => {
  const res = await srv.request('GET', '/api/local-models/runtime');
  assert.equal(res.status, 200);
  assert.equal(res.body.kvSlotsMaxBytes, 2 * MIB);
});

test('un tope fuera de rango responde 400 y no toca los slots', async () => {
  const before = fs.readdirSync(slots).sort();
  const res = await srv.request('POST', '/api/local-models/runtime/settings', {
    kvSlotsMaxBytes: 512,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
  assert.deepEqual(fs.readdirSync(slots).sort(), before);

  const empty = await srv.request('POST', '/api/local-models/runtime/settings', {});
  assert.equal(empty.status, 400);
  assert.equal(empty.body.success, false);
});

test('el tope mínimo (1 MiB) se acepta y un byte menos se rechaza', async () => {
  const min = await srv.request('POST', '/api/local-models/runtime/settings', {
    kvSlotsMaxBytes: KV_SLOTS_MIN_TOTAL_BYTES,
  });
  assert.equal(min.status, 200);
  assert.equal(min.body.kvSlotsMaxBytes, KV_SLOTS_MIN_TOTAL_BYTES);
  // Con 1 MiB sólo sobrevive el slot más reciente de los dos de 1 MiB.
  assert.deepEqual(fs.readdirSync(slots).sort(), ['kv-3.bin']);

  const below = await srv.request('POST', '/api/local-models/runtime/settings', {
    kvSlotsMaxBytes: KV_SLOTS_MIN_TOTAL_BYTES - 1,
  });
  assert.equal(below.status, 400);
  assert.equal(below.body.success, false);
  assert.deepEqual(fs.readdirSync(slots).sort(), ['kv-3.bin']);
});
