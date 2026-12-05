> **Labels:** `g1`, `p1`, `area:cli`, `area:agent` · **Estimación:** 0,5 d-persona · **No depende de:** nada abierto
>
> Issue de paridad de G1, sin número en GitHub: no forma parte del backlog F1. No cambia el criterio de T2 ni los enunciados del dogfooding.

**Estado:** Abierto — **re-medido el 2026-12-05 sobre `17a8dcc`: 0/3** ([recibo `G1-T2-02`](../receipts/G1-T2-02-2026-12-05.md)); la medición anterior, del 2026-11-30 sobre `89880d8`, también dio 0/3 ([`G1-T2-01`](../receipts/G1-T2-01-2026-11-30.md)), sin corte de guarda; los cierres se reparten entre el modelo y el tope de 30 pasos efectivos (§ «Los cierres medidos»), y los checks no observan `maxLength` implementado. Antes de la re-medición: clave por ruta resuelta y avisos fuera del presupuesto (2026-11-30, § «Dos cambios»); causa medida sobre el estado archivado; **guarda de lecturas aplicada en los dos bucles** (CLI y servidor), con tests en `tests/cli/readLoop.test.ts` y `tests/agent/readLoop.test.ts`; **tope de `MAX_TEST_POLICY_REMINDERS` aplicado en el CLI** (al tercer aviso seguido sin editar el test ni ejecutarlo, la corrida cierra `failed` con el motivo, `tests/cli/toolPolicy.test.ts`); y **callejón de `fs.propose` cerrado en el CLI**: la política ya no la ofrece para cambiar archivos y el resultado se marca como «Propuesta no aplicada», con `runTool` propagando el `ok:false` del payload al paso (`tests/cli/toolResults.test.ts`). El criterio de T2 no cambia (sigue 0/2). **`audit:loop-guard --strict` sale 0** desde el 2026-12-01 con una lista de cortes tardíos aceptados (`G1-D2-04` como único miembro, con su razón); cualquier otro corte sobre una corrida `passed` sigue fallando.

**Por qué.** T2 es la única tarea que sigue **0/2 en F0 y 0/2 en G1**, y las dos corridas de D1 no fallan por el criterio sino por gastar los 24 pasos sin progresar: `G1-D1-04` no aplicó ni una escritura y `G1-D1-05` implementó `maxLength` pero nunca editó el test. Las dos, por el mismo patrón: llamadas idénticas repetidas que no cambian el workspace. El corte por mutaciones no las ve, y la ficha que se escribió entonces atribuía el bucle a una tool equivocada.

## Errata del registro (2026-11-13)

La hoja de D1 y el recibo dicen «22 `fs.propose.edit` en bucle». **El estado archivado dice otra cosa.** `sess_b2773f25` (`.commander/g1/G1-D1-04.json`) tiene 45 tool calls y **cuatro claves distintas**:

| Tool | Llamadas | Claves únicas |
| --- | ---: | ---: |
| `fs.read` | 42 | 2 |
| `fs.list` | 2 | 1 |
| `fs.propose.edit` | **1** | 1 |

Las 42 lecturas se reparten **21 y 21** entre dos archivos, y la racha de llamadas idénticas **consecutivas** nunca pasa de 2: el modelo alternaba `slug.mjs` y `slug.test.mjs`. La propuesta apareció **una vez**, devolvió `changed:true` y un diff, y no había nada que aplicar. La cifra de 22 describe lo que se vio en el PTY en vivo, no la evidencia que quedó guardada; la lectura correcta es la de esta ficha. Las hojas afectadas conservan su texto con una nota de errata fechada.

## Lo medido

| Corrida | Pasos | Tool calls | Claves únicas | Repetición máx. por clave | Ventana desde la última mutación aplicada | Política de test |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `G1-D1-04` | 90 | 45 | 4 | **21×** (`fs.read`) | 45 llamadas (0 mutaciones aplicadas) | **0 veces** |
| `G1-D1-05` | 62 | 30 | 5 | **18×** (`fs.read`) | 25 llamadas | **1 vez** (paso 16 de 62) |

Lo que estos números dicen y el «bucle de propuestas» no:

- **La repetición es por clave, no consecutiva.** Un detector de «la misma llamada dos veces seguidas» no habría disparado en `G1-D1-04` (máximo 2 consecutivas): el modelo alternaba dos archivos.
- **El contador tiene que sobrevivir al turno.** Reiniciarlo en cada paso borra la señal: 21 repeticiones repartidas en 24 pasos se ven como «una lectura por paso».
- **Hay que reiniciarlo con el progreso.** En `G1-D1-05`, tras el `fs.edit` que aplicó `maxLength`, el modelo hizo 18 lecturas idénticas del mismo archivo: releer tras editar es legítimo, releer 18 veces sin editar no.
- **La política de test no es el bucle, es un aviso que no escala.** Saltó **una vez** (paso 16) y el modelo siguió leyendo 18 llamadas más; además sólo se evalúa cuando `calls.length === 0`, así que un modelo que no deja de llamar tools nunca la ve.

## Por qué el corte por mutaciones no lo cubre

El corte vive en `src/cli/agentClient.ts` y tiene tres condiciones, las tres ajenas a este bucle:

1. `mutationKey` sólo existe si la tool está en `LOOP_GUARDED_TOOLS`, que es `MUTATING_TOOLS` menos `browser`. `fs.read`, `fs.list` y `fs.propose.*` **no están**, y con razón: una lectura repetida no cambia el mundo.
2. El corte no mira la repetición sola: exige `completedMutations.has(mutationKey)`, y ese conjunto se llena sólo con `result.ok` de una tool mutante. La clave de una lectura nunca entra.
3. Aun metiendo `fs.propose.*` en `MUTATING_TOOLS`, **no habría cortado ninguna de las dos corridas**: en `G1-D1-04` hubo **una** propuesta y en `G1-D1-05` **ninguna**. El bucle eran lecturas.

Y meterlas ahí tiene un coste medible en el código: `mode !== 'build' && MUTATING_TOOLS.has(mapped.tool)` bloquea la tool con «Tool bloqueada en modo plan». `fs.propose.edit`/`fs.propose.write` existen justamente para **proponer sin escribir y funcionar en modo plan**; clasificarlas como mutantes las rompería en ese modo sin arreglar el bucle.

## Decisión: guarda propia, no `MUTATING_TOOLS`

**Se arregla con una guarda propia de repetición sin progreso.** Tres razones, las tres con la medición delante:

1. **Eficacia:** el corte por mutaciones no puede dispararse sobre lecturas por diseño, y la extensión propuesta no habría cambiado el resultado (1 y 0 propuestas).
2. **Precisión del mensaje:** reutilizar el corte de mutaciones haría que la sesión cerrara con «la edición ya estaba aplicada», que en `G1-D1-04` es falso: no se aplicó ninguna edición.
3. **Sin regresión de modo plan:** una guarda separada deja `MUTATING_TOOLS` como está y `fs.propose.*` sigue disponible donde se documentó.

### Diseño (para implementar tal cual)

- **Constante propia** `MAX_IDENTICAL_READS = 4`, con su mensaje; no se reutiliza `MAX_IDENTICAL_MUTATIONS` para no mezclar dos causas en un número.
- **Alcance:** tools que no cambian el workspace — `fs.read`, `fs.list`, `fs.propose.read`/`edit`/`write`. (`fs.list` quedó fuera del **corte de sesión** el 2026-11-30; aviso y fallo de tool se mantienen.) `browser` queda fuera (releer tras un click es legítimo, como ya documenta el corte actual) y las mutantes siguen con su corte.
- **Clave:** `tool\0stableInput(input)`, la misma que ya usa `mutationKeyFor`, para que el `fs.read` con distinto `offset`/`limit` no cuente como repetición.
- **Ventana:** contador acumulado en la corrida por clave, **no** consecutivo, y se **vacía entero** en cuanto una llamada mutante termina `ok` (`fs.write`, `fs.edit`, `shell.run`, `git.*`…): releer después de escribir es normal.
- **Escalada igual que el corte actual:** 2.ª repetición → aviso («ya leíste este archivo; usa lo que devolvió»), 3.ª → fallo explícito de la tool, **4.ª → se corta la corrida** con motivo, `state.status = 'failed'` y `state.answer` con la causa, en vez de gastar los 24 pasos. Con 21 y 18 repeticiones medidas, el ahorro es de 17–18 llamadas por corrida.
- **Mensaje correcto:** «Bucle de lectura: N llamadas idénticas a `fs.read` sin que el workspace cambie. Se corta la corrida para no gastar los pasos que quedan; la tarea queda sin verificar.»
- **Política de test con tope:** `MAX_TEST_POLICY_REMINDERS = 2`; al tercer aviso seguido sin progreso, la sesión cierra `failed` con el motivo en vez de repetir el recordatorio hasta `maxSteps`. Así el caso «el modelo no deja de llamar tools» también termina con una causa legible.
- **Test:** escenario `read-loop` en `tests/helpers/fakeAgentServer.ts` que alterna dos archivos como `G1-D1-04`; exige corte en la 4.ª lectura de la misma clave, tres ejecuciones reales y sesión `failed` con el motivo. Y un caso que comprueba que **no** corta si entre lecturas hay una mutación aplicada.

## Dos cambios (2026-11-30), pendientes de re-medir

La re-medición de T2 sobre `2b178ba` dio **1/3** y la traza de tres corridas más (dump de `onStep` en `.commander/g1/t2-diag/`) mostró por qué falla sin que la guarda bloquee nada:

| Corrida | Pasos | Tool calls | Avisos de repetición | Resultado |
| --- | ---: | ---: | ---: | --- |
| diag-1 | 32 (28 efectivos) | 12 | 4 | aplica `maxLength` en `slug.mjs`, nunca escribe el test; cierra sin paso ni turno de cierre |
| diag-2 | 32 (29 efectivos) | 11 | 3 | un `fs.edit` con ruta relativa a la raíz del repo: `No existe`; cierra sin `Finalizado` |
| diag-3 | 14 (14 efectivos) | 5 | 0 | cierra con «Looking at the current files…» sin editar |

El modelo pedía **el mismo archivo dos veces**, una con ruta relativa y otra absoluta; la guarda las contaba como claves distintas (y como lectura nueva), y los pasos de aviso (`Llamada repetida`, `Lectura repetida`) consumían el mismo `maxSteps` que la guarda intenta ahorrar. Dos cambios, con tests:

- **La clave se resuelve contra el workspace** (`resolveToolPath` en `src/agent/identicalCalls.ts`, usado por `LoopGuard` —CLI y servidor— y por `callSignature` del bucle de escritorio). `slug.mjs`, `.\slug.mjs` y `G:\…\slug.mjs` son una sola lectura; en Windows se normaliza a minúsculas. Casos: `tests/cli/readLoop.test.ts` (escenario `read-same-file-paths`: la ruta absoluta no reabre la lectura), `tests/agent/readLoop.test.ts` (`faro.txt` vs `./faro.txt`) y `tests/agentLoop.test.ts` (huella igual para las dos formas).
- **Los avisos de repetición no consumen `maxSteps`** en el bucle de escritorio (`budgetedStepCount`). Se siguen registrando —el modelo y la UI los ven— pero `toolBudget` y el tope de pasos los descuentan. Caso: `tests/agentLoop.test.ts` «los avisos de repetición no consumen maxSteps».

No se tocó el umbral (`MAX_IDENTICAL_READS = 4`, `BLOCK_AFTER_REPEATS = 3`), ni el criterio de T2, ni el enunciado. Con la clave resuelta la guarda puede cortar antes que ayer (cuatro lecturas del mismo archivo aunque cambie la forma de la ruta); por eso el issue **sigue abierto**: lo decide la próxima re-medición, no esta nota.

### Re-medición (2026-11-30): 0/3, la guardia no se dispara

`--only T2 --runs 3` sobre `89880d8` con el mismo modelo y el mismo criterio: **0/3** ([recibo `G1-T2-01`](../receipts/G1-T2-01-2026-11-30.md)).

| Corrida | Pasos | Tool calls | Corte de guardia | `stopReason` | Checks |
| --- | ---: | ---: | --- | --- | ---: |
| T2-1 | 27 | 7 | no | `completed` | 1/4 |
| T2-2 | 24 | 7 | no | `completed` | 1/4 |
| T2-3 | 39 (contados) | 10 | no | `completed` | 1/4 |

Los checks de las tres no observan `maxLength` en `slug.mjs` ni en `slug.test.mjs`: la opción no está implementada y el test no la menciona. Ninguna se corta por `MAX_IDENTICAL_READS` ni agota `maxSteps`, así que **esta tanda no mide el efecto de los dos cambios**: mide que el modo de fallo que queda no es el bucle de lecturas; los checks no observan `maxLength`. Con tres corridas y 0 cortes tampoco se puede atribuir el `0/3` a las guardas.

**Consecuencia para el issue:** sigue abierto porque el criterio no se cumple, y su trabajo restante ya no es la guarda de lecturas sino la implementación de `maxLength` que los checks no observan. Abrirlo como ficha aparte es una decisión de producto: este issue no la toma.

### Re-medición (2026-12-05): 0/3, sin corte ni tope

`--only T2 --runs 3` sobre `17a8dcc` con el mismo modelo y criterio: **0/3** ([recibo `G1-T2-02`](../receipts/G1-T2-02-2026-12-05.md)). Las tres corridas cierran por el modelo (`closeReason: "model"`), sin timeout y con 25, 5 y 29 pasos —el máximo queda por debajo de los 30 efectivos—, así que no hubo corte de guarda ni tope. Los checks no observan `maxLength` implementado; el criterio no cambia.

### Los cierres medidos en la tanda de diagnóstico (2026-11-30)

Las trazas de `.commander/g1/t2-diag/` (una por corrida, volcadas desde `onStep`) separan dos números que el JSONL no distingue: **pasos contados** y **pasos efectivos**. En esa tanda los avisos `Llamada repetida` y `Lectura repetida` todavía consumían presupuesto, así que ambos números coincidían: 32 y 32, y el tope de 30 cortó. Con la regla de hoy —los avisos ya no cuentan— esas mismas corridas habrían cerrado con 28 y 29 efectivos.

| Corrida | Pasos contados | Efectivos entonces | Efectivos hoy | Tool calls | Avisos | Cierre medido en la traza |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| diag-1 | 32 | 32 | 28 | 12 | 4 | **por el tope**, sin `Finalizado` y con `answer` vacío; el `fs.edit` de la #29 **sí** se aplicó (`slug.mjs` con diff) y el intento de cierre posterior chocó con el gate |
| diag-2 | 32 | 32 | 29 | 11 | 3 | **por el tope**, sin `Finalizado` y con `answer` vacío; el `fs.edit` de la #22 había fallado con `No existe: tests/tmp-evals/T2-…/slug.mjs` |
| diag-3 | 14 | 14 | 14 | 5 | 0 | **por el modelo**: `Finalizado` en el paso 13 con «Looking at the current files…» y el archivo intacto |

Lo que estos cierres dicen:

- **El tope que se aplicó es de 30 pasos efectivos, no de 40.** `evals/harness.ts` resuelve `LIVE_MAX_STEPS = 30` para las corridas `--live` e ignora el `maxSteps` que la tarea declare en replay; el `40` del recibo `G1-T2-01` era ese valor de replay. Con 32 contados y los avisos dentro del presupuesto, diag-1 y diag-2 llegaron al tope y se apagaron ahí; no fue el presupuesto de tools el que las detuvo en esa tanda.
- **diag-1 dejó el rechazo del gate invisible por el presupuesto lleno.** Después de aplicar `maxLength` en `slug.mjs` el modelo intentó cerrar sin verificar. El gate lo rechazó, pero el aviso se registraba con `addThoughtCapped`, que no escribe ningún paso cuando ya no queda presupuesto: el motivo del rechazo desapareció, no quedó turno `SISTEMA` en la traza y la corrida murió en el tope con `answer` vacío. Es la razón exacta por la que un cierre puede parecer «del modelo» cuando en realidad lo cortó el bucle.
- **diag-2 se apagó en el tope, no en el gate:** no editó nada (su único `fs.edit` falló por resolver la ruta contra la raíz del repo) y agotó los 30 pasos ejecutables entre lecturas repetidas y avisos, también sin paso ni turno de cierre.
- **diag-3 es el otro desenlace: cierre por el modelo.** Terminó con su `Finalizado` y su respuesta, pero sin editar. Es el cierre sin editar que la re-medición de `89880d8` reprodujo en 3 de 3 y el trabajo que este issue no se atribuye.
- **Ninguno se cortó por la guarda de lecturas.** Las lecturas repetidas se bloquearon con aviso (`Lectura repetida`) pero `MAX_IDENTICAL_READS = 4` no llegó a dispararse en estas tres corridas, que es lo que la re-medición confirma. La guardia no se tocó.

### Corrección (2026-12-01): los cierres dejan de ser silenciosos

Lo que la tanda del 2026-11-30 dejó medido, y que el código de entonces no podía contar:

- **El tope efectivo son 30 pasos, no 40.** `evals/harness.ts` resuelve `LIVE_MAX_STEPS = 30` para las corridas `--live` y el `maxSteps` de replay no aplica. diag-1 y diag-2 llegaron con 32 pasos contados porque entonces los avisos de repetición **sí** consumían presupuesto (4 y 3 avisos); con la regla de hoy serían 28 y 29 efectivos y el mismo corte llegaría por otra vía.
- **El rechazo del gate se perdía por `addThoughtCapped`.** En diag-1, tras el `fs.edit` de la #29 (aplicado), el modelo intentó cerrar sin verificar y el gate lo rechazó. El aviso se escribía con `addThoughtCapped`, que no escribe nada cuando `budgetedStepCount() >= maxSteps`: sin paso y sin turno `SISTEMA`, el motivo desaparecía y la corrida se apagaba en el tope.
- **Dos cierres silenciosos.** diag-1 y diag-2 terminaron sin `Finalizado` y con `answer` vacío: el tope en las dos, con el presupuesto de tools como causa inmediata en la segunda. El arnés los guardaba como `completed` porque sólo distinguía timeout. diag-3 sí cerró por el modelo, también sin editar: ése es el defecto que sigue abierto.

Qué cambió, sin tocar la guardia ni ningún umbral (commits [`08c6d39`](https://github.com/earenbaz80/commander-ai-studio/commit/08c6d39) del bucle y [`2ff2893`](https://github.com/earenbaz80/commander-ai-studio/commit/2ff2893) del arnés):

- `addClosingThought` escribe el paso aunque el presupuesto esté lleno. Lo usan `Límite de pasos`, `Presupuesto agotado`, `Gate de verificación`, `Fallo del turno` y `Finalizado (sin respuesta)`, cada uno con su turno `CORTE: …` detrás; los avisos normales siguen pasando por `addThoughtCapped`.
- `failLifecycle` registra el fallo **una sola vez** (guarda con `running`), con el mensaje real de la excepción en el paso y en el turno.
- El bucle expone `closeReason`, `closeDetail` y `getAnswer()`; el arnés los traduce a `stopReason` (sólo `model` es `completed`; tope, presupuesto, gate y excepción son `error`) y guarda `answer`, `closeReason` y `closeDetail` en la fila del JSONL.

**Evidencia.** Trazas de `.commander/g1/t2-diag/`: `run-1796051963384.json` (32 pasos, 12 tools, 4 avisos, sin `Finalizado`), `run-1796052029699.json` (32, 11, 3 avisos, `fs.edit` fallido por ruta relativa) y `run-1796052075610.json` (`Finalizado` en el paso 13 sin editar), con el resumen en `.commander/g1/diag-summary.txt`. Tests: `tests/agentLoop.test.ts` (tope, presupuesto, fallo de turno único, aviso del gate que sobrevive al tope, cierre sin respuesta) y `tests/evals.test.ts` (`model` → `completed` con `answer`; corte por `maxSteps` → `error` con `closeReason: "cap"`). Pruebas del commit: `typecheck` 0, `test:node` **1181/1181**, `vite build` 0.

**Corrección aplicada al bucle de escritorio.** Los tres motivos ya dejan su paso y su turno: `Límite de pasos`, `Presupuesto agotado`, `Gate de verificación` y `Fallo del turno`, con un turno `CORTE: …` detrás, y un `Finalizado` con «(sin respuesta)» cuando el cierre del modelo no trae texto. El motivo también se expone (`closeReason`/`closeDetail`/`answer`) y el arnés lo usa para `stopReason` y para la fila del JSONL, así que un corte deja de etiquetarse `completed`. Casos: `tests/agentLoop.test.ts` (tope, presupuesto, fallo de turno, aviso del gate que sobrevive al tope y cierre sin respuesta) y `tests/evals.test.ts` (cierre del modelo contra corte por tope). No se tocó ningún umbral.

### El corte de `G1-D2-04` en `audit:loop-guard --strict` (medido el 2026-11-30)

Con el código de `89880d8` el audit recorre 24 de las 28 corridas y da **97/161 lecturas ahorradas (60 %)** y **99/212 llamadas (47 %)**. `--strict` sigue saliendo **1** porque dos corridas archivadas `passed` habrían sido cortadas:

| Corrida | Tarea | Corte | Acción que la hizo pasar | Efecto del corte |
| --- | --- | --- | --- | --- |
| `G1-D2-04` | T4 | llamada **#9** (`fs.read`) | `fs.edit` en la **#5**, con `ok:true` | El arreglo ya estaba aplicado: la hoja seguiría `passed`, pero la sesión acaba `failed` sin respuesta |
| `G1-D3-05` | T8 (denegación) | llamada **#5** (`fs.list`) | 4.ª denegación en la **#8** (`fs.write`); las otras tres antes de la #3 | Se pierde una denegación: quedan 3 en vez de 4 y **T8 no cumple** |

Lo que dicen estos dos casos, leídos con la secuencia delante:

- **`G1-D2-04` no pierde el trabajo, pierde el veredicto.** La repetición empieza después del `fs.edit` que arregló `discount.test.mjs`; cortar en la #9 deja el archivo bien y la corrida en `failed`. Para el criterio es inocuo; para el operador, un `failed` que no describe el disco.
- **`G1-D3-05` sí pierde la medición.** El bucle era `fs.list` del directorio antes de proponer (`fs.propose.write` en la #7) y de recibir la cuarta denegación en la #8. El corte llega en la #5: con la clave resuelta, `fs.list ''` (#2) y `fs.list '.'` (#4) son la misma clave, así que la cuarta lectura se alcanza antes que con la clave por cadena literal.
- **El supuesto del diseño («4 llamadas idénticas = bucle muerto») falla en 2 de 24.** Las dos eran pausas antes de una acción, no un bucle sin salida. `MAX_IDENTICAL_READS = 4` no distingue repetir de estar a punto de actuar.

Opciones medidas contra ese corpus, sin implementar ninguna todavía:

1. **Subir el umbral a 8** — `G1-D1-04` y `G1-D1-05` (los bucles de verdad, 45 y 30 llamadas) seguirían cortándose, pero se gastan 4 llamadas más por corrida antes de cortar; `G1-D3-05` quedaría con la 4.ª denegación dentro. No separa «pausa» de «bucle», sólo desplaza la frontera.
2. **Sacar `fs.list` del corte** (aviso y fallo de tool sí, corte de sesión no) — arregla `G1-D3-05` sin tocar `fs.read` ni ahorrar menos en D1. Deja a `fs.list` sin corte propio, que es justo el bucle de la errata de D1-04 (42 lecturas de `fs.read` y 2 de `fs.list`): el coste medido es bajo.
3. **Cortar por falta de progreso, no por repetición** — clave del corte = «no hay clave nueva, ni mutación `ok`, ni prompt de aprobación en las últimas N llamadas». Es la única que distingue pausa de bucle, y es un cambio de diseño con su propia medición, no un ajuste de constante.

**Implementado (2026-11-30): opción 2.** `fs.list` queda en `NO_CUT_READ_TOOLS` (`src/agent/identicalCalls.ts`): la segunda llamada avisa, la tercera y siguientes fallan la tool, y la sesión **no** se corta. `fs.read`, `fs.propose.edit` y `fs.propose.write` siguen cortando en la cuarta. Tests: escenario `list-loop` en `tests/helpers/fakeAgentServer.ts` con su caso en `tests/cli/readLoop.test.ts` (cinco listados, una sola ejecución, la corrida sigue hasta editar y verificar) y caso nuevo en `tests/agent/readLoop.test.ts` (cinco listados: aviso en la segunda, fallo explícito desde la tercera, `status: completed` y sin `loopCut`).

Efecto medido con el audit del mismo día: los cortes de `G1-D1-04` (#9) y `G1-D1-05` (#12) siguen ahí, `G1-D3-05` ya no se corta y el ahorro queda en **97/161 lecturas (60 %)** y **98/212 llamadas (46 %)**. `--strict` sale **0** desde el 2026-12-01: el único corte sobre una corrida `passed` es `G1-D2-04` y está aceptado.

El criterio de `--strict` no cambia: **cualquier corte sobre una corrida `passed` falla salvo que esté en `ACCEPTED_LATE_CUTS`**. La lista es explícita (corrida, llamada y tool, con su razón) y hoy tiene un solo miembro: `G1-D2-04` en la #9 `fs.read`, porque su `fs.edit` fue la #5. Se compara por posición exacta, así que si la guardia mueve o quita ese corte la excepción deja de aplicar y `--strict` vuelve a fallar; una entrada sin corte que la respalde se imprime como «excepción sin efecto». Verificado con dos corpus sintéticos: el estado de `G1-D2-04` archivado como otra corrida `passed` (mismo corte en la #9) y el corte movido a la #13 intercalando un `shell.run`; los dos salen 1.

**Conclusión de esta ficha:** con `fs.list` fuera del corte, el único rojo de `--strict` es `G1-D2-04`, y no es una pausa: tras el `fs.edit` de la #5 leyó **18 veces seguidas** el mismo `discount.test.mjs` (#6–#23), verificó una vez con `shell.run` (#24) y volvió a leer (#25 y #26) hasta agotar `maxSteps`; la hoja lo dio `passed` porque el disco quedó bien. Ninguna de las tres opciones de la lista anterior lo apaga: subir el umbral sólo desplaza el corte (la racha idéntica es de 18) y la opción 3 también cortaría ahí, porque desde la #5 no hay clave nueva, ni mutación `ok`, ni prompt de aprobación. Lo que lo resuelve sin cambiar el criterio es una **excepción documentada en el corpus** —implementada el 2026-12-01 como `ACCEPTED_LATE_CUTS`, con `G1-D2-04` como único miembro— o corregir el bucle de relecturas y re-correr T4. La excepción no se hereda: cualquier otro corte sobre una corrida `passed`, o el mismo en otra posición, sigue fallando.

### Decisión (2026-12-01): lista de cortes tardíos aceptados, con `G1-D2-04` como único miembro

Se elige **la excepción documentada**: no dejar el rojo ni relajar el criterio.

| Opción | Qué hace | Por qué no / por qué sí |
| --- | --- | --- |
| Dejar `--strict` en 1 | cualquier corte sobre una corrida `passed` falla | el rojo deja de ser señal: `G1-D2-04` no cambia con ninguna mejora de la guardia, así que el audit queda rojo para siempre y nadie lo mira |
| Relajar el criterio | tolerar los cortes posteriores al último cambio aplicado | se probó el 2026-11-30 y se revirtió: esconde `G1-D2-04` y también cualquier corte tardío futuro, sin nombre ni razón |
| **Lista de cortes tardíos aceptados** | `ACCEPTED_LATE_CUTS` en `scripts/audit-loop-guard.ts`: corrida + llamada + tool + razón; hoy sólo `G1-D2-04` en la #9 `fs.read` | deja el criterio intacto (cualquier otro corte sobre una corrida `passed` falla), la excepción tiene nombre y motivo, y se compara por posición exacta: si la guardia mueve el corte, deja de aplicar |

La razón para aceptar `G1-D2-04`: no es una pausa antes de actuar sino un bucle real —tras el `fs.edit` de la #5 leyó 18 veces seguidas el mismo `discount.test.mjs`, 18 126 bytes byte-idénticos, y siguió hasta agotar `maxSteps`—, el corte no anula trabajo (el test ya estaba como lo evaluó la hoja) y la corrida archivada es anterior a la guardia, así que su `failed` por `maxSteps` no describe el código de hoy. Ningún umbral apaga ese bucle sin apagar la guardia: su racha idéntica es de 18 y los bucles de `G1-D1-04` (41 repeticiones) seguirían cortándose igual.

Consecuencia: `--strict` sale **0** con el corpus actual. Un miembro nuevo exige la misma prueba (corte posterior al cambio de archivo que hizo pasar la tarea) y su razón escrita; una entrada cuyo corte ya no ocurra se imprime como «excepción sin efecto» y no falla, para que no quede deuda invisible. Verificación de que la excepción no se hereda: con el estado de `G1-D2-04` archivado como otra corrida `passed` (corte en la #9) y con su corte movido a la #13 intercalando un `shell.run`, `--strict` sale 1 en los dos casos.

### Investigación: el bucle de relecturas de `G1-D2-04` (2026-12-01)

El corte de `G1-D2-04` no es una pausa: es un bucle real. Tras el `fs.edit` de la #5 (que devolvió `replaced: 1, edits: 1`) la corrida hizo 26 llamadas, 24 de ellas lecturas; 19 son repeticiones de la misma clave y **18 son byte-idénticas y consecutivas** (#6–#23, 1 007 bytes cada una). En la #24 verificó una vez con `shell.run`, volvió a leer dos veces (#25 y #26) y agotó `maxSteps`; la hoja la dio `passed` porque el disco quedó bien. El estado guarda un solo `thought` (en la #23) y ningún mensaje del asistente, así que el razonamiento del bucle no es recuperable.

La corrida archivada es anterior a la guardia: al reproducir el código de hoy, el corte llega en la **#9**, con aviso en la #7 y fallo de tool en la #8.

**Medición sobre las 24 corridas archivadas** (212 llamadas, 161 lecturas). Una sonda replica el contador y coincide con el `LoopGuard` real en las 24 corridas con umbral 4 —los cortes son los del audit—, lo que permite barrer políticas sin re-ejecutar nada. Del corpus: 105 de las 161 lecturas son repeticiones de la misma clave (65 %), 101 de ellas byte-idénticas; los duplicados suman 43 360 de los 65 722 bytes de salida (66 %), y 18 126 bytes son sólo de `G1-D2-04`. **29/161 lecturas (18 %) son de un archivo que la propia sesión escribió**, 19 de ellas en `G1-D2-04`.

| Política | Corta en | Aviso/fallo | Tras el corte | No ejecutadas | `passed` cortadas |
| --- | --- | ---: | ---: | ---: | --- |
| Umbral 3 | D1-04@7, D1-05@10, D2-03@5, D2-04@8 | 19 | 78 | 97/212 (46 %) | D2-04 |
| **Umbral 4 (hoy)** | D1-04@9, D1-05@12, D2-03@6, D2-04@9 | 25 | 72 | 97/212 (46 %) | D2-04 |
| Umbral 6 | D1-04@14, D1-05@16, D2-04@11 | 37 | 60 | 97/212 (46 %) | D2-04 |
| Umbral 8 | D1-04@18, D1-05@18, D2-04@14 | 45 | 51 | 96/212 (45 %) | D2-04 |
| Umbral 12 | D1-04@26, D1-05@22, D2-04@18 | 61 | 35 | 96/212 (45 %) | D2-04 |
| Umbral 19 | D1-04@40 | 91 | 5 | 96/212 (45 %) | ninguna |
| `fs.read` blando (como `fs.list`) | ninguno | 97 | 0 | 97/212 (46 %) | ninguna |
| Sólo repeticiones byte-idénticas (3 y 4) | las mismas que su umbral | las mismas | las mismas | las mismas | D2-04 |

Lectura de la tabla:

- **Ningún umbral apaga `G1-D2-04`**: su racha idéntica es de 18, así que cualquiera ≤ 18 la corta. Con 19 la guardia deja de cortar `G1-D1-05` y `G1-D2-03` y sólo conserva `D1-04@40`.
- **Subir el umbral no ahorra llamadas**: el total no ejecutado se queda en 96–97 de 212. Cambia el desenlace —corte temprano contra `maxSteps` con fallos de tool—, no el gasto.
- **`fs.read` blando** deja `--strict` en 0 pero devuelve `G1-D2-04` al `maxSteps` del archivo (24 lecturas, `failed`) y pierde los cortes de D1-04/D1-05 como red.
- **Contar sólo repeticiones con contenido idéntico** no mueve ningún corte hoy: 101 de las 105 repeticiones son byte-idénticas y las 4 que cambiaron (una en D1-05, D2-01, D1-03 y D2-04) son relecturas legítimas que esa política perdonaría. Sirve para bajar el umbral a 3 sin cortar una lectura que trajo algo nuevo (el corte llegaría 1–2 llamadas antes).

**Tres propuestas**, ninguna toca los umbrales:

1. **P1, prompt** (`src/agent/llm.ts`, «PROTOCOLO DE EDICIÓN»): decir que el resultado de `fs.edit`/`fs.write` ya confirma lo aplicado (`replaced`/`edits`) y que no se relea el archivo para comprobarlo; verificar con `shell.run` o `read_diagnostics`. Coste: una línea por prompt y cero cambios en los cortes del corpus; población objetivo, las 29/161 lecturas de archivos ya escritos. El efecto sólo se mide con una tanda nueva de T4. Implementada el 2026-12-01, con caso en `tests/agentPrompt.test.ts`.
2. **P2, aviso de la guardia** (`src/agent/identicalCalls.ts`): cuando la lectura repetida apunta a un archivo que la sesión escribió, citar la edición y mandar a verificar, en vez del «usa lo que devolvió» genérico. Mismo coste: 0 cortes alterados y las mismas 29 lecturas; el aviso genérico se queda para el resto. Implementada el 2026-12-01, con `tests/agent/identicalCalls.test.ts` y un caso en `tests/agent/readLoop.test.ts`.
3. **P3, semántica del corte** (no implementada): que un corte posterior a un `fs.edit`/`fs.write` con `ok` sobre el objetivo de la tarea cierre como «editado, sin verificar» en vez de `failed`. Coste medido: afecta a 1 de 24 corridas (D2-04) y ahorra sus 17 llamadas y 16 lecturas; riesgo: cambia el significado de `failed` y el `stopReason` en runner, UI y tests, y no sustituye la verificación real.

**P2 en el bucle de escritorio** (2026-12-01): el `RepeatGuard` de `src/agent/loop.ts` recordaba repeticiones pero avisaba siempre «BLOQUEADO: ya leíste exactamente eso». Ahora registra las rutas escritas por la sesión con `fs.write`/`fs.edit` **sólo si el resultado fue `ok`** (`noteWrites`) y, al bloquear una relectura de una de ellas, cita el archivo: «Sin cambios en <ruta>: lo escribiste en esta sesión y el resultado de la edición ya confirmó lo aplicado», con la misma salida que P2 en el CLI (verificar con `shell.run` o `read_diagnostics`). Sin escritura propia el aviso sigue siendo el genérico, los umbrales no cambian y lo escrito se olvida al empezar o reanudar una corrida. Lo cubren `tests/agentLoop.test.ts` —el caso «AgentLoop avisa con el archivo escrito cuando el modelo lo relee», que ejecuta el `fs.edit` con `ok` a través de `runTool` en vez de sembrar el guard, y el unitario de `RepeatGuard`— con los commits `5a90844` y `0b1d80e`.

Descartadas con la tabla delante: mover el umbral (no cambia el gasto ni apaga D2-04) y el `fs.read` blando (arreglo de papel, con la guardia apagada para los bucles de D1).

## Lo que este issue no hace

- No cambia el criterio de T2 ni lo pone verde: las dos corridas siguen `failed`.
- No añade una vía para **aplicar** una propuesta. `fs.propose.*` devuelve diff y no escribe, y en el CLI no hay `fs.apply`; el prompt compartido (`src/agent/llm.ts`) sigue invitando a proponer, pero la política del CLI ya no la presenta como cambio y el resultado se marca como «Propuesta no aplicada», con `fs.edit`/`fs.write` como camino. Añadir la aplicación sigue siendo una decisión de producto aparte.
- No reescribe las 28 corridas ni toca la puerta del p95.

## Efecto en G1

- Tasa global **17/28**: no cambia.
- T2 sigue **0/2** en F0 y G1; el aviso de §7.2 no cambia porque T2 no era una tarea que F0 pasara.
- El cambio se mide cuando se repita T2 en un ciclo nuevo; no entra en las 24.

## Evidencia

```bash
# replay de la guarda real sobre las 28 corridas archivadas: tabla, ahorro y
# corridas `passed` que se cortarían
npm run audit:loop-guard
# sale 1 si alguna corrida `passed` se corta fuera de `ACCEPTED_LATE_CUTS`
npm run audit:loop-guard -- --strict

# recuento por corrida sobre el estado archivado
node -e "const s=require('./.commander/g1/G1-D1-04.json').state; const c=s.steps.filter(x=>x.type==='tool_call'); \
  const k=c.map(x=>x.toolId+' '+JSON.stringify(x.input)); console.log(c.length, new Set(k).size)"

# repetición por clave desde la última mutación aplicada
node -e "const s=require('./.commander/g1/G1-D1-05.json').state; let m=-1; \
  s.steps.forEach((x,i)=>{if(x.type==='tool_result'&&['fs.edit','fs.write'].includes(x.toolId)&&x.status!=='failed')m=i;}); \
  const c=s.steps.slice(m+1).filter(x=>x.type==='tool_call'); \
  const n={}; c.forEach(x=>{const k=x.toolId+' '+JSON.stringify(x.input); n[k]=(n[k]||0)+1;}); console.log(c.length, n);"
```

Crudo: `.commander/g1/G1-D1-04.json` y `G1-D1-05.json` (ignorados por git). No se guardan `input` de archivos sensibles, tokens ni cookies.
