/**
 * Aparcado del KV del runtime local por conversación.
 *
 * El archivo tiene que ser estable entre turnos y no depender de un id que la
 * UI no manda: la clave sale del modelo, el system prompt y el primer mensaje
 * del usuario. Dos conversaciones distintas con el mismo arranque comparten
 * slot, que es justo lo que interesa (mismo prefijo).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ConversationIdentity {
  model: string;
  system?: string;
  firstUser?: string;
}

/** Clave corta y estable (16 hex) para nombrar el archivo del slot. */
export function conversationSlotKey(input: ConversationIdentity): string {
  const payload = [input.model || '', input.system || '', input.firstUser || ''].join('\u0000');
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16);
}

export function conversationSlotFile(key: string): string {
  return `kv-${key}.bin`;
}

export interface ConversationRequest {
  model: string;
  messages?: Array<{ role?: unknown; content?: unknown }>;
  systemInstruction?: unknown;
  prompt?: unknown;
}

/** Archivo de slot para el cuerpo de una petición de chat local. */
export function conversationSlotFor(input: ConversationRequest): string {
  const messages = Array.isArray(input.messages) ? input.messages : [];
  const system =
    messages.find((message) => message?.role === 'system')?.content ?? input.systemInstruction ?? '';
  const firstUser =
    messages.find((message) => message?.role === 'user')?.content ?? input.prompt ?? '';
  return conversationSlotFile(
    conversationSlotKey({
      model: input.model,
      system: String(system),
      firstUser: String(firstUser),
    })
  );
}

/** Tokens nuevos que justifican reescribir el slot (un save cuesta ~1 s y cientos de MB). */
export const KV_PARK_MIN_NEW_TOKENS = 512;

export interface ShouldParkInput {
  /** Tokens que tiene el slot ahora (prompt + generado). */
  currentTokens: number;
  /** Tokens del último archivo aparcado por este runtime. */
  lastTokens?: number;
  /** Runtime que aparcó ese archivo. */
  lastPid?: number;
  pid: number;
  minNewTokens?: number;
}

/**
 * Aparcar sólo cuando aporta: runtime distinto (el archivo es de antes del
 * reinicio) o al menos `minNewTokens` tokens nuevos desde el último guardado.
 * Sin datos de tokens se aparca, que es el lado seguro.
 */
export function shouldParkKvSlot(input: ShouldParkInput): boolean {
  if (!Number.isFinite(input.currentTokens) || input.currentTokens <= 0) return true;
  if (input.lastPid !== input.pid) return true;
  if (input.lastTokens === undefined) return true;
  return input.currentTokens - input.lastTokens >= (input.minNewTokens ?? KV_PARK_MIN_NEW_TOKENS);
}

/**
 * Tope de disco para todos los `.bin` juntos (8 GiB). Un slot de 8K ronda los
 * ~4,8 GB medidos (~0,6 MB/token), así que el tope deja entero el más reciente
 * y acota el resto; `keep: 10` solo no limitaba el total.
 */
export const KV_SLOTS_MAX_TOTAL_BYTES = 8 * 1024 ** 3;
/**
 * Edad a partir de la cual un `.tmp` de save es basura. Con 120 s de timeout
 * un save nunca dura tanto, así que una hora no toca uno en curso.
 */
export const KV_SLOTS_STALE_TEMP_MS = 60 * 60 * 1000;
/** Límites del tope configurable: 1 MiB (deja sólo el slot más reciente) a 1 TiB. */
export const KV_SLOTS_MIN_TOTAL_BYTES = 1024 ** 2;
export const KV_SLOTS_MAX_TOTAL_LIMIT = 1024 ** 4;

export interface PruneSlotOptions {
  /** Archivos más recientes que se conservan siempre (por defecto 10). */
  keep?: number;
  /** Antigüedad máxima del resto (por defecto 7 días). */
  maxAgeMs?: number;
  /** Tope de bytes de todos los `.bin` juntos (por defecto 8 GiB). */
  maxTotalBytes?: number;
  now?: number;
}

/**
 * Borra los `.bin` que sobran: descarta los que superan `maxAgeMs`, conserva los
 * `keep` más recientes y, si aun así el total supera `maxTotalBytes`, sigue
 * borrando del más viejo al más nuevo. La poda por tamaño no borra el más
 * reciente, para no tirar el slot que se acaba de aparcar; la poda por edad sí
 * puede descartarlo.
 *
 * También borra los `.tmp` viejos que deja un save abortado: nunca son un slot
 * (el save los renombra al terminar), pero acumulan disco si el proceso se cae.
 */
export function pruneSlotFiles(dir: string, options: PruneSlotOptions = {}): string[] {
  const keep = options.keep ?? 10;
  const maxAgeMs = options.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000;
  const maxTotalBytes = options.maxTotalBytes ?? KV_SLOTS_MAX_TOTAL_BYTES;
  const now = options.now ?? Date.now();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.bin'))
    .map((entry) => {
      const full = path.join(dir, entry.name);
      try {
        const stat = fs.statSync(full);
        return { name: entry.name, full, mtime: stat.mtimeMs, size: stat.size };
      } catch {
        return null;
      }
    })
    .filter((file): file is { name: string; full: string; mtime: number; size: number } => file !== null)
    .sort((a, b) => b.mtime - a.mtime);

  const removed: string[] = [];
  const remove = (file: { name: string; full: string }) => {
    try {
      fs.rmSync(file.full, { force: true });
      removed.push(file.name);
    } catch {
      /* archivo bloqueado: se reintenta en la próxima poda */
    }
  };

  // Temporales de saves abortados: el save tiene 120 s de timeout, así que
  // pasado un rato nadie los está escribiendo y sólo ocupan disco.
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.tmp')) continue;
    const full = path.join(dir, entry.name);
    try {
      if (now - fs.statSync(full).mtimeMs <= KV_SLOTS_STALE_TEMP_MS) continue;
    } catch {
      continue;
    }
    remove({ name: entry.name, full });
  }

  const survivors: typeof files = [];
  files.forEach((file, index) => {
    const tooOld = now - file.mtime > maxAgeMs;
    if (index < keep && !tooOld) survivors.push(file);
    else remove(file);
  });

  let total = survivors.reduce((sum, file) => sum + file.size, 0);
  for (let index = survivors.length - 1; index >= 1 && total > maxTotalBytes; index -= 1) {
    remove(survivors[index]);
    total -= survivors[index].size;
  }
  return removed;
}
