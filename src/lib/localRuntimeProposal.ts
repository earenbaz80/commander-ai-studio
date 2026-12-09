/**
 * Propuesta de ajustes para el runtime nativo de llama.cpp.
 *
 * Combina el perfil del GGUF (capas, expertos, ventana) con la memoria real de
 * la máquina para derivar `--n-cpu-moe`, el contexto, las capas en GPU y la
 * caché KV. Es una propuesta editable: el panel la muestra antes de arrancar y
 * el usuario puede cambiarla.
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import type { GgufProfile } from './ggufProfile';
import type { LocalRuntimeTuning } from './localLlamaRuntime';
import { sanitizeLocalRuntimeTuning } from './localRuntimeSettings';

export interface LocalHardwareSnapshot {
  ramTotalGb?: number;
  vramTotalMb?: number;
  vramFreeMb?: number;
  /** VRAM en uso (modelo incluido): sirve para saber cuánta libera un runtime. */
  vramUsedMb?: number;
  gpuName?: string;
  gpuCount: number;
}

export interface LocalHardwareDeps {
  exec?: (file: string, args: string[]) => string;
  totalmem?: () => number;
}

export interface LocalRuntimeProposedTuning {
  context: number;
  gpuLayers: number;
  jinja: boolean;
  flashAttention: boolean;
  cpuMoeLayers?: number;
  cacheTypeK?: string;
  cacheTypeV?: string;
  tensorSplit?: string;
}

export interface LocalRuntimeProposal {
  proposed: LocalRuntimeProposedTuning;
  notes: string[];
  /** Los expertos no caben en RAM y se sirven por mmap desde el GGUF. */
  streaming: boolean;
}

/**
 * Foto del arranque que se enseña fuera del panel: el chat avisa de que el
 * contexto quedó acotado y de que los expertos se leen del disco.
 */
export interface LocalRuntimePlan {
  model: string;
  context: number;
  gpuLayers: number;
  cpuMoeLayers?: number;
  streaming: boolean;
  notes: string[];
}

/** Reserva de VRAM para buffers de cómputo y del sistema. */
const VRAM_RESERVE_RATIO = 0.15;
const VRAM_RESERVE_MB = 768;
/** RAM que se deja libre para el sistema y la caché de página antes de decir que algo «cabe». */
const RAM_RESERVE_GB = 8;
/** Contexto del modo streaming: cada prefill lee expertos del disco y el KV compite por VRAM. */
const STREAMING_CONTEXT = 8_192;
/**
 * VRAM que debe quedar libre con el modelo cargado, para el sistema y otros
 * programas. Con draft el hueco tiene que darle cabida al draft; sin draft la
 * medición a 8K dejó 2 049 MiB libres con 9 capas dentro, así que 1 500 MB
 * conservan margen y sí dejan proponer la colocación que da +13,5 %.
 */
const MOE_FREE_VRAM_MB = 2_560;
const MOE_FREE_VRAM_MB_NO_DRAFT = 1_500;
/** Contexto CUDA y buffers de cómputo, que no crecen con el contexto (medidos: ~650 MB). */
const RUNTIME_VRAM_MB = 650;
/** Buffers por capa de expertos que se suman a los bytes del GGUF al subirlos a la GPU. */
const EXPERT_LAYER_VRAM_OVERHEAD = 1.1;
/** Bytes por elemento de la caché KV en q8_0 (34 B por bloque de 32). */
const KV_BYTES_PER_ELEMENT = 1.0625;
const CONTEXT_TIERS = [8_192, 16_384, 32_768, 65_536, 131_072] as const;

const roundGb = (value: number): number => Number(value.toFixed(1));
const gb = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
const mb = (bytes: number): number => Math.round(bytes / 1024 ** 2);

function parseNvidiaSmi(
  output: string
): Pick<LocalHardwareSnapshot, 'vramTotalMb' | 'vramFreeMb' | 'vramUsedMb' | 'gpuName' | 'gpuCount'> {
  let vramTotalMb = 0;
  let vramFreeMb = 0;
  let vramUsedMb: number | undefined;
  let gpuCount = 0;
  let gpuName: string | undefined;
  for (const line of output.split(/\r?\n/)) {
    const parts = line.split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length < 3) continue;
    // Con `memory.used` en la consulta llegan nombre, total, usado y libre; sin
    // él (consultas viejas) sólo total y libre, y el usado queda desconocido.
    const withUsed = parts.length >= 4;
    const free = Number(parts[parts.length - 1]);
    const used = withUsed ? Number(parts[parts.length - 2]) : undefined;
    const total = Number(parts[parts.length - (withUsed ? 3 : 2)]);
    if (!Number.isFinite(free) || !Number.isFinite(total) || total <= 0) continue;
    vramTotalMb += total;
    vramFreeMb += free;
    if (used !== undefined && Number.isFinite(used)) vramUsedMb = (vramUsedMb ?? 0) + used;
    gpuCount += 1;
    if (!gpuName) gpuName = parts.slice(0, parts.length - (withUsed ? 3 : 2)).join(', ');
  }
  return {
    vramTotalMb,
    vramFreeMb,
    ...(vramUsedMb !== undefined ? { vramUsedMb } : {}),
    ...(gpuName ? { gpuName } : {}),
    gpuCount,
  };
}

/**
 * Seam para ejercitar el modo streaming sin una máquina más chica: simula la RAM
 * total (GB). Sólo se aplica si no se inyecta `totalmem`, así que en producción
 * —donde la variable no existe— manda la memoria real de la máquina.
 */
export const LOCAL_RAM_OVERRIDE_ENV = 'COMMANDER_LOCAL_RAM_GB';

/**
 * Memoria de la máquina. La VRAM se pregunta a `nvidia-smi`; si no existe (o
 * falla) queda sin datos y la propuesta no inventa el reparto de expertos.
 */
export function detectLocalHardware(deps: LocalHardwareDeps = {}): LocalHardwareSnapshot {
  const exec =
    deps.exec ??
    ((file: string, args: string[]) =>
      String(
        execFileSync(file, args, {
          encoding: 'utf8',
          timeout: 2_500,
          windowsHide: true,
        })
      ));
  const totalmem = deps.totalmem ?? (() => os.totalmem());
  const overrideGb = deps.totalmem ? undefined : Number(process.env[LOCAL_RAM_OVERRIDE_ENV] || '');

  const hardware: LocalHardwareSnapshot = { gpuCount: 0 };
  if (overrideGb !== undefined && Number.isFinite(overrideGb) && overrideGb > 0) {
    hardware.ramTotalGb = roundGb(overrideGb);
  } else {
    try {
      hardware.ramTotalGb = roundGb(totalmem() / 1024 ** 3);
    } catch {
      /* sin datos de RAM: se sigue con la propuesta por defecto */
    }
  }
  try {
    const output = exec('nvidia-smi', [
      '--query-gpu=name,memory.total,memory.used,memory.free',
      '--format=csv,noheader,nounits',
    ]);
    const gpus = parseNvidiaSmi(output);
    if (gpus.gpuCount > 0) Object.assign(hardware, gpus);
  } catch {
    /* sin nvidia-smi: GPU desconocida */
  }
  return hardware;
}

/**
 * Ajustes de un arranque automático (el modelo se eligió en el selector y el
 * usuario no pasó por el panel). Lo específico del modelo —reparto MoE, caché
 * KV y split— sale de la propuesta del GGUF; los gustos guardados (jinja,
 * flash-attn) mandan. Se sanea para no pedir caché KV cuantizada con
 * flash-attn apagado ni valores fuera de rango.
 */
export function mergeProposedTuning(
  saved: LocalRuntimeTuning,
  proposed: LocalRuntimeProposedTuning
): LocalRuntimeTuning {
  const cpuMoeLayers = proposed.cpuMoeLayers ?? saved.cpuMoeLayers;
  const cacheTypeK = proposed.cacheTypeK ?? saved.cacheTypeK;
  const cacheTypeV = proposed.cacheTypeV ?? saved.cacheTypeV;
  const tensorSplit = proposed.tensorSplit ?? saved.tensorSplit;
  return sanitizeLocalRuntimeTuning({
    jinja: saved.jinja ?? proposed.jinja,
    flashAttention: saved.flashAttention ?? proposed.flashAttention,
    ...(cpuMoeLayers ? { cpuMoeLayers } : {}),
    ...(cacheTypeK ? { cacheTypeK } : {}),
    ...(cacheTypeV ? { cacheTypeV } : {}),
    ...(tensorSplit ? { tensorSplit } : {}),
    ...(saved.kvSlotsMaxBytes ? { kvSlotsMaxBytes: saved.kvSlotsMaxBytes } : {}),
  });
}

function contextFor(vramMb: number | undefined, ramTotalGb: number | undefined): number {
  const vramGb = vramMb ? vramMb / 1024 : 0;
  const desired =
    vramGb >= 24
      ? CONTEXT_TIERS[4]
      : vramGb >= 16
        ? CONTEXT_TIERS[3]
        : vramGb >= 10
          ? CONTEXT_TIERS[2]
          : vramGb >= 6
            ? CONTEXT_TIERS[1]
            : CONTEXT_TIERS[0];
  const memoryCap = ramTotalGb !== undefined && ramTotalGb < 32 ? CONTEXT_TIERS[1] : desired;
  return Math.min(desired, memoryCap);
}

/**
 * Caché KV del contexto con la caché en q8_0: cabezas KV × (clave + valor) por
 * capa y token. Sin metadatos de atención devuelve 0 y el reparto reserva sólo
 * los buffers fijos.
 */
export function estimateKvCacheMb(profile: GgufProfile | null, context: number): number {
  const layers = profile?.blockCount ?? 0;
  const heads = profile?.headCountKv ?? 0;
  const headDim =
    profile?.keyLength ??
    (profile?.embeddingLength && profile?.headCount ? profile.embeddingLength / profile.headCount : 0);
  const valueDim = profile?.valueLength ?? headDim;
  if (!layers || !heads || (!headDim && !valueDim) || !(context > 0)) return 0;
  const bytes = layers * heads * (headDim + valueDim) * context * KV_BYTES_PER_ELEMENT;
  return Math.round(bytes / 1024 ** 2);
}

/**
 * VRAM que ocupa un runtime ya cargado: capas densas, caché KV del contexto,
 * contexto CUDA y las capas de expertos que tiene en GPU. El reparto la suma a
 * la libre cuando ese proceso va a reiniciarse, para no proponer 0 capas contra
 * un modelo que se va a cerrar.
 */
export function estimateLoadedRuntimeVramMb(
  profile: GgufProfile,
  loaded: { context: number; cpuMoeLayers?: number }
): number {
  const expertLayers = Math.max(
    0,
    profile.expertLayerCount - Math.max(0, loaded.cpuMoeLayers ?? 0)
  );
  const perLayerMb =
    profile.expertLayerCount > 0
      ? (mb(profile.expertBytes) / profile.expertLayerCount) * EXPERT_LAYER_VRAM_OVERHEAD
      : 0;
  return Math.round(
    mb(profile.denseBytes) +
      estimateKvCacheMb(profile, loaded.context) +
      RUNTIME_VRAM_MB +
      expertLayers * perLayerMb
  );
}

/**
 * Tope de capas con expertos en GPU cuando el MoE no entra entero. Medido en la
 * RTX 5060 Ti con el GGUF de 48 capas a 8K: con 12 capas la VRAM ya no alcanza
 * para el grafo completo (prefill a 14 tok/s y la corrida no llega al decode) y
 * 9 es el mejor punto sin draft (+13,5 % sobre 8). Con draft cargado la VRAM
 * del modelo entra igual, así que el tope baja a 8 para dejarle su hueco. Un
 * MoE que entra completo en VRAM no se toca.
 */
const MAX_EXPERT_LAYERS_ON_GPU = 9;
const MAX_EXPERT_LAYERS_ON_GPU_WITH_DRAFT = 8;

/**
 * Aviso del tope de expertos en GPU. Explica tanto el caso en que recorta capas
 * como el que llega justo al tope; `null` cuando no aplica. Los números salen
 * del tope, no del texto: si cambia la medición, cambia el aviso.
 */
function expertLayerNotice(input: {
  cap: number;
  draft: boolean;
  capped: boolean;
  layers: number;
  totalLayers: number;
}): string | null {
  const { cap, draft, capped, layers, totalLayers } = input;
  if (capped) {
    return (
      `Se acotan a ${cap} las capas con expertos en GPU aunque quepan más: ` +
      (draft
        ? `${cap + 1} capas dejan la VRAM justa y el draft no entra; con 12 el prefill cae a 14 tok/s.`
        : `con 12 el prefill cae a 14 tok/s y la corrida no llega al decode; ${cap} es el mejor punto medido a 8K.`)
    );
  }
  if (layers !== cap || layers >= totalLayers) return null;
  return draft
    ? `Con draft el reparto se detiene en ${cap} capas de expertos en GPU: ${cap + 1} dejan la VRAM justa y el draft no entra.`
    : `${cap} capas de expertos en GPU es el tope medido a 8K (+13,5 % sobre ${cap - 1}): la siguiente deja la VRAM justa y con draft el tope baja a ${cap - 1}.`;
}

/**
 * Capas de expertos que caben en la GPU una vez reservadas las densas, la caché
 * KV del contexto, el contexto CUDA y la reserva del sistema. Un MoE que no
 * entra en RAM también usa la VRAM así: mandarlo entero a CPU dejaba media GPU
 * sin uso y la mitad de los tokens por segundo que con 8 capas de expertos
 * dentro. Si el hueco da para más de `cap`, se acota y `capped` avisa.
 */
function moeExpertLayersOnGpu(input: {
  profile: GgufProfile;
  expertLayers: number;
  vramMb: number | undefined;
  context: number;
  /** Tope aplicable a esta corrida: cambia si el draft está configurado. */
  cap: number;
  /** Reserva que se deja libre: 2,5 GB con draft, 1,5 GB sin él. */
  reserveMb: number;
}): { layers: number; capped: boolean } {
  const { profile, expertLayers, vramMb, context, cap, reserveMb } = input;
  if (!vramMb || vramMb <= 0 || expertLayers <= 0) return { layers: 0, capped: false };
  const perLayerMb = (mb(profile.expertBytes) / expertLayers) * EXPERT_LAYER_VRAM_OVERHEAD;
  if (!(perLayerMb > 0)) return { layers: expertLayers, capped: false };
  const budgetMb =
    vramMb -
    reserveMb -
    RUNTIME_VRAM_MB -
    estimateKvCacheMb(profile, context) -
    mb(profile.denseBytes);
  const fits = Math.max(0, Math.min(expertLayers, Math.floor(budgetMb / perLayerMb)));
  // Si entra todo, no hay tope: el problema aparece cuando hay que repartir.
  if (fits >= expertLayers || fits <= cap) {
    return { layers: fits, capped: false };
  }
  return { layers: cap, capped: true };
}

/**
 * Deriva los ajustes del modelo y del hardware:
 *
 * - MoE: cada capa con expertos ocupa `expertBytes / expertLayerCount`. La VRAM
 *   útil (85 % menos 768 MB) paga primero las capas densas y después tantas
 *   capas de expertos como quepan; el resto va a RAM con `--n-cpu-moe`.
 * - Denso: si el GGUF no entra en VRAM, se reparten proporcionalmente las capas
 *   con `-ngl`.
 * - Sin VRAM detectada no se inventa el reparto: quedan los valores por defecto.
 */
export function proposeLocalRuntimeTuning(input: {
  profile: GgufProfile | null;
  hardware: LocalHardwareSnapshot;
  /**
   * Contexto pedido (panel o API). El reparto de expertos se deriva de él: el
   * KV de 8K ocupa un cuarto que el de 32K y esa VRAM paga capas en GPU.
   */
  context?: number;
  /**
   * VRAM que ocupa un runtime ya cargado y que quedará libre al reiniciarse. Sin
   * esto el reparto mide contra la VRAM libre con el modelo dentro y manda todas
   * las capas de expertos a RAM.
   */
  reclaimVramMb?: number;
  /**
   * Hay un draft configurado: ocupa VRAM en el mismo arranque, así que el tope
   * de expertos en GPU baja de 9 a 8 para no dejarlo sin hueco.
   */
  draft?: boolean;
}): LocalRuntimeProposal {
  const { profile, hardware } = input;
  const notes: string[] = [];
  const draft = Boolean(input.draft);
  const expertCap = draft ? MAX_EXPERT_LAYERS_ON_GPU_WITH_DRAFT : MAX_EXPERT_LAYERS_ON_GPU;
  // Sin draft el hueco lo puede pagar el reparto de expertos; con draft, no.
  const expertReserveMb = draft ? MOE_FREE_VRAM_MB : MOE_FREE_VRAM_MB_NO_DRAFT;
  const expertFreeGb = (expertReserveMb / 1024).toFixed(1).replace('.', ',');
  /** Añade el aviso del tope después del reparto, si aplica. */
  const pushExpertNotice = (layers: number, capped: boolean, totalLayers: number) => {
    const notice = expertLayerNotice({ cap: expertCap, draft, capped, layers, totalLayers });
    if (notice) notes.push(notice);
  };
  const measuredVramMb = hardware.vramFreeMb ?? hardware.vramTotalMb;
  const capacityVramMb = hardware.vramTotalMb ?? measuredVramMb;
  const reclaimVramMb = Math.max(0, Math.round(Number(input.reclaimVramMb) || 0));
  // El hueco del runtime se suma a la VRAM libre, sin pasar del total físico menos
  // la reserva del sistema: es una estimación, no una medida del proceso.
  const vramMb =
    measuredVramMb === undefined
      ? undefined
      : reclaimVramMb > 0
        ? Math.max(
            measuredVramMb,
            Math.min(
              measuredVramMb + reclaimVramMb,
              (capacityVramMb ?? measuredVramMb + reclaimVramMb) - VRAM_RESERVE_MB
            )
          )
        : measuredVramMb;
  if (reclaimVramMb > 0 && vramMb !== undefined) {
    notes.push(
      `El runtime cargado libera ~${reclaimVramMb} MB de VRAM al reiniciarse: el reparto cuenta ` +
        `${Math.round(vramMb)} MB disponibles.`
    );
  }
  const usableVramMb =
    vramMb && vramMb > 0
      ? Math.max(0, vramMb * (1 - VRAM_RESERVE_RATIO) - VRAM_RESERVE_MB)
      : undefined;

  // El contexto pedido manda sobre el del tramo de VRAM: si se arranca a 8K,
  // el reparto tiene que contar el KV de 8K y no el de 32K, o la GPU queda con
  // el hueco de una capa de expertos sin usar.
  const requestedContext = Math.round(Number(input.context) || 0);
  let context =
    requestedContext > 0 ? requestedContext : contextFor(capacityVramMb, hardware.ramTotalGb);
  if (profile?.contextLength && context > profile.contextLength) {
    context = profile.contextLength;
    notes.push(`Contexto acotado a ${profile.contextLength} tokens, el máximo que declara el GGUF.`);
  }

  let gpuLayers = 99;
  let cpuMoeLayers: number | undefined;
  /**
   * Los expertos no caben en RAM: el runtime los lee del GGUF por mmap cuando
   * hacen falta. Es el modo con el que se sirve un MoE más grande que la
   * máquina; funciona, pero la velocidad pasa a depender del disco.
   */
  let streamingExperts = false;

  if (!profile) {
    notes.push('No se pudo leer la cabecera del GGUF: se mantienen los valores por defecto.');
  } else if (profile.moe && profile.expertLayerCount > 0) {
    const expertLayers = profile.expertLayerCount;
    notes.push(
      `MoE ${profile.architecture ?? ''}: ${profile.blockCount ?? expertLayers} capas, ${
        profile.expertCount ?? '?'
      } expertos${profile.expertsUsed ? ` (${profile.expertsUsed} activos)` : ''}.`.trim()
    );
    notes.push(`Expertos ${gb(profile.expertBytes)}; capas densas ${gb(profile.denseBytes)}.`);
    const expertGb = profile.expertBytes / 1024 ** 3;
    const ramTotalGb = hardware.ramTotalGb;
    streamingExperts =
      ramTotalGb !== undefined && expertGb > Math.max(0, ramTotalGb - RAM_RESERVE_GB);
    if (streamingExperts) {
      // Los expertos no caben en RAM: con mmap no se copian, se leen de la caché
      // de página o del disco. Pero mandarlos todos a CPU tiraba la VRAM que sí
      // hay: la que sobra tras densas, KV y la reserva del sistema se llena con
      // las capas de expertos que quepan y sólo el resto queda por mmap.
      gpuLayers = profile.blockCount ?? 99;
      context = Math.min(context, STREAMING_CONTEXT);
      const { layers: gpuExpertLayers, capped: cappedExpertLayers } = moeExpertLayersOnGpu({
        profile,
        expertLayers,
        vramMb,
        context,
        cap: expertCap,
        reserveMb: expertReserveMb,
      });
      cpuMoeLayers = expertLayers - gpuExpertLayers;
      const denseMb = mb(profile.denseBytes);
      notes.push(
        `Los expertos (${gb(profile.expertBytes)}) no caben en ${ramTotalGb} GB de RAM ` +
          `(quedan ~${roundGb(Math.max(0, Number(ramTotalGb) - RAM_RESERVE_GB))} GB tras reservar ${RAM_RESERVE_GB}): ` +
          'se sirven por mmap desde el GGUF y los que no están en la caché de página se leen del disco.'
      );
      notes.push(
        gpuExpertLayers > 0
          ? `Modo streaming: la VRAM paga las capas densas (${denseMb} MB) y el KV de ${context} tokens, y deja ~${expertFreeGb} GB libres; ` +
            `con ese hueco entran ${gpuExpertLayers} de ${expertLayers} capas de expertos en GPU y ` +
            `${cpuMoeLayers} quedan por mmap (--n-cpu-moe ${cpuMoeLayers}) y el contexto se acota a ${context} tokens. ` +
            'Los expertos en GPU evitan leer del disco esa parte, pero la velocidad sigue dependiendo del resto.'
          : `Modo streaming: la VRAM no alcanza para densas más una capa de expertos dejando ~${expertFreeGb} GB libres, ` +
            `así que los ${expertLayers} expertos de capa van a CPU (--n-cpu-moe ${expertLayers}) y el contexto ` +
            `se acota a ${context} tokens. La velocidad depende del disco y puede caer a pocos tokens por segundo.`
      );
      // El aviso del tope va después del reparto: primero los números, luego el porqué.
      pushExpertNotice(gpuExpertLayers, cappedExpertLayers, expertLayers);
    } else if (vramMb !== undefined && vramMb > 0) {
      gpuLayers = profile.blockCount ?? 99;
      const { layers: gpuExpertLayers, capped: cappedExpertLayers } = moeExpertLayersOnGpu({
        profile,
        expertLayers,
        vramMb,
        context,
        cap: expertCap,
        reserveMb: expertReserveMb,
      });
      cpuMoeLayers = Math.max(0, expertLayers - gpuExpertLayers);
      if (cpuMoeLayers > 0) {
        notes.push(
          `Con ${Math.round(vramMb)} MB de VRAM libre y ${context} tokens de contexto entran ` +
            `${gpuExpertLayers} de ${expertLayers} capas con expertos en GPU (densas, KV y contexto ` +
            `CUDA reservados, y ~${expertFreeGb} GB libres): se proponen ${cpuMoeLayers} en RAM ` +
            `(--n-cpu-moe ${cpuMoeLayers}).`
        );
      } else {
        notes.push(`El modelo entra completo en ${Math.round(vramMb)} MB de VRAM: no hace falta --n-cpu-moe.`);
      }
      // El aviso del tope va después del reparto: primero los números, luego el porqué.
      pushExpertNotice(gpuExpertLayers, cappedExpertLayers, expertLayers);
    } else {
      notes.push(
        'No se detectó VRAM (sin nvidia-smi): el reparto de expertos queda a mano; los valores por defecto no lo inventan.'
      );
    }
  } else if (usableVramMb !== undefined) {
    const layers = profile.blockCount ?? 99;
    const tensorMb = mb(profile.tensorBytes);
    if (tensorMb > usableVramMb) {
      gpuLayers = Math.max(0, Math.min(layers, Math.floor(layers * (usableVramMb / tensorMb))));
      notes.push(
        `El GGUF ocupa ${gb(profile.tensorBytes)} y hay ${Math.round(usableVramMb)} MB de VRAM: ` +
          `se proponen ${gpuLayers} de ${layers} capas en GPU.`
      );
    } else {
      notes.push(`El GGUF entra en VRAM (${gb(profile.tensorBytes)}): todas las capas a GPU.`);
    }
  }

  const proposed: LocalRuntimeProposedTuning = {
    context,
    gpuLayers,
    jinja: true,
    flashAttention: true,
    ...(cpuMoeLayers && cpuMoeLayers > 0 ? { cpuMoeLayers } : {}),
  };
  if (cpuMoeLayers && cpuMoeLayers > 0) {
    proposed.cacheTypeK = 'q8_0';
    proposed.cacheTypeV = 'q8_0';
    notes.push(
      streamingExperts
        ? 'Caché KV en q8_0: deja el hueco que ocupan las capas de expertos en la GPU.'
        : 'Caché KV en q8_0: con expertos en RAM es lo que sostiene el contexto propuesto.'
    );
  }
  if (hardware.gpuCount > 1) {
    proposed.tensorSplit = Array.from({ length: hardware.gpuCount }, () => '1').join(',');
    notes.push(`${hardware.gpuCount} GPU detectadas: reparto tensor-split ${proposed.tensorSplit}.`);
  }
  if (
    !streamingExperts &&
    hardware.ramTotalGb !== undefined &&
    profile &&
    profile.tensorBytes / 1024 ** 3 > hardware.ramTotalGb
  ) {
    notes.push(
      `El GGUF ocupa ${gb(profile.tensorBytes)} y la máquina tiene ${hardware.ramTotalGb} GB de RAM: puede no entrar completa.`
    );
  }

  return { proposed, notes, streaming: streamingExperts };
}
