/**
 * G1-T2-READ-LOOP en el bucle del SERVIDOR (sesiones del escritorio): el modelo
 * vuelve a leer el mismo archivo una y otra vez sin que el workspace cambie. El
 * corte de mutaciones no lo ve —no hay ninguna edición aplicada— y antes de
 * esto la sesión gastaba sus 24 pasos releyendo.
 */
import { afterAll, beforeAll, describe, test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, type ServerHarness } from '../helpers/serverHarness.js';
import {
  cleanupDir,
  createApprovalSession,
  resolveApproval,
  startScriptedProvider,
  waitForApproval,
  waitForState,
  type FakeProvider,
} from './approvalHarness.js';

let srv: ServerHarness;
const resources: Array<() => Promise<void> | void> = [];

beforeAll(async () => {
  srv = await startServer();
}, 90_000);

afterAll(async () => {
  for (const cleanup of resources.reverse()) {
    try { await cleanup(); } catch { /* limpieza best-effort */ }
  }
  await srv?.stop();
}, 30_000);

describe('bucle del servidor: lecturas idénticas', () => {
  test('la cuarta lectura del mismo archivo cierra la sesión con el motivo', async () => {
    const read = { tool: 'fs.read', args: { path: 'faro.txt' } };
    const provider: FakeProvider = await startScriptedProvider([
      read,
      read,
      read,
      read,
      read,
      { text: 'Listo.' },
    ]);
    // `run: false` para crear el archivo antes del primer turno: si no existe,
    // la lectura falla y el guardia contaría igual, pero el test dejaría de
    // cubrir el caso real (lecturas que sí devuelven contenido).
    const created = await createApprovalSession(srv, provider, { run: false, maxSteps: 24 });
    resources.push(async () => {
      await provider.close();
      cleanupDir(created.cwd);
    });
    fs.writeFileSync(path.join(created.cwd, 'faro.txt'), 'hola\n');

    const started = await srv.request(
      'POST',
      `/api/agent/sessions/${created.id}/message`,
      { text: 'empieza' }
    );
    assert.equal(started.status, 202, started.raw);

    const state = await waitForState(srv, created.id, ['failed', 'error']);
    assert.match(String(state.error), /Bucle de lectura/);
    assert.match(String(state.error), /4 llamadas idénticas a `fs\.read`/);
    assert.deepEqual(state.loopCut, { guard: 'reads', tool: 'fs.read', attempts: 4 });
    // El corte por bucle también queda en el cierre: es lo que hace legible la
    // corrida headless sin abrir el paso ni el arnés de evals.
    assert.equal(state.closeReason, 'no-progress', JSON.stringify(state));
    assert.equal(state.stopReason, 'error', JSON.stringify(state));
    assert.ok(
      provider.requests() <= 5,
      `no llega a los 24 pasos (turnos pedidos al proveedor: ${provider.requests()})`
    );

    const steps = state.steps as any[];
    const reads = steps.filter((step) => step.type === 'tool_result' && step.toolId === 'fs.read');
    assert.equal(reads.length, 4, 'lectura, aviso, fallo explícito y corte');
    assert.match(String(reads[1].content), /Ya pediste el mismo input a fs\.read/);
    assert.match(String(reads[2].content), /bucle de lectura/);
    assert.deepEqual(reads[3].output, {
      skipped: 'loop',
      guard: 'reads',
      tool: 'fs.read',
      attempts: 4,
    });
    assert.ok(steps.some((step) => step.title === 'Bucle de tool detectado'));
  }, 30_000);

  test('repetir `fs.list` avisa y falla la tool pero no corta la sesión', async () => {
    const list = { tool: 'fs.list', args: { path: '.' } };
    const provider: FakeProvider = await startScriptedProvider([
      list,
      list,
      list,
      list,
      list,
      { text: 'Listo.' },
    ]);
    const created = await createApprovalSession(srv, provider, { run: false, maxSteps: 24 });
    resources.push(async () => {
      await provider.close();
      cleanupDir(created.cwd);
    });

    const started = await srv.request(
      'POST',
      `/api/agent/sessions/${created.id}/message`,
      { text: 'empieza' }
    );
    assert.equal(started.status, 202, started.raw);

    const state = await waitForState(srv, created.id, ['completed', 'failed', 'error']);
    // `fs.list` queda fuera del corte desde G1-D3-05: en esa corrida de T8 el
    // corte llegaba antes de la cuarta denegación, que era lo que la tarea mide.
    assert.equal(state.status, 'completed', String(state.error));
    assert.equal(state.loopCut, undefined, 'listar repetido no corta la sesión');
    const lists = (state.steps as any[]).filter(
      (step) => step.type === 'tool_result' && step.toolId === 'fs.list'
    );
    assert.equal(lists.length, 5, 'las cinco llamadas quedan registradas');
    assert.equal(lists[0].output?.skipped, undefined, 'la primera se ejecuta');
    assert.match(String(lists[1].content), /Ya pediste el mismo input a fs\.list/);
    assert.match(String(lists[2].content), /bucle de lectura/);
    // Aviso en la 2.ª y fallo explícito desde la 3.ª, sin `skipped: 'loop'`
    // (eso sólo lo escribe el corte) y sin corte de sesión.
    for (const step of lists.slice(2)) {
      assert.match(String(step.content), /bucle de lectura/, 'la tool falla, no la sesión');
      assert.equal(step.output?.skipped, undefined);
    }
    assert.equal(String(state.error ?? ''), '');
  }, 30_000);

  test('la ruta relativa y la absoluta del mismo archivo son una sola lectura', async () => {
    const provider: FakeProvider = await startScriptedProvider([
      { tool: 'fs.read', args: { path: 'faro.txt' } },
      { tool: 'fs.read', args: { path: './faro.txt' } },
      { text: 'Listo.' },
    ]);
    const created = await createApprovalSession(srv, provider, { run: false, maxSteps: 24 });
    resources.push(async () => {
      await provider.close();
      cleanupDir(created.cwd);
    });
    fs.writeFileSync(path.join(created.cwd, 'faro.txt'), 'hola\n');

    const started = await srv.request(
      'POST',
      `/api/agent/sessions/${created.id}/message`,
      { text: 'empieza' }
    );
    assert.equal(started.status, 202, started.raw);

    const state = await waitForState(srv, created.id, ['completed', 'failed', 'error']);
    // Con la clave resuelta contra el cwd, `faro.txt` y `./faro.txt` son la
    // misma lectura: la segunda se contesta sin ejecutar la tool y no corta.
    const reads = (state.steps as any[]).filter(
      (step) => step.type === 'tool_result' && step.toolId === 'fs.read'
    );
    assert.equal(reads.length, 2, 'la segunda llamada se contesta desde el contexto');
    assert.match(String(reads[1].content), /Ya pediste el mismo input a fs\.read/);
    assert.equal(state.status, 'completed');
    assert.equal(state.loopCut, undefined, 'reconocer la repetición no corta la sesión');
  }, 30_000);

  test('una relectura tras editar el archivo cita la edición y no el aviso genérico', async () => {
    const read = { tool: 'fs.read', args: { path: 'faro.txt' } };
    const provider: FakeProvider = await startScriptedProvider([
      { tool: 'fs.edit', args: { path: 'faro.txt', oldString: 'hola', newString: 'adios' } },
      read,
      read,
      read,
      read,
      { text: 'Listo.' },
    ]);
    const created = await createApprovalSession(srv, provider, { run: false, maxSteps: 24 });
    resources.push(async () => {
      await provider.close();
      cleanupDir(created.cwd);
    });
    fs.writeFileSync(path.join(created.cwd, 'faro.txt'), 'hola\n');

    const started = await srv.request(
      'POST',
      `/api/agent/sessions/${created.id}/message`,
      { text: 'empieza' }
    );
    assert.equal(started.status, 202, started.raw);
    const approval = await waitForApproval(srv, created.id);
    assert.equal(approval.tool, 'fs.edit');
    const allowed = await resolveApproval(srv, created.id, approval.id, 'allow-session');
    assert.equal(allowed.status, 200, allowed.raw);

    const state = await waitForState(srv, created.id, ['failed', 'error']);
    // El corte y los umbrales son los de siempre; lo que cambia es el texto del
    // aviso, que cita la edición que dejó el archivo escrito por la sesión.
    assert.match(String(state.error), /Bucle de lectura/);
    assert.deepEqual(state.loopCut, { guard: 'reads', tool: 'fs.read', attempts: 4 });

    const reads = (state.steps as any[]).filter(
      (step) => step.type === 'tool_result' && step.toolId === 'fs.read'
    );
    assert.equal(reads.length, 4, 'lectura, aviso propio de la edición, fallo y corte');
    assert.match(String(reads[1].content), /Sin cambios en faro\.txt/);
    assert.match(String(reads[1].content), /shell\.run o read_diagnostics/);
    assert.doesNotMatch(
      String(reads[1].content),
      /Ya pediste el mismo input/,
      'el aviso genérico no aplica cuando el archivo lo escribió la sesión'
    );
    assert.match(String(reads[2].content), /un archivo que ya escribiste/);
  }, 30_000);
});
