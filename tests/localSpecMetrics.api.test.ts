/**
 * `/api/local-models/runtime` publica los tokens por paso y la aceptación del
 * último turno leídos de `/metrics` del runtime. El doble de llama-server sirve
 * los mismos contadores que la build real con `--metrics`
 * (`n_decode_total`, `tokens_predicted_total` y los dos de `spec_decode`), así
 * que el test cubre el camino completo: delta por turno → estado del panel.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnServer, type ServerHarness } from './helpers/serverHarness.js';

let srv: ServerHarness;
let fake: http.Server;
let modelsDir: string;

/** Acumulados del runtime, como los contadores Prometheus del proceso real. */
const counters = { decoded: 0, predicted: 0, drafted: 0, accepted: 0 };

/** Un turno del doble: 64 tokens en 31 pasos, 35 de 57 propuestas aceptadas. */
const TURN = { decoded: 31, predicted: 64, drafted: 57, accepted: 35 };

const metricsText = () =>
  [
    '# HELP llamacpp:n_decode_total Number of decode calls performed',
    `llamacpp:prompt_tokens_total ${counters.predicted}`,
    `llamacpp:tokens_predicted_total ${counters.predicted}`,
    `llamacpp:n_decode_total ${counters.decoded}`,
    `llamacpp:spec_decode_num_draft_tokens_total ${counters.drafted}`,
    `llamacpp:spec_decode_num_accepted_tokens_total ${counters.accepted}`,
    'llamacpp:requests_processing 0',
    '',
  ].join('\n');

before(async () => {
  fake = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/metrics') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(metricsText());
      return;
    }
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      JSON.parse(raw || '{}');
      counters.decoded += TURN.decoded;
      counters.predicted += TURN.predicted;
      counters.drafted += TURN.drafted;
      counters.accepted += TURN.accepted;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: TURN.predicted, total_tokens: 74 },
        })
      );
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const address = fake.address();
  if (!address || typeof address === 'string') throw new Error('el doble no tomó puerto');

  modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-spec-'));
  fs.writeFileSync(path.join(modelsDir, 'modelo.gguf'), 'GGUF');
  process.env.COMMANDER_LOCAL_MODELS_DIR = modelsDir;
  process.env.COMMANDER_LOCAL_RUNTIME_URL = `http://127.0.0.1:${address.port}`;

  srv = await spawnServer();
});

after(async () => {
  await srv?.stop();
  await new Promise<void>((resolve) => fake?.close(() => resolve()));
  fs.rmSync(modelsDir, { recursive: true, force: true });
  delete process.env.COMMANDER_LOCAL_MODELS_DIR;
  delete process.env.COMMANDER_LOCAL_RUNTIME_URL;
});

test('el estado del runtime muestra tokens por paso y aceptación del último turno', async () => {
  const before = await fetch(`${srv.baseUrl}/api/local-models/runtime`);
  const beforeBody: any = await before.json();
  assert.equal(beforeBody.spec ?? null, null, 'sin turnos todavía no hay medición');

  const generated = await fetch(`${srv.baseUrl}/api/local-models/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'modelo.gguf', prompt: 'cuenta hasta diez', maxTokens: 64 }),
  });
  const generatedBody: any = await generated.json();
  assert.equal(generatedBody.success, true, JSON.stringify(generatedBody));

  const res = await fetch(`${srv.baseUrl}/api/local-models/runtime`);
  const body: any = await res.json();
  assert.equal(res.status, 200);
  assert.ok(body.spec, 'el estado debería traer la medición del turno');
  assert.equal(body.spec.tokens, 64);
  assert.equal(body.spec.decodeSteps, 31);
  assert.ok(Math.abs(body.spec.tokensPerStep - 64 / 31) < 1e-9);
  assert.equal(body.spec.draftTokens, 57);
  assert.equal(body.spec.draftAccepted, 35);
  assert.ok(Math.abs(body.spec.acceptancePct - (35 / 57) * 100) < 1e-9);

  // Un segundo turno mide su propio delta, no el acumulado.
  await fetch(`${srv.baseUrl}/api/local-models/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'modelo.gguf', prompt: 'otra vez', maxTokens: 64 }),
  });
  const second: any = await (await fetch(`${srv.baseUrl}/api/local-models/runtime`)).json();
  assert.equal(second.spec.tokens, 64);
  assert.equal(second.spec.decodeSteps, 31);
  assert.equal(second.spec.draftTokens, 57);
});
