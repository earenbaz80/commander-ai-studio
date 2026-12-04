/**
 * Selección del adaptador de realtime (PL4).
 *
 * Hoy no hay proveedor elegido: G3 sigue sin iniciar. El único adaptador que se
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

export function createConfiguredRealtimeAdapter(
  env: NodeJS.ProcessEnv = process.env
): RealtimeAdapter | null {
  const flag = String(env[REALTIME_LOCAL_FLAG] ?? '')
    .trim()
    .toLowerCase();
  if (flag === '1' || flag === 'true') return new LocalRealtimeAdapter();

  return null;
}
