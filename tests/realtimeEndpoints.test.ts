import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, type ServerHarness } from './helpers/serverHarness.js';

/**
 * Endpoints del realtime de apps (PL4).
 *
 * El arnés enciende el adaptador local con `COMMANDER_REALTIME_LOCAL=1`, así que
 * aquí se prueba el contrato por HTTP: emisión, canje, reconexión y aislamiento.
 * No hay proveedor elegido ni credenciales: la ruta no puede devolver un token.
 *
 * Los ids de sala son únicos por corrida porque el servidor es compartido entre
 * archivos de la suite y el adaptador guarda estado en memoria.
 */

let srv: ServerHarness;
const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const projectA = `app-pl4-a-${run}`;
const roomA = `sala-pl4-a-${run}`;
const roomB = `sala-pl4-b-${run}`;

before(async () => {
  srv = await startServer();
});

after(async () => {
  await srv?.stop();
});

async function createRoom(roomId: string, userIds: string[]) {
  return srv.request('POST', '/api/realtime/room', { roomId, userIds });
}

async function issueTicket(roomId: string, userId: string) {
  return srv.request('POST', '/api/realtime/ticket', { projectId: projectA, roomId, userId });
}

async function redeem(token: string) {
  return srv.request('POST', '/api/realtime/session', { token });
}

test('status dice qué proveedor está activo sin exponer credenciales', async () => {
  // El arnés enciende el adaptador local; el caso sin bandera (503) queda
  // fuera de esta corrida porque el servidor es compartido.
  const res = await srv.request('GET', '/api/realtime/status');
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.success, true);
  assert.equal(res.body.provider, 'local');
  assert.equal(res.body.configured, true);
});

test('dos clientes autenticados en la misma sala reciben el evento', async () => {
  await createRoom(roomA, ['u-ana', 'u-beto']);
  const ticketA = await issueTicket(roomA, 'u-ana');
  const ticketB = await issueTicket(roomA, 'u-beto');
  assert.equal(ticketA.status, 200, ticketA.raw);
  assert.equal(ticketA.body.ticket.roomId, roomA);

  const sessionA = await redeem(ticketA.body.ticket.token);
  const sessionB = await redeem(ticketB.body.ticket.token);
  assert.equal(sessionA.status, 200, sessionA.raw);
  assert.equal(sessionB.status, 200, sessionB.raw);
  assert.equal(sessionA.body.session.userId, 'u-ana');
  assert.equal(sessionB.body.session.userId, 'u-beto');

  const published = await srv.request('POST', '/api/realtime/publish', {
    sessionId: sessionA.body.session.id,
    type: 'cursor',
    payload: { x: 4, y: 5 },
  });
  assert.equal(published.status, 200, published.raw);

  const syncB = await srv.request(
    'GET',
    `/api/realtime/sync?sessionId=${encodeURIComponent(sessionB.body.session.id)}&afterSeq=0`
  );
  assert.equal(syncB.status, 200, syncB.raw);
  assert.deepEqual(
    syncB.body.events.map((event: { type: string }) => event.type),
    ['cursor']
  );
  assert.equal(syncB.body.snapshot.roomId, roomA);
});

test('un cliente que no pertenece a la sala recibe 403', async () => {
  await createRoom(roomB, ['u-ana']);
  const res = await issueTicket(roomB, 'u-beto');

  assert.equal(res.status, 403, res.raw);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, 'forbidden');
});

test('un ticket ya canjeado no se reutiliza (409)', async () => {
  const ticket = await issueTicket(roomA, 'u-ana');
  const first = await redeem(ticket.body.ticket.token);
  assert.equal(first.status, 200, first.raw);

  const second = await redeem(ticket.body.ticket.token);
  assert.equal(second.status, 409, second.raw);
  assert.equal(second.body.code, 'ticket-used');
  // El token no vuelve en la respuesta de error.
  assert.doesNotMatch(second.raw, /rt1\./);
});

test('tras reconectar, el snapshot authoritative conserva el estado durable', async () => {
  const sala = `sala-pl4-c-${run}`;
  await createRoom(sala, ['u-ana']);
  const ticket = await issueTicket(sala, 'u-ana');
  const session = await redeem(ticket.body.ticket.token);

  const wrote = await srv.request('POST', '/api/realtime/state', {
    sessionId: session.body.session.id,
    key: 'contador',
    value: 7,
  });
  assert.equal(wrote.status, 200, wrote.raw);

  // El cliente se cae y vuelve: pide el estado sin marca y recibe el snapshot.
  const resumed = await srv.request(
    'GET',
    `/api/realtime/sync?sessionId=${encodeURIComponent(session.body.session.id)}`
  );
  assert.equal(resumed.status, 200, resumed.raw);
  assert.deepEqual(resumed.body.snapshot.state, { contador: 7 });
  assert.deepEqual(
    resumed.body.events.map((event: { type: string }) => event.type),
    ['state']
  );

  // Con la marca del último evento no se repite nada, pero el estado sigue.
  const caughtUp = await srv.request(
    'GET',
    `/api/realtime/sync?sessionId=${encodeURIComponent(session.body.session.id)}&afterSeq=${
      wrote.body.event.seq
    }`
  );
  assert.equal(caughtUp.status, 200, caughtUp.raw);
  assert.deepEqual(caughtUp.body.events, []);
  assert.deepEqual(caughtUp.body.snapshot.state, { contador: 7 });
});

test('sin sessionId, las rutas responden 401 y una ruta desconocida 404', async () => {
  const sync = await srv.request('GET', '/api/realtime/sync');
  assert.equal(sync.status, 401, sync.raw);
  assert.equal(sync.body.code, 'invalid-session');

  const presence = await srv.request('GET', '/api/realtime/presence');
  assert.equal(presence.status, 401, presence.raw);

  const unknown = await srv.request('GET', '/api/realtime/desconocida');
  assert.equal(unknown.status, 404, unknown.raw);
});
