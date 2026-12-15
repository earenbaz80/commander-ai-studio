# Runtime local — roadmap de velocidad (paridad con Strata)

> **Estado:** Fase 0 cerrada el 2026-12-06 con resultado negativo (ver §2.1).
> Los flags quedan en el runtime para la Fase 1; `ngram-mod` no se usa.
> Fase 1 (MTP) probada ese mismo día: este GGUF no trae capas MTP (ver §3.1).
>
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

## 2. Fase 0 — flags y especulación sin draft (en curso)

**Hipótesis:** `--spec-type ngram-mod` (copia secuencias repetidas del contexto)
acelera código, JSON y tool calls sin cargar un modelo draft; subir `-ub` mejora
el prefill. Coste: cero modelos nuevos, sólo flags.

- [x] Runtime: `batchSize`, `ubatchSize`, `threads`, `specType`,
      `specNgramMatch` y `specNgramMax` validados, persistidos y con reinicio al
      cambiar (`sameTuning`).
- [x] Argumentos: `-b`, `-ub`, `-t`, `--spec-type`,
      `--spec-ngram-mod-n-match`, `--spec-ngram-mod-n-max`.
- [x] Medición A/B por la API del proyecto, mismo bench (72 de prompt, 128 de
      salida, temp 0,2) y un prompt de código/JSON:
      - base: `ngram` apagado, `-ub 512` (11,3 tok/s de referencia).
      - ngram: `specType=ngram-mod, specNgramMatch=24, specNgramMax=16`.
      - lote: `batchSize=2048, ubatchSize=1024` (y 2048 si la VRAM aguanta).
- [x] Decidir: se queda si el decode sube ≥1,3× en el prompt de código sin
      degradar prosa, y si el prefill sube ≥1,3×.
- [x] Panel sin cambios: la medición no los justifica.

### 2.1. Resultado (2026-12-06)

Mismo prompt de código (176–212 tokens), 128 tokens de salida, temp 0,2, 8K,
por la API del runtime (`POST /api/local-models/runtime/start` en un servidor de
prueba en 3299, con directorio de ajustes temporal).

| Configuración | Código (tok/s) | Prosa (tok/s) |
|---|---|---|
| Base, `-ub 512` | 10,2 / 11,9 | — |
| Base, `-ub 1024` | 10,3 / 10,4 | 9,9 |
| `ngram-mod` 24/16 (n-min 48 por defecto) | 11,2 | 11,7 |
| `ngram-mod` 8/16 con `n-min 8` | 6,1 / 6,7 | — |

Conclusión: `ngram-mod` no aporta en código real (+8 %, dentro del ruido) y con
ventana corta degrada ~40 %. El +48 % que apareció en la primera corrida era
texto de razonamiento (el modelo gastó los 128 tokens pensando), no la salida de
código. `-ub 1024` tampoco cambia el decode. El prefill corto (103–212 tokens)
sigue en 20–28 tok/s en todas las configuraciones: el techo está en el camino
CPU y en el tamaño del prompt, no en el lote.

Se descarta `ngram-mod` y no se expone nada en el panel. La palanca sigue siendo
tokens por paso (Fase 1), como predecía el análisis de Strata.

**Riesgo:** `ngram-mod` con ventanas de 48–64 (defaults) gasta más de lo que
ahorra; por eso se prueban 16–24. Si el modelo no soporta el tipo, el arranque
falla con el error de llama-server y se descarta el flag.

## 3. Fase 1 — especulación real y KV entre turnos

**Hipótesis:** con aceptación 60–85 % y pasos de ~90 ms, el decode llega a
25–40 tok/s. Es la palanca más grande después de Fase 0.

- [x] Comprobar si el GGUF trae cabezas MTP: arrancar con
      `--spec-type draft-mtp` y leer el log. Si no, `draft-simple` con un draft
      GGUF del mismo vocabulario (`--spec-draft-model`).
- [x] Medir aceptación y tok/s por tipo de tarea (código, JSON, prosa): JSON con
      la estructura a la vista 80,6 % y 10,00 tok/s contra 9,59 del baseline;
      JSON desde cero 63,7 % y 6,59 contra 9,83; código y prosa ~44 % (§3.7).
- [x] Aparcar/restaurar el KV entre turnos (`--slot-save-path`) para que un
      turno del agente no vuelva a prefilar 1,3–1,6K tokens.
- [x] Panel: mostrar tokens/paso y aceptación (lo que hace visible la mejora).
      La línea aparece sólo si el motor se inició con `--metrics`; el proceso ya
      cargado hay que reiniciarlo para que el flag aplique.

**Criterio de salida:** ≥25 tok/s sostenidos en código con aceptación ≥60 %, y
prefill reutilizado ≥90 % en turnos consecutivos.

### 3.1. Resultado MTP (2026-12-06)

`POST /api/local-models/runtime/start` con `specType: "draft-mtp"` arranca
llama-server pero el proceso muere al cargar:

```
common_speculative_init_result: creating MTP draft context against the target model '…IQ3_XXS-00001-of-00002.gguf'
llama_init_from_model: context type MTP requested but model doesn't contain MTP layers
common_speculative_init_result: failed to create MTP context
```

No hubo medición de aceptación ni de tok/s: el runtime devuelve 503 y no queda
servidor al que pedirle. Conclusión: **este GGUF no incluye las capas MTP** y
llama.cpp no las acepta como draft externo.

Existe la cabeza suelta en `G:\Nostroma Models\mtp\mtp-q2_0.gguf` (848 MB, 31
tensores `mtp.*`, expertos q2_0, extraída de los shards BF16). No sirve como
`--spec-draft-model`: es una cabeza, no un modelo completo, y el tipo MTP de
llama.cpp la busca dentro del modelo objetivo. Conectarla requiere soporte de
motor (lo que hace Strata con `--mtp`), no un flag.

Siguiente dentro de Fase 1, sin MTP: `draft-simple` con un GGUF completo del
mismo vocabulario (no hay ninguno en la máquina: `local_models` tiene Qwen2.5
0.5B/7B, vocabulario distinto) o seguir por el aparcado de KV entre turnos, que
no necesita draft.

### 3.2. Resultado del aparcado de KV (2026-12-06)

Implementado: `slotSavePath` en los ajustes del runtime (`--slot-save-path`),
creación de la carpeta al arrancar, y `saveSlot`/`restoreSlot` sobre
`POST /slots/0?action=save|restore`, expuestos como
`POST /api/local-models/runtime/slot/save|restore`. El nombre de archivo se
aplana (`../x` → `x`) y se rechaza cualquier cosa que no sea letras, números,
`. _ -`.

Sin `slotSavePath` configurado se usa `.commander/kv-slots`, junto a los ajustes
(o `kv-slots` junto al archivo si `COMMANDER_LOCAL_RUNTIME_SETTINGS` apunta a
otro sitio), así que el aparcado y su poda funcionan desde el primer arranque
sin editar el JSON a mano.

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

### 3.3. Latencia de un turno tras reiniciar (2026-12-06)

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

### 3.4. Coste del aparcado: umbral de tokens nuevos (2026-12-06)

Aparcar cada turno reescribía cientos de MB (491 MB con 1 149 tokens) sin que el
archivo aportara nada nuevo: `cache_prompt` ya reutiliza el prefijo dentro del
mismo runtime. Ahora `shouldParkKvSlot` sólo guarda si cambió el runtime o si el
slot creció al menos `KV_PARK_MIN_NEW_TOKENS` (1 024) tokens desde el último
guardado. Medido por el chat, 8K y 24 tokens de salida:

| Turno | Latencia | ¿Reescribió el slot? |
|---|---:|---|
| T1, primer turno (1 149 tok) | 18,36 s | sí, 491 MB |
| T2, consecutivo (1 175 tok) | 3,73 s | **no** (delta 26) |
| T3, +712 tokens nuevos (1 861 tok) | 8,53 s | sí, 1,09 GB |
| Control tras reiniciar, sin slot | **18,24 s** | — |
| T4 tras reiniciar, con restore (1 882 tok) | **5,27 s** | no (delta 21) |

El reinicio mantiene la ganancia (~13 s menos) y los turnos cortos dejan de
escribir. Coste residual: el tamaño crece 400–450 KB por token en redondo
(411 y 467 KB/tok en los dos saves de la tabla), así que un slot de 8K ocupa
3,3–3,7 GB y el tope de 8 GiB guarda dos conversaciones llenas.
La poda ahora acota también el total: `maxTotalBytes`
(`KV_SLOTS_MAX_TOTAL_BYTES`, 8 GiB por defecto) borra del archivo más viejo al
más nuevo y en la poda por tamaño no toca el más reciente. Es un objetivo de
poda, no un máximo garantizado: si el slot más reciente supera por sí solo el
tope, se conserva y el disco puede quedar por encima. El tope es configurable
(`kvSlotsMaxBytes`, 1 MiB–1 TiB): se edita en
los ajustes del panel (TOPE KV en GB) y se aplica al siguiente guardado sin
reiniciar el motor, o se cambia en `.commander/local-runtime.json`. La línea de
estado del runtime muestra el valor vigente. El umbral es 1 024 desde el 2026-12-09: un turno con menos de 1 024 tokens
nuevos no reescribe el slot, a cambio de restaurar prefijos algo más viejos.
Con el reinicio, el primer turno aparca por el cambio de pid si no hubo
restore. Si ese turno restauró, el slot queda marcado con el pid nuevo y el
siguiente no reescribe por cambio de proceso: en la medición de abajo el
restore devolvió 2 355 tokens en 710 ms y el turno siguiente, con delta 26, no
escribió el slot.

**Medición real con el umbral en 1 024 (2026-12-09).** IQ3_XXS a 8K, `-ngl 48`,
`--n-cpu-moe 48`, KV q8_0, sin draft, temp 0 y 24 tokens de salida, por
`POST /api/local-models/stream` en un servidor de prueba en 3301 con ajustes y
slots temporales. Los tamaños salen del archivo en disco y del `lastPark` que
publica `/api/local-models/runtime`, no de una cuenta por token:

| Turno | Prompt | Caché | Latencia | ¿Escribió? | Save |
|---|---:|---:|---:|---|---|
| T1 | 1 173 | 0 | 16,83 s | sí | 491 739 256 B (491,7 MB), 1 196 tok, 365 ms |
| T2 (+35) | 1 208 | 1 169 | 3,47 s | **no** (delta 36) | — (archivo intacto) |
| T3 (+1 124) | 2 332 | 1 204 | 10,39 s | sí | 1 100 911 744 B (1,10 GB), 2 355 tok, 815 ms |
| T4 tras reiniciar | 2 357 | 2 328 | **5,27 s** | **no** (delta 26) | restore 2 355 tok en **710 ms** |

- Escrituras: 2 de 3 turnos. Suma 1,59 GB escritos, pero en disco queda
  1,10 GB porque el segundo save reemplaza el mismo `kv-<sha1>.bin`.
- Tamaño por token: 411 KB/tok en T1 y 467 KB/tok en T3; el archivo sigue a los
  tokens del slot.
- Restore tras reiniciar: el turno reutilizó 2 328 de 2 357 tokens (98,8 %) y
  tardó 5,27 s contra 10,39 s de T3 y 16,83 s de T1. La ganancia sigue ahí.

El tope se aplica en el acto: al guardarlo se poda con el valor nuevo y al
arrancar el server se poda con el tope guardado, sin esperar a otro aparcado.
Esa poda usa la carpeta por defecto (`.commander/kv-slots`) cuando no hay
`slotSavePath`, así que el tope no queda inerte en una instalación nueva.

### 3.5. Identidad, metadatos, métricas y borrado del KV (2026-12-07)

Medido con Qwen2.5-7B-Instruct-Q4_K_M (4K, prompt de 35 tokens, temp 0) por
`POST /api/local-models/stream` en un servidor de prueba en 3299. No es el bench
de IQ3_XXS: sirve para el ciclo del KV, no para comparar tok/s.

| Caso | cachedTokens | Restore | Latencia |
|---|---:|---|---:|
| T1, primer turno | 0/35 | — | 278 ms |
| T2, mismo runtime | 34/35 | no (ya está en RAM) | 40 ms |
| T3 tras reiniciar, misma conversación | 34/35 | 37 tok, 6 ms | 58 ms |
| Otra conversación, mismo prompt | 34/35 (mismo prefijo) | no (no tenía archivo) | 41 ms |
| Volver a la primera conversación | 34/35 | 37 tok, 6 ms | 47 ms |

El save de ese slot: 37 tokens, 2 123 044 B (~2,1 MB) y 15–18 ms. El tamaño
sale de los tokens del slot y del modelo, no del contexto configurado: este 7B
ronda 57 KB por token, mientras que el IQ3_XXS de 48 capas medía 400–450 KB por
token (1 200 tokens ≈ 0,5 GB).

Identidad y metadatos:

- La clave es `modelo + system + primer mensaje + conversationId`; la pestaña
  manda su id estable y sin id se conserva la clave anterior. Dos chats que
  abren con el mismo mensaje dejan de compartir slot: en el smoke dieron
  `kv-11e1…` y `kv-6dde…` con el mismo prompt.
- Cada `.bin` lleva un `.json` con `model`, `tokens`, `pid` y `savedAt`. El
  restore descarta slots de otro modelo y usa esos tokens si llama-server no
  los informa; la poda los usa como valor.

Métricas y estado:

- `metrics.cachedTokens` y `metrics.computedTokens` salen de
  `usage.prompt_tokens_details.cached_tokens` y `timings` de llama-server (esta
  build los manda; `n_prompt_tokens_cache` del slot no servía como evidencia).
- `metrics.kvRestoredTokens` y `metrics.kvRestoreMs` describen el restore del
  turno, si lo hubo.
- `GET /api/local-models/runtime` agrega `kv`: carpeta, `slots {count, bytes}`,
  `active` y `lastRestore`/`lastPark` (tokens, bytes, ms, ok). El panel lo
  muestra en una línea dentro del estado del runtime.

Poda por valor y borrado:

- `pruneSlotFiles` ordena por tokens del slot (prefill ahorrado) y, a igualdad,
  por fecha; el recién aparcado nunca se tira y la poda por tamaño descarta
  primero el de menor valor. Sin metadatos queda el orden por mtime de antes.
- Los `.tmp` de saves abortados se borran pasado 1 h (`KV_SLOTS_STALE_TEMP_MS`)
  y los `.json` sin `.bin` se limpian en la misma pasada.
- `DELETE /api/local-models/runtime/kv/:file` borra un slot con sus metadatos;
  `DELETE /api/local-models/runtime/kv[?model=]` vacía todo o los de un modelo.
  Borrar un GGUF borra sus slots. El panel tiene “BORRAR KV” con confirmación y
  el aviso de que el KV aparcado guarda texto de la conversación en disco.
- Durabilidad: el save escribe a un `.tmp` y renombra al terminar (verificado
  en la app), `stop`/`start` esperan los saves en vuelo y un aborto no deja un
  `.bin` parcial con el nombre de la conversación.

### 3.6. Resultado de `draft-simple` con Qwen3.5-0.8B (2026-12-07)

Medido con `unsloth/Qwen3.5-0.8B-GGUF` en Q8_0 (811 843 840 B, sha256
`0ad885ff…b7a6c`) como `--spec-draft-model`, contra el IQ3_XXS y el mismo
comando base (8K, `--n-cpu-moe 48`, `-fa on`, KV q8_0, `-b 2048 -ub 512`,
`--parallel 1`), en 3299. Prompt recortado por el tokenizador a 198 tokens y
128 de salida con `ignore_eos` (sin forzarlo el modelo cortaba por EOS a los
16 tokens), temp 0,2, 4 corridas por caso. El draft carga sin tocar el reparto
del target: 25/25 capas en la GPU (764 MiB) y vocabulario compatible.

| Caso | Decode (mediana) | Corridas (tok/s) | Aceptación | Tokens por paso |
|---|---:|---|---:|---:|
| Baseline, sin draft | **9,85 tok/s** | 6,88 / 8,65 / 10,03 / 9,85 | — | 1,00 |
| `draft-simple`, n-max 3 (default) | 6,90 tok/s | 6,14 / 6,98 / 6,90 / 6,27 | 71,2 % (302/424) | 3,06–3,23 |
| `draft-simple`, n-max 1 | 7,62 tok/s | 6,81 / 7,62 / 8,25 / 5,77 | 81,3 % (205/252) | 2,00 |

La primera corrida del baseline (6,88) es la de arranque en frío y entra en la
mediana; las tres calientes dieron 8,65–10,03, el mismo rango que el baseline
histórico de 8,5. Ninguna configuración con draft se acerca a ese valor.

**Aceptación por posición.** El draft predice bien: con n-max 3 la tasa por
posición es 1,000 / 0,822 / 0,740, y con n-max 1 sube a 0,81–0,94. La segunda
y la tercera posición pierden una de cada cuatro propuestas, que es por qué
n-max 1 rinde más que n-max 3.

**Por qué verificar encarece el paso.** El draft en sí es barato (~14 ms por
token en GPU); el coste está en el paso de verificación del target. Un token
suelto cuesta ~101 ms, pero verificar 2 posiciones cuesta ~344 ms por paso
(1,6× por posición) y verificar 4 cuesta ~475–490 ms (1,1× por posición). Con
2,00 tokens aceptados por paso haría falta un paso de ≤203 ms para ganar, y
con 3,1 haría falta ≤315 ms; se está en 344 y ~480. La causa es el MoE en CPU:
cada posición nueva del lote activa expertos distintos y hay que traerlos de
RAM, así que el lote no amortiza el tráfico de pesos como lo haría un modelo
denso; el paso crece casi con las posiciones verificadas y no con los tokens
que sobreviven a la aceptación.

Conclusión: `draft-simple` con Qwen3.5-0.8B queda descartado en esta
configuración. La especulación sólo paga si el paso de verificación se acerca
al de un token, y eso depende de la caché de expertos (Fase 2), no del modelo
draft. El GGUF queda en `G:/Nostroma Models/models/draft/` sin usar.

**Control con el draft en CPU.** Para descartar que la caída viniera de la
contención de GPU se repitió el A/B en otra sesión, con el draft en CPU y su
control en GPU sobre el mismo prompt:

| Caso (misma sesión, mismo prompt) | Corridas (tok/s) | Mediana | Aceptación | Tokens por paso |
|---|---:|---:|---:|---:|
| Baseline, sin draft | 10,74 / 10,07 / 10,77 / 10,67 | **10,71 tok/s** | — | 1,00 |
| `draft-simple`, n-max 3, draft en GPU | 6,16 / 6,29 / 5,88 / 7,19 | 6,22 tok/s | 44,2 % (223/504) | 2,11–2,67 |
| `draft-simple`, n-max 3, draft en CPU (`-ngl 0`) | 4,62 / 5,09 / 4,93 / 6,03 | 5,01 tok/s | 43,7 % (220/503) | 2,14–2,64 |

Sacar el draft de la GPU no recupera nada: 5,01 tok/s contra 6,22 con el draft
en GPU (un 19 % menos) y un 53 % por debajo del baseline. La contención de GPU
queda descartada; la que aparece es de CPU, porque el draft corre en el mismo
procesador que las 48 capas MoE del target y le roba ciclos al paso de
verificación, además de costar ~73 ms por ronda contra ~18 ms en GPU. La
aceptación apenas cambia entre dispositivos (44,2 % contra 43,7 %), así que el
dispositivo no altera la calidad del draft, sólo su coste.

**Medición con el fixture versionado (2026-12-07).** El arnés vivía en el
directorio temporal y se perdió con una desconexión: al reescribirlo cambió el
texto del prompt y la aceptación pasó de 71,2 % a ~44 % sin que cambiara el
runtime. Ahora el banco y el prompt viven en el repo
(`scripts/bench-draft-simple.ts` y `scripts/fixtures/draft-bench-prompt.txt`,
con LF fijo en `.gitattributes`), así que el prompt es el mismo en cualquier
sesión y la aceptación se puede comparar.

| Caso (fixture, misma sesión) | Corridas (tok/s) | Mediana | Aceptación |
|---|---:|---:|---:|
| Baseline, sin draft | 9,99 / 9,83 / 9,46 / 9,31 | **9,64 tok/s** | — |
| `draft-simple`, n-max 3, draft en GPU | 3,62 / 6,28 / 5,19 / 7,06 | 5,74 tok/s | 44,2 % (223/504) |
| `draft-simple`, n-max 3, draft en CPU (`-ngl 0`) | 3,90 / 4,07 / 3,89 / 4,99 | 3,99 tok/s | 43,7 % (220/503) |

La aceptación se reprodujo exactamente, y no sólo el porcentaje: 223/504 y
220/503 son los mismos conteos que el control anterior, con el mismo hash de
los 198 tokens del prompt (`78982b34…`) en los tres casos. Eso confirma que la
tasa depende del prompt y no del estado de la máquina, y que el ~44 % no era un
artefacto del arnés reescrito. Los tok/s sí bajaron en los tres casos (baseline
9,64 contra 10,71; GPU 5,74 contra 6,22; CPU 3,99 contra 5,01), consistente con
una máquina más cargada, y con draft son volátiles (3,62–7,06 en GPU): el orden
se mantiene —la CPU queda un 30 % por debajo de la GPU— pero la métrica estable
para comparar sesiones es la aceptación.

**Número de referencia.** Con este fixture, la aceptación de `draft-simple` con
Qwen3.5-0.8B sobre este prompt es 44,2 % en GPU y 43,7 % en CPU. El 71,2 % y el
81,3 % de la primera tabla se midieron con un prompt que ya no existe y no se
pueden reproducir: quedan como registro de esa sesión, no como referencia.

### 3.7. Aceptación del draft por tipo de tarea (2026-12-07)

Mismo comando base y mismo draft en GPU (n-max 3), 8K, en 3299, con cuatro
fixtures versionados que el arnés recorta a 198 tokens y 128 de salida
(`ignore_eos`, temp 0,2, 4 corridas por caso): el de código de §3.6, uno que pide
un manifiesto JSON con la estructura a la vista, otro que pide un objeto JSON
desde cero (sin ejemplo ni plantilla en el prompt) y otro que pide prosa
explicativa. La aceptación sale de `draft_n` / `draft_n_accepted` del payload de
`/completion` y los tokens por
paso del delta de `n_decode_total` en `/metrics` (el motor se levanta con
`--metrics`, igual que el panel): no hay logs ni cuentas a mano en el medio.

| Tarea | Fixture (sha256) | Base (mediana) | Con draft (mediana) | Aceptación | Tokens por paso |
|---|---|---:|---:|---:|---:|
| Código | `78982b34…` | 9,62 tok/s | 6,20 tok/s | 44,2 % (223/504) | 1,77 |
| JSON con estructura | `57d216a8…` | 9,59 tok/s | **10,00 tok/s** | **80,6 % (332/412)** | 2,84 |
| JSON desde cero | `8c7b3588…` | 9,83 tok/s | 6,59 tok/s | 63,7 % (286/449) | 2,27 |
| Prosa | `988a90d1…` | 9,71 tok/s | 5,78 tok/s | 43,3 % (215/496) | 1,72 |

Corridas con draft: código 5,59 / 6,46 / 5,93 / 7,34; JSON con estructura 9,80 /
9,86 / 10,13 / 10,52; JSON desde cero 7,01 / 6,30 / 6,76 / 6,42; prosa 5,69 /
5,86 / 5,39 / 5,92. El baseline no se mueve con la tarea (9,59–9,83), y el caso
de código reprodujo los 223/504 de §3.6 con el mismo hash: la tasa depende del
prompt, no de la sesión.

**n-max 1 en los dos fixtures JSON (2026-12-07).** Con una sola propuesta por
ronda la aceptación por posición sube fuerte: **89,3 % (225/252)** en el JSON
sembrado y **86,1 % (217/252)** en el desde cero, contra 80,6 % y 63,7 % con
n-max 3. Pero `tok/paso` cae a 1,78 y 1,74 y el paso cuesta 217–234 ms en vez de
284–298, así que el producto baja: **8,13 tok/s** en el sembrado y **7,34** en el
desde cero. Aceptar más seguido no abarata la verificación: cada propuesta
aceptada sigue costando lo mismo, y ninguno de los dos casos supera los
**10,00 tok/s de n-max 3**, que queda como óptimo (n-max 4: 8,48; n-max 6: 6,11).

**Curva de n-max en el JSON sembrado (2026-12-07).** El tope de propuestas es un
techo, no una cantidad fija: con tope 2 el draft propone 1,56 tokens por ronda y
con tope 3 propone 2,29, y el log lo confirma con `acc per pos` de dos y tres
posiciones. Por eso el óptimo está en 3 y no en 2: con tope 3 se aceptan 1,84
tokens por paso contra 1,24 del tope 2, y esos 0,6 tokens extra cuestan menos de
83 ms de paso (254–279 contra 284–348), por debajo de los ~101 ms que costaría
generarlos sin draft. El tope 4
suma una posición que acierta 0,37–0,39 y el 6 se hunde.

| n-max | tok/s (mediana) | Aceptación | Tok/paso | Coste del paso |
|---:|---:|---:|---:|---:|
| 1 | 8,13 | 89,3 % (225/252) | 1,78 | 217 ms |
| 2 | 8,48 / 7,08 | 79,1 % (283/358) | 2,24 | 254–320 ms |
| **3** | **10,00 / 8,13** | 80,6 % (332/412) | **2,84** | 284–348 ms |
| 4 | 8,48 | 73,0 % (343/470) | 3,03 | 355 ms |
| 6 | 6,11 | 64,6 % (365/565) | 3,48 | 571 ms |

Dos corridas del mismo punto (n-max 3) dieron 10,00 y 8,13 tok/s con los mismos
332/412 aceptados: la aceptación se reproduce, el coste del paso no (284–298 ms
contra 348 ms), así que el tok/s absoluto se mueve ±20 % con la carga de la
máquina y `tok/paso` es la métrica estable. Con eso, 3 es el óptimo medido de la
curva (2,84 tok/paso, el máximo) y no una elección arbitraria.

El punto n-max 2 se re-midió el 2026-12-09 con el mismo fixture (`57d216a8…`,
198/128, 4 reps): los 283/358 y los 2,24 tok/paso salen idénticos a la corrida
anterior y el tok/s sube a **8,48** con un paso de 254–279 ms, dentro del ±20 %
que mueve la carga de la máquina. El óptimo no se corre: con tope 3 el paso
sigue rindiendo 2,84 tok/paso contra 2,24 del 2.

Conclusiones:

- El contenido cambia la aceptación, no el coste del paso: con draft el paso
  cuesta 217–340 ms según n-max y tarea, y 102–104 ms sin draft, así que los
  tok/s salen de `tok/paso × ~3`. Lo que decide es cuán predecible es la salida.
- JSON sólo paga cuando la estructura ya está a la vista: 80,6 % de aceptación y
  10,00 tok/s contra 9,59 del baseline (+4 %), casi el doble que código y prosa.
  Pedido desde cero, sin ejemplo en el prompt, la misma tarea baja a 63,7 % y
  6,59 tok/s contra 9,83 (−33 %): el draft acepta más que en código o prosa,
  pero no alcanza a pagar el paso de verificación.
- Con n-max 3, código, prosa y JSON desde cero se quedan entre 43 % y 64 % de
  aceptación, y el draft cuesta un 21–40 % de tok/s. El único caso que no pierde
  es el JSON con la estructura sembrada.
- El criterio sigue sin cumplirse: dos casos superan el 60 % de aceptación en
  JSON, pero el techo es paridad con el baseline —y sólo con la estructura
  sembrada—, no los ≥25 tok/s. La palanca sigue siendo el coste del paso de
  verificación (Fase 2), no la calidad del draft.

**Caveat.** El recorte a 198 tokens corta los fixtures a mitad de frase, como en
§3.6, así que mide el tipo de salida que induce el arranque del prompt y no la
consigna completa. En JSON eso pesa: con la estructura de ejemplo adentro el
modelo sólo la continúa (80,6 %), mientras que el fixture desde cero, sin
ejemplo ni plantilla, se queda en 63,7 % y pierde contra su baseline. Lo que se
sostiene es el orden, no el número absoluto: sembrar la estructura ayuda al
draft, y sin estructura JSON se acerca a código y prosa.

## 4. Fase 2 — motor con caché de expertos (paridad real)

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

## 5. Fuera de alcance

- Usar Strata como proveedor para “llegar” sin mejorar el motor (sigue
  disponible como `strata-local`, pero no es el objetivo).
- Reescribir el reparto MoE actual: 7–8 capas a 8K/32K ya está medido y estable.
- Tocar el KV cuantizado o flash-attn: ya están en el punto bueno.

## 6. Bitácora

| Fecha | Cambio | Medición | Resultado |
|---|---|---|---|
| 2026-11 | Reparto por contexto (8 capas a 8K) | 72/128, 8K | 11,1–12,1 tok/s |
| 2026-11 | Reparto a 32K (7 capas) | 72/128, 32K | ~9,8 tok/s |
| 2026-12-06 | Flags de Fase 0 en el runtime | 176–212 tok, código | medido en §2.1: `ngram-mod` y `-ub 1024` neutros, descartados |
| 2026-12-06 | `ngram-mod` 24/16 | 176 tok, código | 11,2 vs 10,4 base: descartado |
| 2026-12-06 | `ngram-mod` 8/16 n-min 8 | 176 tok, código | 6,1–6,7: descartado |
| 2026-12-06 | `-ub 1024` | 176 tok, código | 10,3 vs 10,2–11,9 base: neutro |
| 2026-12-06 | `draft-mtp` | — | 503: el GGUF no trae capas MTP |
| 2026-12-06 | KV parking + restore | 1 113 tok, 8K | 97,7 % en turnos; 0 → 97,9 % tras reinicio |
| 2026-12-06 | KV enganchado al chat | 1 149 tok, 8K | turno tras reinicio: 6,15 s vs 18,97 s sin slot |
| 2026-12-06 | Umbral de aparcado (512 tok) | 1 149–1 882 tok, 8K | T2 sin reescritura; restore tras reinicio 5,27 s vs 18,24 s |
| 2026-12-06 | Tope de disco del aparcado | slots de 0,5–1,1 GB medidos | objetivo ~8 GiB (`KV_SLOTS_MAX_TOTAL_BYTES`); el reciente se conserva |
| 2026-12-07 | Identidad por conversación + metadatos | mismo prompt, dos pestañas | slots distintos (`kv-11e1…`, `kv-6dde…`); switch restaura (37 tok, 6 ms) |
| 2026-12-07 | Métricas de KV y estado `kv` | 4K, 35 tok | `cachedTokens` 0 → 34/35; save 2,1 MB en 15–18 ms; restore 6 ms |
| 2026-12-07 | Poda por valor, `.tmp` viejos y borrado | slots de prueba | borrar uno/todos/modelo; sin `.bin` parcial con el save atómico |
| 2026-12-07 | `draft-simple` con Qwen3.5-0.8B Q8_0 | 198/128, 8K | 71,2 % con 6,90 tok/s y 81,3 % con 7,62 vs 9,85 base: descartado, verificar posiciones cuesta más de lo que ahorra |
| 2026-12-07 | Panel: tok/paso y aceptación del draft | `/metrics` tras un turno: 64 predichos, `n_decode_total` 31, 57 draft y 35 aceptados | 2,06 tok/paso y 61,4 % en la línea del panel; sin `--metrics` la lectura degrada a nulo y la línea no se muestra |
| 2026-12-07 | Aceptación del draft por tipo de tarea | 198/128, tres fixtures | JSON 80,6 % / 10,00 tok/s vs 9,59 base; código 44,2 % / 6,20 y prosa 43,3 % / 5,78: sólo JSON no pierde |
| 2026-12-07 | JSON desde cero, sin estructura sembrada | 198/128, fixture nuevo | 63,7 % / 6,59 tok/s vs 9,83 base: el 80,6 % era completar una estructura visible, no generar una |
| 2026-12-07 | JSON sembrado con n-max 4 y 6 | 198/128, 4 corridas | 8,48 tok/s (73,0 %) y 6,11 (64,6 %) contra 10,00 de n-max 3: el óptimo es 3 |
| 2026-12-07 | Presupuesto de Fase 2 desde el GGUF | cabecera de los dos shards | 919 MiB por token (799 de expertos + 120 de router) → 9,5 GB/s; RAM a 3200 y gather nativo de 16,4 GB/s |
| 2026-12-07 | JSON sembrado y desde cero con n-max 1 | 198/128, 4 corridas cada uno | 89,3 % / 8,13 tok/s y 86,1 % / 7,34: la aceptación por posición sube pero no supera los 10,00 de n-max 3 |
| 2026-12-08 | Colocación de expertos e hilos (`--n-cpu-moe`, `-t`) | 198/128, JSON sembrado, n-max 3 | 48 capas y `-t` 8 → 9,04 tok/s; 40 capas (8 en VRAM) 8,30 con buffers fríos; 36 capas 2,96 por desborde de VRAM; `-t` 6 7,42 y `-t` 16 5,08: a 198 tokens el offload no da ganancia (ver la fila siguiente) |
| 2026-12-08 | Barrido de offload a secuencia de 8K | 8192 tok, sin draft, 3 reps | 48 capas 12,54 tok/s; 40 capas (8 en VRAM) 15,16 (+21 %, −1,8 ms por capa); 36 y 32 no terminan (prefill a 14 tok/s): la conclusión de §7.2 valía para el prompt de 198 tok |
| 2026-12-08 | Perfil del paso y presupuesto de §7 | `llama-bench` ubatch/hilos/contexto + 2K/4K/8K sin draft | 80,8 ms y **11,9 GB/s efectivos** (no 101,5 ms ni 9,5 GB/s); stream 57,3 ms (919 MiB, 16,9 GB/s) sobre el gather de 16,4; cómputo y latencia 25,5 ms; offload: +6,5 % a 64 tok, +22 % a 2K, +15 % a 4K, +21 % a 8K |
| 2026-12-09 | n-max 2 del JSON sembrado, re-medido | 198/128, fixture `57d216a8…`, 4 reps | 8,48 tok/s, 79,1 % (283/358), 2,24 tok/paso, paso 254–279 ms: la aceptación y los tok/paso repiten; el tok/s viejo (7,08) estaba bajo por carga |
| 2026-12-09 | Counts de §8 con el corpus sin roadmap | `imatrix:counts`, 8 archivos, 14 bloques de 2048, sha256 `16244fcf…c3344` | 28 672 tokens por capa (286 720 asignaciones); k@68 % mediana **84** (min 27, max 186); top 29 % cubre 86,5 %; capa 0 60,3 % con 149 |
| 2026-12-09 | Reparto de VRAM por capa (paso 1) | counts de §8, 7 152 expertos, óptimo por uso | 149/capa cubre 84,7 % global; el óptimo a los mismos 11,63 GiB cubre 85,9 % (+1,2 pt, ~0,6 ms/token): el sesgo por capa no paga un asignador propio |
| 2026-12-09 | Brecha con el gather (paso 2) | `llama-bench` tg 32, 48 capas MoE en CPU, ablaciones de hilos, prof., ubatch, fa, carga y offload | 11,3–14,6 tok/s según página caliente; paso caliente 68,5 ms = 14,1 GB/s, el mejor caso observado; offload 1,0–1,1 ms/capa; 16K en 12,6: sin banda perdida |
| 2026-12-09 | Localidad temporal entre turnos (paso 1) | corpus de §8 partido en 6 turnos, `imatrix:counts`, 4 096 tok/capa por turno | caché del turno anterior retiene 81,3 %; perfil acumulado 84,5 %, estático 84,0 %, oráculo 86,2 %; Jaccard 69 %: la localidad existe pero adaptar por turno gana 0,5 pt, el paso 1 se cierra con la caché estática |
| 2026-12-09 | Caché con el prefijo repetido (paso 1) | 6 turnos acumulados, `imatrix:counts`, 2·t bloques de 2048 | con el prefijo del turno anterior, la caché caliente retiene **85,6 % del turno completo** y **83,1 % del mensaje nuevo**, contra 81,3 % sin prefijo; Jaccard 91,5 % (antes 69 %): repetir el prefijo sube el hit rate y el techo pasa a ser el presupuesto de 149 expertos |
| 2026-12-09 | Mezcla de cuantización por tensor (paso 3) | `quant:budget`: `llama-quantize --dry-run` con los 1 224 tensores fijados a su tipo de origen | bytes/token −21,9 % (gate/up IQ2_XXS) a −32,1 % (IQ1_S) con down en Q2_0; archivo −14,3 a −20,9 %; atención ya en IQ4 y 0 bytes/token; down no admite bloque 256 (640 columnas); falta fuente BF16 para el eval |
| 2026-12-10 | Mezcla IQ2_XXS/Q2_0 cuantizada y medida | `llama-quantize` con imatrix + `llama-bench` 8K, 3 reps, 48 capas en CPU, 2 corridas del mismo archivo | 65 003 374 944 B; primera corrida 3,61 tok/s (4,02/3,84/2,96) y segunda 11,17 (10,35/11,52/11,63), contra 9,58 del actual en esa sesión: el 4,06 atribuido al tipo era el page cache frío |
| 2026-12-10 | Mezcla IQ1_S/Q2_0 cuantizada para confirmar los bytes (paso 3) | `llama-quantize` con imatrix y `mix-iq1s.txt`, 60,9 min | 59 970 210 144 B (57 192,0 MiB, +0,02 % sobre el dry-run) y 623,9 MiB/token (−32,1 %), frente a −20,9 % de archivo: la banda del 25–35 % se cumple en bytes por token, no en tamaño del archivo; experto 1,049 MiB |
| 2026-12-10 | Mezcla Q2_K/Q2_0 cuantizada y medida (paso 3) | mismo protocolo, 2 corridas del archivo y el actual al final | 70 665 685 376 B (34,5 min); 4,63 tok/s frío y 13,13 caliente (18,64/18,78/1,98) contra 12,50 del actual: +5 % de ganancia dentro de un 30 % de dispersión entre sesiones; **el paso 3 se descarta, la mezcla no paga** |
| 2026-12-10 | Calidad de la mezcla Q2_K/Q2_0 (paso 3) | `llama-perplexity` sobre 10 240 tokens de TypeScript del repo, 5 bloques de 2048, `-ngl 99 --ncmoe 48 -t 8 -fa on`, con el actual como control | PPL 2,6936 ± 0,0781 (actual) contra 3,0124 ± 0,0893 (mezcla): **+11,8 %**, 0,16 bits/token; el log se borró con los temporales, quedan las dos estimaciones finales |

## 7. Próximos pasos priorizados (Fase 1 y Fase 2)

Lista ordenada por valor esperado —impacto sobre el criterio de Fase 1 dividido
por coste— con la evidencia de §1–§3.7 y del presupuesto medido el 2026-12-07.
Ninguno está empezado salvo el paso 1 (§8.1) y el paso 2 (§8.2), medidos el
2026-12-09, el paso 3 (§8.3), medido y descartado el 2026-12-10, y la ablación del
offload del 2026-12-08 (§7.2).

**Presupuesto que sostiene el orden.** El GGUF es `qwen4exp` de 176,94 B de
parámetros (A3B activos): 48 capas, 512 expertos, top-10, 1,665 MiB por experto,
852,6 MiB por capa y 39,97 GiB de expertos. Por token el decode lee 480 expertos
(799 MiB) más 120 MiB del router = **919 MiB**. Divididos por el paso medido hoy
(**80,8 ms**) son **11,9 GB/s efectivos**, no los 9,5 GB/s que daba dividir por
los 101,5 ms de la primera medición, que incluía arranque y repeticiones frías.
De esos 80,8 ms, ~57 son stream de memoria —919 MiB en 57,3 ms, o sea 16,9 GB/s—
y ~25 son cómputo y latencia a batch 1, donde caen los 4,7 GFLOP a ~46 GFLOP/s
efectivos. **La memoria ya corre a 16,9 GB/s**, 3 % sobre el gather de 16,4 que
§8.2 no reproduce: no sobra una banda grande; lo que no son bytes es el cuarto de
paso restante.

**Banda de RAM medida.** 2 × 32 GB SK Hynix a 3200 MT/s configurados (velocidad
nominal, dual channel, 51,2 GB/s teóricos): no hay margen de XMP ni de BIOS.
Gather nativo de bloques de 1,665 MiB: 16,4 GB/s de lectura; copia secuencial:
12,3 GB/s contando lectura y escritura. El stream del motor roza ese gather (16,9
contra 16,4) y usa el 33 % del pico teórico.

1. **Cuantificar el techo de la caché: hit rate y VRAM del conjunto caliente.**
   Fase 2, sin código, un día.
   *Por qué:* es la cuenta que decide si Fase 2 existe y evita semanas de fork a
   ciegas. *Evidencia:* de los 16 GiB quedan 12,4 libres sin draft y 11,7 con
   draft, que son el 29 % de los bytes de expertos o 149 expertos por capa de
   512. Una caché uniforme pediría 20,0 / 27,2 / 37,2 GiB para 50 / 68 / 93 %,
   así que el 68 % sólo se alcanza si el 29 % más usado lleva 2,3× su peso.

   *Medido (§8, 2026-12-09):* el sesgo existe y es mayor que ese mínimo. Con el
   routing real de `llama-imatrix` sobre 28 672 tokens por capa (286 720
   asignaciones con top-10), la mediana son 84 expertos por capa para el 68 % y
   los 149 que entran en 11,6 GiB cubren 84,7 % en global, no el 29 % de un
   reparto uniforme. La capa 0 es la excepción: sus 149 cubren 60,3 % y necesita
   186 para el 68 %. El reparto fino ya está medido (§8.1): asignar la VRAM por
   capa según el uso gana 1,2 puntos a los mismos 11,63 GiB (~0,6 ms por token),
   así que no paga un asignador propio. La localidad temporal entre turnos ya
   está medida (§8.1): una caché caliente con el turno anterior retiene 81,3 % y
   adaptar el perfil por turno gana 0,5 puntos al estático, así que el paso 1 se
   cierra con la caché estática de 149 expertos por capa.

2. **Explicar la brecha entre el motor y el gather de 16,4 GB/s.** Fase 1/2,
   perfil y ablaciones, un día.
   *Por qué:* sigue siendo el margen más barato, pero ya no es "banda perdida":
   el perfil del 2026-12-08 (barrido de ubatch, curva de hilos y overrides)
   mostró que la memoria ya corre a 16,9 GB/s. El 9,5 GB/s era una tasa efectiva
   que dividía los 919 MiB por un paso de 101,5 ms que hoy mide 80,8 ms
   (11,9 GB/s): de ese paso, ~57 ms son stream y ~25 ms cómputo y latencia de
   batch 1. *Evidencia:* con `-ub 1` el paso es 82,8 ms y con `-ub 64` 26,4 ms;
   el ajuste deja M = 57,3 ms (919 MiB, o sea 16,9 GB/s) y C = 25,5 ms, que con M dan los 82,8 ms de `-ub 1`: 2 ms por encima de la mediana de 80,8.

   *Medido (§8.2, 2026-12-09):* no hay banda perdida. Los hilos, el ubatch,
   flash-attn y el modo de carga no mueven el paso más del ±12 %, y en la
   corrida caliente el paso es 68,5 ms (14,1 GB/s efectivos), por encima del
   mejor caso de mi arnés de lectura (13,4 GB/s) y a 14 % del gather de 16,4. Lo
   que queda son ~11 ms de cómputo y latencia de dependencia entre capas. La
   misma config midió 11,26 y 14,59 tok/s en dos corridas seguidas y esa
   diferencia no tiene causa medida, así que el 14,1 es el mejor caso y no la
   tasa típica. El paso 2 se cierra: la palanca sigue en la caché de expertos,
   el prefill y el cómputo de batch 1, no en el gather ni en la cuantización
   (paso 3, descartado).

   **La conclusión anterior ("el offload estático no sirve") era del prompt de
   198 tokens.** A 8K ese mismo reparto gana +21 %, y con 12 capas el prefill
   colapsa. A secuencia corta la ganancia es marginal —+6,5 % a 64 tokens y
   +3 % a 198 en caliente, dentro del ruido de la máquina—, y la mediana fría
   del barrido con draft llegó a marcar −8 % (8,30 contra 9,04 tok/s): el
   offload no paga por sí solo, paga cuando el contexto crece.

   **Barrido a 198 tokens** (JSON sembrado, draft n-max 3, 198/128, 3299,
   2026-12-08; mediana de 4–6 reps):

   | Config | tok/s (mediana) | Rango | Aceptación | Tok/paso | Paso |
   |---|---:|---|---:|---:|---:|
   | `--n-cpu-moe 48`, `-t` 8 (default) | **9,04** | 8,58–9,68 | 80,1 % (496/619) | 2,82 | 296–322 ms |
   | `--n-cpu-moe 40` (8 capas en VRAM) | 8,30 | 5,92–10,46 | 80,1 % (496/619) | 2,82 | 276–466 ms |
   | `--n-cpu-moe 36` (12 capas) | 2,96 | 2,31–3,04 | 77,2 % (325/421) | 2,74 | ~900 ms |
   | `--n-cpu-moe 32` (16 capas) | no sirve | — | — | — | no termina de cargar |
   | `-t` 6 | 7,42 | 7,01–7,59 | 80,6 % (332/412) | 2,84 | 359–394 ms |
   | `-t` 16 | 5,08 | 2,59–6,29 | 80,6 % (332/412) | 2,84 | 430–1115 ms |

   **Barrido a 8K** (prompt de 8192 tokens reales, sin draft, 3 reps, 3299):

   | Config | Capas en VRAM | tok/s (mediana) | ms/token | vs 48 capas |
   |---:|---:|---:|---:|---:|
   | `--n-cpu-moe 48` (hoy) | 0 | 12,54 | 79,7 | — |
   | `--n-cpu-moe 40` | 8 | **15,16** | 65,0 | **+21 %** |
   | `--n-cpu-moe 36` | 12 | no termina | — | prefill a 14 tok/s |
   | `--n-cpu-moe 32` | 16 | no termina | — | prefill a 14 tok/s |

   Con 8 capas los buffers se mueven de verdad (CUDA0 3 665 → 11 265 MiB,
   CPU mapeada 68 651 → 61 051 MiB) y el paso baja 14,7 ms, o sea **−1,8 ms por
   capa movida**. El beneficio crece con el contexto porque el camino CPU se
   encarece con la atención: a 64 tokens son −0,6 ms por capa y a 2K −1,5 ms.
   Con 12 capas no hay OOM: la VRAM ya no alcanza para el grafo completo, el
   prefill se cae a 14 tok/s con 110 splits y la corrida no llega al decode. En
   hilos, 8 (físicos) sigue siendo el óptimo: 16 se pelea por la banda y 6 deja
   cómputo sin hacer. La aceptación no depende de los hilos ni de la colocación
   (332/412 idéntico) y sólo cambia con el desborde.

   **Dónde está el borde a 8K** (2026-12-09, mismo prompt de 8192 tokens y sin
   draft, `-c 10240`, 3 reps por config, 3299; la VRAM libre es de `nvidia-smi`
   con el modelo cargado):

   | Capas en VRAM | `--n-cpu-moe` | VRAM libre | tok/s (mediana) | Reps |
   |---:|---:|---:|---:|---|
   | 8 (el tope con draft) | 40 | 2 921 MiB | 12,82 | 12,58 / 12,82 / 13,13 |
   | **9** | 39 | 2 049 MiB | **14,55** | 14,55 / 14,77 / 13,66 |
   | 10 | 38 | 853 MiB | 10,84 | 8,88 / 10,84 / 11,23 |
   | 11 | 37 | 129 MiB | 13,45 | 13,50 / 12,19 / 13,45 |

   9 capas gana **+13,5 %** sobre 8 (12,82 → 14,55), más que la dispersión de
   las tres reps de 8 (4 %), pero deja 2 049 MiB libres: por debajo de la
   2 560 y sin lugar para el draft, así que la propuesta lo permite sólo sin
   draft. 10 capas rinde menos que 8 (−15 %) con 853 MiB libres, y
   11 sube a 13,45 con 129 MiB y reps dispersas: cabe, pero no es un punto para
   publicar. La curva no es monótona; el único punto útil que el tope deja sin
   usar es 9, y sólo en una corrida sin draft.

   **Decisión (2026-12-09): 9 capas sin draft, 8 con draft.** El 13,5 % se mide
   en el decode, y en el turno real del agente eso son 24 tokens: 2,5 s con
   draft contra 30–45 s de prefill, o sea ~0,3 s por turno. Con draft el margen
   pesa más: 9 capas dejan 2 049 MiB, el draft no entra, y 10 capas con 853 MiB
   rinden 15 % menos, así que la propuesta se queda en 8. Sin draft esos 2 GB
   quedan sin dueño: la reserva baja a 1,5 GB (los 2 049 MiB medidos con 9
   capas dejan margen) y la propuesta sube a 9, con el aviso del tope en el panel.
   A secuencia corta el offload ni siquiera pagaba, así que la ganancia es de 8K
   para arriba.

   *Consistencia con la tabla de arriba:* las dos son 8K, sin draft y con el
   mismo fixture (`5f614268…`), pero de sesiones distintas; la primera no anotó
   el `-c`. El tok/s absoluto se mueve con la carga de la máquina: allí 48 capas
   dieron 12,54 y 40 dieron 15,16 (+21 %); aquí 48 dieron 11,08 y 40, 12,82
   (+16 %). Lo comparable es la diferencia dentro de cada sesión; el absoluto
   cae 12–15 % de una a otra.

   **Nota de método:** la fila de 8,30 tok/s a 198 tokens se midió con los
   buffers CUDA fríos (una rep de 65 s entró en la mediana); caliente, ese mismo
   punto ya ganaba (12,70 contra 12,38 en la rep final).


3. **Cuantización por tensor: expertos a IQ1/IQ2, down a Q2_0, atención IQ4 —
   descartada el 2026-12-10.** Fase 2, no se hace.
   *Por qué parecía la palanca barata:* los expertos son 799 de los 919 MiB que se
   leen por token, así que bajar sus bits no toca el motor.
   *Por qué se descarta:* en bytes cumple (el archivo IQ1_S real deja 623,9 MiB por
   token, −32,1 %), pero el tok/s no mejora fuera del ruido y la primera pasada tras
   cargar el modelo es 3× peor. Las proyecciones de 15,5 y 16,0 tok/s de IQ1_M e
   IQ1_S suponían que el paso lo fija la memoria; la medición caliente de IQ2_XXS
   (11,2 tok/s contra 14,6 proyectados) desmiente ese modelo, así que no se sostienen.

   *Medido en bytes (§8.3, 2026-12-09, `npm run quant:budget`):* el techo depende del
   tensor. `ffn_down_exps` tiene 640 columnas y no admite los tipos de bloque 256
   (IQ1/IQ2/Q3_K): sólo baja a `Q2_0`, que el archivo ya usa en 30 de 48 capas.
   `ffn_gate_exps` y `ffn_up_exps` sí aceptan IQ1/IQ2. Con gate/up a IQ2_XXS y
   down en Q2_0 los bytes por token caen 21,9 % (919,3 → 717,7 MiB); con IQ1_M
   caen 28,3 % y con IQ1_S 32,1 %. Sólo IQ1_M e IQ1_S entran en el 25–35 % de la
   propuesta. El archivo baja 14,3–20,9 %, no 25 %: el 38 % del archivo es
   `per_layer_token_embd` y la mezcla no lo toca. La atención ya está en tipos IQ4
   y vive en VRAM, así que pasarla a IQ4_XS ahorra 176 MiB de archivo y 0 bytes
   por token. **Medido en bytes (§8.3, 2026-12-10):** el archivo IQ1_S real pesa
   57 192,0 MiB y deja 623,9 MiB/token, −32,1 %; el archivo baja −20,9 % porque el PLE
   no se toca. **Medido en tok/s (§8.3, 2026-12-10):** no paga. Con el archivo frío las
   mezclas dan 3,6–4,7 tok/s; con las páginas ya en cache, 11,2 (IQ2_XXS) y 13,1
   (Q2_K) contra 9,6 y 12,5 del actual en esas mismas sesiones. La dispersión entre
   sesiones del mismo archivo es del 30 %, igual o mayor que la ganancia, y la primera
   pasada tras cargar el modelo es 3× peor. **El paso 3 queda descartado:** los bytes
   bajan y el tok/s no mejora fuera del ruido.

   *Calidad:* medida por perplejidad contra el archivo actual (§8.3, 2026-12-10): la
   mezcla Q2_K/Q2_0 pierde **+11,8 %** (2,6936 → 3,0124 en 10 240 tokens de TypeScript).
   Comparar contra el modelo original sigue pendiente: no hay fuente BF16 en el equipo
   (sólo `IQ3_S`, `IQ3_XXS` y el `mmproj`), y `llama-quantize` avisa que requantizar un
   tensor ya cuantizado degrada; IQ1/IQ2 además piden imatrix.


4. **Prefill, que domina el turno del agente.** Fase 1/2, días.
   *Por qué:* un turno real es 1,3–1,6K de prompt y 24 de salida: 30–45 s de
   prefill contra 2,5 s de decode. *Evidencia:* 35–40 tok/s propios contra
   820–973 de Strata; primer turno 18–20 s y 5–6 s con restore (§3.3, §3.4).

5. **Cerrar la especulación con un modelo de coste.** Fase 1, medio día.
   *Por qué:* deja escrito que una posición verificada cuesta ~125 ms y sólo
   puede devolver un token (101 ms), así no se reabre cada trimestre.
   *Evidencia:* JSON sembrado, n-max 1 → 8,13 tok/s y 89,3 %; 2 → 8,48 y 79,1 %
   (re-medido el 2026-12-09, §3.7); 3 → 10,00 y 80,6 %; 4 → 8,48 y 73,0 %;
   6 → 6,11 y 64,6 %, con el paso de 217 a 571 ms y el óptimo en 3 (2,84
   tok/paso, contra 2,24 del 2 y 3,03 del 4).

6. **Sembrar el esquema en las tool calls.** Fase 1, un día.
   *Por qué:* el draft sólo paga cuando la estructura está a la vista, y las tool
   calls son exactamente ese caso. *Evidencia:* 80,6 % con el objeto de ejemplo
   contra 63,7 % pidiéndolo desde cero (§3.7); se mide con la línea del panel.

7. **Prototipo de caché de expertos con offload a GPU.** Fase 2, 2–3 semanas.
   *Por qué:* es el único camino a los 38 tok/s de Strata, pero su valor depende
   de los dos primeros pasos. *Evidencia:* a 68 % de acierto el tráfico de RAM
   cae a 376 MiB/token y el paso a 24 ms de memoria, o sea 25–40 tok/s según
   pese más memoria o cómputo; el requisito es que 149 expertos por capa cubran
   ese 68 %. Ojo: el offload estático por capa ya se midió y gana donde hay contexto
   (+21 % a 8K, marginal a secuencia corta, §7.2). La propuesta automática ya no
   llena la VRAM: se topa en 9 capas sin draft y 8 con draft, porque con 12 la
   VRAM no alcanza para el grafo completo, el prefill cae a 14 tok/s y la
   corrida no llega al decode
   (§7.2). Aun así, 8 capas se llevan 7,6 de los 11,6 GiB que la caché necesita:
   el offload y la caché compiten por la misma VRAM, así que el prototipo tiene
   que mover también el cómputo —agrupar los expertos del batch en una pasada—
   y no sólo copiar pesos a VRAM.

8. **Especulación adaptativa (`p_min`/`n_min`) y por tarea.** Fase 1, medio día.
   *Por qué:* hoy el draft se lanza siempre; apagarlo donde acepta 44 % y
   encenderlo en lo estructurado recupera 5–15 % en tráfico mixto (estimación).

9. **KV aparcado con draft cargado: interacción y regresión.** Fase 1, medio
   día.
   *Por qué:* las dos piezas de Fase 1 se shippean juntas y no se probó que
   `save`/`restore` sigan bien con el draft montado ni que el panel no cuente
   doble.

10. **Residencia de expertos: mmap y page faults.** Fase 2, una tarde.
    *Por qué:* el modelo mapea 68,6 GiB sobre 64 GB de RAM, así que ~5 GiB viven
    en NVMe; si el working set no queda caliente, la varianza no se explica sola.

    *Medido (2026-12-09, 8K con `--n-cpu-moe 48`, muestreo de 1 s):* el working
    set sube de 6 586 a **41 054 MB** y la RAM libre baja de 47,6 a **11,3 GB**
    después del primer prefill; el decode sale a 10,58 tok/s. A partir de ahí las
    fallas duras son casi nulas: de 82 muestras, sólo 3 tuvieron lectura de disco
    (máx. 26 MB/s, media 0,4) y `page reads` quedó en 3,4/s de media (máx. 95),
    con 560–600 k/s de fallas suaves mientras mapea. El sobrepaso de ~5 GiB no
    cuesta disco cuando la caché de página ya tiene el GGUF: se paga una vez, en
    el primer prefill. La dispersión de tok/s no es un efecto de page faults.

    *Caché fría, medido (2026-12-09):* con la lista standby vaciada
    (`NtSetSystemInformation` y `SeProfileSingleProcessPrivilege`; de 48,6 GB a
    ~100 MB), el modelo se lee del disco **al cargar**, no en el prefill: 47,4 GB
    en unos 18 s (~2,4 GB/s) antes de que `/health` responda. El primer prefill de
    8192 tokens después de eso cuesta 66,8 s (122,7 tok/s) y sólo 0,66 GB de
    disco; el segundo, en el mismo proceso, 54,3 s (150,8 tok/s). El arranque en
    frío se paga una vez al cargar; el primer prefill agrega ~12 s de mapeo, no
    de disco.

    *Pendiente:* la misma prueba con el draft cargado, que deja ~10 GB libres.

**Lo que no volvería a probar:** `ngram-mod`, `-ub 1024`, draft en CPU, MTP (el
GGUF no trae cabezas y la cabeza suelta no se conecta por flag), un draft más
grande y n-max ≥ 4. Todos tienen medición y fallan por lo mismo: el coste del
paso de verificación, que en el MoE en CPU domina el token.

**El offload estático por capa no está en esa lista:** a 8K gana +21 % con 8
capas (−1,8 ms por capa) y sólo es marginal a secuencia corta. Lo que la tabla
de §7.2 descarta no es el offload sino pasarse del presupuesto: 9 capas
decodifican 13,5 % más rápido pero dejan 2 049 MiB libres, sin lugar para el
draft; 10 bajan a 10,84 tok/s con 853 MiB y 11 entra con 129 MiB y reps
dispersas. Por eso la propuesta usa 8 con draft (la última colocación que
conserva la reserva de 2,5 GB) y 9 sin draft, con la reserva en 1,5 GB.

**Si hay que elegir dos:** el 1 y el 2. El 1 decide si Fase 2 existe; el 2 puede
dar hasta 1,7× sin escribir motor. El 4 es el que más cambia la sensación de uso
y el 6 el más barato que mejora el caso real del agente.
## 8. Presupuesto de Fase 2: bytes por token, VRAM y tok/s por hit rate (perfil 2026-12-08, counts 2026-12-09)

Los números salen de dos mediciones, no de estimación: el perfil del paso (919 MiB/token
a 16,9 GB/s = 57 ms de stream, más ~24 ms de cómputo/latencia a batch 1, o sea 80,8 ms medidos) y el routing real
contado con `llama-imatrix` sobre 28 672 tokens por capa (286 720 asignaciones con top-10) de texto del repo
(`npm run imatrix:counts -- --model <target.gguf>`, que arma el corpus desde el repo, corre `llama-imatrix` y parsea; `npm run imatrix:hist` sólo parsea un GGUF ya generado). El corpus deja afuera este mismo roadmap —crece con cada medición, así que movería los counts entre commits sin cambiar el modelo—: los counts de abajo salen de una corrida del 2026-12-09 con ese corpus (8 archivos, 14 bloques de 2 048 tokens, `--n-cpu-moe 48`) y el sha256 del corpus, que el script imprime para fijar el input, es `16244fcf496cdcb804b97572b1093b5ba627dfa4acccfa9ba3f7eec75efc3344`.

**Composición de los 919 MiB por token** (480 de 512 expertos, top-10):

| Componente | MiB/token | ¿Comparte caché? |
|---|---:|---|
| Expertos (`ffn_gate_exps`, `ffn_up_exps`, `ffn_down_exps`) | 799,2 | sí |
| Router (`ffn_gate_inp`) | 120,0 | no |
| **Total** | **919,2** | |

**Hit rate → VRAM → tok/s.** El paso se modela como `stream(bytes) + 24 ms`; la última
columna es techo, no promesa (ver caveats). El sumando es lo que queda al restar el stream al paso medido de §7 (80,8 − 57,3 = 23,5 ms), no el C = 25,5 ms del ajuste, que corresponde a los 82,8 ms de `-ub 1`; y la tasa es 16,9 GB/s, porque 919,2 MiB en 57,3 ms no dan 16,0 (ese 16,0 sale de dividir 919,2 MB, no MiB). La fila de 0 % usa ese paso medido, redondeado a 81 ms.

| Hit rate | Expertos/capa | VRAM de caché | Bytes desde RAM/token | Stream a 16,9 GB/s | Paso | Techo tok/s |
|---:|---:|---:|---:|---:|---:|---:|
| 0 % (hoy) | 0 | 0 | 919 MiB | 57 ms | 81 ms | 12,4 |
| 68,9 % | 84 (mediana `k@68%`) | 6,6 GiB | 369 MiB | 23 ms | 47 ms | 21 |
| 84,7 % | 149 (29,1 %) | 11,6 GiB | 242 MiB | 15 ms | 39 ms | 26 |
| 100 % (teórico, no entra) | 512 | 39,6 GiB | 120 MiB | 8 ms | 32 ms | 31 |

VRAM de referencia: 11,7 GiB libres con el draft cargado, de 16 GiB. Un experto son
1,665 MiB, así que la caché de 149 expertos/capa queda en 11,6 GiB: entra, pero sin margen
para metadatos de LRU ni para KV adicional. La fila de 149 usa la cobertura **global**
con 149 en todas las capas, no la mediana por capa del top 29 % (86,5 %), y el
techo baja a 24 tok/s (§8.1).

**VRAM real con 8 capas y 8K** (nvidia-smi, 2026-12-09, `--n-cpu-moe 40`, sin draft, en
3299): así queda respaldado con una medición total el margen de 2,5 GB del reparto.

| Medición | MiB |
|---|---:|
| VRAM total de la tarjeta | 16 311 |
| Usada con el modelo cargado | 13 076 |
| **Libre con el modelo cargado** | **2 977** |
| Buffer de modelo CUDA0 (log del arranque) | 11 264,71 |
| KV en GPU (102,0 + 25,5) | 127,5 |
| Buffer de cómputo (log del arranque) | 575,79 |

Los tres buffers suman 11 968 MiB; los ~1,1 GB restantes son contexto CUDA y runtime. El
escritorio usaba 855 MiB antes de cargar, así que la carga real es de ~12 220 MiB: unos
265 MB por debajo de los 12 486 que estima el reparto para esta config, y la reserva de
2 560 MB deja ~400 MB de colchón. Una capa más (+950 MiB) dejaría 2 027 MiB, por debajo
de la reserva.

**VRAM real con 9 capas y 8K** (nvidia-smi, 2026-12-09, `--n-cpu-moe 39`, sin draft, en
3301, `-c 8192`): el build nuevo de llama.cpp no imprime los tamaños de buffer, así que la
medición es la de `nvidia-smi`. El escritorio usaba 687 MiB antes de cargar; con el modelo
cargado quedan **2 173 MiB libres** (14 138 MiB en uso), y un prefill de 5 596 tokens no
mueve el número (3 lecturas estables). Eso deja **673 MiB sobre la reserva de 1 500 MB**
que usa el reparto sin draft. La fila de 9 capas de §7.2 marcó 2 049 MiB con `-c 10240`;
los ~124 MiB de diferencia son el KV menor de 8K, lo que confirma que el reparto se aplicó.

**Caveats que acotan la tabla:**

- El reparto uniforme castiga a la capa 0 (149 expertos = 60,3 % de su tráfico), pero el
  óptimo por capa sólo gana **1,2 puntos** a igual VRAM (§8.1): mover la VRAM entre capas no
  sube el techo de forma apreciable. La cobertura global con 149 por capa es 84,7 %, no la
  mediana de 86,5 %; la tabla de §8 ya usa la global.
- La cobertura es estática sobre 28 672 tokens mezclados del repo. La localidad
  temporal entre turnos está medida en §8.1 y no mueve el techo: una caché
  caliente con el turno anterior retiene 81,3 % contra 84,0 % del perfil estático.
- La columna de tok/s asume que un acierto es gratis, y medido no lo es del todo: mover una
  capa a la VRAM cuesta menos que leer sus expertos de RAM en los tres largos, y el ahorro
  crece con el contexto (tabla abajo). Un acierto vale entre 0,6 y 1,8 ms por capa, no 0:
  el techo de la tabla es pesimista, no optimista.

**Acierto de caché contra leer de RAM, medido** (mediana caliente, 8 capas movidas con
`--n-cpu-moe` 48 → 40, sin draft):

| Secuencia | 48 capas (todo en RAM) | 40 capas (8 en VRAM) | ms por capa en RAM | Ahorro por capa movida |
|---:|---:|---:|---:|---:|
| 64 tok | 77,9 ms · 12,84 tok/s | 73,1 ms · 13,68 tok/s | 1,62 | 0,60 ms |
| 2K | 88,8 ms · 11,26 tok/s | 76,7 ms · 13,04 tok/s | 1,85 | 1,51 ms |
| 8K | 79,7 ms · 12,54 tok/s | 65,0 ms · 15,16 tok/s | 1,66 | 1,84 ms |

El MoE en GPU **no pierde** contra leer el experto de RAM a batch 1: gana en los tres largos
y gana más cuanto más largo es el contexto, porque el camino CPU se encarece con la
atención. El "pierde a 198 tokens" que circuló antes salió de medir con los buffers CUDA
fríos. El 8K de la tabla viene del arnés (12,54 → 15,16 tok/s) porque el brazo de
`llama-bench` en `hit-vs-ram3.log` quedó contaminado por procesos huérfanos (148–158 ms
por token); el 2K sí es de ese barrido y el 64 tok de su arm corto.

### 8.1. Reparto de VRAM por capa y localidad entre turnos (2026-12-09)

Medición del paso 1 de §7 sobre los mismos counts de §8 (28 672 tokens por capa,
sha256 del corpus `16244fcf…c3344`, reproducido con
`npm run imatrix:counts -- --model <target.gguf>`). No cambia código: lee los
`.counts` del GGUF de imatrix. Primero compara dos formas de gastar la VRAM
(reparto por capa) y al final mide la localidad temporal entre turnos.

Un experto cuesta 1,665 MiB, así que para un presupuesto fijo el reparto óptimo
es tomar los expertos más usados del modelo sin mirar la capa (mochila entera: el
que más tráfico cubre por byte). La tabla compara eso con k iguales por capa:

| Reparto | Expertos | VRAM | Cobertura global | Desde RAM/token | Paso (sólo stream) |
|---|---:|---:|---:|---:|---:|
| uniforme, 149/capa | 7 152 | 11,63 GiB | 84,7 % | 242 MiB | 15 ms |
| óptimo, mismos 11,63 GiB | 7 152 | 11,63 GiB | 85,9 % | 233 MiB | 15 ms |
| uniforme, 84/capa | 4 032 | 6,56 GiB | 68,9 % | 369 MiB | 23 ms |
| óptimo, mismos 6,56 GiB | 4 032 | 6,56 GiB | 69,5 % | 364 MiB | 23 ms |
| óptimo para 68 % global | 3 823 | 6,22 GiB | 68,0 % | 376 MiB | 24 ms |

El óptimo de 11,63 GiB reparte entre 87 y 212 expertos por capa (mediana 153):
20 capas quedan por debajo de 149 y 26 por encima. Las capas 15, 16, 31, 32, 39,
40, 43 y 47 necesitan sólo 96–111; la 0 pide 212 (73,0 % de su tráfico) y las
1–2, 6–7, 12–13, 18, 22 y 34 pasan de 190.

**Resultado:** el sesgo por capa existe, pero vale poco. A igual VRAM, el reparto
óptimo gana 1,2 puntos de cobertura (84,7 → 85,9 %), o sea 9 MiB por token y
~0,6 ms de stream: dentro del ruido de un paso de 80 ms. Para llegar al 68 % global
el óptimo ahorra 0,34 GiB contra 84 uniformes (6,22 contra 6,56 GiB), y el
uniforme de 84 ya llega a 68,9 %. Conclusión: no conviene un asignador por capa
como pieza propia; la localidad temporal entre turnos, medida abajo, tampoco
cambia la decisión: adaptar el perfil cuesta más de lo que gana.

Nota: la cobertura de la tabla es **global** (tráfico de las 48 capas). La
mediana por capa del top 29 % es 86,5 %, y por eso 149/capa rinde 84,7 % en
global: la capa 0 y otras pocas tiran abajo la media.

**Localidad temporal entre turnos.** Cierra el paso 1: mide si el routing de un
turno se parece al del turno anterior, sin tocar el motor. Se parte el corpus de
§8 (mismo sha256 `16244fcf…c3344`) en 6 turnos consecutivos de ~4 800 tokens y se
cuenta el routing de cada uno por separado:

```bash
npm run imatrix:counts -- --model <target.gguf> --corpus turn-NN.txt \
  --ctx 2048 --chunks 2 --out t-NN.gguf --keep
```

Cada turno aporta 4 096 tokens por capa (imatrix exige 2×ctx). La caché de
trabajo es la de §8: 149 expertos por capa, 11,63 GiB. La segunda columna es la
que importa: el perfil se arma con los counts del turno t−1 y se aplica al turno
t, que es lo que pasa al seguir una conversación.

| Turno | Caché del turno anterior | Perfil acumulado (1..t−1) | Perfil estático (§8) | Oráculo: perfil del propio turno | Jaccard top-149 (t−1, t) |
|---:|---:|---:|---:|---:|---:|
| 1 | — | — | 86,7 % | 87,6 % | — |
| 2 | 84,1 % | 86,0 % | 85,0 % | 86,5 % | 76,3 % |
| 3 | 86,3 % | 87,7 % | 85,9 % | 88,6 % | 76,5 % |
| 4 | 71,5 % | 79,5 % | 79,7 % | 83,8 % | 50,7 % |
| 5 | 80,8 % | 84,0 % | 84,2 % | 85,8 % | 66,1 % |
| 6 | 83,7 % | 85,1 % | 85,1 % | 86,3 % | 75,3 % |
| **media 2–6** | **81,3 %** | **84,5 %** | **84,0 %** | **86,2 %** | **69,0 %** |

**Resultado:** la localidad existe, pero no cambia la decisión. Dos turnos
consecutivos comparten el 69 % del conjunto top-149 (Jaccard), y una caché
caliente con el perfil del turno anterior retiene 81,3 % del tráfico: 2,7 puntos
por debajo del perfil estático (84,0 %) y 4,9 por debajo del oráculo. Ese hueco
son 22 MiB por token y ~1,3 ms de stream, o sea 23,3 contra 24,1 tok/s de techo.

Adaptar el perfil turno a turno tampoco paga: el perfil acumulado gana 0,5 puntos
al estático (84,5 contra 84,0), unos 4 MiB por token. Reconstruir el perfil cada
turno se acerca al oráculo sólo cuando el turno nuevo pesa más que todo lo
anterior, y aun así deja 2 puntos sobre la mesa.

La caída no es gradual: el turno 4 baja a 71,5 % con Jaccard de 50,7 %, y el
estático también cae allí (79,7 %). Es un cambio de tema, no un efecto de la
caché. Con un turno largo de tema nuevo, la caché caliente paga ~10 puntos y el
perfil estático ~5.

**Caché con el prefijo repetido.** El corte de arriba mide turnos sin prefijo
común, que es el caso peor. En un chat cada turno vuelve a mandar todo lo
anterior, así que la misma medición se repite con turnos acumulados: el turno t
procesa los primeros 4 096·t tokens del corpus, o sea el turno t−1 completo más
4 096 tokens nuevos.

```bash
npm run imatrix:counts -- --model <target.gguf> --corpus turn-NN.txt \
  --ctx 2048 --chunks $((2 * NN)) --out c-NN.gguf --keep
```

Los counts de imatrix suman tokens, así que restar el perfil del turno t−1 al
del turno t deja exactamente el routing del mensaje nuevo. Esa segunda columna
es la que se lee en un chat: el KV ya tiene el prefijo y sólo el mensaje nuevo
pide expertos a la caché.

| Turno | Tokens por capa | Caché del prefijo: turno completo | Sólo el mensaje nuevo | Oráculo del mensaje nuevo | Jaccard top-149 (t−1, t) |
|---:|---:|---:|---:|---:|---:|
| 1 | 4 096 | — | — | — | — |
| 2 | 8 192 | 86,5 % | 85,4 % | 87,2 % | 88,3 % |
| 3 | 12 288 | 86,6 % | 85,8 % | 88,2 % | 91,2 % |
| 4 | 16 384 | 85,9 % | 83,0 % | 86,0 % | 92,5 % |
| 5 | 20 480 | 84,5 % | 77,8 % | 84,4 % | 90,9 % |
| 6 | 24 576 | 84,5 % | 83,4 % | 86,3 % | 94,6 % |
| **media 2–6** | — | **85,6 %** | **83,1 %** | **86,4 %** | **91,5 %** |

**Resultado:** repetir el prefijo sube la caché caliente de 81,3 % a **85,6 %**
(+4,3 pt) si se cuenta el turno completo, y a **83,1 %** (+1,8 pt) si se cuenta
sólo el mensaje nuevo. La diferencia entre las dos columnas es el prefijo, que
en un chat no se vuelve a evaluar: la cifra realista para la latencia es la
segunda. Los dos turnos comparten el 91,5 % del top-149 (Jaccard), contra el
69,0 % de los turnos sin prefijo.

Con el prefijo repetido el techo lo pone el presupuesto de 149 expertos, no la
localidad: la caché caliente llega a 0,3 pt del oráculo en el turno completo y a
3,3 pt en el mensaje nuevo, y supera al perfil estático de §8 (84,0 %) cuando
cuenta todo el turno. En bytes, el mensaje nuevo lee 14 MiB menos por token que
con el prefijo anterior aislado (81,3 %), y el turno completo 27 MiB menos. La
caída no desaparece: el mensaje nuevo del turno 5 baja a 77,8 % con el turno
completo en 84,5 %, así que el mensaje nuevo sigue siendo la parte frágil.

Caveats:

- Los turnos del primer corte son trozos consecutivos del corpus de §8 y no
  comparten prefijo; el corte con prefijo acumulado, arriba, mide el caso real.
  Aun así, la conversación es de docs del repo y no de un chat de código del
  agente, así que el 83,1 % del mensaje nuevo es orientativo, no una promesa.
- 4 096 tokens por turno es ~3,5× un turno del agente (1 149 de prompt más salida
  en §3.3). Con turnos más cortos, el conteo por turno es más ruidoso.
- El perfil estático de la tercera columna sale de la suma de los 6 turnos
  (24 576 tokens, no los 28 672 de §8), por eso da 84,0 % y no 84,7 %; es la
  comparación a igual input, no la cifra de §8.
- En el corte con prefijo, el prefijo se repite idéntico (mismos tokens, mismo
  orden) y se re-evalúa: sus 4 096·(t−1) tokens cuentan otra vez en los counts.
  Por eso la columna del turno completo mide el routing de la conversación
  entera y no lecturas extra de expertos, y por eso se publica aparte la del
  mensaje nuevo.

### 8.2. La brecha con el gather de 16,4 GB/s (2026-12-09)

Medición del paso 2 de §7, sin tocar el paso 1 y sin cambiar código. Dos
preguntas: qué techo de memoria tiene la máquina y cuánto del paso es memoria y
cuánto cómputo. `llama-bench` con tg de 32 tokens sobre el target, 48 capas MoE
en CPU, `-fa on`, 8 hilos, 3–5 reps, sin draft, puerto 3299.

**Techo de memoria medido** (mismo archivo del modelo, bloques de 1,665 MiB):

| Prueba | GB/s |
|---|---:|
| Scatter de 480 bloques al azar sobre 47 GB, offsets nuevos por pasada | 3,1–4,4 |
| Secuencial desde disco, 2 GiB con lecturas de 4 MiB, 1 hilo | 6,6 |
| Mismo bloque de 1,665 MiB repetido (páginas en RAM, 1 hilo) | 13,4 |
| Región de 256 MiB residente, 8 hilos con bloques distintos | 12,7 |
| El mismo bloque residente desde 8 hilos | 5,9 |
| `memcpy` de 8 MiB en RAM | 24,9 |

El 16,4 GB/s de §7 no se reproduce con este arnés: con 8 hilos y páginas en RAM
se queda en 12,7 GB/s, y cuando los 8 hilos pelean por el mismo bloque baja a
5,9. El gather de ggml lee bloques distintos en cada capa, así que el caso de
pelea no le aplica, pero eso no explica la diferencia y no la medí. Lo que fija
esta tabla es el piso y el techo: disco al azar 3,1–4,4 GB/s, secuencial 6,6,
RAM 12,7–13,4, `memcpy` 24,9. El 16,4 queda como referencia de techo de ggml, no
como número reproducido.

**Ablaciones del paso** (tok/s mediano; el paso en ms sale de 1 000/tok/s):

| Ablación | Valores | tok/s |
|---|---|---:|
| Hilos, 4K | `-t` 4 / 8 / 12 | 11,77 / 11,97 / 13,36 |
| Profundidad, 8 hilos | `-d` 0 / 1 024 / 2 048 / 4 096 / 8 192 / 16 384 | 12,11 / 12,87 / 12,34 / 14,42 / 11,73 / 12,56 |
| Ubatch, 4K | `-ub` 128 / 256 / 512 / 1 024 | 12,92 / 12,87 / 13,05 / 13,09 |
| Flash-attn, 4K | `-fa` on / off | 12,32–12,81 / 13,08 |
| Modo de carga, 4K | mmap / dio / none | 11,38 / 10,89 / 8,19 |
| Capas en VRAM, 8K | `-ncmoe` 48 / 44 / 40 | 11,26 / 11,88 / 12,47 |

**Lo que dicen.** Las ablaciones de hilos, ubatch, flash-attn y modo de carga no
mueven el paso más que la dispersión de la máquina (30 % entre dos corridas
idénticas, abajo): quedan dentro de ±12 %, así que el
paso no está limitado por FLOP ni por el planificador. En hilos, 12 quedó 11,6 %
por encima de 8 a 4K, y §7 fijó 8 como óptimo a 198 tokens: la ablación no
separa los dos valores. `-lm none` es 28 % más lento porque carga los 70,6 GiB
del archivo en RAM anónima y no entran en 64 GB: la corrida mira el disco. El
offload por capa a 8K, en la corrida fría, ahorra 1,0–1,1 ms por capa, y sus
19,15 MiB por token a 16,4 GB/s cuestan 1,2 ms: el camino de expertos en CPU
cuesta lo que cuestan sus bytes. En la corrida caliente esas mismas tres filas
dieron 14,59 / 13,78 / 14,87, así que mover 4 capas no se distingue del ruido;
§7 midió −1,8 ms por capa y +21 % a 8K en otra sesión, y las dos cifras no se
suman porque el absoluto cambia 12–15 % entre sesiones.

**Resultado:** la brecha no es banda perdida, pero la cifra caliente es un
extremo, no un promedio. La misma config (48 capas, 8K, 8 hilos) midió
**11,26 tok/s y 14,59 tok/s en dos corridas seguidas**, un 30 % de diferencia sin
ablación de por medio. En la segunda el paso es 68,5 ms, o sea 963,9 MB por token
a **14,1 GB/s**: por encima de los 13,4 GB/s que da mi propio arnés con 1 hilo y a
14 % del 16,4 de ggml. De esos 68,5 ms, unos 57 son los de stream que fija el
ajuste de §7 y ~11 quedan de cómputo y latencia de dependencia entre capas; con
los 80,8 ms de §7 ese resto es ~24. Ninguna ablación de arriba mueve el paso más
que la dispersión entre esas dos corridas, así que no aparece una copia ni un
bucle que sacar del camino de memoria: lo que queda está en los bytes y en el
prefill.

La profundidad no muestra tendencia en este rango: de 0 a 16K queda entre 11,7 y
14,4 tok/s (79,6 ms a 16K con 5,8 GB de VRAM en uso). Ese 30 % es el mismo ancho
que separa dos corridas idénticas, así que la medición no separa el coste de
atención del de memoria; sólo dice que entre 0 y 16K no aparece un efecto mayor
que el ruido.

Caveats:

- tg de 32 tokens con un prompt de `llama-bench`, sin draft. El tok/s absoluto
  se mueve 30 % entre dos corridas idénticas de la misma config, así que sólo se
  comparan filas dentro de una misma corrida y el 14,1 GB/s es el mejor caso
  observado, no la tasa del motor.
- El archivo del modelo (70,6 GiB) no entra en los 64 GB de RAM, así que ninguna
  corrida mide el caso 100 % residente y el término de memoria mezcla RAM y
  disco.
- La diferencia entre la corrida de 11,26 y la de 14,59 tok/s no tiene causa
  medida. §7.10 muestreó fallas de página durante el decode y no vio lectura de
  disco (máx. 26 MB/s) en una corrida de 10,58 tok/s, así que atribuirla al page
  cache no se sostiene: queda como dispersión sin explicar.
- El 16,4 GB/s de §7 sigue sin reproducirse con este arnés: lo medido es 13,4
  GB/s con 1 hilo y 12,7 con 8, más 24,9 de `memcpy`. La descomposición usa 16,4
  porque es el techo de ggml; la corrida caliente queda a 14 % de él.

### 8.3. Mezcla de cuantización por tensor (paso 3, 2026-12-09; descartado el 2026-12-10)

Medición del paso 3 de §7 sobre el target, en dos partes: primero el tamaño de cada
mezcla con `llama-quantize --dry-run`, que usa la tabla de tipos de ggml, y después el
tok/s real de la mezcla elegida, cuantizada y medida con `llama-bench`. Para que la
diferencia de bytes sea atribuible al grupo, el archivo de tipos se genera desde la
propia cabecera del GGUF con el tipo actual de los 1 224 tensores y sólo se cambia el
grupo que se estudia. Reproducción: `npm run quant:budget -- --model <target.gguf>` para
los bytes, y `--baseline-ms 80,8 --stream-gbs 16,9` para la columna de paso y tok/s, que
es proyección del modelo de §8. Capas, expertos y top-10 salen de la cabecera del GGUF.
Sin `--mix` corre el control y las seis mezclas (siete dry-runs, minutos en este target);
con `--mix <id>` corre el control y sólo esa mezcla, y con `--types-out` escribe su
archivo de tipos.

**Composición del archivo** (72 316 MiB, 3,43 BPW):

| Grupo | MiB | % | Tipo hoy |
|---|---:|---:|---|
| Expertos (48 capas × 512) | 40 925 | 56,6 | gate/up 2,71 bpw, down 3,09 |
| `per_layer_token_embd` | 27 466 | 38,0 | `iq4_nl` |
| `hc_*` (hiperconexiones) | 1 200 | 1,7 | `bf16` |
| Atención (`qkv`/`q`/`k`/`v`/`output`) | 965 | 1,3 | `iq4_xs` a `q6_k` |
| `output.weight` | 417 | 0,6 | `q5_k` |
| `token_embd` | 260 | 0,4 | `iq3_s` |
| Router (`ffn_gate_inp`) | 120 | 0,2 | `bf16` |

**Mezclas medidas.** Los MiB salen del dry-run. El paso y el tok/s son proyección del
modelo de §8, y la medición caliente no las sostiene (la tabla siguiente tiene el tok/s
medido, que es el que vale):

| Mezcla | Archivo MiB | Δ archivo | Expertos MiB | MiB/token | Δ bytes | Paso (proy.) | tok/s (proy.) |
|---|---:|---:|---:|---:|---:|---:|---:|
| hoy | 72 306 | — | 40 925 | 919,3 | — | 80,8 | 12,4 |
| gate/up IQ2_XXS, down Q2_0 | 61 982 | −14,3 % | 30 600 | 717,7 | −21,9 % | 68,3 | 14,6 |
| gate/up Q2_K, down Q2_0 | 67 382 | −6,8 % | 36 000 | 823,1 | −10,5 % | 74,8 | 13,4 |
| gate/up IQ1_M, down Q2_0 | 58 982 | −18,4 % | 27 600 | 659,1 | −28,3 % | 64,7 | 15,5 |
| gate/up IQ1_S, down Q2_0 | 57 182 | −20,9 % | 25 800 | 623,9 | −32,1 % | 62,5 | 16,0 |
| IQ1_S + atención IQ4_XS | 57 005 | −21,2 % | 25 800 | 623,9 | −32,1 % | 62,5 | 16,0 |

**Confirmación real del mix IQ1_S.** El dry-run predijo 57 181,5 MiB y −32,1 % de
bytes por token; se cuantizó el archivo para ver si el número se sostiene. `llama-quantize`
con la misma imatrix y los 1 224 tensores fijados (gate/up `iq1_s`, down `q2_0`) tardó
3 652 862 ms (60,9 min) y salió con 59 970 210 144 B, **57 192,0 MiB**: 10 MiB sobre lo
previsto (0,02 %), sin fallbacks. Los grupos salen del log del propio cuantizador:

| Grupo | MiB | Tipo | Nota |
|---|---:|---|---|
| `ffn_gate_exps` | 7 500 | `iq1_s` (1,5625 bpw) | 156,25 MiB por capa |
| `ffn_up_exps` | 7 500 | `iq1_s` | igual que gate |
| `ffn_down_exps` | 10 800 | `q2_0` (2,25 bpw) | 225 MiB por capa |
| **Expertos** | **25 800** | | **1,049 MiB por experto** (antes 1,665) |
| Router | 120 | `bf16` | no comparte caché |
| Atención | 968 | IQ4 | vive en VRAM: 0 bytes por token |
| PLE | 27 466 | `iq4_nl` | no se toca |

Con el routing de §8 (top-10 sobre 512 expertos, más el router) el archivo real da
**623,9 MiB/token** contra 919,3 del actual: **−32,1 %**, dentro de la banda del 25–35 %.
El archivo baja **−20,9 %**, no −32 %: el 38 % de sus bytes es PLE y la mezcla no lo toca.
La atención ya está en IQ4; pasarla a `iq4_xs` sólo ahorra 176 MiB de archivo y 0 bytes por
token. IQ1_S es el extremo de la banda; IQ1_M (−28,3 %, 58 981,5 MiB de dry-run) queda
como proyección del mismo método, sin archivo propio. La calidad se midió por
perplejidad contra el archivo actual (más abajo); comparar contra el modelo original
sigue pendiente porque no hay fuente BF16 en el equipo y el archivo se requantizó
desde IQ3_XXS.

**Tok/s medido.** Se cuantizaron dos mezclas y se midieron con `llama-bench` a 8K, 48
capas MoE en CPU, `-t 8`, `-fa on`, 3 reps, dos corridas seguidas por archivo y el
archivo actual al final de cada sesión:

| Mezcla | 1.ª corrida (frío) | 2.ª corrida (caliente) | Actual, misma sesión |
|---|---:|---:|---:|
| IQ2_XXS/Q2_0 (61 981,5 MiB, 85 min) | 3,61 | 11,17 | 9,58 |
| Q2_K/Q2_0 (67 381,5 MiB, 35 min) | 4,63 | 13,13 | 12,50 |

La primera corrida de un archivo recién escrito da 3,6–4,7 tok/s; la segunda, con las
páginas del archivo ya en cache, 11,2 y 13,1. El archivo actual midió 9,58 y 12,50 en
esas mismas sesiones, así que la dispersión entre sesiones (30 %) es mayor que la
ganancia (+17 % con IQ2_XXS, +5 % con Q2_K). Muestras: 4,02 / 3,84 / 2,96 y 10,35 /
11,52 / 11,63; 4,67 / 4,72 / 4,50 y 18,64 / 18,78 / 1,98 (la última cayó por una
eyección del cache).

**Curva de calentamiento (2026-12-15).** Para ver cuántas corridas hacen falta
hasta la velocidad caliente se copió el archivo actual (los dos shards, 74 062 500
KB) a otro disco (D:, recién escrita) y se corrieron 8 `llama-bench` seguidos, cada
uno en su proceso, con `-ngl 99 -ncmoe 48 -p 0 -n 16 -d 8192 -r 1 -t 8 -fa on -b 2048
-ub 512`. Tok/s (`avg_ts`) por corrida: **3,68 / 15,20 / 16,00 / 16,04 / 15,25 /
14,86 / 14,18 / 13,75**. La primera corrida tardó 1 291 s (21,5 min, casi todo
carga) y las demás 47–50 s. El salto está en la segunda corrida: una vez pagada la
primera, la segunda ya da 15,20 y de ahí en adelante se mueve entre 13,75 y 16,04
sin repetir un valor. La bajada desde 16,04 (corrida 4) hasta 13,75 (corrida 8) no
tiene causa medida. Entonces: **hace falta una corrida para calentar**, y la
velocidad caliente es una meseta de 13,7–16,0 tok/s, no un número único. Es una
curva de 8 puntos, no dos corridas; la copia se escribió en otro disco y la primera
corrida pagó además el escaneo del archivo nuevo, así que lo que vale es la meseta,
no el valor frío. Esta serie es del archivo actual (IQ3_XXS), no de las mezclas de
la tabla; sus 13,7–16,0 calientes quedan dentro del mismo ancho de sesión que el
9,58–12,50 que dio el actual en las sesiones anteriores.

**Control sobre el original en G: (2026-12-15).** La misma serie de 8 corridas
sobre el archivo original en G:, sin copiar y ya leído antes, da **15,83 / 15,98 /
15,83 / 15,89 / 16,63 / 16,00 / 15,65 / 0,99** tok/s. Las corridas 1–7 duran 46–59 s
y no tienen salto: la primera ya está en la meseta, sin el 3,68 de la copia nueva.
El salto de la segunda corrida es de la copia recién escrita, no del bench. La
corrida 8 tardó 88 s y cayó a 0,99 (16,2 s por token) por una eyección de cache,
como el 1,98 de la tabla de mezclas. Queda sin separar cuánto pone el archivo nuevo
y cuánto el disco D:, más lento que G:.

**Calidad medida: perplejidad (2026-12-10).** `llama-perplexity` sobre 10 240 tokens de
TypeScript del repo (5 bloques de 2048, mismo texto y banderas que el bench: `-c 2048
-b 2048 -ub 512 -ngl 99 -ncmoe 48 -t 8 -fa on`): el archivo actual da **PPL 2,6936 ±
0,0781** y el mix Q2_K/Q2_0 **3,0124 ± 0,0893**, o sea **+11,8 % de perplejidad** (0,16
bits por token). Es la pérdida frente al archivo actual, no frente al modelo original: los
dos comparten el origen IQ3_XXS y no hay fuente BF16. El log de la corrida se borró con
los temporales, así que el valor de cada bloque no quedó guardado: lo que se sostiene son
las dos estimaciones finales y su error. IQ1_S no se midió; con menos bits (1,5625 bpw
arriba) la pérdida esperada es mayor.

**Corrección del 2026-12-10.** La primera medición del IQ2_XXS (4,06 tok/s contra
12,83) se leyó como coste del tipo en CPU. Era el archivo frío: la misma mezcla da
11,17 en la segunda corrida. Esa conclusión queda sustituida por esta.

**Candidato descartado: `per_layer_token_embd` en Q2_0.** El dry-run del 2026-12-09
(mix `ple` de `quant:budget`, retirado después) no mueve el archivo: 72 306,5 MiB,
−0,0 %. El tensor mide `[160, 320 001 536]`, así que sus filas de 160 elementos no son
múltiplo de 64: `Q2_0` se rechaza con `ncols 160 not divisible by 64` y el cuantizador
cae a `Q4_0`, que pesa exactamente lo mismo que `iq4_nl` (18 bytes por bloque de 32).
`Q1_0` pide bloque 128 y se rechaza sin reemplazo. El ahorro con Q2_0 es **0 MiB**, no
los ~12 GiB que suponía el caveat anterior. Frente a los expertos, el riesgo ni se
plantea: no hay tipo más chico que entre en esas filas, y bajar PLE pediría cambiar la
geometría del tensor, no su cuantización. Si algún día se pudiera, el riesgo sería
mayor que el de los expertos, porque cada token usa una fila en cada capa y el error
entra en las 48.

**Lo que dicen:**

- **El page cache domina estas mezclas.** Un archivo recién escrito corre a 3,6–4,7
  tok/s hasta que sus páginas entran en memoria; después sube a 11,2–13,1. Y es una
  curva, no dos corridas: en la serie de 8 corridas sobre el archivo actual (arriba)
  la primera da 3,68, la segunda ya da 15,20 y la meseta va de 13,75 a 16,04. Basta
  una corrida para calentar. Comparar mezclas con el archivo frío mide el disco, no
  el tipo: así salió el 4,06 del 2026-12-10.
- **La mezcla no paga de forma medible.** Con el archivo caliente la ganancia es +17 %
  (IQ2_XXS) y +5 % (Q2_K), y la misma config actual se movió 30 % entre sesiones (9,58
  contra 12,50). El paso 3 queda descartado: bajar bytes de los expertos no mueve el tok/s
  fuera del ruido, y la primera pasada tras cargar el modelo es 3× peor.
- **El down no admite IQ1/IQ2.** `blk.N.ffn_down_exps.weight` es `[640, 2560, 512]`:
  las 640 columnas no son múltiplo de 256 y el cuantizador cae a un tipo de bloque 32
  o 64. Hoy usa `Q2_0` (2,25 bpw) en 30 capas e `iq4_nl` (4,5) en las otras 18;
  llevarlas todas a `Q2_0` ahorra 4 050 MiB y es lo que aporta el mix. Pedir IQ2 ahí
  lo rechaza con `ncols 640 not divisible by 256`.
- **Gate/up sí, y es donde está el ahorro.** Hoy promedian 2,71 bpw; IQ2_XXS los deja
  en 2,06 e IQ1_S en 1,56. Ahí se van 6 275 MiB con IQ2_XXS y 11 075 con IQ1_S, de
  los 40 925 de expertos.
- **El 25–35 % es de bytes por token, no del archivo.** IQ2_XXS solo llega a −21,9 %;
  hacen falta IQ1_M (−28,3 %) o IQ1_S (−32,1 %). El archivo no baja del 21 % porque
  `per_layer_token_embd` (26,8 GiB, 38 %) no se toca. El archivo IQ1_S real lo confirma:
  623,9 MiB/token (−32,1 %) y 57 192,0 MiB de archivo (−20,9 %).
- **La atención no aporta.** Ya está en tipos IQ4 y el motor la deja en VRAM —sólo los
  expertos van a CPU con `--ncmoe`—, así que el tráfico de RAM no cambia (0 bytes por
  token) y el archivo baja 176 MiB con `iq4_xs`.
- **La caché se abarata.** Con IQ1_S un experto mide 1,05 MiB en vez de 1,665: los 149
  por capa de §8 bajan de 11,63 a 7,33 GiB, o caben ~236 por capa en el mismo
  presupuesto.

**Caveats:**

- El control (todos los tensores con su tipo actual) da 72 306,5 MiB contra 72 316,2
  de la suma del archivo: 10 MiB de alineación entre el dry-run y el GGUF.
- Las filas marcadas «proyección» no se midieron: les resta los bytes ahorrados a
  16,9 GB/s al paso de §7. Las dos marcadas «medido» son de la misma corrida de
  `llama-bench`, con el mismo fixture.
- Los dos archivos se requantizaron desde IQ3_XXS (el de IQ2_XXS con una imatrix del
  corpus del repo): sirven para medir tok/s y, el de Q2_K, la perplejidad de arriba.
  Una mezcla desde BF16 y su eval contra el modelo original siguen pendientes.
- El ahorro de archivo no está en la atención ni en `per_layer_token_embd`: esas filas
  de 160 sólo admiten tipos de bloque 32, y `Q2_0` cae a `Q4_0` sin cambiar el tamaño
  (medido arriba). Queda el prefill y la calidad de las mezclas de expertos.
