/**
 * Propuesta de ajustes del runtime nativo: reparto de expertos MoE, contexto y
 * capas GPU derivados del GGUF y del hardware. Los números son deliberadamente
 * exactos para que un cambio de heurística se vea en el test.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { GgufProfile } from '../../src/lib/ggufProfile';
import {
  detectLocalHardware,
  estimateKvCacheMb,
  estimateLoadedRuntimeVramMb,
  mergeProposedTuning,
  proposeLocalRuntimeTuning,
} from '../../src/lib/localRuntimeProposal';

const GiB = 1024 ** 3;

function moeProfile(overrides: Partial<GgufProfile> = {}): GgufProfile {
  return {
    architecture: 'qwen3moe',
    blockCount: 48,
    expertCount: 128,
    expertsUsed: 8,
    contextLength: 262_144,
    tensorBytes: 20 * GiB,
    expertBytes: 18 * GiB,
    denseBytes: 2 * GiB,
    expertLayerCount: 48,
    moe: true,
    hasChatTemplate: true,
    ...overrides,
  };
}

function denseProfile(overrides: Partial<GgufProfile> = {}): GgufProfile {
  return {
    architecture: 'qwen3',
    blockCount: 48,
    contextLength: 32_768,
    tensorBytes: 40 * GiB,
    expertBytes: 0,
    denseBytes: 40 * GiB,
    expertLayerCount: 0,
    moe: false,
    hasChatTemplate: true,
    ...overrides,
  };
}

describe('propuesta de ajustes del runtime', () => {
  test('deriva --n-cpu-moe de los expertos por capa y la VRAM libre', () => {
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile(),
      hardware: {
        vramTotalMb: 12_288,
        vramFreeMb: 10_240,
        ramTotalGb: 64,
        gpuCount: 1,
      },
    });

    // 10 240 MB libres - 2 560 de margen - 650 de buffers CUDA - 2 048 de densas:
    // 4 982 MB para expertos; 384 MB por capa con 10 % de buffers -> 11 capas
    // caben, pero sin draft se acotan a 9 (con 12 el prefill se cae, §7.2)
    // -> 39 en RAM.
    expect(proposed.cpuMoeLayers).toBe(39);
    expect(proposed.gpuLayers).toBe(48);
    expect(proposed.context).toBe(32_768);
    expect(proposed.cacheTypeK).toBe('q8_0');
    expect(proposed.cacheTypeV).toBe('q8_0');
    expect(proposed.jinja).toBe(true);
    expect(proposed.flashAttention).toBe(true);
    expect(notes.join(' ')).toContain('--n-cpu-moe 39');
    expect(notes.join(' ')).toContain('Se acotan a 9 las capas con expertos en GPU');
  });

  test('acota en 9 las capas con expertos en GPU cuando el hueco da para más', () => {
    // GGUF real de 48 capas y 40 GiB de expertos en una tarjeta de 24 GB: el
    // hueco daría 17 capas, y la medición dice que 12 rompen el prefill.
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile({
        architecture: 'qwen4exp',
        expertCount: 512,
        expertsUsed: 10,
        tensorBytes: 44 * GiB,
        expertBytes: 40 * GiB,
        denseBytes: 4 * GiB,
        headCountKv: 2,
        keyLength: 256,
        valueLength: 256,
      }),
      hardware: { vramTotalMb: 24_576, vramFreeMb: 24_576, ramTotalGb: 64, gpuCount: 1 },
      context: 8_192,
    });

    expect(proposed.cpuMoeLayers).toBe(39);
    const text = notes.join(' ');
    expect(text).toContain('9 de 48 capas');
    expect(text).toContain('--n-cpu-moe 39');
    expect(text).toContain('Se acotan a 9 las capas con expertos en GPU');
  });

  test('con draft el tope baja a 8 capas y el aviso lo dice', () => {
    // El draft ocupa VRAM en el mismo arranque: 9 capas dejan la GPU sin hueco
    // para él, así que con draft se proponen 8 (40 en RAM).
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile({
        architecture: 'qwen4exp',
        expertCount: 512,
        expertsUsed: 10,
        tensorBytes: 44 * GiB,
        expertBytes: 40 * GiB,
        denseBytes: 4 * GiB,
        headCountKv: 2,
        keyLength: 256,
        valueLength: 256,
      }),
      hardware: { vramTotalMb: 16_311, vramFreeMb: 16_311, ramTotalGb: 64, gpuCount: 1 },
      context: 8_192,
      draft: true,
    });

    expect(proposed.cpuMoeLayers).toBe(40);
    const text = notes.join(' ');
    expect(text).toContain('8 de 48 capas');
    expect(text).toContain('--n-cpu-moe 40');
    expect(text).toContain('Se acotan a 8 las capas con expertos en GPU');
    expect(text).toContain('draft');
  });

  test('con draft y hueco justo para 8, el aviso explica por qué se detiene', () => {
    // GGUF real a 8K: el hueco da para 8 capas, que es el tope con draft. No se
    // recorta nada, pero el panel avisa igual.
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile({
        architecture: 'qwen4exp',
        expertCount: 512,
        expertsUsed: 10,
        tensorBytes: 44 * GiB,
        expertBytes: 40 * GiB,
        denseBytes: Math.round(3.8 * GiB),
        headCountKv: 2,
        keyLength: 256,
        valueLength: 256,
      }),
      hardware: { vramTotalMb: 16_311, vramFreeMb: 15_412, ramTotalGb: 64, gpuCount: 1 },
      context: 8_192,
      draft: true,
    });

    expect(proposed.cpuMoeLayers).toBe(40);
    const text = notes.join(' ');
    expect(text).toContain('8 de 48 capas');
    expect(text).toContain('Con draft el reparto se detiene en 8 capas de expertos en GPU');
  });

  test('un MoE más grande que la RAM arranca en streaming y llena la VRAM de expertos', () => {
    const { proposed, notes, streaming } = proposeLocalRuntimeTuning({
      profile: moeProfile({
        architecture: 'qwen4exp',
        expertCount: 512,
        expertsUsed: 10,
        tensorBytes: 90 * GiB,
        expertBytes: 86 * GiB,
        denseBytes: 4 * GiB,
      }),
      hardware: {
        vramTotalMb: 16_311,
        vramFreeMb: 16_311,
        ramTotalGb: 64,
        gpuCount: 1,
      },
    });

    // 86 GB de expertos no caben en 64 - 8 GB de RAM. La VRAM sí paga las
    // densas y, con ~2,5 GB libres, 4 de las 48 capas de expertos: el resto va
    // por mmap. Antes iban las 48 a CPU y se perdía la mitad de la GPU.
    expect(streaming).toBe(true);
    expect(proposed.cpuMoeLayers).toBe(44);
    expect(proposed.gpuLayers).toBe(48);
    expect(proposed.context).toBe(8_192);
    expect(proposed.cacheTypeK).toBe('q8_0');
    expect(proposed.cacheTypeV).toBe('q8_0');
    const text = notes.join(' ');
    expect(text).toContain('mmap');
    expect(text).toContain('Modo streaming');
    expect(text).toContain('4 de 48 capas de expertos en GPU');
    expect(text).toContain('--n-cpu-moe 44');
  });

  test('en streaming sin VRAM suficiente para densas deja todos los expertos en CPU', () => {
    const { proposed, notes, streaming } = proposeLocalRuntimeTuning({
      profile: moeProfile({
        architecture: 'qwen4exp',
        expertCount: 512,
        expertsUsed: 10,
        tensorBytes: 90 * GiB,
        expertBytes: 86 * GiB,
        denseBytes: 4 * GiB,
      }),
      hardware: { vramTotalMb: 4_096, vramFreeMb: 4_096, ramTotalGb: 64, gpuCount: 1 },
    });

    expect(streaming).toBe(true);
    expect(proposed.cpuMoeLayers).toBe(48);
    expect(notes.join(' ')).toContain('--n-cpu-moe 48');
  });

  test('en streaming sin VRAM detectada no inventa capas de expertos en GPU', () => {
    const { proposed, streaming } = proposeLocalRuntimeTuning({
      profile: moeProfile({
        architecture: 'qwen4exp',
        expertCount: 512,
        tensorBytes: 90 * GiB,
        expertBytes: 86 * GiB,
        denseBytes: 4 * GiB,
      }),
      hardware: { ramTotalGb: 64, gpuCount: 0 },
    });

    expect(streaming).toBe(true);
    expect(proposed.cpuMoeLayers).toBe(48);
  });

  test('un MoE que sí cabe en RAM no se trata como streaming', () => {
    const { proposed, notes, streaming } = proposeLocalRuntimeTuning({
      profile: moeProfile(),
      hardware: {
        vramTotalMb: 16_311,
        vramFreeMb: 16_311,
        ramTotalGb: 64,
        gpuCount: 1,
      },
    });

    expect(streaming).toBe(false);
    expect(proposed.cpuMoeLayers).toBeLessThan(48);
    // 16 GB de VRAM caen en el tier de 32K; el modo streaming acota más.
    expect(proposed.context).toBe(32_768);
    expect(notes.join(' ')).not.toContain('mmap');
  });

  test('no propone MoE en CPU cuando el modelo entra completo en VRAM', () => {
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile({
        tensorBytes: 6 * GiB,
        expertBytes: 5 * GiB,
        denseBytes: 1 * GiB,
      }),
      hardware: {
        vramTotalMb: 24_576,
        vramFreeMb: 24_576,
        ramTotalGb: 64,
        gpuCount: 1,
      },
    });

    expect(proposed.cpuMoeLayers).toBeUndefined();
    expect(proposed.cacheTypeK).toBeUndefined();
    expect(notes.join(' ')).toContain('no hace falta --n-cpu-moe');
  });

  test('reparte capas GPU en un modelo denso que no entra en VRAM', () => {
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: denseProfile(),
      hardware: {
        vramTotalMb: 8_192,
        vramFreeMb: 8_192,
        ramTotalGb: 64,
        gpuCount: 1,
      },
    });

    // 8 192 MB * 0,85 - 768 MB = 6 195 MB útiles sobre 40 960 MB: 7 de 48 capas.
    expect(proposed.gpuLayers).toBe(7);
    expect(proposed.cpuMoeLayers).toBeUndefined();
    expect(notes.join(' ')).toContain('7 de 48 capas');
  });

  test('acota el contexto a la ventana que declara el GGUF', () => {
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: denseProfile({ tensorBytes: 4 * GiB, denseBytes: 4 * GiB }),
      hardware: {
        vramTotalMb: 24_576,
        vramFreeMb: 24_576,
        ramTotalGb: 64,
        gpuCount: 1,
      },
    });

    expect(proposed.context).toBe(32_768);
    expect(notes.join(' ')).toContain('32768 tokens');
  });

  test('el reparto de expertos sigue al contexto pedido: 8K deja una capa más en GPU que 32K', () => {
    // Números del GGUF real servido en la RTX 5060 Ti: 40 GiB de expertos, 3,8
    // GiB densas, 48 capas y 15 412 MB libres.
    const profile = moeProfile({
      architecture: 'qwen4exp',
      expertCount: 512,
      expertsUsed: 10,
      tensorBytes: 44 * GiB,
      expertBytes: 40 * GiB,
      denseBytes: Math.round(3.8 * GiB),
      headCountKv: 2,
      keyLength: 256,
      valueLength: 256,
    });
    const hardware = { vramTotalMb: 16_311, vramFreeMb: 15_412, ramTotalGb: 64, gpuCount: 1 };

    const wide = proposeLocalRuntimeTuning({ profile, hardware });
    expect(wide.proposed.context).toBe(32_768);
    expect(wide.proposed.cpuMoeLayers).toBe(40);
    expect(wide.notes.join(' ')).toContain('8 de 48 capas');

    // Con 8K el KV baja de 1 632 a 408 MB y esa VRAM paga otra capa de expertos.
    const narrow = proposeLocalRuntimeTuning({ profile, hardware, context: 8_192 });
    expect(narrow.proposed.context).toBe(8_192);
    expect(narrow.proposed.cpuMoeLayers).toBe(39);
    expect(narrow.proposed.gpuLayers).toBe(48);
    expect(narrow.proposed.cacheTypeK).toBe('q8_0');
    const text = narrow.notes.join(' ');
    expect(text).toContain('9 de 48 capas');
    expect(text).toContain('8192 tokens de contexto');
    expect(text).toContain('--n-cpu-moe 39');
    // El hueco da justo para el tope: el panel lo avisa aunque no recorte nada.
    expect(text).toContain('9 capas de expertos en GPU es el tope medido a 8K');
  });

  test('devuelve al reparto la VRAM que libera el runtime cargado', () => {
    // GGUF real servido en la RTX 5060 Ti: 40 GiB de expertos, 3,8 GiB densas,
    // 48 capas y 15 412 MB libres en reposo.
    const profile = moeProfile({
      architecture: 'qwen4exp',
      expertCount: 512,
      expertsUsed: 10,
      tensorBytes: 44 * GiB,
      expertBytes: 40 * GiB,
      denseBytes: Math.round(3.8 * GiB),
      headCountKv: 2,
      keyLength: 256,
      valueLength: 256,
    });
    // Con el modelo cargado sólo quedan 3 248 MB libres.
    const hardware = { vramTotalMb: 16_311, vramFreeMb: 3_248, ramTotalGb: 64, gpuCount: 1 };

    const loaded = proposeLocalRuntimeTuning({ profile, hardware, context: 8_192 });
    expect(loaded.proposed.cpuMoeLayers).toBe(48);

    // El runtime (8K, 8 capas en GPU) libera ~12,4 GB al reiniciarse: densas 3 891
    // + KV 408 + buffers 650 + 8 × 939 MB.
    const reclaim = estimateLoadedRuntimeVramMb(profile, { context: 8_192, cpuMoeLayers: 40 });
    expect(reclaim).toBe(12_458);

    const next = proposeLocalRuntimeTuning({
      profile,
      hardware,
      context: 8_192,
      reclaimVramMb: reclaim,
    });
    expect(next.proposed.cpuMoeLayers).toBe(39);
    expect(next.notes.join(' ')).toContain('libera ~12458 MB');
  });

  test('acota el contexto pedido a la ventana que declara el GGUF', () => {
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile({ contextLength: 16_384 }),
      hardware: { vramTotalMb: 16_311, vramFreeMb: 15_412, ramTotalGb: 64, gpuCount: 1 },
      context: 32_768,
    });

    expect(proposed.context).toBe(16_384);
    expect(notes.join(' ')).toContain('16384 tokens');
  });

  test('estima la caché KV del contexto con las cabezas del GGUF', () => {
    // 48 capas × 2 cabezas KV × (256 + 256) bytes × 8 192 tokens en q8_0.
    const profile = moeProfile({
      embeddingLength: 2_560,
      headCount: 24,
      headCountKv: 2,
      keyLength: 256,
    });

    expect(estimateKvCacheMb(profile, 8_192)).toBe(408);
    expect(estimateKvCacheMb(profile, 32_768)).toBe(1_632);
    // Sin key_length se usa embedding_length / head_count.
    expect(
      estimateKvCacheMb(
        moeProfile({ embeddingLength: 2_560, headCount: 24, headCountKv: 2 }),
        8_192
      )
    ).toBe(170);
    // Sin metadatos de atención no se inventa una caché.
    expect(estimateKvCacheMb(moeProfile(), 32_768)).toBe(0);
  });

  test('sin VRAM detectada no inventa el reparto de expertos', () => {
    const { proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile(),
      hardware: { ramTotalGb: 32, gpuCount: 0 },
    });

    expect(proposed.cpuMoeLayers).toBeUndefined();
    expect(proposed.gpuLayers).toBe(99);
    expect(proposed.context).toBe(8_192);
    expect(notes.join(' ')).toContain('No se detectó VRAM');
  });

  test('con dos GPU propone tensor-split repartido', () => {
    const { proposed } = proposeLocalRuntimeTuning({
      profile: moeProfile(),
      hardware: {
        vramTotalMb: 49_152,
        vramFreeMb: 40_000,
        ramTotalGb: 64,
        gpuCount: 2,
      },
    });

    expect(proposed.tensorSplit).toBe('1,1');
  });
});

describe('ajustes del arranque automático', () => {
  const proposed = {
    context: 32_768,
    gpuLayers: 48,
    jinja: true,
    flashAttention: true,
    cpuMoeLayers: 33,
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
  };

  test('el reparto MoE sale del modelo, no del último set guardado', () => {
    const merged = mergeProposedTuning(
      { jinja: false, flashAttention: true, cpuMoeLayers: 7, cacheTypeK: 'f16' },
      proposed
    );

    expect(merged.cpuMoeLayers).toBe(33);
    expect(merged.cacheTypeK).toBe('q8_0');
    // Las preferencias guardadas sí mandan sobre la propuesta.
    expect(merged.jinja).toBe(false);
    expect(merged.flashAttention).toBe(true);
  });

  test('si el modelo no es MoE cae al valor guardado', () => {
    const merged = mergeProposedTuning(
      { cpuMoeLayers: 5 },
      { context: 8_192, gpuLayers: 99, jinja: true, flashAttention: true }
    );

    expect(merged.cpuMoeLayers).toBe(5);
  });

  test('no pide caché KV cuantizada con flash-attn apagado', () => {
    const merged = mergeProposedTuning({ flashAttention: false }, proposed);

    expect(merged.flashAttention).toBe(false);
    expect(merged.cacheTypeK).toBeUndefined();
    expect(merged.cacheTypeV).toBeUndefined();
    expect(merged.cpuMoeLayers).toBe(33);
  });
});

describe('seam de RAM para ejercitar el modo streaming', () => {
  afterEach(() => vi.unstubAllEnvs());

  test('simula una máquina de 32 GB y propone streaming a 8K con expertos en GPU', () => {
    vi.stubEnv('COMMANDER_LOCAL_RAM_GB', '32');
    const hardware = detectLocalHardware({
      exec: () => 'NVIDIA GeForce RTX 5060 Ti, 16311, 15468\n',
    });

    expect(hardware.ramTotalGb).toBe(32);
    const { streaming, proposed, notes } = proposeLocalRuntimeTuning({
      profile: moeProfile({ expertBytes: 40 * GiB, denseBytes: 4 * GiB, tensorBytes: 44 * GiB }),
      hardware,
    });

    // 40 GB de expertos no caben en 32 - 8 GB de RAM: mmap, contexto 8K y 9 de
    // 48 capas en GPU (15 468 - 1 500 - 650 - 4 096 = 9 222 MB / 939 MB capa).
    expect(streaming).toBe(true);
    expect(proposed.context).toBe(8_192);
    expect(proposed.cpuMoeLayers).toBe(39);
    expect(notes.join(' ')).toContain('9 de 48 capas de expertos en GPU');
  });

  test('la memoria inyectada gana sobre la simulación', () => {
    vi.stubEnv('COMMANDER_LOCAL_RAM_GB', '32');
    expect(
      detectLocalHardware({ exec: () => '', totalmem: () => 64 * GiB }).ramTotalGb
    ).toBe(64);
  });
});

describe('detección de hardware', () => {
  test('suma la VRAM de todas las GPU que reporta nvidia-smi', () => {
    const snapshot = detectLocalHardware({
      exec: () =>
        'NVIDIA GeForce RTX 4090, 24576, 20000\nNVIDIA GeForce RTX 4090, 24576, 18000\n',
      totalmem: () => 64 * GiB,
    });

    expect(snapshot.gpuCount).toBe(2);
    expect(snapshot.vramTotalMb).toBe(49_152);
    expect(snapshot.vramFreeMb).toBe(38_000);
    expect(snapshot.gpuName).toContain('4090');
    expect(snapshot.ramTotalGb).toBe(64);
  });

  test('lee la VRAM en uso, que dice cuánta libera el runtime cargado', () => {
    const snapshot = detectLocalHardware({
      exec: () => 'NVIDIA GeForce RTX 5060 Ti, 16311, 12805, 3248\n',
      totalmem: () => 64 * GiB,
    });

    expect(snapshot.vramTotalMb).toBe(16_311);
    expect(snapshot.vramUsedMb).toBe(12_805);
    expect(snapshot.vramFreeMb).toBe(3_248);
  });

  test('sin memory.used la VRAM en uso queda desconocida y se conserva la libre', () => {
    const snapshot = detectLocalHardware({
      exec: () => 'NVIDIA GeForce RTX 5060 Ti, 16311, 15468\n',
      totalmem: () => 64 * GiB,
    });

    expect(snapshot.vramUsedMb).toBeUndefined();
    expect(snapshot.vramFreeMb).toBe(15_468);
  });

  test('sin nvidia-smi deja la VRAM desconocida y conserva la RAM', () => {
    const snapshot = detectLocalHardware({
      exec: () => {
        throw new Error('ENOENT');
      },
      totalmem: () => 32 * GiB,
    });

    expect(snapshot.gpuCount).toBe(0);
    expect(snapshot.vramTotalMb).toBeUndefined();
    expect(snapshot.ramTotalGb).toBe(32);
  });
});
