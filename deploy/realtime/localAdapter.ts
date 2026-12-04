/**
 * Adaptador de realtime en memoria (PL4).
 *
 * Es el único adaptador seleccionable mientras no haya proveedor elegido: no
 * hace red, no guarda credenciales y reproduce el contrato completo —tickets
 * firmados de un solo uso, salas con membresía, snapshot authoritative y
 * eventos como notificación—.
 *
 * Reglas que sí son del contrato, no del doble:
 *
 *  - El ticket lo firma el servidor, caduca y se canjea una sola vez. Lo que el
 *    navegador manda como `userId` no existe: el usuario sale del ticket.
 *  - Un usuario que no es miembro de la sala recibe 403 al canjear.
 *  - `sync` devuelve el snapshot durable y los eventos posteriores; un evento
 *    nunca cambia el snapshot, sólo `writeState` lo hace.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { InMemoryRealtimeStateStore } from './stateStore';
import {
  REALTIME_SESSION_TTL_MS,
  REALTIME_TICKET_TTL_MS,
  RealtimeError,
} from './types';
import type {
  RealtimeAdapter,
  RealtimeEvent,
  RealtimePublishInput,
  RealtimeSession,
  RealtimeSnapshot,
  RealtimeStateInput,
  RealtimeStateStore,
  RealtimeSync,
  RealtimeTicket,
  RealtimeTicketRequest,
} from './types';

const TOKEN_PREFIX = 'rt1';
/** Eventos retenidos por sala; más allá, el cliente debe resincronizar. */
const MAX_EVENTS = 500;

interface RoomState {
  members: Set<string>;
  seq: number;
  events: RealtimeEvent[];
}

interface StoredSession {
  session: RealtimeSession;
  expiresAt: number;
  roomId: string;
  userId: string;
}

interface TicketPayload {
  p: string;
  r: string;
  u: string;
  e: number;
  j: string;
}

export interface LocalRealtimeAdapterOptions {
  now?: () => Date;
  ticketTtlMs?: number;
  sessionTtlMs?: number;
  /** Clave HMAC del proceso; sin ella se genera una aleatoria por instancia. */
  secret?: Buffer;
  /**
   * Almacén authoritative del estado: la base de la app publicada (PL3), no el
   * adaptador. Sin él se usa el doble en memoria, que sigue siendo un objeto
   * aparte: el adaptador no guarda ninguna copia del estado.
   */
  stateStore?: RealtimeStateStore;
}

function requireText(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(`Falta ${field}`);
  return text;
}

export class LocalRealtimeAdapter implements RealtimeAdapter {
  readonly id = 'local';
  readonly configured = true;

  private readonly rooms = new Map<string, RoomState>();
  private readonly sessions = new Map<string, StoredSession>();
  /** Tickets ya canjeados: la firma prueba el origen, esto el uso único. */
  private readonly usedTickets = new Set<string>();
  private readonly now: () => Date;
  private readonly ticketTtlMs: number;
  private readonly sessionTtlMs: number;
  private readonly secret: Buffer;
  private readonly stateStore: RealtimeStateStore;

  constructor(options: LocalRealtimeAdapterOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.ticketTtlMs = options.ticketTtlMs ?? REALTIME_TICKET_TTL_MS;
    this.sessionTtlMs = options.sessionTtlMs ?? REALTIME_SESSION_TTL_MS;
    this.secret = options.secret ?? randomBytes(32);
    this.stateStore = options.stateStore ?? new InMemoryRealtimeStateStore();
  }

  async join(roomIdInput: string, userIdInput: string): Promise<void> {
    const roomId = requireText(roomIdInput, 'roomId');
    const userId = requireText(userIdInput, 'userId');
    this.room(roomId).members.add(userId);
  }

  async createTicket(input: RealtimeTicketRequest): Promise<RealtimeTicket> {
    const projectId = requireText(input.projectId, 'projectId');
    const roomId = requireText(input.roomId, 'roomId');
    const userId = requireText(input.userId, 'userId');
    const room = this.rooms.get(roomId);
    if (!room) throw new RealtimeError('unknown-room', 'La sala no existe', 404);
    if (!room.members.has(userId)) {
      throw new RealtimeError('forbidden', 'El usuario no pertenece a la sala', 403);
    }

    const expiresAt = this.now().getTime() + this.ticketTtlMs;
    const payload: TicketPayload = { p: projectId, r: roomId, u: userId, e: expiresAt, j: randomUUID() };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = this.sign(body);
    return {
      token: `${TOKEN_PREFIX}.${body}.${signature}`,
      roomId,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async redeem(tokenInput: string): Promise<RealtimeSession> {
    const token = typeof tokenInput === 'string' ? tokenInput.trim() : '';
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
      throw new RealtimeError('invalid-ticket', 'El ticket no es válido', 401);
    }
    const [, body, signature] = parts;
    if (!this.verify(body, signature)) {
      throw new RealtimeError('invalid-ticket', 'El ticket no es válido', 401);
    }

    let payload: TicketPayload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw new RealtimeError('invalid-ticket', 'El ticket no es válido', 401);
    }

    const now = this.now().getTime();
    if (!payload || typeof payload.e !== 'number' || payload.e <= now) {
      throw new RealtimeError('ticket-expired', 'El ticket caducó', 410);
    }
    // El consumo va antes de cualquier otra comprobación: un ticket usado no se
    // reintenta ni siquiera si después falla el canje.
    if (this.usedTickets.has(payload.j)) {
      throw new RealtimeError('ticket-used', 'El ticket ya se usó', 409);
    }
    this.usedTickets.add(payload.j);

    const room = this.rooms.get(payload.r);
    if (!room) throw new RealtimeError('unknown-room', 'La sala no existe', 404);
    if (!room.members.has(payload.u)) {
      throw new RealtimeError('forbidden', 'El usuario no pertenece a la sala', 403);
    }

    const expiresAt = now + this.sessionTtlMs;
    const session: RealtimeSession = {
      id: `rs_${randomUUID().replace(/-/g, '')}`,
      projectId: payload.p,
      roomId: payload.r,
      userId: payload.u,
      expiresAt: new Date(expiresAt).toISOString(),
    };
    this.sessions.set(session.id, {
      session,
      expiresAt,
      roomId: session.roomId,
      userId: session.userId,
    });
    return session;
  }

  async sync(sessionId: string, afterSeq = 0): Promise<RealtimeSync> {
    const stored = this.requireSession(sessionId);
    const room = this.room(stored.roomId);
    const seq = typeof afterSeq === 'number' && Number.isFinite(afterSeq) ? afterSeq : 0;
    const events = room.events.filter((event) => event.seq > seq);
    // Un cursor desalojado no puede devolver un hueco silencioso: se dice que
    // hubo resync y se manda el snapshot entero.
    const oldest = room.events.length > 0 ? room.events[0].seq : room.seq + 1;
    const resync = seq < oldest - 1 || seq > room.seq;
    return {
      snapshot: await this.snapshot(stored.roomId),
      events: resync ? room.events.slice() : events,
      resync,
    };
  }

  async publish(sessionId: string, input: RealtimePublishInput): Promise<RealtimeEvent> {
    const stored = this.requireSession(sessionId);
    const type = requireText(input?.type, 'type');
    const room = this.room(stored.roomId);
    // Un evento efímero no cambia el snapshot: sólo notifica.
    return this.append(room, stored.roomId, type, input?.payload ?? null);
  }

  async writeState(sessionId: string, input: RealtimeStateInput): Promise<RealtimeEvent> {
    const stored = this.requireSession(sessionId);
    const key = requireText(input?.key, 'key');
    const room = this.room(stored.roomId);
    // Primero la base (estado authoritative, fuera del adaptador), después la
    // notificación. El adaptador no guarda ninguna copia del valor.
    await this.stateStore.write(stored.roomId, key, input?.value ?? null);
    return this.append(room, stored.roomId, 'state', { key, value: input?.value ?? null });
  }

  async presence(sessionId: string): Promise<string[]> {
    const stored = this.requireSession(sessionId);
    return (await this.snapshot(stored.roomId)).presence;
  }

  private requireSession(sessionIdInput: string): StoredSession {
    const id = typeof sessionIdInput === 'string' ? sessionIdInput.trim() : '';
    const stored = id ? this.sessions.get(id) : undefined;
    if (!stored) throw new RealtimeError('invalid-session', 'La sesión no es válida', 401);
    if (stored.expiresAt <= this.now().getTime()) {
      this.sessions.delete(id);
      throw new RealtimeError('invalid-session', 'La sesión caducó', 401);
    }
    return stored;
  }

  private room(roomId: string): RoomState {
    let room = this.rooms.get(roomId);
    if (!room) {
      room = { members: new Set(), seq: 0, events: [] };
      this.rooms.set(roomId, room);
    }
    return room;
  }

  /** El estado sale del store authoritative, nunca de este adaptador. */
  private async snapshot(roomId: string): Promise<RealtimeSnapshot> {
    const room = this.room(roomId);
    const presence = new Set<string>();
    const now = this.now().getTime();
    for (const stored of this.sessions.values()) {
      if (stored.roomId === roomId && stored.expiresAt > now) presence.add(stored.userId);
    }
    const state = await this.stateStore.read(roomId);
    return { roomId, seq: room.seq, state, presence: [...presence].sort() };
  }

  private append(
    room: RoomState,
    roomId: string,
    type: string,
    payload: unknown
  ): RealtimeEvent {
    room.seq += 1;
    const event: RealtimeEvent = {
      seq: room.seq,
      roomId,
      type,
      payload,
      createdAt: this.now().toISOString(),
    };
    room.events.push(event);
    if (room.events.length > MAX_EVENTS) room.events.splice(0, room.events.length - MAX_EVENTS);
    return event;
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }

  private verify(body: string, signature: string): boolean {
    const expected = Buffer.from(this.sign(body));
    const actual = Buffer.from(String(signature ?? ''));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}
