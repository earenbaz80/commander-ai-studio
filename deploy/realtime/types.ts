/**
 * Contrato de realtime para apps publicadas (PL4).
 *
 * Un proyecto publicado puede tener salas autenticadas sin que el navegador
 * decida quién es: el servidor emite un ticket de corta duración y sólo él
 * conoce el usuario y sus permisos. El estado crítico vive en el almacén
 * authoritative (la base de datos de la app) y realtime sólo notifica cambios;
 * un evento nunca se usa como fuente de verdad para permisos ni reglas.
 *
 * Igual que en `deploy/types.ts` y `deploy/backend/types.ts`, el contrato no
 * conoce proveedores: eso vive en cada adaptador.
 */

export type RealtimeErrorCode =
  | 'unknown-room'
  | 'invalid-ticket'
  | 'ticket-expired'
  | 'ticket-used'
  | 'invalid-session'
  | 'forbidden';

/**
 * Error tipado del contrato. `status` es el que la ruta HTTP devuelve: un
 * cliente ajeno a la sala recibe 403, nunca 200 ni 500.
 */
export class RealtimeError extends Error {
  constructor(
    readonly code: RealtimeErrorCode,
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'RealtimeError';
  }
}

/** Ticket de conexión: lo emite el servidor, nunca el navegador. */
export interface RealtimeTicketRequest {
  projectId: string;
  roomId: string;
  userId: string;
}

export interface RealtimeTicket {
  /** Opaco, de un solo uso y sólo válido hasta `expiresAt`. */
  token: string;
  roomId: string;
  expiresAt: string;
}

/**
 * Sesión canjeada. `id` es lo único que el cliente reenvía después; el
 * `userId` y la sala salen del ticket, no de un parámetro del cliente.
 */
export interface RealtimeSession {
  id: string;
  projectId: string;
  roomId: string;
  userId: string;
  expiresAt: string;
}

/** Evento de realtime: una notificación ordenada por `seq`, no estado. */
export interface RealtimeEvent {
  seq: number;
  roomId: string;
  type: string;
  payload: unknown;
  createdAt: string;
}

/**
 * Almacén authoritative del estado de una sala. **No es del adaptador de
 * realtime:** la implementación pertenece a la base de la app publicada (PL3,
 * `BackendAdapter`). Realtime sólo lee de aquí para el snapshot y emite un
 * evento de notificación después de una escritura; nunca guarda una copia.
 */
export interface RealtimeStateStore {
  read(roomId: string): Promise<Record<string, unknown>>;
  write(roomId: string, key: string, value: unknown): Promise<void>;
}

/**
 * Snapshot authoritative de una sala. `state` es lo que la app escribió en su
 * base —no en el adaptador de realtime—; `presence` son los usuarios con
 * sesión vigente.
 */
export interface RealtimeSnapshot {
  roomId: string;
  seq: number;
  state: Record<string, unknown>;
  presence: string[];
}

/** Reconexión: snapshot completo más los eventos posteriores a `afterSeq`. */
export interface RealtimeSync {
  snapshot: RealtimeSnapshot;
  events: RealtimeEvent[];
  /** true cuando `afterSeq` quedó viejo y hubo que mandar el snapshot entero. */
  resync: boolean;
}

export interface RealtimePublishInput {
  type: string;
  payload: unknown;
}

export interface RealtimeStateInput {
  key: string;
  value: unknown;
}

export const REALTIME_TICKET_TTL_MS = 60_000;
export const REALTIME_SESSION_TTL_MS = 30 * 60_000;

export interface RealtimeAdapter {
  readonly id: string;
  /** false cuando faltan credenciales; la UI no debe ofrecer realtime. */
  readonly configured: boolean;
  /** Alta de membresía: la hace la app al publicar, no el cliente. */
  join(roomId: string, userId: string): Promise<void>;
  createTicket(input: RealtimeTicketRequest): Promise<RealtimeTicket>;
  /** 401 ticket inválido, 403 usuario ajeno, 409 ya usado, 410 caducado. */
  redeem(token: string): Promise<RealtimeSession>;
  /** Del cliente sólo viaja el `sessionId`; la sala y el usuario salen de ahí. */
  sync(sessionId: string, afterSeq?: number): Promise<RealtimeSync>;
  publish(sessionId: string, input: RealtimePublishInput): Promise<RealtimeEvent>;
  /**
   * Escritura authoritative: **delega** en el `RealtimeStateStore` de la base
   * y **después** emite el evento de notificación. El adaptador no guarda una
   * copia del estado: es el único camino que cambia el snapshot y el snapshot
   * se lee siempre del store.
   */
  writeState(sessionId: string, input: RealtimeStateInput): Promise<RealtimeEvent>;
  presence(sessionId: string): Promise<string[]>;
}
