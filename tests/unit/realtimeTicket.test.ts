import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalRealtimeAdapter } from '../../deploy/realtime/localAdapter.js';
import { InMemoryRealtimeStateStore } from '../../deploy/realtime/stateStore.js';
import { RealtimeError } from '../../deploy/realtime/types.js';

/**
 * Contrato del realtime de apps (PL4): ticket firmado de un solo uso, salas con
 * membresía, snapshot authoritative y eventos como notificación.
 *
 * El reloj es controlado, así que la caducidad se prueba de verdad y sin
 * esperas. No hay red ni proveedor: el adaptador local es el doble del contrato.
 */

function clock(start = Date.UTC(2026, 11, 4, 12, 0, 0)) {
  let current = start;
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function isCode(code: string, status: number) {
  return (error: unknown) =>
    error instanceof RealtimeError && error.code === code && error.status === status;
}

function newAdapter(ticketTtlMs = 60_000) {
  const time = clock();
  const adapter = new LocalRealtimeAdapter({ now: time.now, ticketTtlMs });
  return { adapter, time };
}

test('el ticket canjea una sola vez y el usuario sale del ticket, no del cliente', async () => {
  const { adapter } = newAdapter();
  await adapter.join('sala-1', 'u-ana');
  const ticket = await adapter.createTicket({
    projectId: 'app-1',
    roomId: 'sala-1',
    userId: 'u-ana',
  });

  const session = await adapter.redeem(ticket.token);
  assert.equal(session.userId, 'u-ana');
  assert.equal(session.roomId, 'sala-1');
  assert.equal(session.projectId, 'app-1');
  assert.match(session.id, /^rs_[0-9a-f]{32}$/);
});

test('un ticket caducado responde 410 y no se puede canjear', async () => {
  const { adapter, time } = newAdapter(1_000);
  await adapter.join('sala-2', 'u-ana');
  const ticket = await adapter.createTicket({
    projectId: 'app-1',
    roomId: 'sala-2',
    userId: 'u-ana',
  });

  time.advance(1_001);
  await assert.rejects(() => adapter.redeem(ticket.token), isCode('ticket-expired', 410));
});

test('un ticket ya usado no se puede reutilizar', async () => {
  const { adapter } = newAdapter();
  await adapter.join('sala-3', 'u-ana');
  const ticket = await adapter.createTicket({
    projectId: 'app-1',
    roomId: 'sala-3',
    userId: 'u-ana',
  });

  await adapter.redeem(ticket.token);
  await assert.rejects(() => adapter.redeem(ticket.token), isCode('ticket-used', 409));
});

test('un usuario que no pertenece a la sala recibe 403', async () => {
  const { adapter } = newAdapter();
  await adapter.join('sala-4', 'u-ana');
  await assert.rejects(
    () => adapter.createTicket({ projectId: 'app-1', roomId: 'sala-4', userId: 'u-beto' }),
    isCode('forbidden', 403)
  );
});

test('un token manipulado o de otra clave no canjea', async () => {
  const { adapter } = newAdapter();
  await adapter.join('sala-5', 'u-ana');
  const ticket = await adapter.createTicket({
    projectId: 'app-1',
    roomId: 'sala-5',
    userId: 'u-ana',
  });
  const [prefix, body, signature] = ticket.token.split('.');
  const forged = `${prefix}.${body}.${signature.slice(0, -2)}AA`;

  await assert.rejects(() => adapter.redeem(forged), isCode('invalid-ticket', 401));
  await assert.rejects(() => adapter.redeem('basura'), isCode('invalid-ticket', 401));
});

test('dos clientes de la misma sala reciben el evento y el snapshot durable', async () => {
  const { adapter } = newAdapter();
  await adapter.join('sala-6', 'u-ana');
  await adapter.join('sala-6', 'u-beto');
  const ticketA = await adapter.createTicket({
    projectId: 'app-1',
    roomId: 'sala-6',
    userId: 'u-ana',
  });
  const ticketB = await adapter.createTicket({
    projectId: 'app-1',
    roomId: 'sala-6',
    userId: 'u-beto',
  });
  const clienteA = await adapter.redeem(ticketA.token);
  const clienteB = await adapter.redeem(ticketB.token);

  await adapter.writeState(clienteA.id, { key: 'contador', value: 3 });
  // Un evento efímero no cambia el snapshot: sólo notifica.
  const cursor = await adapter.publish(clienteA.id, {
    type: 'cursor',
    payload: { x: 1, y: 2 },
  });

  const syncA = await adapter.sync(clienteA.id, 0);
  const syncB = await adapter.sync(clienteB.id, 0);

  assert.deepEqual(syncB.snapshot, syncA.snapshot);
  assert.deepEqual(syncA.snapshot.state, { contador: 3 });
  assert.deepEqual(
    syncA.events.map((event) => event.type),
    ['state', 'cursor']
  );
  assert.deepEqual(syncB.events, syncA.events);
  assert.equal(cursor.seq, 2);
  assert.deepEqual(syncA.snapshot.presence, ['u-ana', 'u-beto']);
});

test('tras reconectar, el snapshot authoritative conserva el estado y no repite eventos', async () => {
  const { adapter } = newAdapter();
  await adapter.join('sala-7', 'u-ana');
  const ticket = await adapter.createTicket({
    projectId: 'app-1',
    roomId: 'sala-7',
    userId: 'u-ana',
  });
  const first = await adapter.redeem(ticket.token);
  const wrote = await adapter.writeState(first.id, { key: 'nota', value: 'hola' });

  // El cliente se reconecta con la marca del último evento que vio.
  const resumed = await adapter.sync(first.id, wrote.seq);
  assert.equal(resumed.resync, false);
  assert.deepEqual(resumed.events, []);
  assert.deepEqual(resumed.snapshot.state, { nota: 'hola' });

  // Sin marca pide todo: el snapshot sigue ahí y el evento se repite una vez.
  const full = await adapter.sync(first.id, 0);
  assert.deepEqual(full.events.map((event) => event.seq), [wrote.seq]);
  assert.deepEqual(full.snapshot.state, { nota: 'hola' });
});

test('writeState delega en la base y el adaptador no guarda copia del estado', async () => {
  const time = clock();
  // Un solo store, dos adaptadores: el estado pertenece a la base (PL3), no a
  // ninguno de los dos adaptadores.
  const store = new InMemoryRealtimeStateStore();
  const adapterA = new LocalRealtimeAdapter({ now: time.now, stateStore: store });
  const adapterB = new LocalRealtimeAdapter({ now: time.now, stateStore: store });
  await adapterA.join('sala-8', 'u-ana');
  await adapterB.join('sala-8', 'u-ana');
  const ticketA = await adapterA.createTicket({
    projectId: 'app-1',
    roomId: 'sala-8',
    userId: 'u-ana',
  });
  const ticketB = await adapterB.createTicket({
    projectId: 'app-1',
    roomId: 'sala-8',
    userId: 'u-ana',
  });
  const clienteA = await adapterA.redeem(ticketA.token);
  const clienteB = await adapterB.redeem(ticketB.token);

  await adapterA.writeState(clienteA.id, { key: 'contador', value: 9 });

  // El segundo adaptador ve el estado escrito por el primero: vive en el store.
  const syncB = await adapterB.sync(clienteB.id, 0);
  assert.deepEqual(syncB.snapshot.state, { contador: 9 });
  // Y un evento efímero no toca el estado authoritative.
  await adapterA.publish(clienteA.id, { type: 'cursor', payload: { x: 1 } });
  assert.deepEqual(await store.read('sala-8'), { contador: 9 });
  const syncA = await adapterA.sync(clienteA.id, 0);
  assert.deepEqual(syncA.snapshot.state, { contador: 9 });
});

test('una sesión desconocida no publica ni escribe estado', async () => {
  const { adapter } = newAdapter();
  await assert.rejects(
    () => adapter.publish('rs_desconocida', { type: 'x', payload: null }),
    isCode('invalid-session', 401)
  );
  await assert.rejects(
    () => adapter.writeState('rs_desconocida', { key: 'k', value: 1 }),
    isCode('invalid-session', 401)
  );
});
