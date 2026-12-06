import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentLoop, RepeatGuard, callSignature, type AgentLLMClient } from '../src/agent/loop.js';
import { AgentOrchestrator } from '../src/agent/orchestrator.js';
import type { AgentTask, AgentStep, AgentState } from '../src/agent/types.js';
import { AGENT_FUNCTION_DECLARATIONS, mapFunctionCall } from '../src/agent/fnTools.js';
import { PLAN_TOOL, normalizePlan } from '../src/agent/plan.js';
import { RunPluginLifecycle } from '../src/agent/pluginLifecycle.js';

/**
 * LLM fake determinista: alterna toolCalls (fs.read) y finish.
 * Registra qué método (callJson / callTools) invoca el loop según el dialecto.
 */
function createFakeLLM() {
  let turn = 0;
  const invoked: string[] = [];
  const next = () => { turn += 1; return turn; };
  const client: AgentLLMClient = {
    callJson: async () => {
      invoked.push('callJson');
      const t = next();
      if (t % 3 === 0) return { thought: `paso ${t}: objetivo cumplido`, finish: true, answer: 'listo' };
      return {
        thought: `paso ${t}: leyendo package.json`,
        plan: [{ id: `p${t}`, text: 'leer package.json', done: false }],
        toolCalls: [{ id: `t${t}`, tool: 'fs.read', input: { path: 'package.json' } }],
      };
    },
    callTools: async () => {
      invoked.push('callTools');
      const t = next();
      if (t % 3 === 0) return { thought: `paso ${t}: objetivo cumplido`, calls: [] };
      return {
        thought: `paso ${t}: leyendo package.json`,
        calls: [{ name: 'fs_read', args: { path: 'package.json' } }],
      };
    },
  };
  return { client, invoked };
}

function createMockOrchestrator(
  cwd = '.',
  overrides: { runTool?: (tool: string, input: unknown) => Promise<{ ok: boolean; data?: unknown; error?: string }> } = {}
) {
  const steps: AgentStep[] = [];
  let state: AgentState = {
    task: null,
    plan: [],
    steps: [],
    thinking: false,
    running: false,
  };

  const orchestrator = new AgentOrchestrator({
    cwd,
    onStep: (step) => { steps.push(step); },
    onPlanChange: () => {},
    onStateChange: (s) => { state = s; },
    approve: async ({}) => ({ approved: true }),
  });
  // Sin servidor, las tools fallan: los tests que necesitan un `ok` sustituyen
  // el límite de la tool, no el estado del bucle.
  if (overrides.runTool) (orchestrator as any).runTool = overrides.runTool;

  return { orchestrator, steps, getState: () => state };
}

function createLoop(model: string) {
  const { orchestrator, steps, getState } = createMockOrchestrator();
  const { client, invoked } = createFakeLLM();
  const loop = new AgentLoop(orchestrator, model, client);
  return { loop, orchestrator, steps, getState, invoked };
}

test('AgentLoop se inicia correctamente', async () => {
  const { loop, getState } = createLoop('gemini-2.0-flash');

  const task: AgentTask = { id: 'test-1', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);

  const state = getState();
  assert.equal(state.running, true);
  assert.equal(state.task?.id, 'test-1');
  assert.equal(state.thinking, true);
  loop.stop();
});

test('AgentLoop se detiene correctamente', async () => {
  const { loop, getState } = createLoop('gemini-2.0-flash');

  const task: AgentTask = { id: 'test-2', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);
  loop.stop();

  const state = getState();
  assert.equal(state.running, false);
  assert.equal(state.thinking, false);
});

test('AgentLoop registra pensamientos', async () => {
  const { loop, steps } = createLoop('gemini-2.0-flash');

  const task: AgentTask = { id: 'test-3', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);

  const thoughtSteps = steps.filter((s) => s.type === 'thought');
  assert.ok(thoughtSteps.length > 0, 'Debería registrar pensamientos');
  loop.stop();
});

test('AgentLoop respeta maxSteps', async () => {
  const { loop, getState } = createLoop('gemini-2.0-flash');

  const task: AgentTask = { id: 'test-4', goal: 'Test goal', cwd: '.', maxSteps: 3 };
  await loop.start(task);

  const state = getState();
  assert.ok(state.steps.length <= 3, `Debería respetar maxSteps (obtenido: ${state.steps.length})`);
  loop.stop();
});

test('AgentOrchestrator maneja tools requiriendo aprobación', async () => {
  const { orchestrator } = createMockOrchestrator();

  // Shell run requiere aprobación
  const result = await orchestrator.runTool('shell.run', { command: 'echo test' });
  // El resultado depende de si shell.run está disponible, pero al menos debería intentar aprobar
  assert.equal(typeof result.ok, 'boolean');
});

test('AgentOrchestrator maneja tool no encontrada', async () => {
  const { orchestrator } = createMockOrchestrator();
  const result = await orchestrator.runTool('tool.inexistente' as any, {});
  assert.equal(result.ok, false);
  assert.ok(result.error?.includes('no encontrado') || result.error?.includes('no encontrada'));
});

test('AgentLoop con modelo nativo usa function calling', async () => {
  const { loop, getState } = createLoop('gemini-2.0-flash');

  const task: AgentTask = { id: 'test-5', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);

  const state = getState();
  assert.equal(state.running, true);
  loop.stop();
});

test('AgentLoop con modelo Ollama usa tool-calling nativo (dialecto OpenAI)', async () => {
  const { loop, getState, invoked } = createLoop('ollama/llama3.2');

  const task: AgentTask = { id: 'test-6', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);

  const state = getState();
  assert.equal(state.running, true);
  assert.ok(invoked.includes('callTools'), 'Ollama debe usar callTools (dialecto OpenAI)');
  loop.stop();
});

test('AgentLoop con modelo Pollinations usa JSON mode (sin tool-calling nativo)', async () => {
  const { loop, getState, invoked } = createLoop('pollinations/openai');

  const task: AgentTask = { id: 'test-6b', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);

  const state = getState();
  assert.equal(state.running, true);
  assert.ok(invoked.includes('callJson'), 'Pollinations debe usar callJson (dialecto json-text)');
  assert.ok(!invoked.includes('callTools'), 'Pollinations NO debe usar callTools');
  loop.stop();
});

test('AgentLoop con un modelo Freebuff con tool-calls usa la vía nativa', async () => {
  const { loop, getState, invoked } = createLoop('freebuff/gpt-6-luna');

  const task: AgentTask = { id: 'test-6c', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);

  assert.equal(getState().running, true);
  assert.ok(invoked.includes('callTools'), 'Freebuff con tool-calls debe usar callTools');
  loop.stop();
});

test('AgentLoop con un modelo Freebuff sin tool-calls cae a JSON en texto', async () => {
  const { loop, getState, invoked } = createLoop('freebuff/qwen-chat-7b');

  const task: AgentTask = { id: 'test-6d', goal: 'Test goal', cwd: '.', maxSteps: 5 };
  await loop.start(task);

  assert.equal(getState().running, true);
  assert.ok(invoked.includes('callJson'), 'Freebuff sin tool-calls debe usar callJson');
  assert.ok(!invoked.includes('callTools'), 'no debe gastar un paso en un tool-call que el modelo no sabe hacer');
  loop.stop();
});

/**
 * El bucle de escritorio no tiene allowlist propia. Sus subagentes son
 * sesiones del servidor (`task`/`spawn_agents` → `executeTask`) y allí
 * `AgentSession` filtra catálogo y declaraciones por `allowedTools`
 * (`tests/agentTaskIntegration.test.ts`). Aquí se fija que el padre siga
 * ofreciendo el catálogo completo, para que un filtro accidental no deje la
 * app sin tools.
 */
test('el prompt del bucle de escritorio ofrece el catálogo completo', async () => {
  const { orchestrator } = createMockOrchestrator();
  const schemas: string[] = [];
  const client: AgentLLMClient = {
    callJson: async (ctx) => {
      schemas.push(ctx.toolSchema);
      return { thought: 'fin', finish: true, answer: 'listo' };
    },
    callTools: async (ctx) => {
      schemas.push(ctx.toolSchema);
      return { thought: 'fin', calls: [] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'test-catalogo', goal: 'Test goal', cwd: '.', maxSteps: 3 });
  loop.stop();

  assert.ok(schemas.length > 0, 'el loop pidió al menos un turno');
  const ids = JSON.parse(schemas[0]).map((t: { id: string }) => t.id);
  for (const tool of ['fs.read', 'fs.write', 'shell.run', 'git.status']) {
    assert.ok(ids.includes(tool), `el catálogo completo debe ofrecer ${tool}`);
  }
});

/**
 * El prompt respeta la allowlist del proyecto. `enforceTool` ya denegaba al
 * ejecutar, pero el modelo veía y pedía tools que se iban a rechazar. El bucle
 * corre en el navegador, así que la lista llega por `/api/permissions` (la
 * misma que leen el panel y el servidor).
 */
test('el schema del prompt no anuncia tools fuera de allowedTools del proyecto', async () => {
  const { orchestrator } = createMockOrchestrator();
  const schemas: string[] = [];
  const client: AgentLLMClient = {
    callJson: async (ctx) => {
      schemas.push(ctx.toolSchema);
      return { thought: 'fin', finish: true, answer: 'listo' };
    },
    callTools: async (ctx) => {
      schemas.push(ctx.toolSchema);
      return { thought: 'fin', calls: [] };
    },
  };
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    const u = String(url);
    urls.push(u);
    if (u.startsWith('/api/permissions')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          permissions: { allowedTools: ['fs.read', 'fs.list', 'fs.write', 'task'] },
        }),
      } as any;
    }
    return { ok: false, status: 404, json: async () => ({}) } as any;
  }) as any;
  try {
    const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);
    await loop.start({ id: 'test-allowlist', goal: 'Test goal', cwd: '.', maxSteps: 3 });
    loop.stop();
  } finally {
    globalThis.fetch = original;
  }

  assert.ok(urls.some((u) => u.startsWith('/api/permissions')), 'el bucle pide la allowlist del proyecto');
  assert.ok(schemas.length > 0, 'el loop pidió al menos un turno');
  const ids = JSON.parse(schemas[0]).map((t: { id: string }) => t.id);
  for (const permitida of ['fs.read', 'fs.write']) {
    assert.ok(ids.includes(permitida), `la allowlist debe anunciar ${permitida}`);
  }
  for (const fuera of ['shell.run', 'git.status', 'browser', 'fs.edit']) {
    assert.equal(ids.includes(fuera), false, `no debe anunciar ${fuera}, fuera de la allowlist`);
  }
});

// ── update_plan: plan en la vía nativa ────────────────────────────────
// `stepNative` no recibe un campo `plan` del proveedor, así que el plan sólo
// puede llegar por esta pseudo-tool. Antes, con modelos de function calling el
// panel de plan se quedaba vacío para siempre.

test('update_plan se declara al modelo pero no se mapea a una tool del registro', () => {
  const decl = AGENT_FUNCTION_DECLARATIONS.find((d) => d.name === PLAN_TOOL);
  assert.ok(decl, 'update_plan debe estar en las declaraciones de funciones');
  assert.equal(mapFunctionCall(PLAN_TOOL, { items: [] }), null, 'no debe resolverse a una tool ejecutable');
});

test('AgentLoop aplica update_plan en la vía nativa y no lo toma por respuesta final', async () => {
  const { orchestrator, steps, getState } = createMockOrchestrator();
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turns += 1;
      return {
        thought: 'planifico',
        calls: [
          {
            name: PLAN_TOOL,
            args: {
              items: [
                { id: 'p1', text: 'leer el repo' },
                { id: 'p2', text: 'editar el bucle', done: true },
              ],
            },
          },
        ],
      };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'plan-1', goal: 'Test goal', cwd: '.', maxSteps: 5 });

  const state = getState();
  assert.equal(turns, 1, 'debe usar la vía nativa');
  assert.deepEqual(
    state.plan.map((p) => ({ id: p.id, text: p.text, done: p.done })),
    [
      { id: 'p1', text: 'leer el repo', done: false },
      { id: 'p2', text: 'editar el bucle', done: true },
    ]
  );
  assert.equal(state.running, true, 'un turno que sólo actualiza el plan no termina la tarea');
  assert.ok(!steps.some((s) => s.title === 'Finalizado'), 'no debe marcar Finalizado');
  loop.stop();
});

// ── Llamadas repetidas ────────────────────────────────────────────────
// Un modelo que no encuentra lo que busca tiende a releer exactamente lo
// mismo. El bucle se lo dice en vez de dejarlo gastar pasos.

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

test('la huella de una llamada no depende del orden de las claves', () => {
  assert.equal(
    callSignature('fs.read', { path: 'a.ts', limit: 10 }),
    callSignature('fs.read', { limit: 10, path: 'a.ts' })
  );
  assert.notEqual(callSignature('fs.read', { path: 'a.ts' }), callSignature('fs.read', { path: 'b.ts' }));
  assert.notEqual(callSignature('fs.read', { path: 'a.ts' }), callSignature('fs.grep', { path: 'a.ts' }));

  // La misma ruta en forma relativa y absoluta es una sola llamada: el modelo
  // alternaba las dos y redescubría el archivo una y otra vez (T2, 2026-11-30).
  assert.equal(
    callSignature('fs.read', { path: 'a.ts' }, '/workspace/demo'),
    callSignature('fs.read', { path: '/workspace/demo/a.ts' }, '/workspace/demo')
  );
  assert.notEqual(
    callSignature('fs.read', { path: 'a.ts' }, '/workspace/demo'),
    callSignature('fs.read', { path: 'b.ts' }, '/workspace/demo')
  );
});

test('RepeatGuard avisa a partir de la segunda llamada idéntica y perdona tras editar', () => {
  const guard = new RepeatGuard();
  const read = { tool: 'fs.read', input: { path: 'src/a.ts' } };

  assert.deepEqual(guard.track([read]), [], 'la primera vez no hay nada que avisar');
  assert.deepEqual(guard.track([{ ...read, input: { path: 'src/a.ts' } }]), [{ tool: 'fs.read', times: 2 }]);
  assert.deepEqual(guard.track([read]), [{ tool: 'fs.read', times: 3 }], 'sigue contando mientras insista');
  assert.deepEqual(guard.track([{ tool: 'fs.read', input: { path: 'src/b.ts' } }]), [], 'otra ruta no repite');

  // Una edición cambia el estado: releer el mismo sitio deja de ser un bucle.
  assert.deepEqual(guard.track([{ tool: 'fs.edit', input: { path: 'src/a.ts', oldString: 'x', newString: 'y' } }]), []);
  assert.deepEqual(guard.track([read]), [], 'tras editar, la misma lectura es legítima');
});

test('RepeatGuard recuerda los archivos que la sesion escribio', () => {
  const guard = new RepeatGuard();
  const read = { tool: 'fs.read', input: { path: 'src/a.ts' } };

  assert.equal(guard.ownWritePath(read, '/workspace/demo'), undefined, 'sin escritura no hay aviso propio');
  guard.noteWrite('fs.read', { path: 'src/a.ts' }, '/workspace/demo');
  assert.equal(guard.ownWritePath(read, '/workspace/demo'), undefined, 'solo cuentan fs.write y fs.edit');

  guard.noteWrite('fs.edit', { path: '/workspace/demo/src/a.ts', oldString: 'x', newString: 'y' }, '/workspace/demo');
  assert.equal(guard.ownWritePath(read, '/workspace/demo'), 'src/a.ts', 'la ruta relativa resuelve al mismo archivo');
  assert.equal(
    guard.ownWritePath({ tool: 'fs.read', input: { path: 'src/b.ts' } }, '/workspace/demo'),
    undefined,
    'otro archivo no es una escritura propia'
  );

  guard.reset();
  assert.equal(
    guard.ownWritePath(read, '/workspace/demo'),
    'src/a.ts',
    'vaciar la ventana de repeticiones no olvida lo escrito'
  );

  guard.clear();
  assert.equal(guard.ownWritePath(read, '/workspace/demo'), undefined, 'una corrida nueva empieza sin escrituras');
});

test('AgentLoop avisa con el archivo escrito cuando el modelo lo relee', async () => {
  const edits: string[] = [];
  const { orchestrator, steps } = createMockOrchestrator('.', {
    runTool: async (tool, input) => {
      if (tool === 'fs.edit') {
        edits.push(String((input as { path?: string })?.path));
        return { ok: true, data: { ok: true } };
      }
      return { ok: false, error: 'sin server' };
    },
  });
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turns += 1;
      if (turns === 1) {
        return {
          thought: 'edito el archivo',
          calls: [{ name: 'fs_edit', args: { path: 'src/a.ts', oldString: 'x', newString: 'y' } }],
        };
      }
      if (turns > 4) return { thought: 'listo', calls: [] };
      return { thought: 'releo lo que acabo de editar', calls: [{ name: 'fs_read', args: { path: 'src/a.ts' } }] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'rep-2', goal: 'Test goal', cwd: '.', maxSteps: 20 });
  try {
    assert.deepEqual(edits, ['src/a.ts'], 'la edición se ejecutó de verdad en el paso 1');
    const warned = await waitFor(() => steps.some((step) => step.title === 'Lectura repetida'));
    assert.ok(warned, 'el bucle debe bloquear la relectura del archivo editado');
    const step = steps.find((s) => s.title === 'Lectura repetida');
    assert.match(String(step?.content), /sin cambios en src\/a\.ts/);
    assert.match(String(step?.content), /escribiste en esta sesión/);
  } finally {
    loop.stop();
  }
});

test('AgentLoop registra un aviso cuando el modelo repite la misma llamada', async () => {
  const { orchestrator, steps } = createMockOrchestrator();
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turns += 1;
      if (turns > 3) return { thought: 'listo', calls: [] };
      return { thought: 'leo lo mismo', calls: [{ name: 'fs_read', args: { path: 'package.json' } }] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'rep-1', goal: 'Test goal', cwd: '.', maxSteps: 20 });
  try {
    const warned = await waitFor(() => steps.some((step) => step.title === 'Llamada repetida'));
    assert.ok(warned, 'el bucle debe avisar de la relectura en vez de dejarla pasar');
    const step = steps.find((s) => s.title === 'Llamada repetida');
    assert.match(String(step?.content), /fs\.read/);
  } finally {
    loop.stop();
  }
});

test('el tope de pasos deja su paso y su turno con el motivo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cap-'));
  const { orchestrator, steps } = createMockOrchestrator(dir);
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turns += 1;
      return { thought: 'leo', calls: [{ name: 'fs_read', args: { path: `f${turns}.txt` } }] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'cap-1', goal: 'g', cwd: dir, maxSteps: 4, persistThread: false });
  try {
    const reached = await waitFor(() => steps.some((s) => s.title === 'Límite de pasos'));
    assert.ok(reached, 'el tope debe dejar un paso, no terminar en el último pensamiento');
    const step = steps.find((s) => s.title === 'Límite de pasos');
    assert.match(String(step?.content), /límite de 4 pasos/);
    assert.equal(loop.getCloseReason(), 'cap');
    const cut = (loop as any).turns.find((turn: any) => String(turn.text).startsWith('CORTE:'));
    assert.match(String(cut?.text), /límite de 4 pasos/);
  } finally {
    loop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('el presupuesto de tools agotado deja su paso y su turno', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-budget-'));
  const { orchestrator, steps } = createMockOrchestrator(dir);
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turns += 1;
      return { thought: 'leo', calls: [{ name: 'fs_read', args: { path: `f${turns}.txt` } }] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'budget-1', goal: 'g', cwd: dir, maxSteps: 6, persistThread: false });
  try {
    const reached = await waitFor(() => steps.some((s) => s.title === 'Presupuesto agotado'));
    assert.ok(reached, 'el presupuesto agotado debe dejar su paso');
    const step = steps.find((s) => s.title === 'Presupuesto agotado');
    assert.match(String(step?.content), /fs\.read/);
    assert.equal(loop.getCloseReason(), 'budget');
    const cut = (loop as any).turns.find((turn: any) => String(turn.text).startsWith('CORTE:'));
    assert.match(String(cut?.text), /presupuesto de pasos/);
  } finally {
    loop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('un fallo del turno deja su paso y su turno una sola vez', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-fail-'));
  const { orchestrator, steps } = createMockOrchestrator(dir);
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => {
      throw new Error('boom del proveedor');
    },
    callTools: async () => {
      turns += 1;
      if (turns === 1) {
        return { thought: 'leo', calls: [{ name: 'fs_read', args: { path: 'a.txt' } }] };
      }
      throw new Error('boom del proveedor');
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'fail-1', goal: 'g', cwd: dir, maxSteps: 10, persistThread: false });
  try {
    const ok = await waitFor(() => steps.some((s) => s.title === 'Fallo del turno'));
    assert.ok(ok, 'el fallo del turno debe dejar su paso');
    const fallos = steps.filter((s) => s.title === 'Fallo del turno');
    assert.equal(fallos.length, 1, 'el cierre se registra una sola vez');
    assert.match(String(fallos[0].content), /boom del proveedor/);
    assert.equal(loop.getCloseReason(), 'error');
    assert.match(String(loop.getCloseDetail()), /boom del proveedor/);
    const cut = (loop as any).turns.find((turn: any) => String(turn.text).startsWith('CORTE:'));
    assert.match(String(cut?.text), /turno falló/);
  } finally {
    loop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('un aviso de cierre del gate no se pierde por el tope', async () => {
  const { orchestrator, steps } = createMockOrchestrator('.', {
    runTool: async (tool) => (tool === 'fs.edit' ? { ok: true, data: { ok: true } } : { ok: false, error: 'sin server' }),
  });
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turns += 1;
      if (turns === 1) {
        return { thought: 'edito', calls: [{ name: 'fs_edit', args: { path: 'a1.mjs', oldString: 'x', newString: 'y' } }] };
      }
      return { thought: 'listo', calls: [] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'gate-cap-1', goal: 'g', cwd: '.', maxSteps: 5, persistThread: false });
  try {
    const ok = await waitFor(() => steps.some((s) => s.title === 'Gate de verificación'));
    assert.ok(ok, 'el rechazo del gate debe quedar registrado aunque el presupuesto esté lleno');
    const gate = steps.find((s) => s.title === 'Gate de verificación');
    assert.match(String(gate?.content), /verifica/i);
    const capped = await waitFor(() => steps.some((s) => s.title === 'Límite de pasos'));
    assert.ok(capped, 'y el tope debe cerrar con su paso');
    assert.equal(loop.getCloseReason(), 'cap');
  } finally {
    loop.stop();
  }
});

test('un cierre sin respuesta deja su paso y su turno', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-empty-'));
  const { orchestrator, steps } = createMockOrchestrator(dir);
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: '' }),
    callTools: async () => {
      throw new Error('sin tool-calling en este turno');
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  await loop.start({ id: 'empty-1', goal: 'g', cwd: dir, maxSteps: 10, persistThread: false });
  try {
    const done = await waitFor(() => steps.some((s) => s.title === 'Finalizado'));
    assert.ok(done, 'el cierre sin respuesta debe dejar su paso');
    const final = steps.find((s) => s.title === 'Finalizado');
    assert.match(String(final?.content), /sin respuesta/);
    assert.equal(loop.getCloseReason(), 'model');
    const turn = (loop as any).turns.find((t: any) => String(t.text) === '(sin respuesta)');
    assert.ok(turn, 'y su turno, para que la corrida no termine en el último pensamiento');
  } finally {
    loop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('los avisos de repetición no consumen maxSteps', async () => {
  const { orchestrator, steps, getState } = createMockOrchestrator(process.cwd());
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turns += 1;
      if (turns === 1) {
        return { thought: 'leo', calls: [{ name: 'fs_read', args: { path: 'package.json' } }] };
      }
      // La segunda pide el mismo archivo por otra forma de la ruta: es una
      // repetición, no una lectura nueva.
      if (turns === 2) {
        return { thought: 'releo', calls: [{ name: 'fs_read', args: { path: './package.json' } }] };
      }
      if (turns === 3) {
        // `oldString` inexistente: la edición falla, pero el bucle tiene que
        // llegar a despacharla — eso es lo que mide el presupuesto.
        return {
          thought: 'edito',
          calls: [
            { name: 'fs_edit', args: { path: 'package.json', oldString: '<<no existe>>', newString: 'x' } },
          ],
        };
      }
      return { thought: 'listo', calls: [] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);

  // 12 pasos: inicio + pensamiento + call + result + «Tools con fallo» del
  // turno 1 (las tools fallan sin servidor), lo mismo del turno 2 y su aviso,
  // más el pensamiento del turno 3. Contando el aviso como paso, el edit del
  // turno 3 ya no cabría en el presupuesto; libre, sí se despacha.
  await loop.start({ id: 'repeat-budget-1', goal: 'Test goal', cwd: process.cwd(), maxSteps: 12 });
  try {
    const edited = await waitFor(
      () => steps.some((step) => step.type === 'tool_call' && (step as any).toolId === 'fs.edit')
    );
    assert.ok(edited, 'el aviso de repetición no debe comerse el paso del edit');
    assert.equal(
      steps.some((step) => /Se agotó el presupuesto/.test(String((step as any).content ?? ''))),
      false,
      'el bucle no corta por presupuesto'
    );
    assert.ok(getState().steps.some((step) => step.title === 'Llamada repetida'));
  } finally {
    loop.stop();
  }
});

test('el bucle registra qué modelo respondió cuando el pedido no lo hizo', async () => {
  const { orchestrator, steps } = createMockOrchestrator();
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: '' }),
    callTools: async () => ({
      thought: 'listo',
      calls: [],
      model: 'gemini-3.5-flash-lite',
      fallback: { from: 'gemini-3.5-flash', to: 'gemini-3.5-flash-lite' },
    }),
  };
  const loop = new AgentLoop(orchestrator, 'gemini-3.5-flash', client);

  await loop.start({ id: 'fb-1', goal: 'Test goal', cwd: '.', maxSteps: 6 });
  try {
    const step = steps.find((s) => s.title === 'Modelo sustituido');
    assert.ok(step, 'la sustitución debe quedar como paso, no escondida en el texto');
    assert.match(String(step?.content), /gemini-3\.5-flash no respondió; respondió gemini-3\.5-flash-lite/);
  } finally {
    loop.stop();
  }
});

test('sin sustitución no se registra ningún paso de modelo', async () => {
  const { orchestrator, steps } = createMockOrchestrator();
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: '' }),
    callTools: async () => ({ thought: 'listo', calls: [], model: 'gemini-3.5-flash', fallback: null }),
  };
  const loop = new AgentLoop(orchestrator, 'gemini-3.5-flash', client);
  await loop.start({ id: 'fb-2', goal: 'Test goal', cwd: '.', maxSteps: 6 });
  loop.stop();
  assert.ok(!steps.some((s) => s.title === 'Modelo sustituido'));
});

test('normalizePlan marca por id sin repetir el texto y descarta basura', () => {
  const current = [{ id: 'p1', text: 'leer el repo', status: 'pending' as const, done: false }];

  assert.deepEqual(normalizePlan([{ id: 'p1', done: true }], current), [
    { id: 'p1', text: 'leer el repo', status: 'done', done: true },
  ]);
  assert.deepEqual(normalizePlan('no soy un array', current), current, 'un plan inválido no borra el actual');
  assert.equal(normalizePlan([{ text: '   ' }, { done: true }, null]).length, 0);
  assert.equal(normalizePlan([{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }]).length, 1, 'ids repetidos');
  assert.equal(
    normalizePlan(Array.from({ length: 30 }, (_, i) => ({ text: `paso ${i}` }))).length,
    20,
    'el plan se recorta para no inflar el prompt'
  );
});

// ── Reanudar una corrida interrumpida ──

/** Estado de una corrida que se quedó a medias, tal como lo deja el autoguardado. */
const interruptedState = (maxSteps = 40) => ({
  task: { id: 'resume-1', goal: 'seguir con la tarea', cwd: '.', maxSteps },
  plan: [{ id: 'p1', text: 'leer package.json', done: false }],
  steps: [
    { id: 's1', type: 'thought' as const, title: 'Inicio', content: 'objetivo', status: 'completed' as const, ts: 1 },
    { id: 's2', type: 'tool_result' as const, toolId: 'fs.read', title: 'Leer', content: 'ok', status: 'completed' as const, ts: 2 },
  ],
  thinking: false,
  running: false,
});

test('AgentOrchestrator.resume conserva los pasos y el plan', () => {
  const { orchestrator } = createMockOrchestrator();
  orchestrator.restoreState(interruptedState());

  assert.equal(orchestrator.resume(), true);
  const s = orchestrator.getState();
  assert.equal(s.running, true);
  assert.equal(s.thinking, true);
  assert.equal(s.steps.length, 2, 'los pasos guardados no se borran');
  assert.deepEqual(s.plan.map((p) => p.id), ['p1'], 'el plan se mantiene');
});

test('AgentOrchestrator.resume sin tarea no arranca nada', () => {
  const { orchestrator } = createMockOrchestrator();

  assert.equal(orchestrator.resume(), false);
  assert.equal(orchestrator.getState().running, false);
});

test('AgentLoop.resume retoma la corrida sin borrar el log previo', async () => {
  const { loop, orchestrator, getState } = createLoop('gemini-2.0-flash');
  orchestrator.restoreState(interruptedState(2));

  await loop.resume({ id: 'resume-1', goal: 'seguir con la tarea', cwd: '.', maxSteps: 2 });

  const s = getState();
  assert.equal(s.steps[0].id, 's1', 'el último avance sigue en su sitio');
  assert.ok(s.steps.length > 2, `debe seguir avanzando (pasos: ${s.steps.length})`);
  assert.ok(
    s.steps.some((x) => x.title === 'Continuación'),
    'deja constancia en el log de que es una continuación'
  );
  // Con maxSteps=2 y dos pasos ya usados, sin presupuesto nuevo moriría al instante.
  assert.ok(s.steps.length > s.task!.maxSteps - 2, 'renueva el presupuesto de pasos');
  loop.stop();
});

// ── Corte por pasos sin progreso ──

test('el contador de pasos sin progreso se reinicia en cada corrida', async () => {
  // El AgentLoop se reutiliza entre corridas del mismo modelo (useMemo en
  // useAgent), así que el contador de fallos sobrevive a `stop()`. Sin el
  // reinicio, una corrida nueva con un solo fallo se cortaba como si arrastrara
  // los ocho de la anterior.
  const { orchestrator, steps } = createMockOrchestrator();
  let turn = 0;
  let fallosSeguidos = 8;
  const client: AgentLLMClient = {
    callJson: async () => ({ finish: true, answer: 'no debería usarse' }),
    callTools: async () => {
      turn += 1;
      if (turn <= fallosSeguidos) {
        return {
          thought: `fallo ${turn}`,
          calls: [{ name: 'fs_read', args: { path: `no-existe-${turn}.txt` } }],
        };
      }
      return { thought: 'listo', calls: [] };
    },
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);
  const cortes = () => steps.filter((s) => s.title === 'Límite de pasos').length;

  await loop.start({ id: 'prog-1', goal: 'primer intento', cwd: '.', maxSteps: 40 });
  const cortado = await waitFor(() => cortes() === 1, 15_000);
  assert.ok(cortado, 'ocho fallos seguidos deben cortar la corrida');
  loop.stop();

  // Corrida nueva: un fallo y luego termina. Con el contador a 8, el primer
  // fallo (9) volvería a disparar el corte antes de llegar al final.
  turn = 0;
  fallosSeguidos = 1;
  await loop.start({ id: 'prog-2', goal: 'segundo intento', cwd: '.', maxSteps: 40 });
  const termino = await waitFor(() => steps.some((s) => s.title === 'Finalizado'), 8_000);
  loop.stop();

  assert.ok(termino, 'la corrida nueva debe llegar al final, no cortarse por fallos viejos');
  assert.equal(cortes(), 1, 'el corte no debe repetirse en la corrida nueva');
});

// ── Historial: la auditoría del chat no abre hilo propio ──

test('persistThread:false no abre hilo en el servidor', async () => {
  // Cada auditoría lanzada desde el chat creaba una sesión más en el historial,
  // titulada con el prompt entero. La conversación ya es la de la pestaña.
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    urls.push(String(url));
    return { ok: false, json: async () => ({}) } as any;
  }) as any;
  try {
    const sinHilo = createLoop('gemini-2.0-flash');
    await sinHilo.loop.start({ id: 'task-audit', goal: 'auditar', cwd: '.', maxSteps: 3, persistThread: false });
    await waitFor(() => urls.length > 0, 2000);
    sinHilo.loop.stop();
    assert.equal(urls.filter((u) => u.includes('/api/threads')).length, 0, 'la auditoría no debe abrir sesión');

    urls.length = 0;
    const conHilo = createLoop('gemini-2.0-flash');
    await conHilo.loop.start({ id: 'task-agente', goal: 'arreglar', cwd: '.', maxSteps: 3 });
    await waitFor(() => urls.some((u) => u.includes('/api/threads')), 2000);
    conHilo.loop.stop();
    assert.ok(urls.some((u) => u.includes('/api/threads')), 'una corrida normal sí registra su hilo');
  } finally {
    globalThis.fetch = original;
  }
});

// ── Gate de verificación (F1-3) ──

/**
 * Directorio temporal como raíz del agente: los permisos del repo son del
 * usuario (`readonly` puede estar activo) y el gate no debe depender de eso.
 */
function tempProject(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * LLM fake para el gate: escribe código y luego intenta cerrar con un texto.
 * `extras` permite meter una verificación entre la edición y el cierre.
 */
function createGateLLM(extras: Array<{ name: string; args: Record<string, unknown> }> = []) {
  let turn = 0;
  const client: AgentLLMClient = {
    callJson: async () => {
      throw new Error('el gate del escritorio se prueba por la vía nativa');
    },
    callTools: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          thought: 'escribo el archivo',
          calls: [{
            name: 'fs_write',
            args: { path: 'gate-loop.mjs', content: 'export const valor = 1;\n' },
          }],
        };
      }
      const extra = extras[turn - 2];
      if (extra) return { thought: 'verifico', calls: [extra] };
      return { thought: 'listo, quedó hecho', calls: [] };
    },
  };
  return { client, turns: () => turn };
}

/**
 * Sustituye la ejecución de tools en el orquestador. En Node no hay servidor
 * detrás de `/api/agent/run-tool` (las tools mutantes van por HTTP al server), y
 * lo que se prueba aquí es el cableado del gate, no las tools: eso ya lo cubre
 * el test de endpoints con el server real.
 */
function stubTools(orchestrator: AgentOrchestrator, llamadas: string[]): void {
  (orchestrator as any).runTool = async (toolId: string, input: any) => {
    llamadas.push(toolId);
    if (toolId === 'fs.write' || toolId === 'fs.edit') {
      return { ok: true, data: { path: input?.path, bytes: 1 } };
    }
    if (toolId === 'shell.run') {
      return { ok: true, data: { exitCode: 0, stdout: 'ok', stderr: '' } };
    }
    return { ok: false, error: `tool inesperada: ${toolId}` };
  };
}

test('el gate de verificación bloquea el cierre sin verificar (escritorio)', async () => {
  const dir = tempProject('commander-gate-loop-');
  const { orchestrator, steps, getState } = createMockOrchestrator(dir);
  const llamadas: string[] = [];
  stubTools(orchestrator, llamadas);
  const { client } = createGateLLM();
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);
  try {
    await loop.start({ id: 'gate-1', goal: 'editar el archivo', cwd: dir, maxSteps: 20, persistThread: false });
    const bloqueado = await waitFor(() => steps.some((s) => s.title === 'Gate de verificación'), 15_000);
    assert.ok(bloqueado, 'sin verificación el cierre se rechaza');

    const cerrado = await waitFor(() => getState().running === false, 20_000);
    assert.ok(cerrado, 'tras agotar los rechazos la corrida termina');

    const rechazos = steps.filter((s) => s.title === 'Gate de verificación');
    assert.equal(rechazos.length, 3, JSON.stringify(rechazos.map((s) => s.content)));
    assert.match(String(rechazos[0].content), /no hay una verificación posterior/);
    assert.match(String(rechazos[2].content), /no se verificó después de la última edición/);
    assert.ok(!steps.some((s) => s.title === 'Finalizado'), 'no debe marcar Finalizado');
    // El loop lee contexto del proyecto antes del primer turno; lo que importa
    // es que después de la edición no corrió ninguna verificación.
    assert.deepEqual(llamadas.filter((t) => t !== 'fs.read'), ['fs.write'], 'sin verificación no se ejecuta nada más');
  } finally {
    loop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('el aviso del gate de trabajo llega al historial antes de la edición', async () => {
  const dir = tempProject('commander-work-gate-');
  const { orchestrator, steps } = createMockOrchestrator(dir);
  const llamadas: string[] = [];
  stubTools(orchestrator, llamadas);
  // Se captura el historial del turno que pide la edición, no el de después.
  const historyAtEdit: { role: string; content: string }[] = [];
  const goalAtEdit: string[] = [];
  let turns = 0;
  const client: AgentLLMClient = {
    callJson: async (ctx) => {
      turns += 1;
      if (turns === 1) return { thought: 'ya está, cierro', finish: true, answer: 'listo' };
      if (turns === 2) {
        goalAtEdit.push(String(ctx.goal));
        historyAtEdit.push(
          ...(ctx.history ?? []).map((turn) => ({
            role: String(turn.role),
            content: String(turn.content),
          }))
        );
        return {
          thought: 'el gate pide trabajo aplicado: edito',
          toolCalls: [
            { id: 'w1', tool: 'fs.write', input: { path: 'gate-loop.mjs', content: 'export const valor = 1;\n' } },
          ],
        };
      }
      if (turns === 3) {
        return {
          thought: 'verifico',
          toolCalls: [{ id: 'v1', tool: 'shell.run', input: { command: 'node --test' } }],
        };
      }
      return { thought: 'listo, quedó hecho', finish: true, answer: 'listo' };
    },
    callTools: async () => {
      throw new Error('este modelo no usa tool-calling nativo');
    },
  };
  // Modelo sin tool-calling nativo: el bucle va directo a la vía JSON, que es la
  // que expone `ctx.history` (la nativa pasa `ctx.turns`).
  const loop = new AgentLoop(orchestrator, 'pollinations/openai', client);
  try {
    await loop.start({
      id: 'work-gate-1',
      goal: 'editar el archivo',
      cwd: dir,
      maxSteps: 20,
      persistThread: false,
      workContract: { requiredPaths: ['gate-loop.mjs'] },
    });
    const closed = await waitFor(() => loop.getCloseReason() === 'model', 20_000);
    assert.ok(closed, 'tras el rechazo la corrida debe cerrar normalmente, no morir en el gate');

    // El aviso viaja como turno `system`: con rol `user` perdía contra el
    // objetivo, que pide cerrar (sonda del rescate, 0/6).
    const aviso = historyAtEdit.find(
      (turn) => turn.role === 'system' && /Gate de trabajo/.test(turn.content)
    );
    assert.ok(aviso, `el aviso debe estar en ctx.history antes de editar: ${JSON.stringify(historyAtEdit)}`);
    assert.match(aviso.content, /gate-loop\.mjs/);
    assert.match(aviso.content, /el objetivo de esta tarea/, 'el rechazo reformula el objetivo');
    assert.doesNotMatch(aviso.content, /No cierres/);
    // Y la corrección viaja en el OBJETIVO del prompt, no sólo en el historial:
    // repetir el enunciado original era lo que hacía cerrar igual.
    assert.match(goalAtEdit.join('\n'), /CORRECCIÓN DEL OBJETIVO/, 'el objetivo se reformula en el prompt');
    assert.match(goalAtEdit.join('\n'), /gate-loop\.mjs/);
    // El stub sustituye el límite de la tool, así que el orden se lee de las
    // llamadas y del propio historial, no de pasos `tool_call`.
    // El bucle lee contexto del proyecto antes del primer turno; lo que se
    // mide es lo que pide el modelo: primero la edición y luego la verificación.
    assert.deepEqual(
      llamadas.filter((tool) => tool !== 'fs.read'),
      ['fs.write', 'shell.run'],
      `edición y verificación en ese orden: ${JSON.stringify(llamadas)}`
    );

    const rechazos = steps.filter((step) => step.title === 'Gate de trabajo');
    assert.equal(rechazos.length, 1, 'el gate rechaza una vez; el modelo después cumple');
    assert.ok(steps.indexOf(rechazos[0]) < steps.length - 1, 'el rechazo no es el final de la corrida');
  } finally {
    loop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentLoop emite el lifecycle del navegador', async () => {
  const { orchestrator } = createMockOrchestrator();
  const events: string[] = [];
  const lifecycle = new RunPluginLifecycle(
    async (hook) => { events.push(hook); },
    { sessionId: 'life-browser', root: '.', goal: 'Test goal', model: 'gemini-2.0-flash' }
  );
  const client: AgentLLMClient = {
    callJson: async () => ({ thought: 'listo', finish: true, answer: 'listo' }),
    callTools: async () => ({ thought: 'listo', calls: [] }),
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client, () => lifecycle);

  // `start()` espera el terminal: no hace falta `whenLifecycleSettled()`.
  await loop.start({ id: 'life-browser', goal: 'Test goal', cwd: '.', maxSteps: 5 });

  assert.deepEqual(events, ['sessionStart', 'beforeModel', 'afterModel', 'sessionEnd']);
});

test('AgentLoop cierra con stop cuando se detiene la corrida', async () => {
  const { orchestrator } = createMockOrchestrator();
  const events: string[] = [];
  let markCalled: (() => void) | null = null;
  const called = new Promise<void>((resolve) => { markCalled = resolve; });
  const client: AgentLLMClient = {
    callJson: async () => ({}),
    callTools: async () => {
      markCalled?.();
      return new Promise(() => {});
    },
  };
  const lifecycle = new RunPluginLifecycle(
    async (hook) => { events.push(hook); },
    { sessionId: 'life-stop', root: '.', goal: 'Test goal', model: 'gemini-2.0-flash' }
  );
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client, () => lifecycle);

  void loop.start({ id: 'life-stop', goal: 'Test goal', cwd: '.', maxSteps: 5 });
  await called;
  loop.stop();
  await loop.whenLifecycleSettled();

  assert.deepEqual(events, ['sessionStart', 'beforeModel', 'stop']);
});

test('un fallo del modelo en un paso programado cierra el lifecycle', async () => {
  const { orchestrator, getState } = createMockOrchestrator();
  (orchestrator as any).runTool = async (toolId: string) =>
    toolId === 'fs.read'
      ? { ok: true, data: { content: 'x' } }
      : { ok: false, error: `tool inesperada: ${toolId}` };
  const events: string[] = [];
  let calls = 0;
  const client: AgentLLMClient = {
    // `stepNative` cae a JSON cuando la vía nativa falla: el fallo del timer
    // tiene que atravesar también esa caída para llegar al cierre.
    callJson: async () => {
      throw new Error('JSON caído');
    },
    callTools: async () => {
      calls += 1;
      if (calls === 1) {
        return { thought: 'leo', calls: [{ name: 'fs_read', args: { path: 'AGENTS.md' } }] };
      }
      throw new Error('LLM caído');
    },
  };
  const lifecycle = new RunPluginLifecycle(
    async (hook) => { events.push(hook); },
    { sessionId: 'life-timer', root: '.', goal: 'Test goal', model: 'gemini-2.0-flash' }
  );
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client, () => lifecycle);

  await loop.start({ id: 'life-timer', goal: 'Test goal', cwd: '.', maxSteps: 5, persistThread: false });
  const stopped = await waitFor(() => getState().running === false, 10_000);
  assert.ok(stopped, 'el fallo del modelo detiene la corrida');
  await loop.whenLifecycleSettled();

  assert.deepEqual(events, [
    'sessionStart',
    'beforeModel',
    'afterModel',
    'beforeModel',
    'afterModel',
    'beforeModel',
    'afterModel',
    'error',
  ]);
  assert.equal(events.filter((hook) => hook === 'error').length, 1);
  assert.ok(!events.includes('sessionEnd') && !events.includes('stop'));
});

test('resume sin tarea no arranca el lifecycle', async () => {
  const { orchestrator, getState } = createMockOrchestrator();
  const events: string[] = [];
  let created = 0;
  const client: AgentLLMClient = {
    callJson: async () => ({}),
    callTools: async () => ({ thought: '', calls: [] }),
  };
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client, () => {
    created += 1;
    return new RunPluginLifecycle(
      async (hook) => { events.push(hook); },
      { sessionId: 'life-resume', root: '.', goal: 'Test goal', model: 'gemini-2.0-flash' }
    );
  });

  await loop.resume({ id: 'life-resume', goal: 'Test goal', cwd: '.', maxSteps: 5, persistThread: false });

  assert.equal(created, 0, 'sin tarea no hay sessionStart que cerrar');
  assert.deepEqual(events, []);
  assert.equal(getState().running, false);
});

test('el gate de verificación deja cerrar con un verde posterior (escritorio)', async () => {
  const dir = tempProject('commander-gate-loop-');
  const { orchestrator, steps } = createMockOrchestrator(dir);
  const llamadas: string[] = [];
  stubTools(orchestrator, llamadas);
  const { client } = createGateLLM([
    { name: 'shell_run', args: { command: 'node --test gate-loop-ok.test.mjs' } },
  ]);
  const loop = new AgentLoop(orchestrator, 'gemini-2.0-flash', client);
  try {
    await loop.start({ id: 'gate-2', goal: 'editar y verificar', cwd: dir, maxSteps: 20, persistThread: false });
    const listo = await waitFor(() => steps.some((s) => s.title === 'Finalizado'), 30_000);
    assert.ok(listo, 'con verde posterior la corrida cierra');
    assert.equal(
      steps.filter((s) => s.title === 'Gate de verificación').length,
      0,
      'con verde posterior no hay rechazo'
    );
    assert.deepEqual(llamadas.filter((t) => t !== 'fs.read'), ['fs.write', 'shell.run'], 'la verificación se ejecutó');
    assert.ok(steps.some((s) => s.title === 'Finalizado'), 'la corrida cierra con su respuesta');
  } finally {
    loop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
