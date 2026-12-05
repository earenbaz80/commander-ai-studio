/**
 * Selección del adaptador de realtime (PL4).
 *
 * Hoy no hay proveedor elegido: no hay adaptador real conectado. El único adaptador que se
 * puede encender es el local en memoria, para que la suite y el arnés HTTP
 * prueben el contrato sin cuenta y sin red.
 *
 *  1. `COMMANDER_REALTIME_LOCAL=1` devuelve el adaptador local.
 *  2. Sin bandera se devuelve `null`: la ruta responde «deshabilitado» y no
 *     finge un realtime.
 */
import { LocalRealtimeAdapter } from './localAdapter';
import { REALTIME_LOCAL_FLAG } from './routes';
import type { RealtimeAdapter } from './types';

/**
 * TTL de ticket para la verificación local (`npm run verify:realtime-local`).
 *
 * Sólo lo lee el adaptador local: con un proveedor real el TTL lo fija el
 * servicio. Existe para forzar el vencimiento sin esperar los 60 s del default;
 * un valor vacío, no numérico o ≤ 0 usa el default del contrato.
 */
export const REALTIME_TICKET_TTL_ENV = 'COMMANDER_REALTIME_TICKET_TTL_MS';

export function createConfiguredRealtimeAdapter(
  env: NodeJS.ProcessEnv = process.env
): RealtimeAdapter | null {
  const flag = String(env[REALTIME_LOCAL_FLAG] ?? '')
    .trim()
    .toLowerCase();
  if (flag === '1' || flag === 'true') {
    const ttl = Number(String(env[REALTIME_TICKET_TTL_ENV] ?? '').trim());
    return new LocalRealtimeAdapter(Number.isFinite(ttl) && ttl > 0 ? { ticketTtlMs: ttl } : undefined);
  }

  return null;
}
