/**
 * Registro de proyectos (allowlist de directorios).
 *
 * El agente ya no está atado a process.cwd(): puede operar sobre varios
 * proyectos, pero SOLO dentro de los directorios registrados aquí.
 *
 * Fuentes de roots permitidos:
 *  - process.cwd()  → siempre (compatibilidad y smoke tests)
 *  - AGENT_ROOTS    → allowlist estricta de arranque (env, separada por comas)
 *  - .agent-roots.json → roots añadidos en runtime por el usuario (persistente)
 *
 * Cada root se valida y canonicaliza (realpath) al registrarse; los symlinks
 * no pueden sacar una ruta fuera del root.
 */

import fs from 'fs';
import path from 'path';

const MAX_ROOTS = 20;

/**
 * Dónde se persisten los roots añadidos en runtime.
 * Por defecto .agent-roots.json en el cwd; los tests aíslan la persistencia
 * con AGENT_ROOTS_FILE para no ensuciar el registro real del usuario.
 */
const CONFIG_FILE = process.env.AGENT_ROOTS_FILE
  ? path.resolve(process.env.AGENT_ROOTS_FILE)
  : path.join(process.cwd(), '.agent-roots.json');

/** Directorios que nunca deben poder registrarse como proyecto. */
const FORBIDDEN_ROOTS = new Set([
  '/', '/etc', '/usr', '/var', '/bin', '/sbin', '/lib', '/boot', '/dev',
  '/proc', '/sys', '/root', '/home',
  'c:\\', 'c:/', 'c:\\windows', 'c:/windows',
  'c:\\program files', 'c:/program files',
  'c:\\program files (x86)', 'c:/program files (x86)',
  'c:\\users', 'c:/users',
]);

function isForbidden(root: string): boolean {
  const norm = root.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  if (norm === '') return true;
  // Raíz de cualquier unidad (C:\, D:\, /home) es demasiado amplia.
  const driveRoot = /^[a-z]:$/.test(norm.replace('\\', '')) || /^[a-z]:\\?$/.test(norm);
  if (driveRoot) return true;
  if (path.parse(root).root.replace(/\\/g, '/').toLowerCase() === root.replace(/\\/g, '/').toLowerCase()) return true;
  for (const bad of FORBIDDEN_ROOTS) {
    const b = bad.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    if (norm === b) return true;
  }
  return false;
}

/** Canonicaliza y valida un directorio candidato. Devuelve el root o lanza. */
export function normalizeRoot(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Directorio requerido');
  if (input.length > 1024) throw new Error('Ruta demasiado larga');

  const resolved = path.resolve(input.trim());

  if (!fs.existsSync(resolved)) throw new Error(`No existe: ${input}`);

  // Canonicalizamos para resolver symlinks y nombres cortos (8.3) de Windows.
  let real: string;
  try {
    real = fs.realpathSync.native(resolved);
  } catch {
    real = resolved;
  }
  if (!fs.statSync(real).isDirectory()) throw new Error('No es un directorio');

  if (isForbidden(real)) throw new Error('Ese directorio no se puede usar como proyecto');

  // Un root no puede estar dentro de otro root ya registrado (evita anidar ruido).
  return real;
}

function readFileRoots(): string[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return Array.isArray(parsed?.roots) ? parsed.roots : [];
  } catch {
    return [];
  }
}

function writeFileRoots(roots: string[]) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ roots }, null, 2), 'utf8');
  } catch {
    /* best-effort: si no se puede persistir, el root sigue válido en memoria */
  }
}

let runtimeRoots: string[] = [];

function envRoots(): string[] {
  return (process.env.AGENT_ROOTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function baseRoots(): string[] {
  const out: string[] = [normalizeRoot(process.cwd())];
  for (const r of envRoots()) {
    try { out.push(normalizeRoot(r)); } catch { /* env inválida se ignora */ }
  }
  return out;
}

function dedupe(list: string[]): string[] {
  const out: string[] = [];
  for (const r of list) {
    const key = r.replace(/\\/g, '/').toLowerCase();
    if (!out.some((x) => x.replace(/\\/g, '/').toLowerCase() === key)) out.push(r);
  }
  return out;
}

/** Roots registrados actualmente (cwd + env + runtime), sin duplicados. */
export function listRoots(): string[] {
  return dedupe([...baseRoots(), ...runtimeRoots, ...readFileRoots()]);
}

/** Roots que el usuario puede quitar (excluye cwd y los de AGENT_ROOTS). */
export function removableRoots(): string[] {
  const base = baseRoots();
  return listRoots().filter((r) => !base.some((b) => b.replace(/\\/g, '/').toLowerCase() === r.replace(/\\/g, '/').toLowerCase()));
}

export function addRoot(input: unknown): { roots: string[]; added: string } {
  const real = normalizeRoot(input);
  const roots = listRoots();
  const key = real.replace(/\\/g, '/').toLowerCase();
  if (!roots.some((x) => x.replace(/\\/g, '/').toLowerCase() === key)) {
    runtimeRoots = [...runtimeRoots, real];
    const persisted = [...new Set([...readFileRoots(), real])];
    writeFileRoots(persisted.slice(-MAX_ROOTS));
  }
  return { roots: listRoots(), added: real };
}

export function removeRoot(input: unknown): { roots: string[] } {
  const target = path.resolve(String(input || '').replace(/\\/g, '/').replace(/\/$/, ''));
  const key = (() => { try { return fs.realpathSync.native(target).replace(/\\/g, '/').toLowerCase(); } catch { return target.replace(/\\/g, '/').toLowerCase(); } })();

  const base = baseRoots();
  if (base.some((r) => r.replace(/\\/g, '/').toLowerCase() === key)) {
    throw new Error('Ese directorio no se puede quitar (raíz por defecto del servidor)');
  }
  runtimeRoots = runtimeRoots.filter((r) => r.replace(/\\/g, '/').toLowerCase() !== key);
  writeFileRoots(readFileRoots().filter((r) => r.replace(/\\/g, '/').toLowerCase() !== key));
  return { roots: listRoots() };
}

/** ¿`abs` está dentro de `root`? (compara con separadores normalizados) */
function withinRoot(abs: string, root: string): boolean {
  const r = root.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
  const a = abs.replace(/\\/g, '/').toLowerCase();
  if (a === r) return true;
  return a.startsWith(r + '/');
}

/** ¿La ruta absoluta cae dentro de alguno de los roots permitidos? */
export function isInsideRoots(abs: string, roots = listRoots()): boolean {
  return roots.some((root) => withinRoot(abs, root));
}

/**
 * Resuelve una ruta de input contra los roots permitidos.
 * - rutas relativas con `rootHint`: sólo contra el workspace; gana el archivo
 *   que existe allí y, si no existe, se prueba sin el prefijo del workspace
 * - rutas absolutas o sin `rootHint`: se prueban contra cada root
 * - si la ruta literal no existe y empieza con la ruta del workspace medida
 *   desde una raíz registrada, se prueba sin ese prefijo (destino nuevo)
 * - las rutas absolutas deben caer dentro de un root
 * Lanza si escapa del sandbox.
 */
/** Primer root donde la ruta existe, ya canonicalizada; `null` si no existe. */
function resolveExisting(input: string, roots: string[]): { abs: string; root: string } | null {
  for (const root of roots) {
    const abs = path.resolve(root, input);
    if (!withinRoot(abs, root)) continue;
    if (!fs.existsSync(abs)) continue;
    // El destino real (symlinks) también debe estar dentro del root.
    let real: string;
    try {
      real = fs.realpathSync.native(abs);
    } catch {
      continue;
    }
    let realRoot: string;
    try {
      realRoot = fs.realpathSync.native(root);
    } catch {
      realRoot = root;
    }
    if (!withinRoot(real, realRoot)) throw new Error('Path fuera del proyecto (symlink)');
    return { abs: real, root: realRoot };
  }
  return null;
}

/** Primera root que contiene la ruta, exista o no (destino por crear). */
function resolvePending(input: string, roots: string[]): { abs: string; root: string } | null {
  for (const root of roots) {
    const abs = path.resolve(root, input);
    if (withinRoot(abs, root)) return { abs, root };
  }
  return null;
}

/** Compara rutas ya normalizadas; en Windows sin distinguir mayúsculas. */
function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Si `raw` empieza con la ruta del workspace medida desde una raíz que lo
 * contiene, devuelve el resto (`.` cuando es el workspace mismo). Es lo que
 * pasa cuando el modelo escribe la ruta relativa al repo y el workspace es una
 * carpeta anidada.
 */
function withoutWorkspacePrefix(raw: string, rootHint: string | undefined, roots: string[]): string | null {
  if (!rootHint) return null;
  let workspace: string;
  try {
    workspace = normalizeRoot(rootHint);
  } catch {
    return null;
  }
  // Normalizar los segmentos antes de comparar: `src/../x` empieza por `src/`
  // en texto crudo, pero no está dentro de `src`; recortarlo resolvía fuera.
  const normalized = path.posix.normalize(raw.replace(/\\/g, '/'));
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null;
  const escapes = (value: string) => !value || value === '.' || value === '..' || value.startsWith('../');
  for (const root of roots) {
    const rel = path.relative(path.resolve(root), workspace);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const prefix = rel.split(path.sep).join('/');
    // La ruta del workspace medida desde el repo es el workspace mismo: el
    // modelo la usa para pedir «aquí» (`shell.run.cwd`, `fs.list`).
    if (samePath(normalized, prefix)) return '.';
    const starts = process.platform === 'win32'
      ? normalized.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)
      : normalized.startsWith(`${prefix}/`);
    if (!starts) continue;
    const rest = path.posix.normalize(normalized.slice(prefix.length + 1));
    // Un resto que sale del workspace (`..`) no es una ruta relativa al repo.
    if (escapes(rest)) continue;
    return rest;
  }
  return null;
}

/**
 * Ruta relativa al workspace que el modelo parece haber querido escribir:
 * la original sin el prefijo del repo, o el equivalente relativo de una ruta
 * absoluta dentro del workspace. Devuelve `null` si no hay nada que sugerir.
 */
export function workspaceRelativeSuggestion(
  requested: string,
  workspace: string,
  roots: string[] = listRoots()
): string | null {
  const raw = String(requested || '').trim();
  if (!raw) return null;
  let ws: string;
  try {
    ws = normalizeRoot(workspace);
  } catch {
    return null;
  }
  const same = (a: string, b: string) =>
    process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

  if (path.isAbsolute(raw)) {
    const abs = path.resolve(raw);
    if (!withinRoot(abs, ws)) return null;
    const rel = path.relative(ws, abs).split(path.sep).join('/');
    return rel && !same(rel, raw) ? rel : null;
  }

  const stripped = withoutWorkspacePrefix(raw, ws, dedupe([ws, ...roots]));
  if (!stripped) return null;
  const abs = path.resolve(ws, stripped);
  if (!withinRoot(abs, ws)) return null;
  return same(stripped, raw) ? null : stripped;
}

export function resolveProjectPath(
  inputPath: string,
  rootHint?: string,
  opts?: { onlyRoot?: boolean }
): { abs: string; root: string } {
  const raw = String(inputPath || '').trim();
  if (!raw) throw new Error('Path requerido');
  if (raw.length > 2000) throw new Error('Path demasiado largo');

  // `onlyRoot` encierra a un subagente en su worktree: sin el resto de roots, una
  // ruta absoluta al árbol principal ya no cae dentro del sandbox.
  const roots = opts?.onlyRoot && rootHint
    ? [normalizeRoot(rootHint)]
    : rootHint
      ? dedupe([normalizeRoot(rootHint), ...listRoots()])
      : listRoots();

  // Una ruta relativa a otra raíz registrada —p. ej. la ruta del workspace
  // medida desde la raíz del repo— no tiene por qué existir bajo el `rootHint`;
  // devolverla igual la duplicaba (`workspace/tests/tmp-evals/…`). Manda la ruta
  // tal cual si existe; después la misma sin el prefijo del workspace, que es lo
  // que cubre `fs.write` de un archivo nuevo.
  //
  // Con `rootHint`, las relativas se quedan en el workspace: si no existe allí,
  // es un destino por crear, no una excusa para resolver contra otro proyecto
  // registrado (un typo acabaría editando el archivo de otro). El resto de roots
  // sigue disponible para rutas absolutas o cuando no hay workspace.
  const scope = rootHint && !path.isAbsolute(raw) ? [roots[0]] : roots;

  const direct = resolveExisting(raw, scope);
  if (direct) return direct;

  const stripped = withoutWorkspacePrefix(raw, rootHint, roots);
  if (stripped) {
    const repaired = resolveExisting(stripped, scope);
    if (repaired) return repaired;
  }

  const pending = resolvePending(stripped ?? raw, scope);
  if (pending) return pending;
  throw new Error('Path fuera de los proyectos permitidos');
}

/** Ruta relativa al root, para mostrar en la UI. */
export function displayPath(abs: string, root?: string): string {
  if (root) {
    const rel = path.relative(root, abs);
    if (rel && !rel.startsWith('..')) return rel;
  }
  return abs;
}
