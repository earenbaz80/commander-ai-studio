import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExampleApp, SESSION_COOKIE, type ExampleApp } from '../../examples/pl3-backend-app/app';

/**
 * Realtime local de las notas de la app de ejemplo (PL4).
 *
 * Dos pestañas son dos sesiones del mismo usuario: cada una canjea su propia
 * sesión de realtime y las dos comparten la sala del usuario. El estado vive en
 * SQLite (la base de la app), el adaptador sólo notifica y la reconexión recarga
 * el snapshot durable. Sin proveedor ni cuenta.
 *
 * No usa `startServer()`: esto es la app de ejemplo, no Commander. Se sirve con
 * `http.createServer(app)` en un puerto efímero del propio proceso.
 */

let example: ExampleApp;
let server: http.Server;
let baseUrl = '';
let dataDir = '';

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-pl4-example-'));
  example = createExampleApp({ dataDir });
  server = http.createServer(example.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('sin puerto efímero');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  example.close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* WAL aún abierto */
  }
});

interface CallOptions {
  project?: string;
  token?: string;
  json?: unknown;
  headers?: Record<string, string>;
}

async function call(method: string, route: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.project) headers['x-project-id'] = options.project;
  if (options.token) headers.cookie = `${SESSION_COOKIE}=${options.token}`;
  let body: string | undefined;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  }
  const response = await fetch(`${baseUrl}${route}`, { method, headers, body });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return {
    status: response.status,
    body: json,
    text,
    setCookie: response.headers.get('set-cookie') ?? '',
  };
}

function tokenFrom(setCookie: string): string {
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  if (!match) throw new Error(`sin cookie de sesión: ${setCookie}`);
  return match[1];
}

async function register(project: string, email: string): Promise<string> {
  const res = await call('POST', '/api/auth/register', {
    project,
    json: { email, password: 'secreto123' },
  });
  expect(res.status, res.text).toBe(201);
  return tokenFrom(res.setCookie);
}

class SseStream {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private buffer = '';

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  /** Espera a que el texto acumulado cumpla `predicate`, o hasta el timeout. */
  async waitFor(predicate: (text: string) => boolean, timeoutMs = 8_000): Promise<string> {
    const decoder = new TextDecoder();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate(this.buffer)) return this.buffer;
      const remaining = Math.max(1, deadline - Date.now());
      const read = await Promise.race([
        this.reader.read(),
        new Promise<{ timeout: true }>((resolve) =>
          setTimeout(() => resolve({ timeout: true as const }), remaining)
        ),
      ]);
      if ('timeout' in read) break;
      if (read.done) break;
      this.buffer += decoder.decode(read.value, { stream: true });
    }
    return this.buffer;
  }

  async close(): Promise<void> {
    try {
      await this.reader.cancel();
    } catch {
      /* ya cerrado */
    }
  }
}

async function openStream(token: string, project: string): Promise<SseStream> {
  const response = await fetch(`${baseUrl}/api/realtime/stream?afterSeq=0`, {
    headers: { 'x-project-id': project, cookie: `${SESSION_COOKIE}=${token}` },
  });
  expect(response.status, `stream ${response.status}`).toBe(200);
  expect(response.headers.get('content-type') ?? '').toContain('text/event-stream');
  if (!response.body) throw new Error('sin cuerpo SSE');
  return new SseStream(response.body);
}

describe('realtime local de las notas', () => {
  it('dos pestañas del mismo usuario se sincronizan por el stream', async () => {
    const email = 'ana-sync@example.test';
    const tokenA = await register('app-a', email);
    const second = await call('POST', '/api/auth/login', {
      project: 'app-a',
      json: { email, password: 'secreto123' },
    });
    expect(second.status, second.text).toBe(200);
    const tokenB = tokenFrom(second.setCookie);

    const stream = await openStream(tokenB, 'app-a');
    try {
      const initial = await stream.waitFor((text) => text.includes('event: snapshot'));
      expect(initial).toContain('event: snapshot');
      expect(initial).toContain('"state":{}');

      const created = await call('POST', '/api/notes', {
        project: 'app-a',
        token: tokenA,
        json: { body: 'nota sincronizada' },
      });
      expect(created.status, created.text).toBe(201);
      const noteId = created.body.note.id as string;

      // La segunda pestaña ve el evento sin recargar ni volver a pedir nada.
      const streamed = await stream.waitFor((text) => text.includes('nota sincronizada'));
      expect(streamed).toContain('event: event');
      expect(streamed).toContain(noteId);
    } finally {
      await stream.close();
    }
  });

  it('tras reconectar, el snapshot se recarga desde la base y no pierde la nota', async () => {
    const email = 'ana-reconnect@example.test';
    const token = await register('app-a', email);
    const created = await call('POST', '/api/notes', {
      project: 'app-a',
      token,
      json: { body: 'sobrevive a la reconexión' },
    });
    expect(created.status, created.text).toBe(201);
    const noteId = created.body.note.id as string;

    // La pestaña se cae y vuelve: pide el snapshot sin marca de eventos.
    const resumed = await call('GET', '/api/realtime/sync?afterSeq=0', {
      project: 'app-a',
      token,
    });
    expect(resumed.status, resumed.text).toBe(200);
    expect(resumed.body.success).toBe(true);
    expect(resumed.body.snapshot.state[noteId].body).toBe('sobrevive a la reconexión');

    // Con la marca del último evento no se repite nada, pero el snapshot sigue.
    const caughtUp = await call(
      'GET',
      `/api/realtime/sync?afterSeq=${resumed.body.snapshot.seq}`,
      { project: 'app-a', token }
    );
    expect(caughtUp.status, caughtUp.text).toBe(200);
    expect(caughtUp.body.events).toEqual([]);
    expect(caughtUp.body.snapshot.state[noteId].body).toBe('sobrevive a la reconexión');
  });

  it('otra cuenta no ve las notas ajenas en su snapshot', async () => {
    const tokenBeto = await register('app-a', 'beto-sync@example.test');
    const sync = await call('GET', '/api/realtime/sync?afterSeq=0', {
      project: 'app-a',
      token: tokenBeto,
    });

    expect(sync.status, sync.text).toBe(200);
    expect(sync.body.snapshot.state).toEqual({});
    // La sala es de beto: la presencia no incluye a ana.
    const me = await call('GET', '/api/me', { project: 'app-a', token: tokenBeto });
    expect(sync.body.snapshot.presence).toEqual([me.body.user.id]);
  });

  it('sin sesión, el sync y el stream responden 401', async () => {
    const sync = await call('GET', '/api/realtime/sync?afterSeq=0', { project: 'app-a' });
    expect(sync.status).toBe(401);
    expect(sync.body.error).toMatch(/Sesión requerida/);

    const stream = await fetch(`${baseUrl}/api/realtime/stream`, {
      headers: { 'x-project-id': 'app-a' },
    });
    expect(stream.status).toBe(401);
  });
});
