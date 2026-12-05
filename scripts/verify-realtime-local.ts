/**
 * Verificación local de los criterios de protocolo de PL4.
 *
 * Levanta el servidor real en loopback con `COMMANDER_REALTIME_LOCAL=1` y
 * comprueba por HTTP los cuatro criterios que la hoja de decisión
 * `docs/parity/pl4-local-protocol-decision-2026-12-05.md` permite cerrar sin
 * proveedor: 403 del que no es miembro, ticket vencido y de un solo uso,
 * snapshot authoritative al reconectar y eventos que no son fuente de verdad.
 *
 * No sustituye al recibo: imprime la evidencia para anotarlo. Cada criterio
 * falla con el código esperado y el real, y el comando sale 1 si alguno falla.
 * El quinto criterio de PL4 (entrega entre clientes) queda fuera a propósito:
 * el adaptador local entrega en un solo proceso y no prueba el proveedor.
 *
 * El TTL del ticket se acorta con `COMMANDER_REALTIME_TICKET_TTL_MS` para
 * forzar el vencimiento sin esperar los 60 s del default; el recibo declara el
 * valor usado.
 */
import { spawnSync } from 'node:child_process';
import { spawnServer, type ServerHarness } from '../tests/helpers/serverHarness';

/** TTL corto para la corrida; el default del contrato es 60 000 ms. */
const TICKET_TTL_MS = 3_000;
/** Margen sobre el TTL para que el reloj del servidor ya lo vea vencido. */
const EXPIRY_MARGIN_MS = 1_200;

interface Result {
  criterion: string;
  ok: boolean;
  detail: string;
}

const results: Result[] = [];

function record(criterion: string, ok: boolean, detail: string): void {
  results.push({ criterion, ok, detail });
  console.log(`${ok ? 'PASA ' : 'FALLA'} ${criterion} · ${detail}`);
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function git(args: string[]): string {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const projectId = `pl4-local-${run}`;
  let srv: ServerHarness | null = null;

  try {
    srv = await spawnServer({ env: { COMMANDER_REALTIME_TICKET_TTL_MS: String(TICKET_TTL_MS) } });
    const baseUrl = srv.baseUrl;
    const post = (path: string, body: unknown) => srv!.request('POST', path, body);
    const get = (path: string) => srv!.request('GET', path);
    const roomId = (tag: string) => `pl4-${tag}-${run}`;

    const join = async (room: string, userIds: string[]) => {
      const res = await post('/api/realtime/room', { roomId: room, userIds });
      expect(res.status === 200, `alta de sala: se esperaba 200 y llegó ${res.status} ${res.raw}`);
      return res;
    };
    const ticket = async (room: string, userId: string) => {
      const res = await post('/api/realtime/ticket', { projectId, roomId: room, userId });
      return res;
    };
    const redeem = async (token: string) => post('/api/realtime/session', { token });
    const sync = async (sessionId: string, afterSeq?: number) => {
      const suffix = afterSeq === undefined ? '' : `&afterSeq=${afterSeq}`;
      return get(`/api/realtime/sync?sessionId=${encodeURIComponent(sessionId)}${suffix}`);
    };
    const stateKeys = (body: any): string[] => Object.keys(body?.snapshot?.state ?? {});

    // Identificación de la corrida: el recibo la copia tal cual.
    console.log('PL4 · verificación local de los criterios de protocolo');
    console.log(`fecha        ${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}`);
    console.log(`commit       ${git(['rev-parse', 'HEAD']) || 'desconocido'} (dirty: ${git(['status', '--porcelain']) !== ''})`);
    console.log(`node         ${process.version}`);
    console.log(`SO           ${process.platform}-${process.arch}`);
    console.log('comando      npm run verify:realtime-local');
    console.log(`banderas     COMMANDER_REALTIME_LOCAL=1 · TTL de ticket ${TICKET_TTL_MS} ms (default 60000)`);
    console.log(`servidor     ${baseUrl} (proceso propio, base y releases temporales)`);
    console.log('proveedor    ninguno: adaptador local en memoria');
    console.log('');

    /** Criterio 1 — un cliente que no pertenece a la sala recibe 403. */
    await (async () => {
      const criterion = '403 para quien no pertenece a la sala';
      try {
        const room = roomId('403');
        await join(room, ['u-duena']);
        const owner = await ticket(room, 'u-duena');
        expect(owner.status === 200, `ticket de la miembro: se esperaba 200 y llegó ${owner.status} ${owner.raw}`);

        const intruder = await ticket(room, 'u-intruso');
        expect(intruder.status === 403, `se esperaba 403 y llegó ${intruder.status} ${intruder.raw}`);
        expect(intruder.body?.code === 'forbidden', `código esperado forbidden y llegó ${intruder.body?.code}`);
        expect(!/rt1\./.test(intruder.raw), 'la respuesta de error repite el token');

        // Aislamiento: una sesión de otra sala no ve el estado de esta.
        const session = await redeem(owner.body.ticket.token);
        expect(session.status === 200, `canje de la miembro: ${session.status} ${session.raw}`);
        const wrote = await post('/api/realtime/state', {
          sessionId: session.body.session.id,
          key: 'solo-sala-a',
          value: 'privado',
        });
        expect(wrote.status === 200, `escritura de estado: ${wrote.status} ${wrote.raw}`);

        const otherRoom = roomId('403-otra');
        await join(otherRoom, ['u-otra']);
        const otherTicket = await ticket(otherRoom, 'u-otra');
        const otherSession = await redeem(otherTicket.body.ticket.token);
        expect(otherSession.status === 200, `canje de la otra sala: ${otherSession.status} ${otherSession.raw}`);
        const otherSync = await sync(otherSession.body.session.id);
        expect(otherSync.status === 200, `sync de la otra sala: ${otherSync.status} ${otherSync.raw}`);
        expect(
          !stateKeys(otherSync.body).includes('solo-sala-a'),
          `la otra sala ve ${JSON.stringify(stateKeys(otherSync.body))}`
        );

        record(criterion, true, 'ticket de ajeno → 403 forbidden; ticket de miembro → 200; el error no repite el token; otra sala no ve el estado');
      } catch (error) {
        record(criterion, false, error instanceof Error ? error.message : String(error));
      }
    })();

    /** Criterio 2 — el ticket caduca y no se reutiliza. */
    await (async () => {
      const criterion = 'ticket vencido y de un solo uso';
      try {
        const room = roomId('ticket');
        await join(room, ['u-ana']);

        const fresh = await ticket(room, 'u-ana');
        expect(fresh.status === 200, `ticket: se esperaba 200 y llegó ${fresh.status} ${fresh.raw}`);
        const first = await redeem(fresh.body.ticket.token);
        expect(first.status === 200, `primer canje: se esperaba 200 y llegó ${first.status} ${first.raw}`);

        const reused = await redeem(fresh.body.ticket.token);
        expect(reused.status === 409, `reuso: se esperaba 409 y llegó ${reused.status} ${reused.raw}`);
        expect(reused.body?.code === 'ticket-used', `reuso: código esperado ticket-used y llegó ${reused.body?.code}`);
        expect(!/rt1\./.test(reused.raw), 'la respuesta de reuso repite el token');

        const expiring = await ticket(room, 'u-ana');
        expect(expiring.status === 200, `ticket para vencer: ${expiring.status} ${expiring.raw}`);
        await sleep(TICKET_TTL_MS + EXPIRY_MARGIN_MS);
        const expired = await redeem(expiring.body.ticket.token);
        expect(expired.status === 410, `vencido: se esperaba 410 y llegó ${expired.status} ${expired.raw}`);
        expect(expired.body?.code === 'ticket-expired', `vencido: código esperado ticket-expired y llegó ${expired.body?.code}`);
        expect(!/rt1\./.test(expired.raw), 'la respuesta de vencido repite el token');

        record(
          criterion,
          true,
          `reuso → 409 ticket-used; vencido a ${TICKET_TTL_MS} ms → 410 ticket-expired; ningún error repite el token`
        );
      } catch (error) {
        record(criterion, false, error instanceof Error ? error.message : String(error));
      }
    })();

    /** Criterio 3 — al reconectar, el cliente recarga el snapshot authoritative. */
    await (async () => {
      const criterion = 'snapshot authoritative al reconectar';
      try {
        const room = roomId('sync');
        await join(room, ['u-ana']);
        const t = await ticket(room, 'u-ana');
        const session = await redeem(t.body.ticket.token);
        expect(session.status === 200, `canje: ${session.status} ${session.raw}`);

        const wrote = await post('/api/realtime/state', {
          sessionId: session.body.session.id,
          key: 'contador',
          value: 7,
        });
        expect(wrote.status === 200, `escritura: ${wrote.status} ${wrote.raw}`);
        const seq = Number(wrote.body?.event?.seq);
        expect(Number.isInteger(seq) && seq > 0, `secuencia de la escritura: ${wrote.body?.event?.seq}`);

        // Sin marca: el cliente que vuelve recibe el estado completo.
        const full = await sync(session.body.session.id);
        expect(full.status === 200, `sync completo: ${full.status} ${full.raw}`);
        expect(full.body?.snapshot?.state?.contador === 7, `estado tras reconectar: ${full.raw}`);
        expect(
          (full.body?.events ?? []).some((event: any) => event.type === 'state'),
          'el sync completo no trae el evento de la escritura'
        );

        // Al día: no se repiten eventos, pero el estado sigue ahí.
        const caughtUp = await sync(session.body.session.id, seq);
        expect(caughtUp.status === 200, `sync al día: ${caughtUp.status} ${caughtUp.raw}`);
        expect(Array.isArray(caughtUp.body?.events) && caughtUp.body.events.length === 0, `eventos repetidos: ${caughtUp.raw}`);
        expect(caughtUp.body?.snapshot?.state?.contador === 7, `estado al día: ${caughtUp.raw}`);

        // Cursor perdido: se manda el snapshot entero y se avisa con `resync`.
        const lost = await sync(session.body.session.id, seq + 50);
        expect(lost.status === 200, `sync con cursor perdido: ${lost.status} ${lost.raw}`);
        expect(lost.body?.resync === true, `se esperaba resync=true y llegó ${lost.body?.resync}`);
        expect(lost.body?.snapshot?.state?.contador === 7, `estado con cursor perdido: ${lost.raw}`);

        record(
          criterion,
          true,
          `state 7 en sync completo, sin repetir eventos con afterSeq=${seq} y resync=true con el cursor perdido`
        );
      } catch (error) {
        record(criterion, false, error instanceof Error ? error.message : String(error));
      }
    })();

    /** Criterio 4 — los eventos no son fuente de verdad. */
    await (async () => {
      const criterion = 'eventos que no son fuente de verdad';
      try {
        const room = roomId('state');
        await join(room, ['u-ana']);
        const t = await ticket(room, 'u-ana');
        const session = await redeem(t.body.ticket.token);
        expect(session.status === 200, `canje: ${session.status} ${session.raw}`);
        const sessionId = session.body.session.id;

        const wrote = await post('/api/realtime/state', { sessionId, key: 'contador', value: 1 });
        expect(wrote.status === 200, `escritura inicial: ${wrote.status} ${wrote.raw}`);

        const published = await post('/api/realtime/publish', {
          sessionId,
          type: 'cursor',
          payload: { x: 4, y: 5 },
        });
        expect(published.status === 200, `publicación: ${published.status} ${published.raw}`);

        const afterPublish = await sync(sessionId);
        expect(afterPublish.status === 200, `sync tras publicar: ${afterPublish.status} ${afterPublish.raw}`);
        expect(afterPublish.body?.snapshot?.state?.contador === 1, `el evento cambió el estado: ${afterPublish.raw}`);
        expect(!stateKeys(afterPublish.body).includes('cursor'), `el evento creó una clave: ${afterPublish.raw}`);
        expect(
          (afterPublish.body?.events ?? []).some((event: any) => event.type === 'cursor'),
          'el evento publicado no aparece en el sync'
        );

        // Un evento que se hace pasar por estado tampoco mueve el snapshot.
        const impostor = await post('/api/realtime/publish', {
          sessionId,
          type: 'contador',
          payload: 999,
        });
        expect(impostor.status === 200, `publicación impostora: ${impostor.status} ${impostor.raw}`);
        const afterImpostor = await sync(sessionId);
        expect(afterImpostor.body?.snapshot?.state?.contador === 1, `un evento cambió el estado: ${afterImpostor.raw}`);

        // Sólo `writeState` lo cambia.
        const rewrote = await post('/api/realtime/state', { sessionId, key: 'contador', value: 2 });
        expect(rewrote.status === 200, `escritura final: ${rewrote.status} ${rewrote.raw}`);
        const afterWrite = await sync(sessionId);
        expect(afterWrite.body?.snapshot?.state?.contador === 2, `writeState no cambió el estado: ${afterWrite.raw}`);

        record(
          criterion,
          true,
          'publicar (cursor y un evento que imita estado) deja el snapshot en 1; sólo writeState lo lleva a 2'
        );
      } catch (error) {
        record(criterion, false, error instanceof Error ? error.message : String(error));
      }
    })();
  } finally {
    if (srv) await srv.stop();
  }

  const failed = results.filter((result) => !result.ok);
  console.log('');
  console.log(`Resumen: ${results.length - failed.length}/${results.length} criterios en verde.`);
  if (failed.length > 0) {
    console.log(`Fallaron: ${failed.map((result) => result.criterion).join(' · ')}`);
    process.exitCode = 1;
  } else {
    console.log('Sin proveedor: adaptador local en memoria. El criterio de entrega entre clientes sigue abierto hasta que haya proveedor real.');
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
