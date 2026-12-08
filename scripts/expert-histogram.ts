#!/usr/bin/env node
/**
 * Histograma de routing por experto desde los `.counts` de un GGUF de imatrix.
 *
 * `llama-imatrix` guarda, por capa, `blk.N.ffn_gate_exps.weight.counts` con un
 * f32 por experto: cuántos tokens lo eligieron. Con eso se mide el sesgo del
 * routing y el techo de una caché de expertos (qué parte del tráfico cubre el
 * 29 % más usado), que es la hipótesis de la que depende el presupuesto de
 * Fase 2 del roadmap (§8).
 *
 * Este script sólo lee un GGUF de imatrix ya generado. Para la reproducción
 * completa —armar el corpus desde el repo y correr `llama-imatrix`— está
 * `npm run imatrix:counts -- --model <target.gguf>` (scripts/imatrix-counts.ts).
 *
 * Uso:
 *   npm run imatrix:hist -- G:/Temp/im-big.gguf
 *   npm run imatrix:hist -- G:/Temp/im-big.gguf --json
 */
import { closeSync, openSync, readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SCALAR_SIZE: Record<number, number> = {
  0: 1, // u8
  1: 1, // i8
  2: 2, // u16
  3: 2, // i16
  4: 4, // u32
  5: 4, // i32
  6: 4, // f32
  7: 1, // bool
  10: 8, // u64
  11: 8, // i64
  12: 8, // f64
};

interface GgufTensor {
  name: string;
  dims: number[];
  type: number;
  offset: number;
}

interface GgufFile {
  tensors: GgufTensor[];
  readF32: (tensor: GgufTensor) => number[];
  close: () => void;
}

export interface ExpertRow {
  layer: number;
  tokens: number;
  experts: number;
  used: number;
  /** Tráfico que cubren los expertos del 29,1 % más usado. */
  top29: number;
  /** Expertos necesarios para cubrir el 68 % del tráfico. */
  k68: number;
  maxShare: number;
}

/** Lector mínimo de GGUF: cabecera, metadatos y tabla de tensores. */
function readGguf(file: string): GgufFile {
  const fd = openSync(file, 'r');
  let pos = 0;
  const rd = (n: number): Buffer => {
    const b = Buffer.alloc(n);
    readSync(fd, b, 0, n, pos);
    pos += n;
    return b;
  };
  const u32 = (): number => rd(4).readUInt32LE(0);
  const u64 = (): number => Number(rd(8).readBigUInt64LE(0));
  const str = (): string => {
    const n = u64();
    return n === 0 ? '' : rd(n).toString('utf8');
  };
  const skipValue = (type: number): void => {
    if (type === 8) {
      str();
      return;
    }
    if (type === 9) {
      const itemType = u32();
      const count = u64();
      const size = SCALAR_SIZE[itemType];
      if (size !== undefined) {
        rd(size * count);
        return;
      }
      if (itemType === 8) {
        for (let i = 0; i < count; i += 1) str();
        return;
      }
      throw new Error(`array anidado de tipo ${itemType} no soportado`);
    }
    const size = SCALAR_SIZE[type];
    if (size === undefined) throw new Error(`tipo de metadato ${type} no soportado`);
    rd(size);
  };

  if (rd(4).toString('utf8') !== 'GGUF') throw new Error(`${file} no es un GGUF`);
  u32(); // versión
  const tensorCount = u64();
  const kvCount = u64();
  for (let i = 0; i < kvCount; i += 1) {
    str();
    skipValue(u32());
  }

  const tensors: GgufTensor[] = [];
  for (let i = 0; i < tensorCount; i += 1) {
    const name = str();
    const nDims = u32();
    const dims: number[] = [];
    for (let d = 0; d < nDims; d += 1) dims.push(u64());
    const type = u32();
    const offset = u64();
    tensors.push({ name, dims, type, offset });
  }
  // Los datos arrancan alineados a 32 bytes después de la tabla.
  const dataStart = (pos + 31) & ~31;

  const readF32 = (tensor: GgufTensor): number[] => {
    const count = tensor.dims.reduce((a, b) => a * b, 1);
    if (tensor.type !== 0) throw new Error(`${tensor.name}: se esperaba F32, llegó tipo ${tensor.type}`);
    const buf = Buffer.alloc(count * 4);
    readSync(fd, buf, 0, count * 4, dataStart + tensor.offset);
    return Array.from({ length: count }, (_, i) => buf.readFloatLE(i * 4));
  };

  return { tensors, readF32, close: () => closeSync(fd) };
}

const TARGET_COVERAGE = 0.68;
const TOP_SHARE = 0.291;

/** Cuenta, por capa, la cobertura del routing guardada en el GGUF de imatrix. */
export function computeHistogram(file: string): ExpertRow[] {
  const gguf = readGguf(file);
  const byLayer = new Map<number, GgufTensor>();
  for (const tensor of gguf.tensors) {
    const match = /^blk\.(\d+)\.ffn_gate_exps\.weight\.counts$/.exec(tensor.name);
    if (match) byLayer.set(Number(match[1]), tensor);
  }
  if (byLayer.size === 0) {
    gguf.close();
    throw new Error('el GGUF no trae blk.N.ffn_gate_exps.weight.counts (¿imatrix de un modelo sin MoE?)');
  }

  const rows = [...byLayer.keys()]
    .sort((a, b) => a - b)
    .map((layer) => {
      const counts = gguf.readF32(byLayer.get(layer)!);
      const total = counts.reduce((sum, value) => sum + value, 0);
      const sorted = [...counts].sort((a, b) => b - a);
      const coverage = (k: number): number => sorted.slice(0, k).reduce((sum, value) => sum + value, 0) / total;
      let k68 = 0;
      let acc = 0;
      while (k68 < sorted.length && acc / total < TARGET_COVERAGE) {
        acc += sorted[k68];
        k68 += 1;
      }
      return {
        layer,
        tokens: total,
        experts: sorted.length,
        used: sorted.filter((value) => value > 0).length,
        top29: coverage(Math.round(sorted.length * TOP_SHARE)),
        k68,
        maxShare: sorted[0] / total,
      };
    });
  gguf.close();
  return rows;
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

export function printHistogram(rows: ExpertRow[]): void {
  console.log(`${'capa'.padStart(4)} ${'usados'.padStart(6)} ${'top29%'.padStart(7)} ${'k@68%'.padStart(6)} ${'max'.padStart(6)}`);
  for (const row of rows) {
    console.log(
      `${String(row.layer).padStart(4)} ${String(row.used).padStart(6)} ${pct(row.top29).padStart(7)}` +
        ` ${String(row.k68).padStart(6)} ${pct(row.maxShare).padStart(6)}`
    );
  }
  const top29 = rows.map((row) => row.top29);
  const k68 = rows.map((row) => row.k68);
  console.log(
    `\n${rows.length} capas · top 29 % cubre (mediana) ${pct(median(top29))}` +
      ` · k@68 % mediana ${median(k68)} (min ${Math.min(...k68)}, max ${Math.max(...k68)})`
  );
}

function main(): void {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith('--'));
  if (!file) {
    console.error('uso: npm run imatrix:hist -- <imatrix.gguf> [--json]');
    console.error('para generar ese GGUF desde el repo: npm run imatrix:counts -- --model <target.gguf>');
    process.exit(1);
  }
  const rows = computeHistogram(file);
  if (args.includes('--json')) {
    console.log(JSON.stringify({ file, rows }, null, 2));
    return;
  }
  printHistogram(rows);
}

// Sólo corre la CLI si se invoca este archivo; si lo importa otro script, no.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(`imatrix:hist falló: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
