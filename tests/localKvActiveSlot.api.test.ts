/**
 * El slot activo publica las marcas de su restore en
 * `GET /api/local-models/runtime`. La suite no levanta llama.cpp, así que el
 * estado no tendría `active`: la variable `COMMANDER_LOCAL_KV_ACTIVE_SLOT`
 * nombra el slot que el endpoint publica como activo.
 *
 * Este archivo levanta su propio server (arnés `spawnServer`, puerto efímero)
 * porque necesita su `COMMANDER_LOCAL_RUNTIME_SETTINGS` y esa variable al
 * arrancar; el server compartido no las hereda.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnServer, type ServerHarness } from './helpers/serverHarness.js';

let srv: ServerHarness;
let dir: string;
let slots: string;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-kv-active-'));
  slots = path.join(dir, 'kv-slots');
  fs.mkdirSync(slots);
  fs.writeFileSync(path.join(slots, 'kv-abc.bin'), Buffer.alloc(1024));
  // Metadatos de un slot aparcado por el pid 25752 y restaurado por el 18884.
  fs.writeFileSync(
    path.join(slots, 'kv-abc.bin.json'),
    JSON.stringify({
      model: 'modelo.gguf',
      tokens: 1_794,
      pid: 25_752,
      savedAt: 1_700_000_000_000,
      restoredPid: 18_884,
      restoredAt: 1_700_000_100_000,
    })
  );
  srv = await spawnServer({
    env: {
      COMMANDER_LOCAL_RUNTIME_SETTINGS: path.join(dir, 'local-runtime.json'),
      COMMANDER_LOCAL_KV_ACTIVE_SLOT: 'kv-abc.bin',
    },
  });
});

after(async () => {
  await srv?.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('GET /api/local-models/runtime publica restoredPid/restoredAt del slot activo', async () => {
  const res = await srv.request('GET', '/api/local-models/runtime');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.kv.active, {
    file: 'kv-abc.bin',
    tokens: 1_794,
    restoredPid: 18_884,
    restoredAt: 1_700_000_100_000,
  });
});
