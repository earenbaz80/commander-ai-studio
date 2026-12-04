/**
 * Doble en memoria del almacén authoritative de estado (PL4).
 *
 * **Este objeto no es el adaptador de realtime.** Representa la base de la app
 * publicada, cuyo dueño es el backend gestionado (PL3, `BackendAdapter`); el
 * adaptador de realtime sólo lee de aquí para el snapshot y escribe aquí cuando
 * la app persiste un cambio, para después emitir el evento de notificación.
 *
 * En producción la implementación la entrega la base del despliegue; esta clase
 * sólo existe para que la suite y el arnés prueben la frontera sin cuenta y sin
 * red. La prueba de que el adaptador no guarda estado propio es que un segundo
 * adaptador, con el mismo store, ve el estado escrito por el primero.
 */
import type { RealtimeStateStore } from './types';

export class InMemoryRealtimeStateStore implements RealtimeStateStore {
  private readonly rooms = new Map<string, Map<string, unknown>>();

  async read(roomId: string): Promise<Record<string, unknown>> {
    const state = this.rooms.get(String(roomId ?? '').trim());
    const copy: Record<string, unknown> = {};
    if (state) for (const [key, value] of state) copy[key] = value;
    return copy;
  }

  async write(roomId: string, key: string, value: unknown): Promise<void> {
    const id = String(roomId ?? '').trim();
    const name = String(key ?? '').trim();
    if (!id) throw new Error('Falta roomId');
    if (!name) throw new Error('Falta key');
    let state = this.rooms.get(id);
    if (!state) {
      state = new Map();
      this.rooms.set(id, state);
    }
    state.set(name, value);
  }
}
