/**
 * Perfil limpio de VS Code para F4A (C1): crea `--user-data-dir` y
 * `--extensions-dir` en un temporal, instala el `.vsix` y comprueba con
 * `--list-extensions` que el perfil tiene **sólo** esta extensión y con el
 * sha256 que el artefacto es el que se espera.
 *
 * No abre la ventana: es la parte del runbook (C1–C4) que no necesita clics.
 * El resto —tres tareas, aprobación, refs— lo corre `npm run test:vscode` o, a
 * mano, `docs/parity/f4a-c1-c4-runbook.md`. El perfil real del usuario no se
 * toca: todo se instala bajo `--user-data-dir`/`--extensions-dir` temporales.
 *
 * Sale con 1 si la verificación falla: falta la extensión esperada, hay
 * extensiones ajenas, el sha256 no coincide o los archivos no quedaron en el
 * `extensions-dir` temporal.
 *
 * Uso:
 *   node scripts/vscode-clean-profile.mjs                 # perfil nuevo en %TEMP%
 *   node scripts/vscode-clean-profile.mjs --json          # además imprime JSON
 *   node scripts/vscode-clean-profile.mjs --dir <ruta>    # reusa/crea ahí
 *   node scripts/vscode-clean-profile.mjs --sha256 <hex>  # exige ese artefacto
 *   node scripts/vscode-clean-profile.mjs --clean         # borra el perfil al final
 *
 * Variables: VSCODE_BIN (ejecutable del CLI de VS Code), F4A_VSIX (ruta del
 * .vsix; por defecto el más nuevo de `vscode-extension/`), F4A_VSIX_SHA256
 * (equivalente a --sha256).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function die(message) {
  console.error(`[vscode:profile] ${message}`);
  process.exit(1);
}

function newestVsix() {
  const dir = path.join(ROOT, 'vscode-extension');
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.vsix'))
    .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return files.length ? path.join(dir, files[0].name) : null;
}

/** Ejecutable del CLI: `code` es un .cmd en Windows y un binario en POSIX. */
function codeCli() {
  const fromEnv = process.env.VSCODE_BIN?.trim();
  if (fromEnv) return { command: fromEnv, prefix: [] };
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
      path.join(process.env.ProgramFiles || '', 'Microsoft VS Code', 'bin', 'code.cmd'),
    ];
    const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
    if (found) return { command: found, prefix: [] };
    return { command: 'code.cmd', prefix: [] };
  }
  return { command: 'code', prefix: [] };
}

function runCli(cliArgs) {
  const { command } = codeCli();
  // `code.cmd` vive bajo "Microsoft VS Code": hay que citar la ruta entera o
  // cmd.exe corta el comando en el primer espacio.
  const line = [command, ...cliArgs].map((token) => `"${token}"`).join(' ');
  const result = spawnSync(line, { shell: true, encoding: 'utf8', timeout: 300_000, windowsHide: true });
  return {
    status: result.status ?? 1,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error ? String(result.error.message || result.error) : '',
  };
}

const vsix = path.resolve(value('--vsix') || process.env.F4A_VSIX || newestVsix() || '');
if (!vsix || !fs.existsSync(vsix)) {
  die(`no encuentro el VSIX (${vsix || 'ninguno'}): corré \`npm run package\` en vscode-extension o pasá --vsix`);
}

const profile = path.resolve(
  value('--dir') || fs.mkdtempSync(path.join(os.tmpdir(), 'commander-vscode-profile-'))
);
const userData = path.join(profile, 'data');
const extensions = path.join(profile, 'ext');
fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
fs.mkdirSync(extensions, { recursive: true });

// Un perfil limpio se queda quieto: sin welcome, sin trust prompt, sin updates.
const settingsFile = path.join(userData, 'User', 'settings.json');
if (!fs.existsSync(settingsFile)) {
  fs.writeFileSync(
    settingsFile,
    JSON.stringify(
      {
        'workbench.startupEditor': 'none',
        'security.workspace.trust.enabled': false,
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'window.restoreWindows': 'none',
      },
      null,
      2
    ) + '\n'
  );
}

const version = runCli(['--version']);
if (version.status !== 0) {
  die(`\`${codeCli().command} --version\` falló: ${version.stderr || version.error || 'sin detalle'}`);
}
const codeVersion = version.stdout.split(/\r?\n/)[0].trim();

const install = runCli([
  '--user-data-dir',
  userData,
  '--extensions-dir',
  extensions,
  '--install-extension',
  vsix,
]);
if (install.status !== 0) {
  die(`instalar el VSIX falló: ${(install.stderr || install.stdout).slice(0, 600)}`);
}

// La lista se pide contra el `extensions-dir` temporal: si el flag no se
// respetara, acá aparecerían las extensiones del perfil real del usuario.
const listed = runCli(['--user-data-dir', userData, '--extensions-dir', extensions, '--list-extensions']);
if (listed.status !== 0) {
  die(`\`--list-extensions\` falló: ${(listed.stderr || listed.error).slice(0, 600)}`);
}
const installed = listed.stdout
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);
const expected = 'commander-ai-studio.commander-ai-studio';
const present = installed.some((id) => id.toLowerCase() === expected);
const strangers = installed.filter((id) => id.toLowerCase() !== expected);

// Los archivos tienen que estar en el `extensions-dir` del perfil temporal, no
// en el del usuario: es la prueba de que la instalación no se filtró.
const onDisk = fs
  .readdirSync(extensions, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name.toLowerCase().startsWith(expected))
  .map((entry) => entry.name);

const sha256 = crypto.createHash('sha256').update(fs.readFileSync(vsix)).digest('hex');
const expectedSha = (value('--sha256') || process.env.F4A_VSIX_SHA256 || '').trim().toLowerCase();
const shaMatches = expectedSha ? sha256 === expectedSha : null;

const problems = [];
if (!present) problems.push(`falta ${expected} en --list-extensions (vio: ${installed.join(', ') || 'nada'})`);
if (strangers.length) problems.push(`extensiones ajenas en el perfil: ${strangers.join(', ')}`);
if (!onDisk.length) problems.push(`no hay carpeta ${expected}* en ${extensions}`);
if (shaMatches === false) problems.push(`sha256 no coincide: artefacto ${sha256}, esperado ${expectedSha}`);

const payload = {
  profile,
  userData,
  extensions,
  settings: settingsFile,
  vsix,
  vsixSha256: sha256,
  vsixBytes: fs.statSync(vsix).size,
  expectedSha256: expectedSha || null,
  sha256Ok: shaMatches,
  codeVersion,
  extensionsInstalled: installed,
  extensionsOnDisk: onDisk,
  clean: problems.length === 0,
  strangers,
  problems,
};

console.log(`[vscode:profile] VS Code ${codeVersion} (${process.platform}-${process.arch})`);
console.log(`[vscode:profile] VSIX ${path.basename(vsix)} · ${payload.vsixBytes} bytes · sha256 ${sha256}`);
if (shaMatches === true) console.log('[vscode:profile] sha256 coincide con el esperado');
console.log(`[vscode:profile] perfil ${profile}`);
console.log(`[vscode:profile] extensiones: ${installed.join(', ') || '(ninguna)'}`);
if (flag('--json')) console.log(JSON.stringify(payload, null, 2));

if (problems.length) {
  for (const problem of problems) console.error(`[vscode:profile] FALLA: ${problem}`);
} else {
  console.log('[vscode:profile] perfil limpio: sólo la extensión del VSIX');
}

if (flag('--clean')) {
  fs.rmSync(profile, { recursive: true, force: true });
  console.log('[vscode:profile] perfil borrado (--clean)');
}

if (problems.length) process.exit(1);
