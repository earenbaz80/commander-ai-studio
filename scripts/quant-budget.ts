#!/usr/bin/env node
/**
 * Presupuesto de bytes de una mezcla de cuantización por tensor (paso 3 de §7).
 *
 * `llama-quantize --dry-run` calcula el tamaño final sin escribir el archivo, y
 * `--tensor-type-file` permite fijar el tipo de cada tensor. Para comparar una
 * mezcla contra el archivo actual hay que fijar los 1 224 tensores a su tipo de
 * origen y cambiar sólo el grupo que se estudia: sin eso, el tipo base requantiza
 * la atención y los tensores bf16 y la diferencia deja de ser atribuible.
 *
 * Este script genera ese archivo de tipos desde la cabecera del GGUF, corre un
 * dry-run por mezcla y suma por grupo (expertos, router, atención, PLE). Los
 * bytes por token usan el routing de §8: 480 de 512 expertos (top-10) más el
 * router completo.
 *
 * Uso:
 *   npm run quant:budget -- --model <target.gguf>
 *   npm run quant:budget -- --model <target.gguf> --experts-used 10 --json
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_BIN = path.join('runtime', 'llama', 'llama-quantize.exe');
/** Base del dry-run: cualquiera sirve porque todos los tensores van fijados. */
const BASE_TYPE = 'IQ3_XXS';
/** Paso medido de §7 (80,8 ms) y velocidad de stream que implican esos 57,3 ms. */
const DEFAULT_BASELINE_MS = 80.8;
const DEFAULT_STREAM_GBS = 16.9;
const MIB = 1.048576;

interface TensorRow {
  name: string;
  sourceType: string;
  dims: number[];
  elements: number;
  sourceMib: number;
  outMib: number;
}

interface Mix {
  id: string;
  label: string;
  gate?: string;
  up?: string;
  down?: string;
  attn?: string;
  ple?: string;
}

const MIXES: Mix[] = [
  { id: 'hoy', label: 'hoy (tipos del archivo)' },
  { id: 'iq2', label: 'gate/up IQ2_XXS, down Q2_0', gate: 'iq2_xxs', up: 'iq2_xxs', down: 'q2_0' },
  { id: 'q2k', label: 'gate/up Q2_K, down Q2_0', gate: 'q2_k', up: 'q2_k', down: 'q2_0' },
  { id: 'iq1m', label: 'gate/up IQ1_M, down Q2_0', gate: 'iq1_m', up: 'iq1_m', down: 'q2_0' },
  { id: 'iq1s', label: 'gate/up IQ1_S, down Q2_0', gate: 'iq1_s', up: 'iq1_s', down: 'q2_0' },
  { id: 'iq1s-attn', label: 'IQ1_S arriba + atención IQ4_XS', gate: 'iq1_s', up: 'iq1_s', down: 'q2_0', attn: 'iq4_xs' },
  { id: 'ple', label: 'hoy + PLE Q2_0 (cae a Q4_0)', ple: 'q2_0' },
];

const TENSOR_RE =
  /^\[\s*\d+\/\d+\] (\S+)\s+- \[([^\]]*)\],\s*type =\s*(\S+),\s*size =\s*([0-9.]+) MiB(?:\s*->\s*([0-9.]+) MiB \((\S+)\))?/;

function parseDryRun(output: string): TensorRow[] {
  const rows: TensorRow[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith('[')) continue;
    const match = TENSOR_RE.exec(line);
    if (!match) continue;
    const dims = match[2].split(',').map((part) => Number(part.trim()));
    const elements = dims.reduce((product, value) => product * value, 1);
    const sourceMib = Number(match[4]);
    rows.push({
      name: match[1],
      sourceType: match[3].toLowerCase(),
      dims,
      elements,
      sourceMib,
      outMib: match[5] === undefined ? sourceMib : Number(match[5]),
    });
  }
  return rows;
}

function dryRun(bin: string, model: string, typesFile?: string): TensorRow[] {
  const args = ['--dry-run', '--allow-requantize'];
  if (typesFile) args.push('--tensor-type-file', typesFile);
  args.push(model, BASE_TYPE, '8');
  const result = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error) throw new Error(`no se pudo ejecutar ${bin}: ${result.error.message}`);
  const rows = parseDryRun(output);
  if (rows.length === 0) throw new Error(`dry-run sin tabla de tensores:\n${output.slice(0, 2000)}`);
  return rows;
}

const GROUP_RE = {
  gate: /ffn_gate_exps\.weight$/,
  up: /ffn_up_exps\.weight$/,
  down: /ffn_down_exps\.weight$/,
  router: /ffn_gate_inp\.weight$/,
  ple: /^per_layer_token_embd/,
  attn: /attn_(qkv|q|k|v|output)\.weight$/,
};

function applyMix(rows: TensorRow[], mix: Mix): string {
  return (
    rows
      .map((row) => {
        let type = row.sourceType;
        if (mix.gate && GROUP_RE.gate.test(row.name)) type = mix.gate;
        if (mix.up && GROUP_RE.up.test(row.name)) type = mix.up;
        if (mix.down && GROUP_RE.down.test(row.name)) type = mix.down;
        if (mix.attn && GROUP_RE.attn.test(row.name)) type = mix.attn;
        if (mix.ple && GROUP_RE.ple.test(row.name)) type = mix.ple;
        return `${row.name}=${type}`;
      })
      .join('\n') + '\n'
  );
}

function main(): void {
  const args = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const model = get('--model');
  if (!model) {
    console.error('uso: npm run quant:budget -- --model <target.gguf> [--bin <llama-quantize>] [--experts-used 10] [--json]');
    process.exit(1);
  }
  const bin = get('--bin') ?? DEFAULT_BIN;
  const expertsUsed = Number(get('--experts-used') ?? 10);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'quant-budget-'));
  try {
    // El primer dry-run no fija tipos: la columna izquierda de cada línea es el
    // tamaño de origen, aunque el destino sea otro.
    const source = dryRun(bin, model);
    const layers = source.filter((row) => GROUP_RE.gate.test(row.name)).length;
    const gateRow = source.find((row) => GROUP_RE.gate.test(row.name));
    const experts = gateRow ? gateRow.dims[2] : 0;
    const sourceExpertsMib = source
      .filter((row) => GROUP_RE.gate.test(row.name) || GROUP_RE.up.test(row.name) || GROUP_RE.down.test(row.name))
      .reduce((sum, row) => sum + row.sourceMib, 0);
    const routerMib = source.filter((row) => GROUP_RE.router.test(row.name)).reduce((sum, row) => sum + row.sourceMib, 0);
    const sourceTotalMib = source.reduce((sum, row) => sum + row.sourceMib, 0);
    const sourceParams = source.reduce((sum, row) => sum + row.elements, 0);
    const expertCount = experts || 512;
    // Por token se leen top-k expertos en cada una de las capas, más el router.
    const sourceMibPerToken = (expertsUsed * sourceExpertsMib) / expertCount + routerMib;

    const results = MIXES.map((mix) => {
      const typesFile = path.join(dir, `mix-${mix.id}.txt`);
      writeFileSync(typesFile, applyMix(source, mix));
      const rows = dryRun(bin, model, typesFile);
      const sum = (re: RegExp): number => rows.filter((row) => re.test(row.name)).reduce((acc, row) => acc + row.outMib, 0);
      const expertsMib = sum(GROUP_RE.gate) + sum(GROUP_RE.up) + sum(GROUP_RE.down);
      const totalMib = rows.reduce((acc, row) => acc + row.outMib, 0);
      const mibPerToken = (expertsUsed * expertsMib) / expertCount + sum(GROUP_RE.router);
      return {
        id: mix.id,
        label: mix.label,
        totalMib,
        bpw: (totalMib * MIB * 1e6 * 8) / sourceParams,
        expertsMib,
        mibPerExpert: expertsMib / (layers * expertCount),
        mibPerToken,
        tokensVsSource: mibPerToken / sourceMibPerToken - 1,
        attentionMib: sum(GROUP_RE.attn),
        pleMib: sum(GROUP_RE.ple),
      };
    });

    const fmt = (value: number, digits = 1): string => value.toFixed(digits);
    if (args.includes('--json')) {
      console.log(
        JSON.stringify(
          { model, layers, experts: expertCount, expertsUsed, sourceTotalMib, sourceMibPerToken, results },
          null,
          2
        )
      );
      return;
    }

    console.log(`modelo: ${model}`);
    console.log(
      `${layers} capas · ${expertCount} expertos · top-${expertsUsed} · ${fmt(sourceTotalMib)} MiB ` +
        `(${fmt((sourceTotalMib * MIB * 1e6 * 8) / sourceParams, 2)} BPW) · ${fmt(sourceMibPerToken)} MiB/token hoy`
    );
    console.log('');
    console.log(
      ['mezcla'.padEnd(34), 'archivo'.padStart(9), 'Δ'.padStart(7), 'expertos'.padStart(9), 'MiB/tok'.padStart(8), 'Δ tok'.padStart(7), 'paso'.padStart(6), 'tok/s'.padStart(6)].join(' ')
    );
    for (const row of results) {
      const step = DEFAULT_BASELINE_MS - ((sourceMibPerToken - row.mibPerToken) * MIB) / DEFAULT_STREAM_GBS;
      console.log(
        [
          row.label.padEnd(34),
          fmt(row.totalMib).padStart(9),
          `${fmt((row.totalMib / sourceTotalMib - 1) * 100)}%`.padStart(7),
          fmt(row.expertsMib).padStart(9),
          fmt(row.mibPerToken).padStart(8),
          `${fmt(row.tokensVsSource * 100)}%`.padStart(7),
          fmt(step).padStart(6),
          fmt(1000 / step, 2).padStart(6),
        ].join(' ')
      );
    }
    console.log('');
    console.log(
      `paso = ${DEFAULT_BASELINE_MS} ms §7 − Δbytes a ${DEFAULT_STREAM_GBS} GB/s (919 MiB en 57,3 ms); proyección, no medición de tok/s.`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main();
