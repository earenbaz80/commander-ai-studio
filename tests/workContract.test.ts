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
import { AgentLoop, type AgentLLMClient } from '../src/agent/loop.js';
import { AgentOrchestrator } from '../src/agent/orchestrator.js';
import type { AgentState, AgentStep, AgentTask } from '../src/agent/types.js';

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

/**
 * Bucle real con tools simuladas: el LLM es un guion por turno y una escritura
 * cuenta como aplicada. Sirve para mirar qué `OBJETIVO` recibe cada turno, que
 * es lo que el replay del arnés no expone.
 */
function createContractLoop(
  respond: (goal: string, turn: number) => { thought: string; calls?: Array<{ name: string; args: unknown }> }
) {
  const steps: AgentStep[] = [];
  const goals: string[] = [];
  let state: AgentState = { task: null, plan: [], steps: [], thinking: false, running: false };
  const orchestrator = new AgentOrchestrator({
    cwd: '.',
    onStep: (step) => { steps.push(step); },
    onPlanChange: () => {},
    onStateChange: (s) => { state = s; },
    approve: async () => ({ approved: true }),
  });
  // Sin servidor, las tools fallarían: se sustituye el límite de la tool para
  // que las escrituras del guion queden como aplicadas.
  (orchestrator as any).runTool = async (tool: string, input: any) => ({
    ok: true,
    data: { tool, path: input?.path ?? '' },
  });
  let turn = 0;
  const answer = (ctx: { goal: string }) => {
    goals.push(ctx.goal);
    return respond(ctx.goal, ++turn);
  };
  const client: AgentLLMClient = {
    callJson: async (ctx) => {
      const res = answer(ctx);
      return {
        thought: res.thought,
        finish: !res.calls?.length,
        ...(res.calls?.length
          ? { toolCalls: res.calls.map((_, i) => ({ id: `c-${turn}-${i}`, tool: 'fs.read', input: {} })) }
          : {}),
      };
    },
    callTools: async (ctx) => {
      const res = answer(ctx);
      return { thought: res.thought, calls: res.calls ?? [] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);
  return { loop, goals, steps, getState: () => state };
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

test('la corrección del objetivo desaparece cuando el contrato ya está satisfecho', async () => {
  const { loop, goals, steps } = createContractLoop((_, turn) => {
    if (turn === 1) return { thought: 'El cambio de maxLength ya está; lo doy por terminado.' };
    if (turn === 2) {
      return {
        thought: 'El gate pide una edición aplicada: escribo la implementación y el test.',
        calls: [
          { name: 'fs_write', args: { path: 'slug.mjs', content: T2_NEW_SOURCE, overwrite: true } },
          { name: 'fs_write', args: { path: 'slug.test.mjs', content: T2_NEW_TEST, overwrite: true } },
        ],
      };
    }
    if (turn === 3) return { thought: 'Ya está aplicado: la suite cubre la opción nueva.' };
    if (turn === 4) {
      return { thought: 'Corro la suite para verificar.', calls: [{ name: 'shell_run', args: { command: 'node --test' } }] };
    }
    return { thought: 'Verificado: cierro.' };
  });
  const agentTask: AgentTask = {
    id: 'correccion-objetivo',
    goal: 'Deja aplicada la opción maxLength en slug.mjs y cúbrela con un test.',
    cwd: '.',
    maxSteps: 30,
    persistThread: false,
    workContract: { requiredPaths: ['slug.mjs', 'slug.test.mjs'] },
  };

  await loop.start(agentTask);
  assert.ok(await waitFor(() => loop.getCloseReason() !== null), 'la corrida no cerró');

  assert.equal(loop.getCloseReason(), 'model', JSON.stringify(steps.map((s) => s.title)));
  assert.ok(goals.length >= 3, `turnos insuficientes: ${goals.length}`);
  assert.doesNotMatch(goals[0], /CORRECCIÓN DEL OBJETIVO/);
  // Tras el rechazo, la corrección viaja en el objetivo del turno siguiente.
  assert.match(goals[1], /CORRECCIÓN DEL OBJETIVO/);
  assert.match(goals[1], /slug\.test\.mjs/);
  // Con las dos rutas aplicadas, la corrección ya no se repite: el estado del
  // gate es su único dueño y no deja texto contradiciendo al propio contrato.
  assert.doesNotMatch(goals[2], /CORRECCIÓN DEL OBJETIVO/);
  assert.equal(steps.filter((step) => step.title === 'Gate de trabajo').length, 1);
});

test('resume no olvida las ediciones aplicadas antes de la interrupción', async () => {
  const { loop, steps, getState } = createContractLoop((_, turn) => {
    if (turn === 1) {
      return {
        thought: 'Aplico el cambio en slug.mjs.',
        calls: [{ name: 'fs_write', args: { path: 'slug.mjs', content: T2_NEW_SOURCE, overwrite: true } }],
      };
    }
    return { thought: 'Ya está aplicado: cierro.' };
  });
  const agentTask: AgentTask = {
    id: 'resume-gate',
    goal: 'Deja aplicado el cambio en slug.mjs.',
    cwd: '.',
    // Alcanza para editar pero no para cerrar: la corrida se corta después de
    // la escritura, que es la que tiene que sobrevivir al `resume`. El paso
    // «Inicio» y el razonamiento ya consumen dos, y el presupuesto de tools es
    // la mitad de lo que queda: con 4 alcanza para una escritura.
    maxSteps: 4,
    persistThread: false,
    workContract: { requiredPaths: ['slug.mjs'] },
  };

  await loop.start(agentTask);
  assert.ok(await waitFor(() => !getState().running), 'la primera corrida no se detuvo');
  assert.equal(
    loop.getCloseReason(),
    'cap',
    `detalle: ${loop.getCloseDetail()} · pasos: ${JSON.stringify(steps.map((s) => `${s.type}/${s.title}`))}`
  );
  const beforeResume = steps.length;

  await loop.resume({ ...agentTask, maxSteps: 8 });
  assert.ok(
    await waitFor(() => loop.getCloseReason() === 'model' || loop.getCloseReason() === 'gate'),
    'la continuación no cerró'
  );

  // Lo aplicado antes del corte sigue valiendo: no vuelve a exigir slug.mjs.
  assert.equal(loop.getCloseReason(), 'model', JSON.stringify(steps.slice(beforeResume).map((s) => s.title)));
  assert.equal(
    steps.slice(beforeResume).filter((step) => step.title === 'Gate de trabajo').length,
    0,
    'la continuación no debe reabrir el gate por trabajo ya aplicado'
  );
});
