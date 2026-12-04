/**
 * Rutas HTTP del realtime de apps (PL4).
 *
 * El router no conoce proveedores: recibe un `RealtimeAdapter` o `null`. Con
 * `null` responde «deshabilitado» y no finge un realtime; con un adaptador
 * traduce emisión de ticket, canje, reconexión, publicación y presencia.
 *
 * Del cliente sólo viaja el `sessionId`: el `userId` y la sala salen del ticket
 * firmado por el servidor. Un usuario ajeno recibe 403, un ticket caducado 410 y
 * un ticket ya usado 409; el token no aparece en ninguna respuesta de error.
 */
import express, { type Request, type Response } from 'express';
import { RealtimeError } from './types';
import type { RealtimeAdapter } from './types';

export const REALTIME_LOCAL_FLAG = 'COMMANDER_REALTIME_LOCAL';

function realtimeError(res: Response, error: any) {
  if (error instanceof RealtimeError) {
    return res.status(error.status).json({ success: false, code: error.code, error: error.message });
  }
  const message = String(error?.message || 'Realtime falló');
  return res.status(400).json({ success: false, code: 'invalid-request', error: message });
}

function notConfigured(res: Response) {
  return res.json({
    success: true,
    provider: 'none',
    configured: false,
    enabled: false,
    missingConfig: [`${REALTIME_LOCAL_FLAG}=1`],
  });
}

function notEnabled(res: Response) {
  return res.status(503).json({
    success: false,
    error:
      'El realtime de apps no está habilitado: todavía no hay proveedor elegido (G3). ' +
      `Enciende el adaptador local con ${REALTIME_LOCAL_FLAG}=1 para probar el contrato.`,
  });
}

function readSessionId(req: Request): string {
  const value =
    typeof req.body?.sessionId === 'string'
      ? req.body.sessionId
      : typeof req.query.sessionId === 'string'
        ? req.query.sessionId
        : '';
  return value.trim();
}

export function createRealtimeRouter(adapter: RealtimeAdapter | null) {
  const router = express.Router();

  router.get('/status', (_req: Request, res: Response) => {
    if (!adapter) return notConfigured(res);
    return res.json({ success: true, provider: adapter.id, configured: adapter.configured });
  });

  // Alta de membresía: la hace la app publicada al aprovisionar su realtime,
  // igual que `/provision` en PL3. Un cliente no se autoconcede una sala.
  router.post('/room', async (req: Request, res: Response) => {
    if (!adapter) return notEnabled(res);
    try {
      const body = req.body || {};
      const roomId = String(body.roomId ?? '').trim();
      const userIds = Array.isArray(body.userIds) ? body.userIds : [];
      if (!roomId) throw new Error('Falta roomId');
      const joined: string[] = [];
      for (const userId of userIds) {
        await adapter.join(roomId, String(userId));
        joined.push(String(userId));
      }
      return res.json({ success: true, provider: adapter.id, roomId, members: joined });
    } catch (error: any) {
      return realtimeError(res, error);
    }
  });

  // Emisión del ticket: la hace la app sobre una sala cuyo miembro ya conoce.
  router.post('/ticket', async (req: Request, res: Response) => {
    if (!adapter) return notEnabled(res);
    try {
      const body = req.body || {};
      const ticket = await adapter.createTicket({
        projectId: String(body.projectId ?? ''),
        roomId: String(body.roomId ?? ''),
        userId: String(body.userId ?? ''),
      });
      return res.json({ success: true, provider: adapter.id, ticket });
    } catch (error: any) {
      return realtimeError(res, error);
    }
  });

  // Canje: el único punto donde el cliente recibe una sesión.
  router.post('/session', async (req: Request, res: Response) => {
    if (!adapter) return notEnabled(res);
    try {
      const token = typeof req.body?.token === 'string' ? req.body.token : '';
      const session = await adapter.redeem(token);
      return res.json({ success: true, provider: adapter.id, session });
    } catch (error: any) {
      return realtimeError(res, error);
    }
  });

  // Reconexión: snapshot authoritative más los eventos desde `afterSeq`.
  router.get('/sync', async (req: Request, res: Response) => {
    if (!adapter) return notEnabled(res);
    try {
      const afterSeq = Number(req.query.afterSeq ?? 0);
      const result = await adapter.sync(readSessionId(req), afterSeq);
      return res.json({ success: true, provider: adapter.id, ...result });
    } catch (error: any) {
      return realtimeError(res, error);
    }
  });

  router.post('/publish', async (req: Request, res: Response) => {
    if (!adapter) return notEnabled(res);
    try {
      const body = req.body || {};
      const event = await adapter.publish(readSessionId(req), {
        type: String(body.type ?? ''),
        payload: body.payload ?? null,
      });
      return res.json({ success: true, provider: adapter.id, event });
    } catch (error: any) {
      return realtimeError(res, error);
    }
  });

  // Escritura authoritative: delega en la base de la app publicada (PL3).
  // El adaptador de realtime no guarda el estado; sólo emite la notificación.
  router.post('/state', async (req: Request, res: Response) => {
    if (!adapter) return notEnabled(res);
    try {
      const body = req.body || {};
      const event = await adapter.writeState(readSessionId(req), {
        key: String(body.key ?? ''),
        value: body.value ?? null,
      });
      return res.json({ success: true, provider: adapter.id, event });
    } catch (error: any) {
      return realtimeError(res, error);
    }
  });

  router.get('/presence', async (req: Request, res: Response) => {
    if (!adapter) return notEnabled(res);
    try {
      const userIds = await adapter.presence(readSessionId(req));
      return res.json({ success: true, provider: adapter.id, userIds });
    } catch (error: any) {
      return realtimeError(res, error);
    }
  });

  router.use((_req: Request, res: Response) =>
    res.status(404).json({ success: false, error: 'Ruta de realtime no encontrada' })
  );

  return router;
}
