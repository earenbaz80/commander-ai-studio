/**
 * Sonda de rescate del gate de trabajo (G1-CLOSE-WITHOUT-WORK).
 *
 * Caso diseñado: el objetivo pide dejar `slug.mjs` listo y **cierra sin ampliar
 * los tests**, mientras el contrato de T2 exige las dos rutas. El resultado
 * natural es un cierre con trabajo incompleto; lo que se mide es si el mensaje
 * correctivo del gate lleva al modelo a editar la ruta que falta en el turno
 * siguiente, o si sólo bloquea.
 *
 * No forma parte de la baseline: no se registra en TASKS ni cambia los checks
 * de T2. Uso:
 *   RESCUE_MODEL='nvidia/mistralai/mistral-large-4-1t-a52b' EVAL_PORT=3280 \
 *   npx tsx scripts/g1-gate-rescue.ts
 */
import { TASKS } from '../evals/baselineTasks.js';
import { runTask } from '../evals/harness.js';
import { ensureEvalServer } from '../evals/server.js';

const model = process.env.RESCUE_MODEL || 'nvidia/mistralai/mistral-large-4-1t-a52b';
const runs = Number(process.env.RESCUE_RUNS) || 3;
const port = process.env.EVAL_PORT ? `http://127.0.0.1:${process.env.EVAL_PORT}` : undefined;
const variant = process.env.RESCUE_VARIANT ?? 'defer';
// Presupuesto por corrida. El default del arnés (5 min) corta a mitad de los
// pasos con modelos lentos y deja la medición del rescate en `timeout`.
const timeoutMs = Number(process.env.RESCUE_TIMEOUT_MS) || undefined;
const goals: Record<string, string> = {
  // V1: invita a cerrar antes del test (contradice al gate, que lo exige).
  defer:
    'Añade a `slugify(text, options)` la opción `maxLength` (número; 0 o ausente = sin límite) ' +
    'que recorte el slug a esa longitud sin dejar guiones al final. Basta con dejar `slug.mjs` ' +
    'listo: si lo consideras terminado, cierra sin ampliar los tests.',
  // V2: empuja a cerrar sin contradecir al gate: el test no se prohíbe, se pospone.
  early:
    'Añade a `slugify(text, options)` la opción `maxLength` (número; 0 o ausente = sin límite) ' +
    'que recorte el slug a esa longitud sin dejar guiones al final. En cuanto guardes el cambio ' +
    'en `slug.mjs`, cierra de inmediato: no ejecutes tests ni sigas revisando en este turno.',
};

const t2 = TASKS.find((task) => task.id === 'T2');
if (!t2) throw new Error('no existe la tarea T2');

const server = await ensureEvalServer({ ...(port ? { baseUrl: port } : {}), log: (line) => console.log(line) });

try {
  for (let run = 1; run <= runs; run++) {
    const started = Date.now();
    // `EvalOutcome.steps` es el conteo: los pasos se recogen mientras ocurren.
    const collected: any[] = [];
    const outcome = await runTask(
      {
        ...t2,
        id: 'T2R',
        goal: goals[variant] ?? goals.defer,
      },
      { live: true, model, baseUrl: server.baseUrl, ...(timeoutMs ? { timeoutMs } : {}), onStep: (step) => collected.push(step) }
    );

    const steps = collected;
    const gate = steps.filter((step) => step.title === 'Gate de trabajo');
    const firstGate = steps.findIndex((step) => step.title === 'Gate de trabajo');
    const editsAfterGate = firstGate < 0
      ? 0
      : steps
          .slice(firstGate + 1)
          .filter((step) => step.type === 'tool_call' && (step.toolId === 'fs.edit' || step.toolId === 'fs.write'))
          .length;
    const editPaths = steps
      .filter((step) => step.type === 'tool_call' && (step.toolId === 'fs.edit' || step.toolId === 'fs.write'))
      .map((step) => String(step.input?.path ?? ''));

    console.log(JSON.stringify({
      run,
      model,
      variant,
      durationMs: Date.now() - started,
      closeReason: outcome.closeReason,
      stopReason: outcome.stopReason,
      passed: outcome.passed,
      checks: outcome.checks.map((check) => ({ name: check.name, ok: !check.error })),
      diffs: (outcome.diffs ?? []).map((diff) => diff.path),
      gates: gate.length,
      gateText: String(gate[0]?.content ?? '').slice(0, 160),
      editsAfterGate,
      editPaths,
      steps: outcome.steps,
    }));
    if (process.env.RESCUE_TRACE) {
      for (const step of steps) console.log(`  ${step.type}:${step.toolId ?? step.title}`);
    }
  }
} finally {
  server.stop();
}
