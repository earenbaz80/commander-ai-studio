/**
 * Verifica lo que queda pendiente en el roadmap.
 *
 * Cada casilla `- [ ]` de ROADMAP.md tiene una entrada en `PENDING_CHECKS`:
 * qué requisito externo falta y, cuando se puede, el comando real que la
 * comprueba. Sin `--run` sólo informa; con `--run` ejecuta los checks cuyo
 * requisito está presente y deja el resto como bloqueado con el requisito
 * exacto. Un check sólo existe
 * si delega en un comando o API ya
 * documentados; si habría que reimplementar el adaptador o el publisher sin
 * una corrida real, la entrada queda manual.
 *
 * Con --run, cada check en verde deja además un borrador en
 * `docs/parity/receipts/<PREFIJO>-<AAAA-MM-DD>.md` con lo que imprimió. El
 * borrador nunca pisa un archivo existente: si ya hay uno para esa fecha, avisa
 * y no escribe.
 *
 * Las casillas abiertas de `docs/parity/issues/*.md` tampoco quedan fuera del
 * recuento: se aceptan sólo si están declaradas en `PAUSED_ISSUE_CHECKS` con su
 * motivo. Una casilla de issue no declarada, o una declaración que ya no tiene
 * casilla abierta, hace fallar el guard; así una pausa explícita no se confunde
 * con una casilla olvidada.
 *
 * Qué NO hace: no escribe en ROADMAP.md, no marca casillas y no sustituye un
 * recibo. Una casilla sólo se marca con su corrida anotada en
 * `docs/parity/receipts/`. Si el registro y el roadmap se separan (una
 * casilla nueva sin entrada o una entrada sin casilla), sale 1.
 *
 * Uso:
 *   npm run check:pending       # informe y guardia de deriva
 *   npm run verify:pending      # ejecuta los checks con requisito
 */
// Credenciales desde .env, no sólo desde el entorno.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { localDate, writeDraftReceipt } from './pendingReceipts';

const ROADMAP = 'ROADMAP.md';
const ISSUES_DIR = path.resolve('docs/parity/issues');
const RECEIPTS_DIR = path.resolve('docs/parity/receipts');

interface CheckOutcome {
  summary: string;
  details: string[];
}

interface PendingCheck {
  id: string;
  /** Nombres de variables de entorno necesarias; nunca sus valores. */
  env: string[];
  /** Efectos reales del check, para que nadie lo corra por curiosidad. */
  effects: string;
  /** Si existe, un check en verde deja un borrador de recibo con este prefijo. */
  receipt?: { prefix: string; title: string };
  run: () => Promise<CheckOutcome>;
}

interface ResultRow {
  phase: string;
  text: string;
  /** `lista` es un check con credenciales pero sin `--run`. */
  kind: 'verificada' | 'lista' | 'bloqueada' | 'manual';
  requirement: string;
  /** Variables de entorno ausentes cuando está bloqueada por credenciales. */
  missing?: string[];
  summary?: string;
  details?: string[];
  failure?: string;
  /** Borrador escrito en docs/parity/receipts/ por un check en verde. */
  draft?: string;
  /** Borrador no escrito porque ya había un recibo para esa fecha. */
  draftSkipped?: string;
  /** Fallo al escribir el borrador; no invalida el check. */
  draftError?: string;
}

interface PendingEntry {
  phase: string;
  /** Subcadena única de la casilla; el resto del texto puede cambiar. */
  match: string;
  /** Lo que falta para verificar contra el mundo real. */
  requirement: string;
  /** Evidencia existente que no cuenta para la casilla. */
  note?: string;
  check?: PendingCheck;
}

/**
 * Hoy no hay casillas `[ ]` en el roadmap: las fases remotas y de proveedor se
 * retiraron el 2026-12-05. El registro queda vacío y el guard sólo vigila que
 * una casilla nueva no se agregue sin su entrada.
 */
const PENDING_CHECKS: PendingEntry[] = [];

interface PendingRow {
  text: string;
  line: number;
}

interface IssuePendingRow extends PendingRow {
  file: string;
}

interface PausedIssueCheck {
  file: string;
  /** Subcadena única de la casilla abierta. */
  match: string;
  /** Por qué está en pausa y no es una casilla olvidada. */
  reason: string;
}

/**
 * Casillas abiertas de issues en pausa por una decisión explícita. No se
 * ejecutan: el guard comprueba que siguen abiertas y que ninguna casilla nueva
 * queda sin declarar. Una pausa se retira de aquí cuando su casilla se marca.
 */
const PAUSED_ISSUE_CHECKS: PausedIssueCheck[] = [
  {
    file: 'G1-APPROVAL-SHELL-TAIL.md',
    match: 'CAL4H — en pausa (2026-11-23)',
    reason: 'P2/CAL4H pausado por decisión del autor del 2026-11-23; requiere operador humano.',
  },
  {
    file: 'G1-APPROVAL-SHELL-TAIL.md',
    match: 'en CAL4H, el p95 de `shell.run`',
    reason: 'Criterio de CAL4H en pausa; no se mide sin el bloque humano.',
  },
  {
    file: 'G1-APPROVAL-SHELL-TAIL.md',
    match: 'la mejora se mide en un bloque humano válido',
    reason: 'Criterio de CAL4H en pausa; no se mide sin el bloque humano.',
  },
];

function readPendingRows(): PendingRow[] {
  const rows: PendingRow[] = [];
  fs.readFileSync(ROADMAP, 'utf8')
    .split(/\r?\n/)
    .forEach((line, index) => {
      const match = /^- \[ \] (.+)$/.exec(line);
      if (!match) return;
      const text = match[1].trim();
      if (!text) return;
      rows.push({ text, line: index + 1 });
    });
  return rows;
}

/** Casillas abiertas de los issues, incluidas las numeradas y las viñetas. */
function readIssuePendingRows(): IssuePendingRow[] {
  const rows: IssuePendingRow[] = [];
  const files = fs
    .readdirSync(ISSUES_DIR)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort();

  for (const file of files) {
    let inFence = false;
    fs.readFileSync(path.join(ISSUES_DIR, file), 'utf8')
      .split(/\r?\n/)
      .forEach((line, index) => {
        if (/^\s*```/.test(line)) {
          inFence = !inFence;
          return;
        }
        if (inFence) return;
        const match = /^\s*(?:[-*+]|\d+\.)\s+\*{0,2}\[ \]\*{0,2}\s+(.+)$/.exec(line);
        if (!match) return;
        const text = match[1].trim();
        if (!text) return;
        rows.push({ file, text, line: index + 1 });
      });
  }
  return rows;
}

/** Devuelve 1 si el registro y el roadmap no cuentan lo mismo. */
function checkRegistryDrift(rows: PendingRow[]): string[] {
  const problems: string[] = [];
  const claimed = new Set<PendingEntry>();

  for (const row of rows) {
    const matches = PENDING_CHECKS.filter((item) => row.text.includes(item.match));
    if (matches.length !== 1) {
      problems.push(
        `ROADMAP.md:${row.line}: la casilla no tiene ${matches.length === 0 ? 'ninguna' : 'más de una'} entrada en el registro: «${row.text.slice(0, 90)}»`
      );
      continue;
    }
    claimed.add(matches[0]);
  }

  for (const entry of PENDING_CHECKS) {
    if (claimed.has(entry)) continue;
    problems.push(
      `registro: «${entry.match}» ya no es una casilla pendiente en ${ROADMAP}; quita la entrada o revisa si se marcó con su recibo`
    );
  }
  return problems;
}

/** Devuelve 1 si una casilla de issue no está declarada como pausa, o al revés. */
function checkIssueRegistryDrift(rows: IssuePendingRow[]): string[] {
  const problems: string[] = [];
  const claimed = new Set<PausedIssueCheck>();

  for (const row of rows) {
    const matches = PAUSED_ISSUE_CHECKS.filter(
      (item) => item.file === row.file && row.text.includes(item.match)
    );
    if (matches.length !== 1) {
      problems.push(
        `docs/parity/issues/${row.file}:${row.line}: la casilla abierta ${matches.length === 0 ? 'no está declarada como en pausa' : 'casa con más de una declaración de pausa'}: «${row.text.slice(0, 90)}»`
      );
      continue;
    }
    if (claimed.has(matches[0])) {
      problems.push(
        `docs/parity/issues/${row.file}:${row.line}: la declaración de pausa «${matches[0].match}» ya está reclamada por otra casilla`
      );
      continue;
    }
    claimed.add(matches[0]);
  }

  for (const entry of PAUSED_ISSUE_CHECKS) {
    if (claimed.has(entry)) continue;
    problems.push(
      `registro de pausas: «${entry.match}» (${entry.file}) ya no es una casilla abierta; quita la declaración o revisa si se marcó`
    );
  }
  return problems;
}

function gitText(args: string[]): string {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
}

/** Identificación de la corrida que va al borrador de recibo. */
function runContext() {
  return {
    whenUtc: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    commit: gitText(['rev-parse', 'HEAD']) || 'desconocido',
    dirty: gitText(['status', '--porcelain']) !== '',
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    command: 'npm run verify:pending',
  };
}


function main(): void {
  const args = process.argv.slice(2);
  const run = args.includes('--run');
  const json = args.includes('--json');

  const rows = readPendingRows();
  const issueRows = readIssuePendingRows();
  const problems = [...checkRegistryDrift(rows), ...checkIssueRegistryDrift(issueRows)];
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[check:pending] ${problem}`);
    console.error(
      '\n[check:pending] agrega o quita la entrada en scripts/verify-pending.ts; una casilla de issue sólo se acepta si está declarada en PAUSED_ISSUE_CHECKS. No marques la casilla sin su recibo.'
    );
    process.exitCode = 1;
    return;
  }

  void (async () => {
    const results: ResultRow[] = [];
    const date = localDate();
    const context = run ? runContext() : null;

    for (const row of rows) {
      const entry = PENDING_CHECKS.find((item) => row.text.includes(item.match));
      if (!entry) continue;
      const base = { phase: entry.phase, text: row.text, requirement: entry.requirement };

      if (!entry.check) {
        results.push({ ...base, kind: 'manual' });
        continue;
      }
      const missing = entry.check.env.filter((name) => !String(process.env[name] || '').trim());
      if (missing.length > 0) {
        results.push({ ...base, kind: 'bloqueada', missing });
        continue;
      }
      if (!run) {
        results.push({ ...base, kind: 'lista', requirement: entry.check.effects });
        continue;
      }

      try {
        const outcome = await entry.check.run();
        const verified: ResultRow = { ...base, kind: 'verificada', ...outcome };
        const receipt = entry.check.receipt;
        if (receipt && context) {
          try {
            const draft = writeDraftReceipt({
              phase: entry.phase,
              checkId: entry.check.id,
              prefix: receipt.prefix,
              title: receipt.title,
              criterion: row.text,
              summary: outcome.summary,
              details: outcome.details,
              date,
              receiptsDir: RECEIPTS_DIR,
              context,
            });
            if (draft.written) verified.draft = draft.path;
            else verified.draftSkipped = draft.path;
          } catch (error) {
            verified.draftError = error instanceof Error ? error.message : String(error);
          }
        }
        results.push(verified);
      } catch (error) {
        results.push({
          ...base,
          kind: 'bloqueada',
          failure: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const failures = results.filter((item) => item.failure);
    const issueReport = issueRows.map((row) => {
      const entry = PAUSED_ISSUE_CHECKS.find(
        (item) => item.file === row.file && row.text.includes(item.match)
      );
      return {
        file: row.file,
        line: row.line,
        text: row.text,
        state: 'paused' as const,
        reason: entry?.reason ?? '',
      };
    });
    const summary = {
      pending: rows.length,
      entries: PENDING_CHECKS.length,
      issuePending: issueRows.length,
      issuePaused: issueReport.length,
      verified: results.filter((item) => item.kind === 'verificada').length,
      ready: results.filter((item) => item.kind === 'lista').length,
      blocked: results.filter((item) => item.kind === 'bloqueada').length,
      manual: results.filter((item) => item.kind === 'manual').length,
    };

    if (json) {
      console.log(JSON.stringify({ summary, pending: results, issues: issueReport }, null, 2));
    } else {
      console.log(
        `[check:pending] ${summary.pending} casilla(s) sin marcar · ${summary.entries} entrada(s) en el registro`
      );
      console.log(
        `[check:pending] ${summary.issuePending} casilla(s) abierta(s) en issues · ${summary.issuePaused} en pausa declarada`
      );
      for (const item of issueReport) {
        console.log(`  ${item.file}:${item.line} en pausa  ${item.text.slice(0, 110)}`);
        console.log(`            ${item.reason}`);
      }
      for (const item of results) {
        if (item.failure) {
          console.log(`  ${item.phase.padEnd(4)} falló      ${item.requirement}`);
          console.log(`            ${item.failure}`);
        } else if (item.kind === 'verificada') {
          console.log(`  ${item.phase.padEnd(4)} verificada ${item.summary}`);
          for (const detail of item.details ?? []) console.log(`            ${detail}`);
          if (item.draft) console.log(`            borrador de recibo: ${item.draft}`);
          if (item.draftSkipped) {
            console.log(`            no se escribió el borrador: ya hay un recibo para esa fecha`);
            console.log(`            ${item.draftSkipped}`);
            console.log('            revisalo o renombrá el existente antes de volver a correr');
          }
          if (item.draftError) {
            console.log(`            aviso: no se pudo escribir el borrador: ${item.draftError}`);
          }
        } else if (item.kind === 'lista') {
          console.log(`  ${item.phase.padEnd(4)} lista      ${item.requirement}`);
        } else if (item.kind === 'bloqueada') {
          console.log(`  ${item.phase.padEnd(4)} bloqueada  ${item.requirement}`);
        } else {
          console.log(`  ${item.phase.padEnd(4)} manual     ${item.requirement}`);
        }
      }
      console.log(
        `\nResumen: ${summary.verified} verificada(s), ${summary.ready} lista(s) sin correr, ${summary.blocked} bloqueada(s), ${summary.manual} sin check.`
      );
      console.log(
        'El roadmap no cambia: una casilla se marca con su recibo en docs/parity/receipts/, nunca desde este script.'
      );
      console.log(
        'Un borrador no es evidencia hasta que se revisa y se completa; si ya había uno para la fecha, no se pisó.'
      );
    }

    if (failures.length > 0) process.exitCode = 1;
  })().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

main();
