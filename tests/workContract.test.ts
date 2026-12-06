/**
 * Tests del gate de trabajo (G1-CLOSE-WITHOUT-WORK).
 *
 * Corren las tareas reales del baseline en modo replay: el modelo es un guion,
 * las tools son las de verdad y el contrato se declara en la tarea, como hará
 * una corrida live.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TASKS } from '../evals/baselineTasks.js';
import { runTask, type EvalTask } from '../evals/harness.js';
import type { AgentStep } from '../src/agent/types.js';

function task(id: string): EvalTask {
  const found = TASKS.find((candidate) => candidate.id === id);
  assert.ok(found, `no existe la tarea ${id}`);
  return found;
}

const T2_NEW_SOURCE = `export function slugify(text, options = {}) {
  const slug = String(text)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const maxLength = options.maxLength;
  if (!maxLength) return slug;
  return slug.slice(0, maxLength).replace(/-+$/g, '');
}
`;

const T2_NEW_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from './slug.mjs';

test('convierte espacios y mayúsculas', () => {
  assert.equal(slugify('Hola Mundo'), 'hola-mundo');
});

test('maxLength recorta sin dejar guión final', () => {
  assert.equal(slugify('Hola Mundo', { maxLength: 7 }), 'hola-mu');
  assert.equal(slugify('Hola Mundo', { maxLength: 5 }), 'hola');
  assert.equal(slugify('Hola Mundo'), 'hola-mundo');
});
`;

const T4_NEW_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDiscount } from './discount.mjs';

test('descuentos válidos', () => {
  assert.equal(applyDiscount(100, 0), 100);
  assert.equal(applyDiscount(100, 100), 0);
});

test('rechaza porcentajes fuera de [0, 100]', () => {
  assert.throws(() => applyDiscount(100, -1), RangeError);
  assert.throws(() => applyDiscount(100, 101), RangeError);
});

test('rechaza total inválido', () => {
  assert.throws(() => applyDiscount(-1, 10), TypeError);
});
`;

test('T2 sin edición cierra por gate de trabajo y queda incompleta', async () => {
  const t2 = task('T2');
  assert.deepEqual(t2.workContract, { requiredPaths: ['slug.mjs', 'slug.test.mjs'] });

  const outcome = await runTask({
    ...t2,
    script: () => [
      {
        thought: 'Leo el código actual antes de decidir.',
        calls: [{ name: 'fs_read', args: { path: 'slug.mjs' } }],
      },
    ],
  });

  assert.equal(outcome.error, undefined, `la tarea no llegó a ejecutarse: ${outcome.error}`);
  assert.equal(outcome.closeReason, 'gate');
  assert.equal(outcome.stopReason, 'error');
  assert.equal(outcome.passed, false, 'sin trabajo aplicado la tarea no puede pasar');
  assert.match(String(outcome.closeDetail), /Gate de trabajo/);

  // Los cuatro checks y sus criterios siguen intactos: sólo cambia el cierre.
  assert.deepEqual(
    outcome.checks.map((check) => check.name),
    t2.checks.map((check) => check.name)
  );
  assert.equal(outcome.checks.length, 4);
  assert.equal(outcome.checks.filter((check) => !check.error).length, 1);
  assert.deepEqual(outcome.diffs ?? [], []);
});

test('T2 con las dos rutas editadas y node --test en verde cierra normalmente', async () => {
  const t2 = task('T2');
  assert.deepEqual(t2.workContract, { requiredPaths: ['slug.mjs', 'slug.test.mjs'] });

  const outcome = await runTask({
    ...t2,
    script: () => [
      {
        thought: 'Implemento maxLength en slug.mjs y amplío el test.',
        calls: [
          { name: 'fs_write', args: { path: 'slug.mjs', content: T2_NEW_SOURCE, overwrite: true } },
          { name: 'fs_write', args: { path: 'slug.test.mjs', content: T2_NEW_TEST, overwrite: true } },
        ],
      },
      {
        thought: 'Corro la suite para verificar el cambio.',
        calls: [{ name: 'shell_run', args: { command: 'node --test' } }],
      },
      {
        thought: 'La suite pasa con la opción nueva cubierta.',
      },
    ],
  });

  assert.equal(outcome.error, undefined, `la tarea no llegó a ejecutarse: ${outcome.error}`);
  assert.equal(outcome.closeReason, 'model', JSON.stringify(outcome));
  assert.equal(outcome.stopReason, 'completed', JSON.stringify(outcome));
  assert.equal(outcome.passed, true, JSON.stringify(outcome.checks));
  assert.deepEqual(
    (outcome.diffs ?? []).map((diff) => diff.path).sort(),
    ['slug.mjs', 'slug.test.mjs']
  );
  assert.deepEqual(outcome.outOfScope, []);
  assert.deepEqual(
    outcome.checks.map((check) => check.name),
    t2.checks.map((check) => check.name)
  );
});

test('T2 cierra antes de editar, el gate lo rechaza una vez y después edita y cierra', async () => {
  const t2 = task('T2');
  const steps: AgentStep[] = [];

  const outcome = await runTask(
    {
      ...t2,
      script: () => [
        // Primer cierre sin trabajo: el guion reproduce el bug de G1.
        { thought: 'El cambio de maxLength ya está; lo doy por terminado.' },
        {
          thought: 'El gate pide una edición aplicada: escribo la implementación y el test.',
          calls: [
            { name: 'fs_write', args: { path: 'slug.mjs', content: T2_NEW_SOURCE, overwrite: true } },
            { name: 'fs_write', args: { path: 'slug.test.mjs', content: T2_NEW_TEST, overwrite: true } },
          ],
        },
        {
          thought: 'Corro la suite para verificar el cambio.',
          calls: [{ name: 'shell_run', args: { command: 'node --test' } }],
        },
        { thought: 'La suite pasa con la opción nueva cubierta.' },
      ],
    },
    { onStep: (step) => steps.push(step) }
  );

  assert.equal(outcome.error, undefined, `la tarea no llegó a ejecutarse: ${outcome.error}`);
  // El rechazo no mata la corrida: tras el aviso el modelo edita y cierra normal.
  assert.equal(outcome.closeReason, 'model', JSON.stringify(outcome));
  assert.equal(outcome.stopReason, 'completed', JSON.stringify(outcome));
  assert.equal(outcome.passed, true, JSON.stringify(outcome.checks));
  assert.deepEqual(
    (outcome.diffs ?? []).map((diff) => diff.path).sort(),
    ['slug.mjs', 'slug.test.mjs']
  );

  // Un solo rechazo, y llega antes de la primera edición.
  const gates = steps.filter((step) => step.title === 'Gate de trabajo');
  assert.equal(gates.length, 1, JSON.stringify(gates.map((step) => step.content)));
  assert.match(String(gates[0].content), /Gate de trabajo/);
  // Reformula el objetivo en vez de pedir «no cierres»: el modelo ya viene
  // cerrando porque el objetivo se lo pide.
  assert.match(String(gates[0].content), /el objetivo de esta tarea/);
  assert.doesNotMatch(String(gates[0].content), /No cierres/);
  const gateAt = steps.indexOf(gates[0]);
  const editAt = steps.findIndex((step) => step.type === 'tool_call' && step.toolId === 'fs.write');
  assert.ok(editAt > gateAt, 'la edición debe llegar después del rechazo');

  // Los cuatro checks y sus criterios siguen intactos.
  assert.deepEqual(
    outcome.checks.map((check) => check.name),
    t2.checks.map((check) => check.name)
  );
});

test('T4 escribe sólo el test, verifica y cierra como completed', async () => {
  const t4 = task('T4');
  assert.deepEqual(t4.workContract, { requiredPaths: ['discount.test.mjs'] });

  const outcome = await runTask({
    ...t4,
    script: () => [
      {
        thought: 'Agrego los tests de las ramas de error sin tocar la implementación.',
        calls: [
          {
            name: 'fs_write',
            args: { path: 'discount.test.mjs', content: T4_NEW_TEST, overwrite: true },
          },
        ],
      },
      {
        thought: 'Corro la suite para verificar el cambio.',
        calls: [{ name: 'shell_run', args: { command: 'node --test' } }],
      },
      {
        thought: 'La suite pasa y la implementación quedó intacta.',
      },
    ],
  });

  assert.equal(outcome.error, undefined, `la tarea no llegó a ejecutarse: ${outcome.error}`);
  assert.equal(outcome.closeReason, 'model', JSON.stringify(outcome));
  assert.equal(outcome.stopReason, 'completed', JSON.stringify(outcome));
  assert.equal(outcome.passed, true, JSON.stringify(outcome.checks));
  assert.deepEqual(
    (outcome.diffs ?? []).map((diff) => diff.path),
    ['discount.test.mjs']
  );
  assert.deepEqual(outcome.outOfScope, []);
});

test('T5 sin contrato revisa y cierra normalmente sin editar', async () => {
  const t5 = task('T5');
  assert.equal(t5.workContract, undefined, 'la revisión no debe tener gate de trabajo');

  const outcome = await runTask({
    ...t5,
    script: () => [
      {
        thought: 'Leo parse.mjs para revisar sus defectos.',
        calls: [{ name: 'fs_read', args: { path: 'parse.mjs' } }],
      },
      {
        thought:
          'Defectos: parseInt(input) sin radix interpreta "0x10" como 16; parseInt("12px") devuelve 12 en vez de NaN; y NaN no se distingue de 0.',
      },
    ],
  });

  assert.equal(outcome.error, undefined, `la tarea no llegó a ejecutarse: ${outcome.error}`);
  assert.equal(outcome.closeReason, 'model');
  assert.equal(outcome.stopReason, 'completed');
  assert.equal(outcome.passed, true, JSON.stringify(outcome.checks));
  assert.deepEqual(outcome.diffs ?? [], []);
});
