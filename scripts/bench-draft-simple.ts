/**
 * Banco de `draft-simple` contra un llama-server real: mide tok/s de decode y
 * aceptación del draft con un prompt fijo versionado en
 * `scripts/fixtures/draft-bench-prompt.txt` (198 tokens, 128 de salida, temp 0,2,
 * `ignore_eos`). El prompt vive en el repo justamente para que la aceptación sea
 * comparable entre sesiones: un prompt distinto cambia la tasa sin que cambie el
 * runtime.
 *
 * Si no se pasa `--url`, levanta el server con el comando base del roadmap y lo
 * apaga al terminar. Si se pasa, sólo mide contra el que ya está corriendo.
 *
 * El prompt por defecto es el de código; `--prompt` permite medir otro tipo de
 * tarea con el mismo recorte de 198 tokens, así la aceptación sigue siendo
 * comparable. Los tokens por paso salen de `n_decode_total` en `/metrics`
 * (el server se levanta con `--metrics`); si el endpoint no está, se omite.
 *
 * Uso:
 *   npx tsx scripts/bench-draft-simple.ts --label base --model <target.gguf>
 *   npx tsx scripts/bench-draft-simple.ts --prompt scripts/fixtures/x.txt …
 *   npx tsx scripts/bench-draft-simple.ts --label draftgpu --model <target.gguf> \
 *     --draft <draft.gguf> --draft-ngl 99
 *   npx tsx scripts/bench-draft-simple.ts --label draftcpu --model <target.gguf> \
 *     --draft <draft.gguf> --draft-ngl 0
 *   npx tsx scripts/bench-draft-simple.ts --draft <draft.gguf> --draft-nmax 1 …
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'draft-bench-prompt.txt');
const DEFAULT_LLAMA = path.join(HERE, '..', 'runtime', 'llama', 'llama-server.exe');

const PROMPT_TOKENS = 198;
const OUTPUT_TOKENS = 128;
const WARMUP_TOKENS = 16;
const TEMPERATURE = 0.2;

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    llama: { type: 'string', default: DEFAULT_LLAMA },
    model: { type: 'string' },
    draft: { type: 'string' },
    'draft-ngl': { type: 'string', default: '99' },
    'draft-nmax': { type: 'string' },
    'n-cpu-moe': { type: 'string', default: '48' },
    'prompt-tokens': { type: 'string', default: '198' },
    threads: { type: 'string' },
    label: { type: 'string' },
    reps: { type: 'string', default: '4' },
    prompt: { type: 'string' },
    port: { type: 'string', default: '3299' },
    ctx: { type: 'string', default: '8192' },
    json: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
  allowPositionals: false,
});

const USAGE = `Banco de draft-simple (198/128, prompt fijo)

Uso: npx tsx scripts/bench-draft-simple.ts [opciones]

  --label <nombre>    Etiqueta del caso (base, draftgpu, draftcpu)
  --model <gguf>      Target. Obligatorio si se levanta el server
  --draft <gguf>      Modelo draft; sin él se mide el baseline
  --draft-ngl <n>     Capas del draft en GPU (99 = GPU, 0 = CPU). Default 99
  --draft-nmax <n>    Tokens que propone el draft por ronda; sin flag, el default de llama-server
  --n-cpu-moe <n>     Capas MoE que quedan en CPU (default 48 = todas)
  --prompt-tokens <n> Tokens del prompt que se miden (default 198; subirlo)
                      alarga la secuencia y prueba el decode con atención real
  --threads <n>       Hilos de CPU para llama-server; sin flag, los suyos
  --reps <n>          Repeticiones medidas (default 4)
  --prompt <ruta>     Fixture alternativo (default: el de código)
  --url <url>         Mide un server ya levantado en vez de arrancar uno
  --llama <exe>       Binario (default runtime/llama/llama-server.exe)
  --port <n>          Puerto del server que se levanta (default 3299)
  --ctx <n>           Contexto (default 8192)
  --json <ruta>       Guarda las mediciones crudas
  --help              Esta ayuda
`;

interface Measurement {
  wallMs: number;
  promptN: number;
  predictedN: number;
  decodeMs: number;
  tokPerSec: number;
  draftN: number;
  draftAccepted: number;
  decodeSteps: number | null;
  tokPerStep: number | null;
}

async function readDecodeSteps(base: string): Promise<number | null> {
  try {
    const res = await fetch(`${base}/metrics`);
    if (!res.ok) return null;
    const text = await res.text();
    const match = text.match(/^(?:llamacpp:)?n_decode_total\s+(\d+)/m);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

async function post<T>(base: string, route: string, body: unknown): Promise<T> {
  const res = await fetch(base + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${route} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

async function waitHealth(base: string, child: ChildProcess | null): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (child && child.exitCode !== null) throw new Error('el server terminó antes de responder /health');
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) return;
    } catch {
      // todavía arrancando
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('/health no respondió en 10 minutos');
}

function serverArgs(): string[] {
  if (!values.model) throw new Error('falta --model para levantar el server (o pasá --url)');
  const args = [
    '-m',
    String(values.model),
    '-c',
    String(values.ctx),
    '-ngl',
    '99',
    '--n-cpu-moe',
    String(values['n-cpu-moe']),
    '--flash-attn',
    'on',
    '--cache-type-k',
    'q8_0',
    '--cache-type-v',
    'q8_0',
    '--parallel',
    '1',
    '-b',
    '2048',
    '-ub',
    '512',
    '--jinja',
    '--host',
    '127.0.0.1',
    '--port',
    String(values.port),
    '-lv',
    '4',
    '--no-webui',
    '--metrics',
  ];
  if (values.threads) args.push('--threads', String(values.threads));
  if (values.draft) {
    args.push(
      '--spec-type',
      'draft-simple',
      '--spec-draft-model',
      String(values.draft),
      '--spec-draft-ngl',
      String(values['draft-ngl'])
    );
    if (values['draft-nmax']) args.push('--spec-draft-n-max', String(values['draft-nmax']));
  }
  return args;
}

function stop(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
    return;
  }
  child.kill('SIGTERM');
}

async function main(): Promise<void> {
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const label = String(
    values.label ||
      (values.draft
        ? `draft-ngl${values['draft-ngl']}${values['draft-nmax'] ? `-nmax${values['draft-nmax']}` : ''}` +
          `${values['n-cpu-moe'] !== '48' ? `-moe${values['n-cpu-moe']}` : ''}${values.threads ? `-t${values.threads}` : ''}`
        : 'base')
  );
  const reps = Math.max(1, Number(values.reps));
  const promptTokens = Math.max(PROMPT_TOKENS, Number(values['prompt-tokens'] || PROMPT_TOKENS));
  const fixturePath = values.prompt ? path.resolve(String(values.prompt)) : FIXTURE;
  const fixture = fs.readFileSync(fixturePath, 'utf8');

  let child: ChildProcess | null = null;
  let logPath = '';
  let base: string;
  if (values.url) {
    base = String(values.url).replace(/\/+$/, '');
  } else {
    base = `http://127.0.0.1:${values.port}`;
    logPath = path.join(os.tmpdir(), `bench-draft-${label}-${Date.now()}.log`);
    const log = fs.openSync(logPath, 'w');
    child = spawn(String(values.llama), serverArgs(), { stdio: ['ignore', log, log] });
    console.log(`[${label}] server levantado (pid ${child.pid}), log en ${logPath}`);
  }

  try {
    await waitHealth(base, child);

    const tokenized = await post<{ tokens: number[] }>(base, '/tokenize', { content: fixture });
    if (tokenized.tokens.length < promptTokens) {
      throw new Error(
        `${path.basename(fixturePath)} dio ${tokenized.tokens.length} tokens; hacen falta ${promptTokens}`
      );
    }
    const ids = tokenized.tokens.slice(0, promptTokens);
    const promptHash = createHash('sha256').update(ids.join(',')).digest('hex');
    const detokenized = await post<{ content: string }>(base, '/detokenize', { tokens: ids });
    const prompt = detokenized.content;

    console.log(`[${label}] prompt=${ids.length} tokens sha256=${promptHash.slice(0, 16)}`);

    const call = async (nPredict: number, seed: number): Promise<Measurement> => {
      const stepsBefore = await readDecodeSteps(base);
      const started = performance.now();
      const res = await post<{ timings: Record<string, number> }>(base, '/completion', {
        prompt,
        n_predict: nPredict,
        temperature: TEMPERATURE,
        ignore_eos: true,
        cache_prompt: true,
        stream: false,
        seed,
      });
      const stepsAfter = await readDecodeSteps(base);
      const timings = res.timings;
      const decodeSteps =
        stepsBefore !== null && stepsAfter !== null && stepsAfter >= stepsBefore ? stepsAfter - stepsBefore : null;
      return {
        wallMs: Math.round(performance.now() - started),
        promptN: timings.prompt_n ?? 0,
        predictedN: timings.predicted_n ?? 0,
        decodeMs: Math.round(timings.predicted_ms ?? 0),
        tokPerSec: Number((timings.predicted_per_second ?? 0).toFixed(2)),
        draftN: timings.draft_n ?? 0,
        draftAccepted: timings.draft_n_accepted ?? 0,
        decodeSteps,
        tokPerStep:
          decodeSteps && decodeSteps > 0 ? Number(((timings.predicted_n ?? 0) / decodeSteps).toFixed(2)) : null,
      };
    };

    const warm = await call(WARMUP_TOKENS, 7);
    console.log(`[${label}] calentamiento prompt_n=${warm.promptN} (${warm.predictedN} tok)`);

    const results: Measurement[] = [];
    for (let rep = 1; rep <= reps; rep += 1) {
      const run = await call(OUTPUT_TOKENS, 1000 + rep);
      results.push(run);
      const acceptance = run.draftN ? `${run.draftAccepted}/${run.draftN}` : 'sin draft';
      const perStep = run.tokPerStep === null ? '' : ` | ${run.tokPerStep} tok/paso (${run.decodeSteps} pasos)`;
      console.log(
        `[${label}] rep${rep}: prompt=${run.promptN} tok decode=${run.predictedN} tok en ${run.decodeMs} ms` +
          ` → ${run.tokPerSec} tok/s | ${acceptance}${perStep}`
      );
    }

    const rates = results.map((run) => run.tokPerSec).sort((a, b) => a - b);
    const mid = rates.length >> 1;
    const median = rates.length % 2 ? rates[mid] : ((rates[mid - 1] ?? 0) + (rates[mid] ?? 0)) / 2;
    const mean = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
    const draftN = results.reduce((sum, run) => sum + run.draftN, 0);
    const accepted = results.reduce((sum, run) => sum + run.draftAccepted, 0);
    const steps = results.reduce((sum, run) => sum + (run.decodeSteps ?? 0), 0);
    const predicted = results.reduce((sum, run) => sum + run.predictedN, 0);
    const tokPerStep = steps ? (predicted / steps).toFixed(2) : null;

    console.log(
      `[${label}] RESUMEN mediana=${median.toFixed(2)} tok/s | media=${mean.toFixed(2)}` +
        (draftN ? ` | aceptación=${((accepted / draftN) * 100).toFixed(1)} % (${accepted}/${draftN})` : '') +
        (tokPerStep ? ` | ${tokPerStep} tok/paso (${steps} pasos)` : '')
    );

    if (values.json) {
      const report = {
        label,
        promptTokens: ids.length,
        promptHash,
        fixture: path.relative(path.join(HERE, '..'), fixturePath),
        outputTokens: OUTPUT_TOKENS,
        draft: values.draft
          ? {
              model: values.draft,
              ngl: Number(values['draft-ngl']),
              nmax: values['draft-nmax'] ? Number(values['draft-nmax']) : null,
            }
          : null,
        results,
        median,
        mean,
        acceptance: draftN ? accepted / draftN : null,
        tokPerStep: tokPerStep === null ? null : Number(tokPerStep),
      };
      fs.writeFileSync(String(values.json), `${JSON.stringify(report, null, 2)}\n`);
      console.log(`[${label}] mediciones en ${values.json}`);
    }
  } finally {
    if (child) {
      stop(child);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

main().catch((error: Error) => {
  console.error(`bench:draft falló: ${error.message}`);
  process.exitCode = 1;
});
