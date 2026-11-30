import { test, expect } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * El puerto del server embebido del paquete, sin intervención manual.
 *
 * `artifacts.spec.ts` prueba que el renderer se pinta; éste prueba las dos
 * decisiones de arranque que antes sólo se verificaban a mano con un script
 * descartable:
 *
 *  - **reuso**: el origen del renderer (`http://localhost:N`) es la clave de su
 *    IndexedDB, así que el puerto se guarda en `userData/server-port.json` y el
 *    segundo arranque del mismo perfil tiene que abrir el mismo origen;
 *  - **caída**: si el puerto guardado (3001 de fábrica) está ocupado, el
 *    paquete tiene que arrancar en un puerto libre y anunciarlo, en vez de
 *    quedarse con una ventana que nunca carga.
 *
 * Se lanza el ejecutable real y se le habla por CDP igual que en el otro spec,
 * por el mismo motivo (`--inspect=0` del lanzador de Playwright rompe el
 * paquete). El puerto del server no se fija por entorno: se descubre de la URL
 * con la que el propio proceso abre la ventana.
 */

const APP_EXE =
  process.env.COMMANDER_ELECTRON_APP?.trim() ||
  path.join('release', 'win-unpacked', 'Commander AI Studio.exe');

const PORT_FILE = 'server-port.json';

function freePort(): Promise<number> {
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

/**
 * Perfil y datos aislados: la prueba no toca la app real del usuario.
 * `HOME`/`USERPROFILE` se dejan como están a propósito (con ellos apuntando a
 * un temporal el paquete muere al arrancar); el perfil de Electron va por
 * APPDATA y los datos del server por las rutas COMMANDER_*.
 */
function envFor(profile: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    APPDATA: profile,
    LOCALAPPDATA: profile,
    COMMANDER_DB_PATH: path.join(profile, 'studio.db'),
    COMMANDER_TENANT_DB_PATH: path.join(profile, 'tenants.db'),
    COMMANDER_TENANT_STORAGE_DIR: path.join(profile, 'tenant-storage'),
    COMMANDER_AGENT_SESSIONS_DIR: path.join(profile, 'agent-sessions'),
    COMMANDER_PUBLISH_DIR: path.join(profile, 'publish'),
  };
  delete env.COMMANDER_ELECTRON_PORT;
  return env;
}

type Launched = {
  child: ChildProcess;
  origin: string;
  log: () => string;
};

/** Lanza el paquete y espera la primera URL `http://localhost:N` de la ventana. */
async function launchApp(profile: string): Promise<Launched> {
  const cdpPort = await freePort();
  let log = '';
  const child = spawn(
    path.resolve(APP_EXE),
    [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${path.join(profile, 'chromium')}`,
      '--no-sandbox',
      '--disable-gpu',
    ],
    { env: envFor(profile), stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.stdout?.on('data', (chunk: Buffer) => {
    log += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    log += chunk.toString();
  });

  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`la app terminó antes de abrir la ventana (código ${child.exitCode})\n--- app ---\n${log.slice(-1500)}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const targets = (await response.json()) as Array<{ url?: string }>;
      const url = targets.find((item) => String(item.url ?? '').startsWith('http://localhost:'))?.url;
      if (url) return { child, origin: new URL(url).origin, log: () => log };
    } catch {
      /* CDP todavía no escucha */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`la ventana no abrió un origen localhost en 150s\n--- app ---\n${log.slice(-1500)}`);
}

async function healthy(origin: string): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/api/health`);
      if (response.ok) return true;
    } catch {
      /* server arrancando */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

/** El puerto guardado: `userData` cuelga del perfil, no se asume la ruta exacta. */
function readSavedPort(profile: string): number | null {
  const pendientes = [profile];
  while (pendientes.length > 0) {
    const dir = pendientes.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        pendientes.push(full);
      } else if (entry.name === PORT_FILE) {
        try {
          const port = Number(JSON.parse(fs.readFileSync(full, 'utf8')).port);
          if (Number.isInteger(port) && port > 0) return port;
        } catch {
          /* archivo a medio escribir */
        }
      }
    }
  }
  return null;
}

/**
 * Ocupa el puerto desde el test. Si ya estaba ocupado por otra cosa la premisa
 * del caso se cumple igual y no hay nada que cerrar.
 */
function occupyPort(port: number): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') resolve(() => undefined);
      else reject(error);
    });
    server.listen(port, '127.0.0.1', () => resolve(() => server.close()));
  });
}

/** El árbol incluye los procesos de Chromium; matar sólo el .exe deja hijos. */
async function stopApp(child: ChildProcess): Promise<void> {
  if (child.pid && child.exitCode === null) {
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
  // El puerto tiene que quedar libre antes del arranque siguiente.
  if (child.exitCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

test.describe('Puerto del server embebido', () => {
  test('reusa el puerto guardado: el segundo arranque abre el mismo origen', async () => {
    const exe = path.resolve(APP_EXE);
    test.skip(
      !fs.existsSync(exe),
      `no existe ${APP_EXE}: construí el paquete con \`npm run build:electron -- --dir\` ` +
        'o apuntá COMMANDER_ELECTRON_APP al .exe instalado'
    );
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-electron-port-reuse-'));
    try {
      const first = await launchApp(profile);
      try {
        expect(await healthy(first.origin), `el server no respondió en ${first.origin}`).toBe(true);
      } finally {
        await stopApp(first.child);
      }

      const saved = readSavedPort(profile);
      expect(saved, `no se escribió ${PORT_FILE} en el perfil`).not.toBeNull();
      expect(String(saved), `lo guardado no es el puerto del primer origen (${first.origin})`).toBe(
        new URL(first.origin).port
      );

      const second = await launchApp(profile);
      try {
        expect(
          second.origin,
          `el segundo arranque cambió de origen; guardado ${saved}\n--- app ---\n${second.log().slice(-1500)}`
        ).toBe(first.origin);
        expect(await healthy(second.origin), `el server no respondió en ${second.origin}`).toBe(true);
      } finally {
        await stopApp(second.child);
      }
    } finally {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
      } catch {
        /* archivos aún abiertos */
      }
    }
  });

  test('con el 3001 ocupado arranca en un puerto libre', async () => {
    const exe = path.resolve(APP_EXE);
    test.skip(
      !fs.existsSync(exe),
      `no existe ${APP_EXE}: construí el paquete con \`npm run build:electron -- --dir\` ` +
        'o apuntá COMMANDER_ELECTRON_APP al .exe instalado'
    );
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-electron-port-busy-'));
    const release = await occupyPort(3001);
    try {
      const app = await launchApp(profile);
      try {
        expect(
          app.origin,
          `con el 3001 tomado cargó el puerto ocupado\n--- app ---\n${app.log().slice(-1500)}`
        ).not.toBe('http://localhost:3001');
        expect(new URL(app.origin).port).not.toBe('3001');
        expect(await healthy(app.origin), `el server no respondió en ${app.origin}`).toBe(true);
        expect(readSavedPort(profile), 'el puerto libre no quedó guardado para el próximo arranque').toBe(
          Number(new URL(app.origin).port)
        );
      } finally {
        await stopApp(app.child);
      }
    } finally {
      release();
      try {
        fs.rmSync(profile, { recursive: true, force: true });
      } catch {
        /* archivos aún abiertos */
      }
    }
  });
});
