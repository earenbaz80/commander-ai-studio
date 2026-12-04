import { expect, test, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  connectPlaywright,
  createProfile,
  createWorkspace,
  delay,
  EXTENSION_ID,
  findWorkbenchTarget,
  freePort,
  gitStatus,
  globalCommander,
  installExtension,
  launchVSCode,
  listExtensions,
  listSessions,
  newestVsix,
  codeExe,
  codeVersion,
  providerKey,
  REPO_ROOT,
  startPackagedServer,
  stopTree,
  waitForWorkbench,
  type CdpClient,
  type PackagedServer,
  type Profile,
  type Workspace,
} from './helpers';

/**
 * F4A C1–C4 sin ventana humana.
 *
 * C1 · instalación en un perfil limpio y tres tareas reales (leer, editar,
 *      revisar) lanzadas desde la paleta de comandos.
 * C2 · la tarjeta de aprobación del webview: **Denegar** no escribe y
 *      **Permitir** aplica el diff; el editor abre el archivo cambiado.
 * C3 · el botón de un `tool_result` abre el archivo en su línea.
 * C4 · cerrar y reabrir el panel con el servidor vivo conserva el id, y un
 *      turno posterior lo usa sin crear otra sesión (id = el del listado,
 *      pasos y turnos que suben). `tests/agentSessionReattach.test.ts` cubre
 *      el mismo mecanismo contra el servidor, sin editor.
 *
 * Lo que este spec **no** hace: elegir una clave ni juzgar si la explicación
 * del código es buena. Necesita una clave de proveedor (entorno o `.env`) y un
 * modelo con cuota. Si falta cualquiera de esas precondiciones, en local el spec
 * se salta con el motivo y en CI falla: un verde tiene que significar que C1–C4
 * corrieron.
 */
const MODEL = process.env.F4A_MODEL?.trim() || 'gemini-3.5-flash-lite';
const SHOTS = path.join(REPO_ROOT, 'test-results', 'vscode');

interface Panel<T = unknown> {
  ok: boolean;
  value?: T;
  error?: string;
}

let skipReason = '';
let profile: Profile | null = null;
let workspace: Workspace | null = null;
let server: PackagedServer | null = null;
let provider: { name: string; value: string } | null = null;
let app: ReturnType<typeof launchVSCode> | null = null;
let browser: Browser | null = null;
let page: Page | null = null;
let main: CdpClient | null = null;
const frames: { sessionId: string; type: string; url: string }[] = [];

/**
 * Una precondición que falta. En local se salta con el motivo, para poder correr
 * el resto de la suite sin VS Code, sin VSIX y sin clave. En CI un skip es un
 * verde falso: el job construye el VSIX, el VS Code portable y `cli-dist` y
 * carga el secreto antes de llegar aquí, así que si algo de eso falta, el run
 * tiene que quedar en rojo en vez de pasar sin haber probado nada.
 */
function faltaEnCI(motivo: string): void {
  if (process.env.CI) throw new Error(`F4A C1–C3: ${motivo}: en CI es un fallo, no un skip`);
  skipReason = motivo;
}

/* ------------------------------ webview ------------------------------ */

/**
 * Ejecuta JS dentro del documento del panel (`#active-frame`), buscándolo en
 * los targets `iframe` del webview. Devuelve `{ok:false}` si el panel aún no
 * tiene documento, para poder esperar sin romper.
 */
async function inPanel<T>(js: string): Promise<Panel<T>> {
  if (!main) return { ok: false };
  // Del más nuevo al más viejo: al cerrar y reabrir el panel quedan targets
  // viejos en la lista y el primero ya no es el documento vivo.
  for (const frame of [...frames].reverse().filter((entry) => entry.type === 'iframe')) {
    try {
      const result = await main.send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            try {
              const host = document.getElementById('active-frame');
              const doc = host && host.contentDocument;
              if (!doc) return { ok: false };
              return { ok: true, value: (${js}) };
            } catch (error) { return { ok: false, error: String(error) }; }
          })()`,
          returnByValue: true,
          awaitPromise: true,
        },
        frame.sessionId
      );
      const value = result?.result?.value;
      if (value && value.ok) return value as Panel<T>;
    } catch {
      /* el target aún no acepta evaluación */
    }
  }
  return { ok: false };
}

async function panelText(): Promise<string> {
  const result = await inPanel<string>(`doc.body.innerText || ''`);
  return result.ok ? String(result.value ?? '') : '';
}

async function waitForPanel(
  description: string,
  check: (text: string) => boolean,
  timeoutMs = 180_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    last = await panelText();
    if (last && check(last)) return last;
    await delay(1000);
  }
  throw new Error(`el panel no llegó a «${description}» en ${timeoutMs / 1000}s\n--- panel ---\n${last.slice(-1200)}`);
}

async function clickInPanel(
  description: string,
  js: string,
  timeoutMs = 120_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await inPanel<boolean>(`(() => { const clicked = (${js}); return clicked === true; })()`);
    if (result.ok && result.value === true) return;
    await delay(1000);
  }
  throw new Error(`no pude pulsar «${description}» en el panel`);
}

/* ------------------------- ventana principal ------------------------- */

async function evaluateMain<T>(expression: string): Promise<T | null> {
  if (!main) return null;
  const result = await main.send('Runtime.evaluate', {
    expression: `(() => { try { return (${expression}); } catch { return null; } })()`,
    returnByValue: true,
    awaitPromise: true,
  });
  return (result?.result?.value ?? null) as T | null;
}

async function press(modifiers: number, key: string, code: string, vk: number): Promise<void> {
  if (!main) throw new Error('sin conexión CDP');
  await main.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
  await delay(40);
  await main.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
}

const CTRL_SHIFT = 2 | 8;

/**
 * Da foco a la ventana. El workbench pinta antes de que el servicio de atajos
 * esté listo, y sin foco la primera combinación se pierde: se pulsa sobre el
 * área del editor y se espera un momento.
 */
async function focusWorkbench(): Promise<void> {
  if (!main) throw new Error('sin conexión CDP');
  await main.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 600, y: 500, button: 'left', clickCount: 1 });
  await main.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 600, y: 500, button: 'left', clickCount: 1 });
  await delay(2500);
}

/** Abre la paleta y escribe; devuelve las filas que ve, para diagnosticar. */
async function openPalette(text: string): Promise<string[]> {
  if (!main) throw new Error('sin conexión CDP');
  for (let attempt = 1; attempt <= 3; attempt++) {
    await press(CTRL_SHIFT, 'P', 'KeyP', 80);
    await delay(1500);
    const visible = await evaluateMain<boolean>(`!!document.querySelector('.quick-input-widget')`);
    if (!visible) {
      await focusWorkbench();
      continue;
    }
    await main.send('Input.insertText', { text });
    await delay(1800);
    const rows = await evaluateMain<string[]>(
      `[...document.querySelectorAll('.quick-input-list .monaco-list-row')].map((r) => r.textContent).slice(0, 5)`
    );
    if (rows && rows.length) return rows;
    // Paleta abierta pero sin resultados todavía: se limpia y se reintenta.
    await press(0, 'Escape', 'Escape', 27);
    await delay(800);
  }
  return [];
}

async function runCommand(title: string): Promise<void> {
  const rows = await openPalette(title);
  // No se filtra por «commander»: también se invocan comandos de VS Code
  // (cerrar editores). Basta con que la búsqueda devuelva algo y Enter corra.
  if (rows.length === 0) {
    throw new Error(`la paleta no encontró «${title}»; filas: ${JSON.stringify(rows)}`);
  }
  await press(0, 'Enter', 'Enter', 13);
  await delay(1500);
}

/** Comandos que piden texto (editar, tarea libre): escriben y confirman. */
async function runCommandWithInput(title: string, text: string): Promise<void> {
  await runCommand(title);
  await delay(800);
  if (!main) throw new Error('sin conexión CDP');
  await main.send('Input.insertText', { text });
  await delay(300);
  await press(0, 'Enter', 'Enter', 13);
  await delay(1200);
}

async function openFile(relative: string): Promise<void> {
  await press(2, 'P', 'KeyP', 80);
  await delay(1000);
  if (!main) throw new Error('sin conexión CDP');
  await main.send('Input.insertText', { text: relative });
  await delay(1000);
  await press(0, 'Enter', 'Enter', 13);
  await delay(1500);
}

async function activeTab(): Promise<string> {
  return (await evaluateMain<string>(`(document.querySelector('.tabs-container .tab.active') || {}).textContent || ''`)) || '';
}

async function editorText(): Promise<string> {
  const raw =
    (await evaluateMain<string>(
      `(document.querySelector('.view-lines') || {}).innerText || document.body.innerText`
    )) || '';
  // Monaco pinta los espacios como NBSP al copiar el texto del DOM: sin esto
  // una comparación con «buenas, » falla aunque el archivo esté bien.
  return raw.replace(/\u00a0/g, ' ');
}

async function statusBar(): Promise<string> {
  return (
    (await evaluateMain<string>(
      `[...document.querySelectorAll('.statusbar-item')].map((item) => item.textContent).join(' | ')`
    )) || ''
  );
}

async function shot(name: string): Promise<void> {
  if (!page) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/**
 * Espera un turno: el texto del prompt tiene que estar en `turns` y la sesión
 * tiene que haber dejado de correr con algo detrás. Las tareas comparten
 * sesión (el `goal` es el de la primera), así que mirar el objetivo no alcanza.
 * Con `sessionId` se sigue **esa** sesión y no la primera del listado: C4 no
 * puede depender del orden si otra sesión quedó viva.
 */
async function waitForTurn(
  marker: RegExp,
  timeoutMs = 300_000,
  sessionId?: string
): Promise<{ id: string; status: string; steps: number; state: any }> {
  if (!server) throw new Error('sin servidor');
  const deadline = Date.now() + timeoutMs;
  let last = 'sin sesiones';
  while (Date.now() < deadline) {
    const rows = await listSessions(server.baseUrl);
    const row = sessionId ? rows.find((entry) => entry.id === sessionId) : rows[0];
    if (sessionId && !row) {
      last = `sin la sesión ${sessionId}; listadas: ${rows.map((entry) => entry.id).join(', ') || 'ninguna'}`;
    }
    if (row) {
      const data = await (await fetch(`${server.baseUrl}/api/agent/sessions/${row.id}`)).json().catch(() => null);
      const state = data?.state;
      const turns: any[] = Array.isArray(state?.turns) ? state.turns : [];
      const index = turns.findIndex(
        (turn) => turn.role === 'user' && marker.test(String(turn.text || ''))
      );
      const stepCount = Array.isArray(state?.steps) ? state.steps.length : Number(state?.steps ?? row.steps);
      last = `${row.id}:${state?.status ?? row.status}:pasos=${stepCount}:turnos=${turns.length}`;
      // Un turno fallido también es terminal: hay que cortar y decir por qué.
      const finished = turns.length > index + 1 || state?.status === 'failed';
      if (index >= 0 && finished && state?.status !== 'running') {
        return {
          id: row.id,
          status: String(state?.status ?? row.status),
          steps: stepCount,
          state,
        };
      }
    }
    await delay(1500);
  }
  throw new Error(`la sesión no completó el turno «${marker}» en ${timeoutMs / 1000}s (${last})`);
}

/**
 * Id de la sesión que creó una tarea, buscado por el `goal` (el texto de su
 * primera tarea) en vez de por la posición del listado.
 */
async function waitForSessionByGoal(goalMarker: RegExp, timeoutMs = 120_000): Promise<string> {
  if (!server) throw new Error('sin servidor');
  const deadline = Date.now() + timeoutMs;
  let last = 'sin sesiones';
  while (Date.now() < deadline) {
    const rows = await listSessions(server.baseUrl);
    const row = rows.find((entry) => entry.goal && goalMarker.test(entry.goal));
    if (row) return row.id;
    last = rows.map((entry) => entry.id).join(', ') || 'ninguna';
    await delay(1000);
  }
  throw new Error(
    `ninguna sesión con el goal «${goalMarker}» en ${timeoutMs / 1000}s (listadas: ${last})`
  );
}

/** Espera a que la sesión deje de correr (p. ej. después de una negativa). */
async function waitForSessionIdle(timeoutMs = 180_000): Promise<void> {
  if (!server) throw new Error('sin servidor');
  const deadline = Date.now() + timeoutMs;
  let last = 'sin sesiones';
  while (Date.now() < deadline) {
    const rows = await listSessions(server.baseUrl);
    if (rows[0]) {
      last = `${rows[0].id}:${rows[0].status}`;
      if (rows[0].status !== 'running') return;
    }
    await delay(1500);
  }
  throw new Error(`la sesión no quedó ociosa en ${timeoutMs / 1000}s (${last})`);
}

/** Espera una tarjeta de aprobación viva: la última, con botones y sin estado. */
async function waitForPendingApproval(timeoutMs = 300_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { value } = await inPanel<boolean>(`(() => {
      const cards = [...doc.querySelectorAll('.approval')];
      const last = cards[cards.length - 1];
      if (!last) return false;
      const state = last.querySelector('.state');
      if (state && state.textContent.trim()) return false;
      return [...last.querySelectorAll('button')].some((b) => !b.disabled);
    })()`);
    if (value) return;
    await delay(1000);
  }
  throw new Error(
    `no apareció una tarjeta de aprobación pendiente en ${timeoutMs / 1000}s; sesión: ${JSON.stringify(await sessionSnapshot())}`
  );
}

/** Resumen de la sesión para los mensajes de fallo (sin volcar todo el texto). */
async function sessionSnapshot(): Promise<unknown> {
  if (!server) return null;
  const rows = await listSessions(server.baseUrl).catch(() => []);
  const row = rows[0];
  if (!row) return { sessions: 0 };
  const data = await (await fetch(`${server.baseUrl}/api/agent/sessions/${row.id}`)).json().catch(() => null);
  const state = data?.state ?? {};
  const turns: any[] = Array.isArray(state.turns) ? state.turns : [];
  return {
    id: row.id,
    status: state.status ?? row.status,
    error: state.error ?? null,
    closeReason: state.closeReason ?? null,
    pendingApproval: state.pendingApproval ? state.pendingApproval.tool : null,
    steps: Array.isArray(state.steps) ? state.steps.length : null,
    tail: turns.slice(-4).map((turn) => `${turn.role}: ${String(turn.text || '').slice(0, 160)}`),
  };
}

/**
 * Arranca una sesión nueva de verdad: cierra el panel, reinicia el servidor en
 * el mismo puerto con un home limpio y vuelve a abrir el chat. Sin esto el
 * modelo arrastra el contexto del turno anterior (con flash-lite tiende a
 * repetir la respuesta previa) y el escenario deja de ser determinista.
 */
async function freshSession(): Promise<void> {
  if (!profile || !server) throw new Error('sin preparación');
  const port = server.port;
  await runCommand('View: Close All Editors');
  await delay(1500);
  stopTree(server.child);
  await delay(1000);
  server = await startPackagedServer({
    port,
    home: path.join(profile.dir, `server-home-${Date.now()}`),
    key: provider,
    model: MODEL,
  });
  await runCommand('Commander: Abrir chat del agente');
  await waitForReadyPanel();
}

/**
 * El panel avisa que está listo respondiendo al `ready` del webview con la URL
 * del servidor y el cwd; hasta entonces los eventos se pierden (limitación del
 * producto, no del harness). Por eso se espera ese handshake antes de lanzar
 * la primera tarea.
 */
async function waitForReadyPanel(timeoutMs = 90_000): Promise<void> {
  if (!server) throw new Error('sin servidor');
  await waitForPanel('el handshake del panel', (text) => text.includes(server!.baseUrl), timeoutMs);
}

/* -------------------------------- spec ------------------------------- */

test.describe.configure({ mode: 'serial' });
test.setTimeout(1_200_000);

test.beforeAll(async () => {
  const vsix = process.env.F4A_VSIX?.trim() || newestVsix();
  if (!vsix || !fs.existsSync(vsix)) {
    faltaEnCI('falta el VSIX: corré `npm run package` en vscode-extension');
    return;
  }
  if (!fs.existsSync(codeExe())) {
    faltaEnCI(`no encuentro VS Code (${codeExe()}): definí VSCODE_EXE`);
    return;
  }
  const key = providerKey();
  if (!key) {
    faltaEnCI('sin clave de proveedor (GEMINI_API_KEY/ANTHROPIC_API_KEY/OPENROUTER_API_KEY o .env)');
    return;
  }
  if (!fs.existsSync(path.join(REPO_ROOT, 'cli-dist', 'commander.mjs'))) {
    faltaEnCI('falta cli-dist/commander.mjs: corré `npm run build:cli`');
    return;
  }

  const serverPort = await freePort();
  profile = createProfile({
    'commander.serverUrl': `http://127.0.0.1:${serverPort}`,
    'commander.autoStartServer': true,
    'commander.model': MODEL,
  });
  installExtension(profile, vsix);

  workspace = createWorkspace();
  provider = key;
  server = await startPackagedServer({
    port: serverPort,
    home: path.join(profile.dir, 'server-home'),
    key,
    model: MODEL,
  });

  const cdpPort = await freePort();
  app = launchVSCode({ profile, workspace: workspace.dir, cdpPort });
  const target = await findWorkbenchTarget(cdpPort).catch((error) => {
    throw new Error(`${error.message}\n--- VS Code ---\n${app?.log().slice(-1500) ?? ''}`);
  });
  main = await waitForWorkbench(target);
  main.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    frames.push({ sessionId, type: String(targetInfo?.type || ''), url: String(targetInfo?.url || '') });
  });
  main.on('Target.detachedFromTarget', ({ sessionId }) => {
    const index = frames.findIndex((entry) => entry.sessionId === sessionId);
    if (index >= 0) frames.splice(index, 1);
  });
  await main.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  await focusWorkbench();
  const connected = await connectPlaywright(cdpPort);
  browser = connected.browser;
  page = connected.page;
});

test.afterAll(async () => {
  await browser?.close().catch(() => undefined);
  stopTree(app?.child);
  stopTree(server?.child);
  main?.close();
  if (profile && !process.env.F4A_KEEP && path.basename(profile.dir).startsWith('commander-vscode-e2e-')) {
    try {
      fs.rmSync(profile.dir, { recursive: true, force: true });
    } catch {
      /* archivos aún abiertos */
    }
  }
  if (workspace) {
    try {
      fs.rmSync(path.dirname(workspace.dir), { recursive: true, force: true });
    } catch {
      /* ídem */
    }
  }
});

test('C1 · el VSIX se instala en un perfil limpio y las tres tareas corren', async () => {
  test.skip(!!skipReason, skipReason);
  if (!profile || !workspace) throw new Error('sin preparación');

  const installed = listExtensions(profile);
  expect(installed.map((id) => id.toLowerCase())).toEqual([EXTENSION_ID]);
  const globalBinary = globalCommander();
  test.info().annotations.push({
    type: 'entorno',
    description: `VS Code ${codeVersion()} · ${process.platform}-${process.arch} · modelo ${MODEL} · commander global: ${globalBinary || 'ninguno'}`,
  });

  const before = gitStatus(workspace.dir);

  // El panel primero: sin el `ready` del webview se pierden los eventos.
  await runCommand('Commander: Abrir chat del agente');
  await waitForReadyPanel();

  await openFile('src/despedida.ts');
  expect(await activeTab(), 'no se abrió src/despedida.ts').toContain('despedida.ts');

  // 1 · Leer
  await runCommand('Commander: Leer y explicar el archivo');
  const readTurn = await waitForTurn(/explícame qué hace/i);
  expect(
    readTurn.status,
    `la tarea de leer cerró en ${readTurn.status}: ${readTurn.state?.error ?? ''}`
  ).not.toMatch(/failed|error/);
  expect(readTurn.steps, 'la tarea de leer no dio ningún paso').toBeGreaterThan(0);
  expect(gitStatus(workspace.dir), 'leer no puede escribir').toBe(before);
  await shot('c1-leer');

  // 2 · Revisar
  await runCommand('Commander: Revisar los cambios sin commitear');
  const reviewTurn = await waitForTurn(/Revisa los cambios sin commitear/i);
  expect(
    reviewTurn.status,
    `la tarea de revisar cerró en ${reviewTurn.status}: ${reviewTurn.state?.error ?? ''}`
  ).not.toMatch(/failed|error/);
  expect(reviewTurn.steps).toBeGreaterThan(0);
  expect(gitStatus(workspace.dir), 'revisar no puede escribir').toBe(before);
  await shot('c1-revisar');

  // 3 · Editar: deja la tarjeta de aprobación para C2. Sesión nueva para que
  // el turno de edición no herede los dos anteriores.
  await freshSession();
  await openFile('src/saludo.ts');
  await runCommandWithInput(
    'Commander: Editar el archivo',
    'aplicá ya el cambio con la herramienta de edición: reemplazá «hola, » por «buenas, » en src/saludo.ts. No vuelvas a leer el archivo y no expliques: editá.'
  );
  // Ojo: el texto de la tarea (que el panel pinta como mensaje del usuario) ya
  // contiene «buenas» y «aprobación»; no sirve como señal. La señal es la
  // tarjeta viva, con botones y sin decisión.
  await waitForPendingApproval(300_000);
  const panel = await panelText();
  // El id del panel es el de la sesión que lista el servidor (base de C4).
  const shown = (
    await inPanel<string>(`(() => doc.getElementById('meta').textContent.trim())()`)
  ).value;
  expect(shown, `el panel no muestra el id de sesión:\n${panel.slice(-600)}`).toMatch(/^sess_/);
  const rows = await listSessions(server!.baseUrl);
  expect(rows.map((row) => row.id)).toContain(shown);

  const card = await inPanel<{ count: number; text: string }>(`(() => {
    const approvals = [...doc.querySelectorAll('.approval')];
    const last = approvals[approvals.length - 1];
    return { count: approvals.length, text: last ? last.textContent || '' : '' };
  })()`);
  expect(card.ok, 'no pude leer la tarjeta de aprobación del webview').toBe(true);
  expect(Number(card.value?.count || 0), 'el panel no tiene tarjeta de aprobación').toBeGreaterThan(0);
  const diffText = String(card.value?.text || '');
  expect(diffText, `la tarjeta no enseña el diff:\n${diffText.slice(-600)}`).toMatch(/[-+].*hola/);
  expect(diffText).toMatch(/[-+].*buenas/);
  await shot('c1-editar');
});

test('C2 · Denegar no escribe y Permitir aplica el diff en el editor', async () => {
  test.skip(!!skipReason, skipReason);
  if (!workspace || !server) throw new Error('sin preparación');

  expect(fs.readFileSync(workspace.saludo, 'utf8')).toContain('hola, ');

  await clickInPanel('Denegar', `(() => {
    const approvals = [...doc.querySelectorAll('.approval')];
    const last = approvals[approvals.length - 1];
    const deny = last && [...last.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Denegar');
    if (!deny) return false;
    deny.click();
    return true;
  })()`);
  await waitForPanel('la decisión denegada', (text) => /denegado/i.test(text), 90_000);
  expect(fs.readFileSync(workspace.saludo, 'utf8'), 'denegar no puede escribir').toContain('hola, ');
  await shot('c2-denegar');

  // La sesión sigue su curso tras la negativa: hay que dejarla terminar antes
  // de encolar otra tarea (el panel rechaza una segunda tarea en curso).
  // Mejor esfuerzo: tras la negativa el modelo puede quedarse reintentando, y
  // el escenario siguiente reinicia el servidor igual. No se exige que pare.
  await waitForSessionIdle(60_000).catch(() => undefined);

  // Segunda vuelta: ahora se permite, en una sesión nueva (la anterior quedó
  // con la negativa en el contexto).
  await freshSession();
  await openFile('src/saludo.ts');
  await runCommandWithInput(
    'Commander: Editar el archivo',
    'volvé a aplicar el cambio con la herramienta de edición: reemplazá «hola, » por «buenas, » en src/saludo.ts. No leas el archivo otra vez y no expliques: editá.'
  );
  // Tiene que ser una tarjeta *nueva* (botones vivos y sin estado todavía), no
  // la primera ya denegada que sigue en el log.
  await waitForPendingApproval(300_000);
  await clickInPanel('Permitir', `(() => {
    const approvals = [...doc.querySelectorAll('.approval')];
    const last = approvals[approvals.length - 1];
    const allow = last && [...last.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Permitir');
    if (!allow || allow.disabled) return false;
    allow.click();
    return true;
  })()`);

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && !fs.readFileSync(workspace.saludo, 'utf8').includes('buenas, ')) {
    await delay(1000);
  }
  expect(fs.readFileSync(workspace.saludo, 'utf8'), 'permitir aplica el diff en disco').toContain('buenas, ');
  await waitForPanel('el estado permitido', (text) => /permitido/i.test(text), 90_000);

  // El editor tiene que reflejarlo: el archivo abierto es el tocado.
  await delay(1500);
  expect(await activeTab()).toContain('saludo.ts');
  expect(await editorText()).toContain('buenas, ');
  await shot('c2-permitir');

  const status = gitStatus(workspace.dir);
  expect(status).toContain('src/saludo.ts');
});

test('C3 · el botón de un resultado abre el archivo en su línea', async () => {
  test.skip(!!skipReason, skipReason);
  if (!workspace) throw new Error('sin preparación');

  await freshSession();
  await openFile('src/saludo.ts');
  await runCommandWithInput(
    'Commander: Ejecutar agente sobre una tarea',
    'Busca con fs.grep dónde se define saludar en este workspace y dime archivo y línea.'
  );

  const deadline = Date.now() + 300_000;
  let refs: { text: string; title: string }[] = [];
  while (Date.now() < deadline) {
    const result = await inPanel<{ text: string; title: string }[]>(`[...doc.querySelectorAll('button.ref')].map((b) => ({
      text: b.textContent.trim(),
      title: b.title || '',
    }))`);
    if (result.ok && Array.isArray(result.value) && result.value.length > 0) {
      refs = result.value;
      break;
    }
    await delay(1500);
  }
  expect(refs.length, 'el resultado no trajo refs').toBeGreaterThan(0);
  await shot('c3-refs');

  const ref = refs.find((entry) => entry.text.includes('saludo.ts'));
  expect(ref, `ninguna ref apunta a saludo.ts: ${JSON.stringify(refs)}`).toBeTruthy();
  const line = Number((ref!.text.match(/saludo\.ts:(\d+)/) || [])[1] || 0);
  expect(line).toBeGreaterThan(0);

  await clickInPanel('la ref de saludo.ts', `(() => {
    const button = [...doc.querySelectorAll('button.ref')].find((b) => b.textContent.includes('saludo.ts'));
    if (!button) return false;
    button.click();
    return true;
  })()`);

  const tabDeadline = Date.now() + 60_000;
  while (Date.now() < tabDeadline && !(await activeTab()).includes('saludo.ts')) await delay(500);
  expect(await activeTab()).toContain('saludo.ts');
  expect(await editorText()).toContain('export function saludar');
  const bar = await statusBar();
  expect(bar, `la barra de estado no marca la línea ${line}: ${bar}`).toMatch(new RegExp(`(Ln|Lín)\\s*${line}\\b`));
  test.info().annotations.push({ type: 'C3', description: `ref pulsada: ${ref!.text} · barra: ${bar.slice(0, 160)}` });
  await shot('c3-definicion');
});

/**
 * Estado de una sesión, contado del lado del servidor. `steps` y `turns` son
 * los dos contadores que el guion manual de C4 compara antes/después.
 */
async function sessionCounts(id: string): Promise<{ status: string; steps: number; turns: number }> {
  if (!server) throw new Error('sin servidor');
  const data = await (await fetch(`${server.baseUrl}/api/agent/sessions/${id}`)).json().catch(() => null);
  const state = data?.state ?? {};
  return {
    status: String(state.status ?? ''),
    steps: Array.isArray(state.steps) ? state.steps.length : 0,
    turns: Array.isArray(state.turns) ? state.turns.length : 0,
  };
}

test('C4 · cerrar y reabrir el panel conserva el id y un turno nuevo', async () => {
  test.skip(!!skipReason, skipReason);
  if (!workspace || !server) throw new Error('sin preparación');

  // Sesión nueva para no heredar el contexto de C1–C3.
  await freshSession();
  await runCommandWithInput(
    'Commander: Ejecutar agente sobre una tarea',
    'Responde sólo con la palabra listo. No leas, no busques y no edites archivos.'
  );
  // El id sale del `goal`, no de `rows[0]`: si quedó otra sesión viva, el
  // listado puede devolverla primero.
  const id = await waitForSessionByGoal(/palabra listo/i);
  const first = await waitForTurn(/palabra listo/i, 300_000, id);
  expect(first.id).toBe(id);
  expect(
    first.status,
    `el turno de partida cerró en ${first.status}: ${first.state?.error ?? 'sin error en el estado'}`
  ).not.toMatch(/failed|error/);
  const before = await sessionCounts(id);
  expect(before.steps, 'el turno de partida no dio pasos').toBeGreaterThan(0);
  expect(before.turns, 'el turno de partida no quedó en el historial').toBeGreaterThan(0);

  // 1 · el id del panel es el que lista el servidor, una sola vez.
  expect(await panelText(), 'el panel no muestra el id de la sesión').toContain(id);
  const listed = await listSessions(server.baseUrl);
  expect(listed.filter((row) => row.id === id)).toHaveLength(1);
  await shot('c4-antes');

  // 2 · cerrar el panel sin tocar el servidor ni reiniciar VS Code.
  await runCommand('View: Close All Editors');
  await delay(2000);
  const health = await fetch(`${server.baseUrl}/api/health`);
  expect(health.status, 'el servidor no puede caerse al cerrar el panel').toBe(200);
  const closed = await sessionCounts(id);
  expect(closed.status, 'la sesión cambió de estado al cerrar el panel').toBe(before.status);
  expect(closed.steps, 'cerrar el panel no puede tocar los pasos').toBe(before.steps);
  expect(
    (await listSessions(server.baseUrl)).filter((row) => row.id === id),
    'el id desapareció del listado al cerrar el panel'
  ).toHaveLength(1);

  // 3 · reabrir: `attach` recupera el id guardado y repinta su estado.
  await runCommand('Commander: Abrir chat del agente');
  const reopened = await waitForPanel(
    'la sesión recuperada',
    (text) => text.includes(`sesión ${id}`) && /completed/i.test(text),
    120_000
  );
  expect(reopened, 'el panel reabierto no repinta la sesión guardada').toContain(id);
  const attached = await sessionCounts(id);
  expect(attached.status).toBe(before.status);
  expect(attached.steps, 'reabrir el panel no puede sumar pasos').toBe(before.steps);
  expect(attached.turns, 'reabrir el panel no puede sumar turnos').toBe(before.turns);
  await shot('c4-reabierto');

  // 4 · un turno más sobre la misma sesión: mismo id, más pasos y turnos.
  await runCommandWithInput(
    'Commander: Ejecutar agente sobre una tarea',
    'Sin leer ni editar nada, responde sólo «sigo en la misma sesión».'
  );
  const second = await waitForTurn(/sigo en la misma sesión/i, 300_000, id);
  expect(second.id, 'el turno posterior creó otra sesión').toBe(id);
  expect(second.status).not.toMatch(/failed|error/);
  const after = await sessionCounts(id);
  expect(after.steps, 'el turno posterior no avanzó los pasos').toBeGreaterThan(before.steps);
  expect(after.turns, 'el turno posterior no quedó en el historial').toBeGreaterThan(before.turns);
  expect(
    (await listSessions(server.baseUrl)).filter((row) => row.id === id),
    'la sesión quedó duplicada en el listado'
  ).toHaveLength(1);
  expect(await panelText(), 'el panel cambió de id tras el turno').toContain(id);
  test.info().annotations.push({
    type: 'C4',
    description: `sesión ${id}: pasos ${before.steps}→${after.steps}, turnos ${before.turns}→${after.turns}, status ${after.status}`,
  });
  await shot('c4-turno');
});
