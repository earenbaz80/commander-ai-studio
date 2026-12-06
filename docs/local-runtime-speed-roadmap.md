# Runtime local — roadmap de velocidad (paridad con Strata)

> **Objetivo:** acercar el motor propio de Commander (llama.cpp build 12375 +
> GGUF IQ3_XXS de Qwen3.8-Flash-Next) a lo que Strata logra en esta misma
> máquina, sin depender de Strata como proveedor.

## 1. Punto de partida medido

Datos de Strata tomados de su instalación (`Strata\launch\*.engine.log`,
`Roaming\Strata\presets\history.jsonl`, `Local\Strata\runtime\app-1.server.log`),
mismo equipo (RTX 5060 Ti 16 GB, 64 GB RAM, i7-11700F).

| Medición | Strata (IQ3_S) | Commander (IQ3_XXS) |
|---|---|---|
| Decode de benchmark, 32K | 38,2 tok/s mediana (33–58) | 11,3–12,1 tok/s |
| Decode de benchmark, 128K | 33,8–38,3 tok/s | ~9,8 tok/s |
| Chat caliente, 32K | 56,8–84,3 tok/s | 11–12 tok/s |
| Prefill corto (1,3–1,6K) | 820–973 tok/s (pp4k) | 35–40 tok/s |
| Acierto de caché de expertos | 68–93 % | no existe (100 % CPU) |
| Drafts aceptados | 62–100 % | no existe |
| RSS pico | ~50 GB | no medido |

La diferencia no está en el tiempo por paso: el paso de Strata ronda
**60–110 ms** (282 tokens en 5,03 s, ~6 tokens por paso) frente a nuestros
**85–89 ms por token**. La velocidad sale de **aceptar 4–6 tokens por paso**
(especulación) con el paso estable gracias a su caché de expertos.

Lo que Strata descartó en su autotune, para no repetirlo: `--kv-resident 64K`
(−9,8 %), pin por necesidad (−9,5 %), hilo de control en el último núcleo
(−5,7 %) y `--kv-grow` (neutro).

## 2. Fase 1 — especulación real y KV entre turnos

**Hipótesis:** con aceptación 60–85 % y pasos de ~90 ms, el decode llega a
25–40 tok/s. Es la palanca más grande después de Fase 0.

- [ ] Medir aceptación y tok/s por tipo de tarea (código, JSON, prosa).
- [x] Aparcar/restaurar el KV entre turnos (`--slot-save-path`) para que un
      turno del agente no vuelva a prefilar 1,3–1,6K tokens.
- [ ] Panel: mostrar tokens/paso y aceptación (lo que hace visible la mejora).

**Criterio de salida:** ≥25 tok/s sostenidos en código con aceptación ≥60 %, y
prefill reutilizado ≥90 % en turnos consecutivos.

### 2.1. Resultado del aparcado de KV (2026-12-06)

Implementado: `slotSavePath` en los ajustes del runtime (`--slot-save-path`),
creación de la carpeta al arrancar, y `saveSlot`/`restoreSlot` sobre
`POST /slots/0?action=save|restore`, expuestos como
`POST /api/local-models/runtime/slot/save|restore`. El nombre de archivo se
aplana (`../x` → `x`) y se rechaza cualquier cosa que no sea letras, números,
`. _ -`.

Medición con 8K, prompt de ~1 113 tokens y el mismo bench de código:

| Caso | Prompt tokens | Computados | Reutilizado | Prefill |
|---|---:|---:|---:|---:|
| T1, primer turno | 1 113 | 1 113 | 0 % | 70,7 tok/s |
| T2, turno consecutivo | 1 163 | 27 | **97,7 %** | 15,9 tok/s |
| Filler con otro prefijo | 27 | 27 | 0 % | 19 tok/s |
| T3 tras reiniciar, sin restaurar | 1 211 | 1 211 | 0 % | 66,4 tok/s |
| T3 tras restaurar `conv2.bin` | 1 211 | 25 | **97,9 %** | 17,3 tok/s |

Costes medidos: `save` 954 ms y 806,5 MB por conversación de 1 186 tokens (el
archivo guarda el buffer de 8K completo); `restore` 997 ms.

Conclusiones:

- En turnos consecutivos el prefijo ya se reutiliza solo (`cache_prompt`):
  97,7 %. El slot no aporta ahí.
- El filler no expulsa el prefijo: llama.cpp mantiene slots inactivos en RAM.
  Por eso el valor del aparcado aparece **al reiniciar o cambiar de modelo**:
  sin archivo se recomputan 1 211 tokens (~18 s a 66 tok/s); con `restore`
  quedan 25 tokens (~1,4 s), a cambio de ~1 s de restauración.
- A 8K cada conversación aparcada ocupa ~0,8 GB en disco; a 32K serían ~3 GB.
  Conviene aparcar sólo conversaciones vivas y podar por antigüedad.
- Enganchado al bucle del chat: `src/lib/localKvSlots.ts` mapea modelo + system
  prompt + primer mensaje del usuario a `kv-<sha1>.bin`; `/api/local-models/stream`
  y `/api/local-models/generate` restauran antes del turno (una vez por proceso:
  dentro del mismo runtime `cache_prompt` ya reutiliza) y aparcan al cerrar. La
  poda conserva 10 archivos y 7 días.

### 2.2. Latencia de un turno tras reiniciar (2026-12-06)

Medido por el endpoint real del chat (`POST /api/local-models/stream`), 8K,
1149–1214 tokens de prompt y 24 de salida:

| Turno | Latencia |
|---|---:|
| T1, primer turno (prefila todo) | 20,17 s |
| T2, turno consecutivo | 4,90 s |
| Control tras reiniciar, sin slot | **18,97 s** |
| Mismo turno tras reiniciar, con restore | **6,15 s** |

El restore ahorra ~13 s por primer turno tras un reinicio (incluye el ~1 s de
restauración). Efecto lateral: al reiniciar justo después de un turno, el
guardado asíncrono se cortaba a mitad y dejaba el archivo truncado (llama-server
devolvía 400 al restaurar). Corregido: `stop` y `start` esperan los aparcados en
vuelo, y el restore también. Los archivos medidos van de 19 a 491 MB según el
estado del slot; la poda acota el disco.

### 2.3. Coste del aparcado: umbral de tokens nuevos (2026-12-06)

Aparcar cada turno reescribía cientos de MB (491 MB con 1 149 tokens) sin que el
archivo aportara nada nuevo: `cache_prompt` ya reutiliza el prefijo dentro del
mismo runtime. Ahora `shouldParkKvSlot` sólo guarda si cambió el runtime o si el
slot creció al menos `KV_PARK_MIN_NEW_TOKENS` (512) tokens desde el último
guardado. Medido por el chat, 8K y 24 tokens de salida:

| Turno | Latencia | ¿Reescribió el slot? |
|---|---:|---|
| T1, primer turno (1 149 tok) | 18,36 s | sí, 491 MB |
| T2, consecutivo (1 175 tok) | 3,73 s | **no** (delta 26) |
| T3, +712 tokens nuevos (1 861 tok) | 8,53 s | sí, 1,09 GB |
| Control tras reiniciar, sin slot | **18,24 s** | — |
| T4 tras reiniciar, con restore (1 882 tok) | **5,27 s** | no (delta 21) |

El reinicio mantiene la ganancia (~13 s menos) y los turnos cortos dejan de
escribir. Coste residual: el tamaño crece ~0,6 MB por token, así que un slot de
8K ronda los 4,8 GB. La poda ahora acota también el total: `maxTotalBytes`
(`KV_SLOTS_MAX_TOTAL_BYTES`, 8 GiB por defecto) borra del archivo más viejo al
más nuevo, sin tocar nunca el reciente, así que el disco ocupado no pasa de
~8 GiB. El tope es configurable (`kvSlotsMaxBytes`, 256 MiB–1 TiB): se edita en
los ajustes del panel (TOPE KV en GB) y se aplica al siguiente guardado sin
reiniciar el motor, o se cambia en `.commander/local-runtime.json`. La línea de
estado del runtime muestra el valor vigente. Subir el umbral a 1 024 reduciría a
la mitad las escrituras a cambio de restaurar prefijos algo más viejos.
El tope se aplica en el acto: al guardarlo se poda con el valor nuevo y al
arrancar el server se poda con el tope guardado, sin esperar a otro aparcado.

## 3. Fase 2 — motor con caché de expertos (paridad real)

Esto es lo que hace Strata y **no se consigue con flags**: `--n-cpu-moe` es
estático por capa (hoy 7–8 de 48) y `-ot` sólo mueve tensores fijos.

- [ ] Conjunto caliente de expertos en VRAM (LRU) + perfil de routing aprendido
      del tráfico real (Strata guarda 24 576 pares en 196 KB y acierta 68–93 %).
- [ ] Sólo los expertos fallados cruzan PCIe; expertos completos residentes en
      RAM (41,7 GiB en Strata, 0 lecturas de archivo).
- [ ] Prefill por chunks de 8–32K sobre GPU (hoy 36 tok/s es el techo del camino
      CPU).
- [ ] Decidir motor: parche propio sobre llama.cpp o runtime aparte.

**Criterio de salida:** 30–45 tok/s de bench, 55–85 en caliente y prefill
≥800 tok/s, con RSS ≤55 GB. Es un proyecto de semanas/meses, no una sesión.

## 4. Fuera de alcance

- Usar Strata como proveedor para “llegar” sin mejorar el motor (sigue
  disponible como `strata-local`, pero no es el objetivo).
- Reescribir el reparto MoE actual: 7–8 capas a 8K/32K ya está medido y estable.
- Tocar el KV cuantizado o flash-attn: ya están en el punto bueno.

## 5. Bitácora

| Fecha | Cambio | Medición | Resultado |
|---|---|---|---|
| 2026-11 | Reparto por contexto (8 capas a 8K) | 72/128, 8K | 11,1–12,1 tok/s |
| 2026-11 | Reparto a 32K (7 capas) | 72/128, 32K | ~9,8 tok/s |
| 2026-12-06 | KV parking + restore | 1 113 tok, 8K | 97,7 % en turnos; 0 → 97,9 % tras reinicio |
| 2026-12-06 | KV enganchado al chat | 1 149 tok, 8K | turno tras reinicio: 6,15 s vs 18,97 s sin slot |
| 2026-12-06 | Umbral de aparcado (512 tok) | 1 149–1 882 tok, 8K | T2 sin reescritura; restore tras reinicio 5,27 s vs 18,24 s |
| 2026-12-06 | Tope de disco del aparcado | slots de 0,5–1,1 GB medidos | máximo ~8 GiB (`KV_SLOTS_MAX_TOTAL_BYTES`) |
