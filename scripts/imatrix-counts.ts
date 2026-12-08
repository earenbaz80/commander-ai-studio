#!/usr/bin/env node
/**
 * Reproducción completa del histograma de routing (§8 del roadmap).
 *
 * Arma un corpus con archivos versionados del repo, corre `llama-imatrix` sobre
 * el target para que cuente cuántos tokens elige cada experto y parsea el GGUF
 * resultante con la misma lógica de `scripts/expert-histogram.ts`.
 *
 * El corpus sale de una lista fija (README, docs y los fixtures de bench), así
 * que dos corridas sobre el mismo commit miden lo mismo; el script imprime el
 * sha256 del corpus para dejar constancia. `docs/local-runtime-speed-roadmap.md`
 * queda afuera a propósito: es el documento donde se anotan estas mediciones, así
 * que crece con cada corrida y los counts se moverían entre commits sin que
 * cambien ni el modelo ni el código. Los docs que quedan cambian poco y el hash
 * del corpus fija el input exacto de cada tabla publicada.
 *
 * Tarda minutos: imatrix procesa `--chunks` bloques de `--ctx` tokens midiendo
 * estadísticas por tensor además del prefill (~17 s por bloque de 512 en este
 * target, o sea ~9 min para 16 bloques de 2048).
 *
 * Uso:
 *   npm run imatrix:counts -- --model "G:/Nostroma Models/models/.../target.gguf"
 *   npm run imatrix:counts -- --model <gguf> --chunks 4 --ctx 1024   # muestra chica
 *   npm run imatrix:counts -- --model <gguf> --out G:/Temp/im.gguf --keep
 *
 * Requiere el binario `runtime/llama/llama-imatrix.exe` (o `--llama <ruta>`).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { computeHistogram, printHistogram } from './expert-histogram';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const DEFAULT_IMATRIX = path.join(ROOT, 'runtime', 'llama', 'llama-imatrix.exe');
const FIXTURES = path.join(HERE, 'fixtures');

/**
 * Archivos versionados que forman el corpus, en orden estable.
 *
 * No entra `docs/local-runtime-speed-roadmap.md`: es el documento que registra
 * cada medición, así que incluirlo haría que el corpus (y los counts) cambie
 * sólo por documentar el resultado anterior. El techo de una caché de expertos
 * se mide sobre texto de referencia, no sobre el cuaderno de mediciones.
 */
const CORPUS_FILES = [
  'README.md',
  'docs/ARCHITECTURE.md',
  'docs/API.md',
  'docs/LSP.md',
];

const { values } = parseArgs({
  options: {
    model: { type: 'string' },
    out: { type: 'string' },
    corpus: { type: 'string' },
    llama: { type: 'string', default: DEFAULT_IMATRIX },
    chunks: { type: 'string', default: '16' },
    ctx: { type: 'string', default: '2048' },
    threads: { type: 'string', default: '8' },
    ngl: { type: 'string', default: '99' },
    'n-cpu-moe': { type: 'string', default: '48' },
    keep: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
  allowPositionals: false,
});

const USAGE = `Histograma de routing: corpus del repo + llama-imatrix + parseo

Uso: npm run imatrix:counts -- --model <target.gguf> [opciones]

  --model <gguf>     Target del que se miden los counts (obligatorio)
  --out <gguf>       GGUF de imatrix de salida (default: temp/imatrix-counts.gguf)
  --corpus <ruta>    Corpus alternativo en vez del del repo
  --llama <exe>      Binario de imatrix (default runtime/llama/llama-imatrix.exe)
  --chunks <n>       Bloques de imatrix (default 16)
  --ctx <n>          Contexto por bloque (default 2048)
  --threads <n>      Hilos de CPU (default 8)
  --ngl <n>          Capas en GPU (default 99)
  --n-cpu-moe <n>    Capas MoE en CPU, igual que el server (default 48)
  --keep             Conserva el GGUF de imatrix al terminar
  --help             Esta ayuda
`;

/** Corpus estable: docs versionados + fixtures de bench, en orden alfabético. */
function buildCorpus(): { text: string; files: string[] } {
  const files: string[] = [];
  for (const relative of CORPUS_FILES) {
    const absolute = path.join(ROOT, relative);
    if (fs.existsSync(absolute)) files.push(absolute);
  }
  const fixtures = fs.existsSync(FIXTURES)
    ? fs
        .readdirSync(FIXTURES)
        .filter((name) => name.endsWith('.txt'))
        .sort()
        .map((name) => path.join(FIXTURES, name))
    : [];
  files.push(...fixtures);
  if (files.length === 0) throw new Error('no se encontró ningún archivo para el corpus');
  const text = files.map((file) => fs.readFileSync(file, 'utf8')).join('\n\n');
  return { text, files };
}

function runImatrix(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(String(values.llama), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keepTail = (chunk: Buffer): void => {
      tail = (tail + chunk.toString()).slice(-4000);
    };
    child.stdout?.on('data', keepTail);
    child.stderr?.on('data', keepTail);
    child.on('error', (error: Error) => reject(new Error(`no se pudo lanzar imatrix: ${error.message}`)));
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`imatrix terminó con código ${code}\n${tail.trim()}`));
    });
  });
}

async function main(): Promise<void> {
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!values.model) {
    console.error('falta --model <target.gguf>\n');
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(String(values.llama))) {
    throw new Error(`no encontré imatrix en ${values.llama} (pasá --llama <ruta>)`);
  }
  if (!fs.existsSync(String(values.model))) throw new Error(`no encontré el modelo en ${values.model}`);

  const out = String(values.out ?? path.join(os.tmpdir(), 'imatrix-counts.gguf'));
  let corpusPath: string;
  let corpusFiles: string[];
  if (values.corpus) {
    corpusPath = path.resolve(String(values.corpus));
    corpusFiles = [corpusPath];
    if (!fs.existsSync(corpusPath)) throw new Error(`no encontré el corpus en ${corpusPath}`);
  } else {
    const corpus = buildCorpus();
    corpusPath = path.join(os.tmpdir(), 'imatrix-corpus.txt');
    fs.writeFileSync(corpusPath, corpus.text);
    corpusFiles = corpus.files;
  }
  const corpusHash = createHash('sha256').update(fs.readFileSync(corpusPath)).digest('hex');

  console.log(`corpus: ${corpusFiles.length} archivos (${path.relative(ROOT, corpusPath) || corpusPath})`);
  console.log(`corpus sha256=${corpusHash.slice(0, 16)}`);
  console.log(`salida: ${out}`);

  const args = [
    '-m',
    String(values.model),
    '-f',
    corpusPath,
    '-o',
    out,
    '--chunks',
    String(values.chunks),
    '-c',
    String(values.ctx),
    '-t',
    String(values.threads),
    '-ngl',
    String(values.ngl),
    '-ncmoe',
    String(values['n-cpu-moe']),
    '-fa',
    'on',
    '-b',
    '2048',
    '-ub',
    '512',
    '-lv',
    '1',
  ];
  console.log(`imatrix ${args.join(' ')}`);
  const started = Date.now();
  await runImatrix(args);
  console.log(`imatrix terminó en ${Math.round((Date.now() - started) / 1000)} s`);

  printHistogram(computeHistogram(out));

  if (values.keep) {
    console.log(`\nGGUF conservado en ${out}`);
  } else {
    fs.rmSync(out, { force: true });
    console.log('\nGGUF de imatrix borrado (--keep para conservarlo)');
  }
}

main().catch((error: Error) => {
  console.error(`imatrix:counts falló: ${error.message}`);
  process.exitCode = 1;
});
