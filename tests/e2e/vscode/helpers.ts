/**
 * Piezas del harness e2e de la extensión de VS Code (F4A C1–C3).
 *
 * Todo lo que hay aquí se ejecuta contra un VS Code **real**, lanzado con un
 * perfil temporal (`--user-data-dir` / `--extensions-dir`) y el `.vsix`
 * instalado. La ventana se controla por CDP:
 *
 *  - la ventana principal (workbench) recibe las teclas de la paleta y se lee
 *    el editor activo;
 *  - el webview del chat es un iframe fuera de proceso: se llega con
 *    `Target.setAutoAttach` y, dentro de esa sesión, por `#active-frame`, cuyo
 *    `contentDocument` sí es accesible (mismo origen). Ahí viven las tarjetas de
 *    aprobación, los botones de refs y el textarea.
 *
 * No usa `@vscode/test-electron`: la extensión se prueba instalada, como la
 * instala un usuario, y las decisiones se pulsan en el webview, no con una API
 * de prueba. El servidor que usa es el empaquetado (`cli-dist/commander.mjs`),
 * arrancado en un directorio propio para que las sesiones no ensucien el
 * workspace de prueba.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const EXTENSION_ID = 'commander-ai-studio.commander-ai-studio';

/** Ejecutable del CLI de VS Code (`code` es .cmd en Windows). */
export function codeCli(): { command: string; shell: boolean } {
  const fromEnv = process.env.VSCODE_BIN?.trim();
  if (fromEnv) return { command: fromEnv, shell: /\.cmd$/i.test(fromEnv) };
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
      path.join(process.env.ProgramFiles || '', 'Microsoft VS Code', 'bin', 'code.cmd'),
    ];
    const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
    return { command: found || 'code.cmd', shell: true };
  }
  return { command: 'code', shell: false };
}

/** Ejecutable del proceso (la ventana): Code.exe / Electron, no el shim. */
export function codeExe(): string {
  const fromEnv = process.env.VSCODE_EXE?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
      path.join(process.env.ProgramFiles || '', 'Microsoft VS Code', 'Code.exe'),
    ];
    const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
    if (found) return found;
  }
  if (process.platform === 'darwin') return '/Applications/Visual Studio Code.app/Contents/MacOS/Electron';
  return '/usr/share/code/code';
}

export function runCodeCli(args: string[], timeout = 300_000) {
  const { command } = codeCli();
  // La ruta del CLI lleva espacios ("Microsoft VS Code"): se cita cada token y
  // se deja que el shell arme la línea.
  const line = [command, ...args].map((token) => `"${token}"`).join(' ');
  const result = spawnSync(line, { shell: true, encoding: 'utf8', timeout, windowsHide: true });
  return {
    status: result.status ?? 1,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
  };
}

export function newestVsix(): string | null {
  const dir = path.join(REPO_ROOT, 'vscode-extension');
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.vsix'))
    .map((name) => ({ file: path.join(dir, name), mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return files.length ? files[0].file : null;
}

export interface Profile {
  dir: string;
  userData: string;
  extensions: string;
  settings: string;
}

export function createProfile(settings: Record<string, unknown>): Profile {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-vscode-e2e-'));
  const userData = path.join(dir, 'data');
  const extensions = path.join(dir, 'ext');
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  fs.mkdirSync(extensions, { recursive: true });
  const settingsFile = path.join(userData, 'User', 'settings.json');
  fs.writeFileSync(
    settingsFile,
    JSON.stringify(
      {
        'workbench.startupEditor': 'none',
        // El diálogo de bienvenida de Copilot («Sign in to use GitHub
        // Copilot») tapa la ventana en un perfil recién creado y arruina las
        // capturas. Se apaga el chat incorporado y las guías de inicio.
        'chat.disableAIFeatures': true,
        'workbench.welcomePage.walkthroughs.openOnInstall': false,
        'workbench.tips.enabled': false,
        'security.workspace.trust.enabled': false,
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'window.restoreWindows': 'none',
        ...settings,
      },
      null,
      2
    ) + '\n'
  );
  return { dir, userData, extensions, settings: settingsFile };
}

export function installExtension(profile: Profile, vsix: string): string {
  const result = runCodeCli([
    '--user-data-dir',
    profile.userData,
    '--extensions-dir',
    profile.extensions,
    '--install-extension',
    vsix,
  ]);
  if (result.status !== 0) {
    throw new Error(`no se pudo instalar el VSIX: ${(result.stderr || result.stdout).slice(0, 600)}`);
  }
  return result.stdout.split(/\r?\n/).slice(-1)[0] || '';
}

export function listExtensions(profile: Profile): string[] {
  const result = runCodeCli([
    '--user-data-dir',
    profile.userData,
    '--extensions-dir',
    profile.extensions,
    '--list-extensions',
  ]);
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function codeVersion(): string {
  const result = runCodeCli(['--version']);
  return result.stdout.split(/\r?\n/)[0]?.trim() || 'desconocida';
}

/** ¿Hay un `commander` global en el PATH? Se informa, no se exige ausente. */
export function globalCommander(): string {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['commander'], {
    encoding: 'utf8',
  });
  return probe.status === 0 ? probe.stdout.trim().split(/\r?\n/)[0] : '';
}

export interface Workspace {
  dir: string;
  saludo: string;
  despedida: string;
  notas: string;
}

/**
 * Workspace git de prueba, fuera del repo. `.commander/` se ignora en el
 * propio workspace para que el estado de la sesión no ensucie `git status`,
 * que es justo lo que se mira en C1.
 */
export function createWorkspace(): Workspace {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'commander-vscode-ws-')), 'ws');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const saludo = path.join(dir, 'src', 'saludo.ts');
  const notas = path.join(dir, 'NOTAS.md');
  fs.writeFileSync(
    saludo,
    'export function saludar(nombre: string): string {\n  return `hola, ${nombre}`;\n}\n'
  );
  // Segundo archivo: la tarea de leer va sobre éste, para que el turno de
  // edición lea `saludo.ts` por primera vez (un `fs.read` repetido se salta
  // como duplicado y desvía al modelo).
  fs.writeFileSync(
    path.join(dir, 'src', 'despedida.ts'),
    'export function despedirse(nombre: string): string {\n  return `adios, ${nombre}`;\n}\n'
  );
  fs.writeFileSync(notas, '# Notas\n\n- pendiente: revisar el saludo\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.commander/\n');
  const git = (args: string[]) =>
    spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env } });
  git(['init', '-q']);
  git(['add', '-A']);
  git(['-c', 'user.name=F4A', '-c', 'user.email=f4a@example.invalid', 'commit', '-qm', 'base']);
  fs.appendFileSync(notas, '\n- cambio sin commitear para la tarea de revisar\n');
  return { dir, saludo, despedida: path.join(dir, 'src', 'despedida.ts'), notas };
}

export function gitStatus(cwd: string): string {
  return spawnSync('git', ['status', '--short'], { cwd, encoding: 'utf8' }).stdout.trim();
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export async function waitForJson(url: string, timeoutMs: number): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      last = `HTTP ${res.status}`;
    } catch (error: any) {
      last = error?.message ?? String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`sin respuesta de ${url} en ${timeoutMs / 1000}s (${last})`);
}

/** Clave de proveedor: del entorno o del `.env` del repo; nunca se imprime. */
export function providerKey(): { name: string; value: string } | null {
  const names = ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'];
  for (const name of names) {
    const fromEnv = process.env[name]?.trim();
    if (fromEnv) return { name, value: fromEnv };
  }
  const envFile = path.join(REPO_ROOT, '.env');
  if (!fs.existsSync(envFile)) return null;
  const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
  for (const name of names) {
    const line = lines.find((candidate) => candidate.startsWith(`${name}=`));
    const value = line?.slice(name.length + 1).trim().replace(/^["']|["']$/g, '');
    if (value) return { name, value };
  }
  return null;
}

export interface PackagedServer {
  port: number;
  child: ChildProcess;
  baseUrl: string;
}

/**
 * Servidor empaquetado en un directorio propio: las sesiones quedan ahí, no en
 * el workspace de prueba. El workspace lo pone la extensión en cada sesión.
 */
export async function startPackagedServer(options: {
  port: number;
  home: string;
  key: { name: string; value: string } | null;
  model?: string;
}): Promise<PackagedServer> {
  const cli = path.join(REPO_ROOT, 'cli-dist', 'commander.mjs');
  if (!fs.existsSync(cli)) throw new Error('falta cli-dist/commander.mjs: corré `npm run build:cli`');
  fs.mkdirSync(options.home, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options.key ? { [options.key.name]: options.key.value } : {}),
    ...(options.model ? { COMMANDER_MODEL: options.model } : {}),
  };
  const child = spawn(
    process.execPath,
    [cli, 'serve', '--port', String(options.port), '--host', '127.0.0.1'],
    { cwd: options.home, env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let log = '';
  child.stdout?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  const baseUrl = `http://127.0.0.1:${options.port}`;
  try {
    await waitForJson(`${baseUrl}/api/health`, 60_000);
  } catch (error: any) {
    stopTree(child);
    throw new Error(`${error.message}\n--- servidor ---\n${log.slice(-1200)}`);
  }
  return { port: options.port, child, baseUrl };
}

export interface SessionRow {
  id: string;
  status: string;
  steps: number;
  goal?: string;
}

export async function listSessions(baseUrl: string): Promise<SessionRow[]> {
  const data = await waitForJson(`${baseUrl}/api/agent/sessions`, 10_000);
  const rows = Array.isArray(data?.sessions) ? data.sessions : [];
  return rows.map((row: any) => ({
    id: String(row.id),
    status: String(row.status ?? ''),
    steps: Number(row.steps ?? 0),
    goal: typeof row.goal === 'string' ? row.goal : undefined,
  }));
}

export function stopTree(child: ChildProcess | null | undefined): void {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

export interface LaunchedVSCode {
  child: ChildProcess;
  cdpPort: number;
  log: () => string;
}

export function launchVSCode(options: {
  profile: Profile;
  workspace: string;
  cdpPort: number;
}): LaunchedVSCode {
  let log = '';
  const exe = codeExe();
  const child = spawn(
    exe,
    [
      `--remote-debugging-port=${options.cdpPort}`,
      `--user-data-dir=${options.profile.userData}`,
      `--extensions-dir=${options.profile.extensions}`,
      // El agente corre sin GPU y sin sandbox de Chromium: son interruptores
      // del harness, no de la app del usuario.
      '--no-sandbox',
      '--disable-gpu',
      options.workspace,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      // Electron avisa por cada NODE_OPTIONS heredado; el editor no los necesita.
      env: { ...process.env, NODE_OPTIONS: '' },
    }
  );
  child.stdout?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  return { child, cdpPort: options.cdpPort, log: () => log };
}

/* ------------------------------------------------------------------ *
 * Cliente CDP mínimo sobre `ws://…/json/list` (sin dependencias nuevas).
 * ------------------------------------------------------------------ */

export interface CdpClient {
  ready: Promise<void>;
  send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<any>;
  on: (method: string, handler: (params: any, sessionId?: string) => void) => void;
  close: () => void;
}

export function connectCdp(webSocketDebuggerUrl: string): CdpClient {
  const socket = new WebSocket(webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map<number, (message: any) => void>();
  const handlers = new Map<string, ((params: any, sessionId?: string) => void)[]>();

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)!(message);
      pending.delete(message.id);
      return;
    }
    for (const handler of handlers.get(message.method) || []) handler(message.params, message.sessionId);
  });

  const ready = new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', (event) => reject(new Error(`CDP: ${String(event)}`)));
  });

  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      const messageId = ++id;
      pending.set(messageId, (message) =>
        message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)
      );
      socket.send(JSON.stringify({ id: messageId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const on = (method: string, handler: (params: any, sessionId?: string) => void) => {
    handlers.set(method, [...(handlers.get(method) || []), handler]);
  };

  return { ready, send, on, close: () => socket.close() };
}

export interface WorkbenchTarget {
  webSocketDebuggerUrl: string;
  url: string;
}

export async function findWorkbenchTarget(cdpPort: number): Promise<WorkbenchTarget> {
  // `/json/list` responde 200 antes de que exista la ventana: hay que esperar al
  // *target*, no a la respuesta. La primera sonda suele traer sólo el target de
  // DevTools o una lista vacía.
  const deadline = Date.now() + 120_000;
  let last = 'sin targets';
  while (Date.now() < deadline) {
    try {
      const list = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`, 5_000);
      const entries = Array.isArray(list) ? list : [];
      last = `${entries.length} target(s): ${entries.map((entry: any) => entry.type).join(',')}`;
      const target = entries.find(
        (entry: any) => entry.type === 'page' && String(entry.url).includes('workbench')
      );
      if (target) return { webSocketDebuggerUrl: target.webSocketDebuggerUrl, url: target.url };
    } catch (error: any) {
      last = error?.message ?? String(error);
    }
    await delay(500);
  }
  throw new Error(`VS Code no expuso el target del workbench en /json/list (${last})`);
}

/** Espera a que el workbench pinte y esté enfocable. */
export async function waitForWorkbench(target: WorkbenchTarget, timeoutMs = 120_000): Promise<CdpClient> {
  const client = connectCdp(target.webSocketDebuggerUrl);
  await client.ready;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const result = await client.send('Runtime.evaluate', {
        expression: `!!document.querySelector('.monaco-workbench')`,
        returnByValue: true,
      });
      if (result?.result?.value === true) return client;
    } catch {
      /* aún cargando */
    }
    await delay(500);
  }
  client.close();
  throw new Error('el workbench de VS Code no terminó de pintar');
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Navegador Playwright sobre el mismo CDP; se usa para esperar y capturar. */
export async function connectPlaywright(cdpPort: number) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  const context = browser.contexts()[0];
  const page =
    context.pages().find((candidate) => candidate.url().includes('workbench')) ||
    (await context.waitForEvent('page', { timeout: 60_000 }));
  return { browser, page };
}
