/**
 * Borradores de recibo para los checks en verde de `verify-pending.ts`.
 *
 * El borrador es un punto de partida, no un recibo: lleva sólo lo que el check
 * imprimió y avisa de que falta la revisión humana. Nunca pisa un archivo que
 * ya exista (ni el recibo definitivo ni otra corrida del mismo día) y nunca
 * toca `ROADMAP.md`, así que no puede marcar casillas por accidente.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface DraftContext {
  /** Marca UTC de la corrida, por ejemplo `2026-12-04T21:55:42Z`. */
  whenUtc: string;
  /** `git rev-parse HEAD` del árbol medido. */
  commit: string;
  /** Había cambios sin commitear al lanzar la corrida. */
  dirty: boolean;
  node: string;
  platform: string;
  command: string;
}

export interface ReceiptDraft {
  /** Fase del roadmap a la que pertenece el check (`PL1`, `PL5`, …). */
  phase: string;
  checkId: string;
  /** Prefijo del archivo, sin fecha; por ejemplo `PL1-VERCEL-PREVIEW`. */
  prefix: string;
  title: string;
  /** Texto exacto de la casilla pendiente en `ROADMAP.md`. */
  criterion: string;
  summary: string;
  details: string[];
  /** Fecha local de la corrida, `AAAA-MM-DD`. */
  date: string;
  receiptsDir: string;
  context: DraftContext;
}

export interface DraftWriteResult {
  /** Ruta relativa al cwd, con separadores `/`. */
  path: string;
  /** `false` cuando ya había un archivo para esa fecha y no se tocó. */
  written: boolean;
}

/** Fecha local en `AAAA-MM-DD` (no UTC: los recibos se nombran por día local). */
export function localDate(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function receiptFileName(prefix: string, date: string): string {
  return `${prefix}-${date}.md`;
}

export function renderDraftReceipt(draft: ReceiptDraft): string {
  const { context } = draft;
  const salida = [draft.summary, ...draft.details.map((item) => `· ${item}`)];
  return [
    `# ${draft.title} — borrador ${draft.date}`,
    '',
    '> **Borrador automático, sin revisar.** Lo generó `npm run verify:pending` con la salida de un',
    '> check que salió en verde. No es un recibo aceptado: falta la revisión humana, las secciones que',
    '> pide el runbook de la fase y las desviaciones. **No mueve ninguna casilla de `ROADMAP.md`.**',
    '',
    '## Identificación',
    '',
    '| Dato | Valor |',
    '| --- | --- |',
    `| Corrida (UTC) | \`${context.whenUtc}\` |`,
    `| Fecha del nombre | \`${draft.date}\` (local) |`,
    `| Commit medido | \`${context.commit}\` |`,
    `| Árbol | ${context.dirty ? '`dirty: true` — había cambios sin commitear' : '`dirty: false`'} |`,
    `| Node | \`${context.node}\` |`,
    `| SO | \`${context.platform}\` |`,
    `| Comando | \`${context.command}\` |`,
    `| Verificador | \`scripts/verify-pending.ts\` · check \`${draft.checkId}\` (${draft.phase}) |`,
    '',
    '## Criterio',
    '',
    `> ${draft.criterion}`,
    '',
    '## Salida del check en verde',
    '',
    '```text',
    ...salida,
    '```',
    '',
    '## Pendiente antes de que valga como recibo',
    '',
    '- Revisar la salida contra el runbook de la fase y completar lo que el check no imprime',
    '  (identificadores del proveedor, tiempos, desviaciones observadas).',
    '- Anotar el alcance: qué mide esta corrida y qué no.',
    '- Conservar el log completo de la corrida y citarlo por ruta y hash.',
    '- Borrar este aviso de borrador y renombrar el archivo si la fecha o el corte no encajan.',
    '',
    '## Efecto en ROADMAP',
    '',
    'Ninguno: la casilla sigue `[ ]`. Sólo se marca cuando el recibo revisado se cita desde',
    '`ROADMAP.md`; este archivo no toca el roadmap ni se considera evidencia por sí solo.',
    '',
  ].join('\n');
}

/**
 * Escribe el borrador sin pisar nada: si `docs/parity/receipts/<prefijo>-<fecha>.md`
 * ya existe, lo deja intacto y lo informa (`written: false`).
 */
export function writeDraftReceipt(draft: ReceiptDraft): DraftWriteResult {
  fs.mkdirSync(draft.receiptsDir, { recursive: true });
  const file = path.join(draft.receiptsDir, receiptFileName(draft.prefix, draft.date));
  const display = path.relative(process.cwd(), file).split(path.sep).join('/') || file;
  try {
    fs.writeFileSync(file, renderDraftReceipt(draft), { encoding: 'utf8', flag: 'wx' });
    return { path: display, written: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return { path: display, written: false };
    }
    throw error;
  }
}
