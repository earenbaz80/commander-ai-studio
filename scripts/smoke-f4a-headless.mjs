/**
 * Smoke headless del flujo de la extension (F4A C1/C2/C4 sin ventana):
 *   crear sesion -> SSE -> approval con diff -> aplicar -> cotejar sessionId.
 *
 * No sustituye la evidencia manual de VS Code: no abre la ventana ni el
 * webview. Corre contra el servidor empaquetado (`cli-dist/commander.mjs
 * serve`), arrancado a mano desde la raiz del repo para que lea la clave del
 * .env; nunca imprime la clave. Protocolo: docs/parity/f4a-evidence-runbook.md
 * (seccion 8).
 *
 * Uso (desde la raiz del repo):
 *   npm run build:cli
 *   node cli-dist/commander.mjs serve --port 3299 --host 127.0.0.1
 *   SMOKE_BASE=http://127.0.0.1:3299 node scripts/smoke-f4a-headless.mjs
 *
 * Variables: SMOKE_BASE (default http://127.0.0.1:3299), SMOKE_MODEL (vacio =
 * modelo por defecto del CLI), SMOKE_WS (workspace desechable a recrear).
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:3299';
const WS = path.resolve(process.env.SMOKE_WS || '.commander/f4a-vscode/smoke-ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (line) => console.log(line);
const fail = [];

function resetWs() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.mkdirSync(WS, { recursive: true });
  fs.writeFileSync(path.join(WS, 'nota.txt'), 'hola mundo\n', 'utf8');
}

async function call(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* respuesta no JSON */
  }
  return { status: res.status, json, text };
}

resetWs();
log(`workspace: ${WS}`);
log(`antes  nota.txt = ${JSON.stringify(fs.readFileSync(path.join(WS, 'nota.txt'), 'utf8'))}`);

const created = await call('POST', '/api/agent/sessions', {
  goal: 'Edita el archivo nota.txt de este workspace: reemplaza exactamente la palabra hola por adios usando fs.edit. No toques ningun otro archivo. Cuando el cambio este aplicado responde "listo".',
  cwd: WS,
  run: true,
  maxSteps: 12,
  ...(process.env.SMOKE_MODEL ? { model: process.env.SMOKE_MODEL } : {}),
});
if (created.status !== 200 || typeof created.json?.session?.id !== 'string') {
  log(`FALLO crear sesion: HTTP ${created.status} ${created.text.slice(0, 400)}`);
  process.exit(1);
}
const id = created.json.session.id;
log(`POST /api/agent/sessions -> ${created.status} sessionId=${id} model=${created.json.session.model} status=${created.json.session.status}`);

const events = [];
let approval = null;
let decided = false;
let approvalStatus = null;
let diffLines = 0;
const ac = new AbortController();
const sse = await fetch(`${BASE}/api/agent/sessions/${encodeURIComponent(id)}/stream?after=0`, {
  headers: { Accept: 'text/event-stream' },
  signal: ac.signal,
});
log(`GET /stream -> ${sse.status} ${sse.headers.get('content-type')}`);
if (sse.status !== 200) {
  log(`FALLO stream: HTTP ${sse.status}`);
  process.exit(1);
}

const reader = sse.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
const handleFrame = (frame) => {
  let name = 'message';
  let data = '';
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) name = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  if (!data) return;
  let payload = null;
  try {
    payload = JSON.parse(data);
  } catch {
    return;
  }
  events.push({ name, payload });
  if (payload?.type === 'approval_request' && !approval) approval = payload.approval;
  if (payload?.type === 'approval_result') approvalStatus = payload;
};
const pump = (async () => {
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        handleFrame(frame);
      }
    }
  } catch (e) {
    if (e?.name !== 'AbortError') log(`stream error: ${e?.message || e}`);
  }
})();

// 900 s: los modelos lentos (NVIDIA) tardaron minutos en la primera pasada.
const deadline = Date.now() + 900_000;
let finalState = null;
while (Date.now() < deadline) {
  if (approval && !decided) {
    decided = true;
    const diff = String(approval.diff ?? '');
    diffLines = diff ? diff.split('\n').length : 0;
    log(`approval_request id=${approval.id} tool=${approval.tool} input=${JSON.stringify(approval.input).slice(0, 160)}`);
    log(`diff presente: ${diff ? `${diffLines} lineas` : 'NO'}`);
    for (const line of diff.split('\n').slice(0, 14)) log(`  | ${line}`);
    const res = await call(
      'POST',
      `/api/agent/sessions/${encodeURIComponent(id)}/approvals/${encodeURIComponent(approval.id)}`,
      { decision: 'allow' }
    );
    log(`POST /approvals/${approval.id} {allow} -> ${res.status} ${res.text.slice(0, 200)}`);
  }
  const st = await call('GET', `/api/agent/sessions/${encodeURIComponent(id)}`);
  const running = st.json?.running === true || st.json?.state?.status === 'running';
  if (!running) {
    finalState = st.json?.state ?? null;
    log(`GET /sessions/${id} -> ${st.status} status=${finalState?.status} pasos=${finalState?.steps?.length ?? '?'}`);
    break;
  }
  await sleep(1000);
}

ac.abort();
await pump.catch(() => {});
if (!finalState) {
  const st = await call('GET', `/api/agent/sessions/${encodeURIComponent(id)}`);
  finalState = st.json?.state ?? null;
  log(`sin cierre en 900 s; estado: ${st.status} ${finalState?.status}`);
}

const after = fs.readFileSync(path.join(WS, 'nota.txt'), 'utf8');
log(`despues nota.txt = ${JSON.stringify(after)}`);

const titles = (finalState?.steps ?? []).map((s) => s.title).filter(Boolean);
log(`pasos (${titles.length}): ${titles.join(' | ').slice(0, 600)}`);
const answerStep = [...(finalState?.steps ?? [])].reverse().find((s) => s.title === 'Finalizado');
if (answerStep) log(`respuesta: ${String(answerStep.content).slice(0, 200)}`);
// Cierre tal como lo devuelve el estado: es lo que permite leer la corrida
// headless sin pasar por el arnes de evals.
const closeReason = finalState?.closeReason ?? null;
const stopReason = finalState?.stopReason ?? null;
// Quien respondio y cuantas llamadas costo: una corrida del motor local cierra
// igual que una remota y sin esto se contaba como evidencia valida.
const answeredBy = finalState?.answeredBy ?? null;
const modelCalls = finalState?.modelCalls ?? null;
log(
  `cierre: closeReason=${closeReason ?? '?'} stopReason=${stopReason ?? '?'} ` +
    `answeredBy=${answeredBy ?? '?'} modelCalls=${modelCalls ?? '?'}`
);

const listed = await call('GET', '/api/agent/sessions');
const ids = (listed.json?.sessions ?? []).map((s) => s.id);
const times = ids.filter((x) => x === id).length;
log(`GET /api/agent/sessions -> ${listed.status} sesiones=${ids.length} ocurrencias_de_${id}=${times}`);
log(`eventos SSE: ${events.length} · tipos: ${[...new Set(events.map((e) => e.name))].join(', ')}`);
if (approvalStatus) log(`approval_result: ${approvalStatus.decision ?? approvalStatus.payload?.decision} latencyMs=${approvalStatus.latencyMs ?? approvalStatus.payload?.latencyMs ?? '?'}`);

const check = (ok, text) => (ok ? log(`OK   ${text}`) : (fail.push(text), log(`FALLO ${text}`)));

check(sse.status === 200, 'SSE abre con 200 y text/event-stream');
check(events.some((e) => e.name === 'approval_request'), 'llega approval_request por SSE');
check(diffLines > 0, 'la aprobacion trae diff');
check(approvalStatus !== null, 'la decision se confirma con approval_result');
check(!/hola/.test(after) && /adios/.test(after), 'el diff se aplico: nota.txt dice "adios"');
check(finalState?.id === id || finalState?.id === undefined, `el estado devuelve el mismo id (${id})`);
check(times === 1, 'el listado contiene el id exactamente una vez');
check(String(finalState?.status) === 'completed', `la sesion cierra completed (fue ${finalState?.status})`);
check(closeReason === 'model', `la sesion cierra por el modelo (closeReason=${closeReason})`);
check(stopReason === 'completed', `stopReason=completed (fue ${stopReason})`);
check(answeredBy !== 'local', `la corrida no la respondio el motor local (answeredBy=${answeredBy})`);

log(fail.length === 0 ? '\nSMOKE OK' : `\nSMOKE CON ${fail.length} FALLO(S)`);
process.exit(fail.length === 0 ? 0 : 1);
