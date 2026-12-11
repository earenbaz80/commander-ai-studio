#!/usr/bin/env node
/**
 * Presupuesto de bytes de una mezcla de cuantización por tensor (paso 3 de §7).
 *
 * `llama-quantize --dry-run` calcula el tamaño final sin escribir el archivo, y
 * `--tensor-type-file` permite fijar el tipo de cada tensor. Para comparar una
 * mezcla contra el archivo actual hay que fijar todos los tensores a su tipo de
 * origen y cambiar sólo el grupo que se estudia: sin eso, el tipo base requantiza
 * la atención y los tensores bf16 y la diferencia deja de ser atribuible.
 *
 * Todo lo que depende del modelo sale del archivo: capas y expertos de las
 * dimensiones de los tensores, y top-k de `*.expert_used_count` de la cabecera.
 * El paso y el tok/s no salen del archivo: son proyección del modelo de §8
 * (paso = bytes/BW + cómputo) y por eso se piden con `--baseline-ms` y
 * `--stream-gbs`; sin esas banderas el script sólo informa bytes.
 *
 * Uso:
 *   npm run quant:budget -- --model <target.gguf>
 *   npm run quant:budget -- --model <target.gguf> --baseline-ms 80.8 --stream-gbs 16.9
 *   npm run quant:budget -- --model <target.gguf> --mix iq1s --types-out mix.txt
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_BIN = path.join('runtime', 'llama', 'llama-quantize.exe');
/** Tipo base del dry-run: da igual, porque todos los tensores van fijados. */
const DEFAULT_BASE_TYPE = 'IQ3_XXS';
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
}

interface Header {
  layers?: number;
  experts?: number;
  used?: number;
}

const MIXES: Mix[] = [
  { id: 'hoy', label: 'hoy (tipos del archivo)' },
  { id: 'iq2', label: 'gate/up IQ2_XXS, down Q2_0', gate: 'iq2_xxs', up: 'iq2_xxs', down: 'q2_0' },
  { id: 'q2k', label: 'gate/up Q2_K, down Q2_0', gate: 'q2_k', up: 'q2_k', down: 'q2_0' },
  { id: 'iq1m', label: 'gate/up IQ1_M, down Q2_0', gate: 'iq1_m', up: 'iq1_m', down: 'q2_0' },
  { id: 'iq1s', label: 'gate/up IQ1_S, down Q2_0', gate: 'iq1_s', up: 'iq1_s', down: 'q2_0' },
  { id: 'iq1s-attn', label: 'IQ1_S arriba + atención IQ4_XS', gate: 'iq1_s', up: 'iq1_s', down: 'q2_0', attn: 'iq4_xs' },
];

const TENSOR_LINE =
  /^\[\s*\d+\/\d+\]\s+(\S+)\s+-\s+\[([^\]]*)\],\s*type\s*=\s*(\S+),\s*size\s*=\s*([\d.]+)\s*MiB(?:\s*->\s*([\d.]+)\s*MiB)?/;

function parseRows(output: string): TensorRow[] {
  const rows: TensorRow[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith('[')) continue;
    const match = TENSOR_LINE.exec(line);
    if (!match) continue;
    const dims = match[2]
      .split(',')
      .map((part) => Number(part.trim()))
      .filter((value) => Number.isFinite(value));
    rows.push({
      name: match[1] ?? '',
      sourceType: (match[3] ?? '').toLowerCase(),
      dims,
      elements: dims.reduce((product, value) => product * value, 1),
      sourceMib: Number(match[4]),
      outMib: match[5] === undefined ? Number(match[4]) : Number(match[5]),
    });
  }
  return rows;
}

function header(output: string): Header {
  const kv = (key: string): number | undefined => {
    const match = new RegExp(`\\.${key}\\s+u32\\s*=\\s*(\\d+)`).exec(output);
    return match ? Number(match[1]) : undefined;
  };
  return { layers: kv('block_count'), experts: kv('expert_count'), used: kv('expert_used_count') };
}

const GROUPS = {
  gate: /ffn_gate_exps\.weight$/,
  up: /ffn_up_exps\.weight$/,
  down: /ffn_down_exps\.weight$/,
  router: /ffn_gate_inp\.weight$/,
  ple: /^per_layer_token_embd/,
  attn: /attn_(qkv|q|k|v|output|gate)\.weight$/,
};

function runDryRun(bin: string, model: string, baseType: string, typesFile?: string): string {
  const args = ['--dry-run', '--allow-requantize'];
  if (typesFile) args.push('--tensor-type-file', typesFile);
  args.push(model, baseType, '8');
  const result = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new Error(`no se pudo ejecutar ${bin}: ${result.error.message}`);
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function typeFile(rows: TensorRow[], mix: Mix): string {
  const lines = rows.map((row) => {
    let type = row.sourceType;
    if (mix.gate && GROUPS.gate.test(row.name)) type = mix.gate;
    if (mix.up && GROUPS.up.test(row.name)) type = mix.up;
    if (mix.down && GROUPS.down.test(row.name)) type = mix.down;
    if (mix.attn && GROUPS.attn.test(row.name)) type = mix.attn;
    return `${row.name}=${type}`;
  });
  return `${lines.join('\n')}\n`;
}

function main(): void {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const model = flag('--model');
  if (!model) {
    console.error(
      'uso: npm run quant:budget -- --model <target.gguf> [--base-type IQ3_XXS] [--bin <llama-quantize>]\n' +
        '       [--experts-used <n>] [--mix <id> --types-out <archivo>]\n' +
        '       [--baseline-ms <ms> --stream-gbs <GB/s>] [--json]'
    );
    process.exit(1);
  }
  const bin = flag('--bin') ?? DEFAULT_BIN;
  const baseType = flag('--base-type') ?? DEFAULT_BASE_TYPE;
  const mixId = flag('--mix');
  const typesOut = flag('--types-out');
  const baselineMs = flag('--baseline-ms') === undefined ? undefined : Number(flag('--baseline-ms'));
  const streamGbs = flag('--stream-gbs') === undefined ? undefined : Number(flag('--stream-gbs'));
  const project = baselineMs !== undefined && streamGbs !== undefined;
  if (project && (!Number.isFinite(baselineMs) || !Number.isFinite(streamGbs) || streamGbs <= 0)) {
    throw new Error('--baseline-ms y --stream-gbs piden números válidos');
  }
  if (typesOut && !mixId) throw new Error(`--types-out pide --mix; ids: ${MIXES.map((item) => item.id).join(', ')}`);
  // Con --mix se corre un solo dry-run además del control, no los seis.
  const selectedMixes = mixId ? MIXES.filter((candidate) => candidate.id === mixId) : MIXES;
  if (mixId && selectedMixes.length === 0) {
    throw new Error(`--mix desconocido: ${mixId}; ids: ${MIXES.map((item) => item.id).join(', ')}`);
  }

  const dir = mkdtempSync(path.join(os.tmpdir(), 'quant-budget-'));
  try {
    // El dry-run sin tipos fijados da la columna de origen de cada tensor.
    const sourceOutput = runDryRun(bin, model, baseType);
    const source = parseRows(sourceOutput);
    if (source.length === 0) throw new Error(`dry-run sin tabla de tensores:\n${sourceOutput.slice(0, 2000)}`);
    const head = header(sourceOutput);

    if (typesOut) {
      const mix = selectedMixes[0];
      writeFileSync(typesOut, typeFile(source, mix));
      console.log(`tipos de «${mix.label}» en ${typesOut}`);
    }

    const gateRow = source.find((row) => GROUPS.gate.test(row.name));
    const layers = source.filter((row) => GROUPS.gate.test(row.name)).length || head.layers || 0;
    const experts = gateRow?.dims[2] ?? head.experts ?? 0;
    const used = Number(flag('--experts-used') ?? head.used ?? 10);
    const dense = !gateRow;
    const sum = (rows: TensorRow[], re: RegExp): number =>
      rows.filter((row) => re.test(row.name)).reduce((acc, row) => acc + row.outMib, 0);
    const sourceMib = (re: RegExp): number =>
      source.filter((row) => re.test(row.name)).reduce((acc, row) => acc + row.sourceMib, 0);

    const sourceExpertsMib = sourceMib(GROUPS.gate) + sourceMib(GROUPS.up) + sourceMib(GROUPS.down);
    const routerMib = sourceMib(GROUPS.router);
    const totalMib = source.reduce((acc, row) => acc + row.sourceMib, 0);
    const params = source.reduce((acc, row) => acc + row.elements, 0);
    const perToken = (expertMib: number): number =>
      dense ? expertMib + routerMib : (used * expertMib) / experts + routerMib;
    const sourceTokenMib = perToken(sourceExpertsMib);

    const results = selectedMixes.map((mix) => {
      const typesFile = path.join(dir, `mix-${mix.id}.txt`);
      writeFileSync(typesFile, typeFile(source, mix));
      const rows = parseRows(runDryRun(bin, model, baseType, typesFile));
      if (rows.length !== source.length) throw new Error(`dry-run de ${mix.id} devolvió ${rows.length} tensores de ${source.length}`);
      const expertsMib = sum(rows, GROUPS.gate) + sum(rows, GROUPS.up) + sum(rows, GROUPS.down);
      const mixTotalMib = rows.reduce((acc, row) => acc + row.outMib, 0);
      const tokenMib = perToken(expertsMib);
      // MiB → MB (×MIB) y luego ÷ GB/s dan ms, porque 1 MB/1 GB/s = 1 ms.
      const step = project
        ? (baselineMs as number) - ((sourceTokenMib - tokenMib) * MIB) / (streamGbs as number)
        : undefined;
      return {
        id: mix.id,
        label: mix.label,
        totalMib: mixTotalMib,
        bpw: (mixTotalMib * MIB * 1e6 * 8) / params,
        expertsMib,
        mibPerExpert: experts > 0 ? expertsMib / (layers * experts) : 0,
        mibPerToken: tokenMib,
        tokensVsSource: tokenMib / sourceTokenMib - 1,
        attentionMib: sum(rows, GROUPS.attn),
        pleMib: sum(rows, GROUPS.ple),
        step,
        tokensPerSecond: step === undefined ? undefined : 1000 / step,
      };
    });

    const assumptions = {
      model,
      params,
      layers,
      experts,
      expertsUsed: used,
      expertsUsedFrom: flag('--experts-used') !== undefined ? 'bandera' : head.used !== undefined ? 'cabecera' : 'supuesto 10',
      dense,
      sourceTotalMib: totalMib,
      sourceMibPerToken: sourceTokenMib,
      baselineMs: project ? baselineMs : undefined,
      streamGbs: project ? streamGbs : undefined,
      results,
    };

    if (args.includes('--json')) {
      console.log(JSON.stringify(assumptions, null, 2));
      return;
    }

    const fmt = (value: number, digits = 1): string => value.toFixed(digits);
    console.log(`modelo: ${model}`);
    console.log(
      `${layers} capas · ${experts || 'sin'} expertos · top-${used} (${assumptions.expertsUsedFrom}) · ` +
        `${fmt(totalMib)} MiB (${fmt((totalMib * MIB * 1e6 * 8) / params, 2)} BPW) · ${fmt(sourceTokenMib)} MiB/token hoy`
    );
    if (dense) console.log('modelo denso: cada token lee el archivo entero, no hay expertos que ahorrar.');
    if (!project) console.log('sin --baseline-ms/--stream-gbs no hay paso ni tok/s: sólo se informan bytes.');
    console.log('');

    const columns = [
      'mezcla'.padEnd(34),
      'archivo'.padStart(9),
      'Δ'.padStart(7),
      'expertos'.padStart(9),
      'MiB/tok'.padStart(8),
      'Δ tok'.padStart(7),
    ];
    if (project) columns.push('paso'.padStart(6), 'tok/s'.padStart(6));
    console.log(columns.join(' '));

    for (const row of results) {
      const line = [
        row.label.padEnd(34),
        fmt(row.totalMib).padStart(9),
        `${fmt((row.totalMib / totalMib - 1) * 100)}%`.padStart(7),
        fmt(row.expertsMib).padStart(9),
        fmt(row.mibPerToken).padStart(8),
        `${fmt(row.tokensVsSource * 100)}%`.padStart(7),
      ];
      if (project) line.push(fmt(row.step as number).padStart(6), fmt(1000 / (row.step as number), 2).padStart(6));
      console.log(line.join(' '));
    }

    if (project) {
      console.log('');
      console.log(
        `paso = ${baselineMs} ms − Δbytes a ${streamGbs} GB/s. Proyección del modelo de §8, no medición de tok/s: ` +
          'supone que el paso lo fija la memoria.'
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main();
