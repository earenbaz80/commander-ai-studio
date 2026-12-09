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
  /**
   * Id estable de la conversación en la UI. Sin él, dos chats que empiezan con
   * el mismo mensaje comparten slot y el restore pisa el KV del otro.
   */
  conversationId?: string;
}

/** Clave corta y estable (16 hex) para nombrar el archivo del slot. */
export function conversationSlotKey(input: ConversationIdentity): string {
  const payload = [
    input.model || '',
    input.system || '',
    input.firstUser || '',
    input.conversationId || '',
  ].join('\u0000');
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
  conversationId?: unknown;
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
      ...(input.conversationId ? { conversationId: String(input.conversationId) } : {}),
    })
  );
}

/** Tokens nuevos que justifican reescribir el slot (un save cuesta ~1 s y cientos de MB). */
export const KV_PARK_MIN_NEW_TOKENS = 1024;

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
 * Tope de disco para todos los `.bin` juntos (8 GiB). Un slot de 8K ocupa
 * 3,3–3,7 GB (400–450 KB por token), así que el tope guarda dos slots llenos,
 * deja entero el más reciente y acota el resto; `keep: 10` solo no limitaba el
 * total.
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
 *
 * El orden de conservación es por valor: los tokens del slot (lo que ahorra de
 * prefill) y, a igualdad, el más reciente. Sin metadatos todos valen 0 y queda
 * el orden por fecha de siempre. El recién aparcado nunca se tira por valor, y
 * la poda por tamaño descarta primero los de menor valor.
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
        const meta = readSlotMeta(dir, entry.name);
        return { name: entry.name, full, mtime: stat.mtimeMs, size: stat.size, tokens: meta?.tokens ?? 0 };
      } catch {
        return null;
      }
    })
    .filter((file): file is SlotFile => file !== null)
    .sort((a, b) => b.mtime - a.mtime);

  const removed: string[] = [];
  const remove = (file: { name: string; full: string }) => {
    try {
      fs.rmSync(file.full, { force: true });
      removed.push(file.name);
    } catch {
      /* archivo bloqueado: se reintenta en la próxima poda */
    }
    removeQuiet(slotMetaPath(dir, file.name));
  };
  const removeQuiet = (full: string) => {
    try {
      fs.rmSync(full, { force: true });
    } catch {
      /* bloqueado o inexistente */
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

  // Metadatos sin su `.bin` (borrado a mano): no son un slot, se limpian.
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const owner = entry.name.slice(0, -'.json'.length);
    if (!entries.some((other) => other.isFile() && other.name === owner)) {
      removeQuiet(path.join(dir, entry.name));
    }
  }

  const newest = files[0];
  const isNewest = (file: SlotFile) => file.name === newest?.name;
  const ranked = [...files].sort((a, b) => b.tokens - a.tokens || b.mtime - a.mtime);
  const survivors: SlotFile[] = [];
  ranked.forEach((file, index) => {
    const tooOld = now - file.mtime > maxAgeMs;
    if (!tooOld && (index < keep || isNewest(file))) survivors.push(file);
    else remove(file);
  });

  // El recién aparcado entra aunque no esté entre los de más valor: se va el
  // conservado de menor valor para no superar `keep`.
  while (survivors.length > keep) {
    const candidates = survivors
      .map((file, position) => ({ file, position }))
      .filter(({ file }) => !isNewest(file))
      .sort((a, b) => a.file.tokens - b.file.tokens || a.file.mtime - b.file.mtime);
    if (candidates.length === 0) break;
    const [dropped] = survivors.splice(candidates[0].position, 1);
    remove(dropped);
  }

  let total = survivors.reduce((sum, file) => sum + file.size, 0);
  const byValue = [...survivors].sort((a, b) => a.tokens - b.tokens || a.mtime - b.mtime);
  for (const file of byValue) {
    if (total <= maxTotalBytes) break;
    if (isNewest(file)) continue;
    remove(file);
    total -= file.size;
  }
  return removed;
}

interface SlotFile {
  name: string;
  full: string;
  mtime: number;
  size: number;
  /** Tokens del slot según sus metadatos; 0 si no hay o están corruptos. */
  tokens: number;
}

/**
 * Metadatos que acompañan al `.bin` (mismo nombre + `.json`). No son
 * imprescindibles para restaurar, pero permiten validar el modelo, ordenar la
 * poda por valor y borrar los slots de un modelo concreto.
 */
export interface SlotMeta {
  model?: string;
  tokens?: number;
  pid?: number;
  savedAt?: number;
  /** Runtime que restauró el slot; no pisa `pid`, que es el que lo aparcó. */
  restoredPid?: number;
  restoredAt?: number;
}

export function slotMetaPath(dir: string, name: string): string {
  return path.join(dir, `${name}.json`);
}

export function readSlotMeta(dir: string, name: string): SlotMeta | null {
  try {
    const raw = JSON.parse(fs.readFileSync(slotMetaPath(dir, name), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const tokens = Number(raw.tokens);
    const pid = Number(raw.pid);
    const savedAt = Number(raw.savedAt);
    const restoredPid = Number(raw.restoredPid);
    const restoredAt = Number(raw.restoredAt);
    return {
      ...(typeof raw.model === 'string' && raw.model ? { model: path.basename(raw.model) } : {}),
      ...(Number.isFinite(tokens) && tokens >= 0 ? { tokens: Math.round(tokens) } : {}),
      ...(Number.isFinite(pid) ? { pid: Math.round(pid) } : {}),
      ...(Number.isFinite(savedAt) ? { savedAt: Math.round(savedAt) } : {}),
      ...(Number.isFinite(restoredPid) ? { restoredPid: Math.round(restoredPid) } : {}),
      ...(Number.isFinite(restoredAt) ? { restoredAt: Math.round(restoredAt) } : {}),
    };
  } catch {
    return null;
  }
}

export function writeSlotMeta(dir: string, name: string, meta: SlotMeta): void {
  try {
    fs.writeFileSync(slotMetaPath(dir, name), JSON.stringify(meta));
  } catch {
    /* sin metadatos el slot sigue siendo válido */
  }
}

/**
 * Anota un restore sobre los metadatos existentes: agrega `restoredPid` y
 * `restoredAt` y actualiza los tokens, pero conserva `pid` y `savedAt` del
 * runtime que aparcó el archivo. Sin metadatos previos no inventa esos dos:
 * sólo escribe lo que el restore sí sabe. Un restore sin tokens (0 o NaN) deja
 * los que ya tenía el archivo: perderlos bajaría su valor en la poda.
 */
export function markSlotRestored(
  dir: string,
  name: string,
  input: { tokens: number; pid: number; model?: string }
): SlotMeta {
  const current = readSlotMeta(dir, name);
  const model = current?.model ?? input.model;
  const tokens =
    Number.isFinite(input.tokens) && input.tokens > 0 ? Math.round(input.tokens) : current?.tokens;
  const meta: SlotMeta = {
    ...(model ? { model } : {}),
    ...(tokens === undefined ? {} : { tokens }),
    ...(current?.pid === undefined ? {} : { pid: current.pid }),
    ...(current?.savedAt === undefined ? {} : { savedAt: current.savedAt }),
    restoredPid: Math.round(input.pid),
    restoredAt: Date.now(),
  };
  writeSlotMeta(dir, name, meta);
  return meta;
}

/** Borra el `.bin` y sus metadatos. */
export function removeSlotArtifacts(dir: string, name: string): void {
  for (const full of [path.join(dir, name), slotMetaPath(dir, name)]) {
    try {
      fs.rmSync(full, { force: true });
    } catch {
      /* bloqueado: se reintenta en la próxima poda */
    }
  }
}

/** Slots de un modelo concreto (se borran con el GGUF). */
export function removeSlotFilesForModel(dir: string, model: string): string[] {
  const target = path.basename(String(model || ''));
  if (!target) return [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const file of entries) {
    if (!file.endsWith('.bin')) continue;
    if (readSlotMeta(dir, file)?.model !== target) continue;
    removeSlotArtifacts(dir, file);
    removed.push(file);
  }
  return removed;
}

/** Vacía el aparcado completo (`.bin`, `.tmp` y metadatos). */
export function clearSlotDir(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(bin|tmp|json)$/.test(entry.name)) continue;
    try {
      fs.rmSync(path.join(dir, entry.name), { force: true });
      removed.push(entry.name);
    } catch {
      /* bloqueado */
    }
  }
  return removed;
}

export interface KvSlotsSummary {
  count: number;
  bytes: number;
}

export function summarizeSlots(dir: string): KvSlotsSummary {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { count: 0, bytes: 0 };
  }
  let count = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
    try {
      bytes += fs.statSync(path.join(dir, entry.name)).size;
      count += 1;
    } catch {
      /* desapareció entre el listado y el stat */
    }
  }
  return { count, bytes };
}

/** Marcas de restore de un slot, tal como se publican en el estado del runtime. */
export interface SlotRestoreMarks {
  restoredPid?: number;
  restoredAt?: number;
}

/** Sólo las marcas de restore de los metadatos: `pid`/`savedAt` no se mezclan. */
export function slotRestoreMarks(meta: SlotMeta | null): SlotRestoreMarks {
  if (!meta) return {};
  return {
    ...(meta.restoredPid === undefined ? {} : { restoredPid: meta.restoredPid }),
    ...(meta.restoredAt === undefined ? {} : { restoredAt: meta.restoredAt }),
  };
}

/** Estado del aparcado que expone `/api/local-models/runtime`. */
export interface KvRuntimeStats {
  slotSavePath: string | null;
  slots: KvSlotsSummary;
  active: ({ file: string; tokens: number } & SlotRestoreMarks) | null;
  lastRestore: { file: string; tokens: number; ms: number; at: number } | null;
  lastPark: {
    file: string;
    tokens: number;
    bytes?: number;
    ms: number;
    ok: boolean;
    at: number;
  } | null;
}
