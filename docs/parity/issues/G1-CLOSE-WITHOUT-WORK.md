# G1-CLOSE-WITHOUT-WORK — cierre sin trabajo verificable

> **Labels:** `g1`, `p1`, `area:agent` · **Estimación:** 0,5–1 d-persona · **No depende de:** nada abierto
>
> Issue de producto de G1, sin número en GitHub: no forma parte del backlog F1 y **no** cambia el criterio de T2, sus cuatro checks ni la casilla. Propone un gate **opt-in por tarea** para que un objetivo que exige cambios no pueda cerrarse como `model` sin una mutación aplicada.

**Estado:** **Abierto** (2026-12-05) — ficha de producto. La traza instrumentada de T2 muestra tres corridas que sólo leyeron, no aplicaron ninguna mutación y aun así cerraron por el modelo con `diffs: []`. El criterio de T2 no se toca: sigue **0/3** y su casilla sigue sin marcar.

## Por qué

T2 pide implementar `maxLength` y añadir un test. En la tanda instrumentada, las tres corridas:

- llamaron sólo `fs.read`, `fs.list`, `fs.glob` y `fs.grep`;
- no llamaron `fs.edit`, `fs.write` ni `fs.propose`;
- no produjeron ningún error de tool;
- dejaron `diffs: []`;
- cerraron con `closeReason: "model"`, `stopReason: "completed"` y la respuesta de relleno `"Objetivo completado."`.

Los checks hicieron su trabajo: 1/4 en las tres, con `maxLength` sin implementar y sin mención en el test. El problema de producto es anterior al check: el bucle aceptó como terminado un objetivo de cambio sin ningún cambio.

Esto no es la guarda de lecturas de [`G1-T2-READ-LOOP`](G1-T2-READ-LOOP.md): no hubo corte por repetición ni por pasos. Tampoco es el turno vacío de [`G1-EMPTY-TURN`](G1-EMPTY-TURN.md): hubo lecturas reales y pasos. Es el cierre el que no exige trabajo.

## Evidencia

Comando:

```bash
BASELINE_MODEL='nvidia/nvidia/nemotron-3.5-lightning-30b-a3b' \
EVAL_PORT=3280 npx tsx evals/baseline.ts --only T2 --runs 3
```

Filas en `evals/baseline-results.jsonl`, medidas sobre el árbol de `5049644` con `dirty: true` porque la instrumentación aún no estaba commiteada; código y filas quedaron en `71f57aa`.

| Corrida | Pasos | Tools | Tools llamadas | `toolErrors` | `diffs` | Cierre | Checks |
| --- | ---: | ---: | --- | --- | --- | --- | ---: |
| T2-1 | 22 | 7 | 5× `fs.read`, 2× `fs.list` | `[]` | `[]` | `model` | 1/4 |
| T2-2 | 23 | 7 | 5× `fs.read`, 2× `fs.list` | `[]` | `[]` | `model` | 1/4 |
| T2-3 | 30 | 9 | 5× `fs.read`, 2× `fs.list`, 1× `fs.glob`, 1× `fs.grep` | `[]` | `[]` | `model` | 1/4 |

El primer `fs.read` de cada fila es el preflight de `AGENTS.md`; aun descontándolo, no hay ninguna tool mutante. Las tres respuestas guardadas son `"Objetivo completado."`, el fallback que usa `AgentLoop` cuando el turno de cierre no trae texto propio.

La tanda anterior, sin traza de tools, ya había dado 0/3 con cierres del modelo ([`G1-T2-02`](../receipts/G1-T2-02-2026-12-05.md)). La instrumentación añade lo que faltaba: **no fue una edición fallida ni una propuesta; no hubo intento de edición**.

## Causa en el bucle

En `src/agent/loop.ts`, cuando el turno nativo no trae tool calls ni plan:

1. se llama a `blockClosingForVerification()`;
2. `VerifyGate.needsVerification()` devuelve `false` si `lastEditStep === 0` (`src/agent/verifyGate.ts`);
3. el cierre se acepta con `markClose('model')`;
4. la respuesta es `native.thought || 'Objetivo completado.'`.

`VerifyGate` sólo exige una verificación **posterior a una edición de código**. Es una puerta de verificación, no una puerta de trabajo. Sin edición no hay nada que verificar, así que el cierre pasa. Una lectura, una lista o una propuesta sin aplicar dejan el workspace intacto y también pasan.

El check detecta el resultado, pero la sesión y la UI lo cuentan como cierre normal. Eso es el defecto de producto: **«terminado» es una afirmación del modelo, no una condición comprobada del workspace**.

## Propuesta: gate opt-in por tarea

No un «toda tarea debe editar». Una tarea de revisión (T5) o una tarea que sólo añade tests (T4) no pueden quedar atrapadas por una regla global. La tarea declara su contrato; sin contrato, el comportamiento actual no cambia.

### Contrato

Añadir a `AgentTask` un contrato opcional:

```ts
export interface WorkContract {
  /** Rutas que deben quedar modificadas o creadas por una mutación aplicada. */
  requiredPaths: string[];
}

export interface AgentTask {
  // …
  workContract?: WorkContract;
}
```

Ejemplos:

- **T2:** `requiredPaths: ['slug.mjs', 'slug.test.mjs']`.
- **T4:** `requiredPaths: ['discount.test.mjs']`; la implementación puede quedar intacta.
- **T5:** sin `workContract`; el cierre de sólo lectura sigue permitido.
- **Modo plan:** sin `workContract`; proponer no es aplicar.

### WorkGate

Un `WorkGate` por corrida, alimentado por los resultados de tools:

- registra una ruta como aplicada sólo si `fs.edit`/`fs.write` terminó `ok` sobre esa ruta, comparando rutas resueltas contra el workspace; no aplica el filtro de «archivo de código» de `VerifyGate`, porque el contrato puede exigir un archivo que no sea código;
- no cuenta `fs.propose.*`: devuelve un diff, no cambia disco, y debe seguir diciendo «propuesta no aplicada»;
- al intentar cerrar, si falta alguna `requiredPaths`, rechaza el cierre y devuelve al modelo la lista exacta de rutas sin aplicar;
- tras `MAX_WORK_REFUSALS` rechazos, cierra como `gate`/incompleto con el motivo, nunca como `model` con «Objetivo completado.»;
- si las rutas están aplicadas, deja actuar al `VerifyGate` existente: la verificación posterior y en verde sigue siendo obligatoria.

Enganche: en `AgentLoop`, el `WorkGate` se consulta antes de `markClose('model')` y antes de `blockClosingForVerification()`. Si bloquea, el cierre no se produce y el motivo vuelve al modelo con la corrección anexada al `OBJETIVO` del prompt (`promptGoal()`), que es el texto que el modelo lee primero; el rechazo ya no se empuja como turno `user` con prefijo `SISTEMA:`. El aviso también queda como turno `system` en el historial, pero eso **no** lo convierte en un mensaje de sistema separado para el proveedor: `src/agent/llm.ts` aplana el historial a un único prompt (`HISTORIAL:` con líneas `SYSTEM: …`), así que lo que puede rescatar la corrida es el `OBJETIVO` corregido (ver «Arreglo del aviso del gate y sonda de rescate», abajo).

El mensaje de rechazo debe nombrar el trabajo que falta, por ejemplo:

```text
Cierre bloqueado: la tarea exige cambios en slug.mjs, slug.test.mjs y no hay
ninguna mutación aplicada. Aplica los cambios con fs.edit/fs.write y verifica;
una propuesta de fs.propose no modifica el workspace.
```

La puerta no sustituye los checks ni decide si `maxLength` está bien: sólo impide declarar terminado un objetivo de cambio que no cambió nada.

## Criterios de aceptación

- Una tarea sin `workContract` conserva el comportamiento actual; T5 puede cerrar sin editar y T4 puede limitarse al test.
- T2 con `requiredPaths: ['slug.mjs', 'slug.test.mjs']` y sin mutaciones aplicadas no cierra como `model`; cierra como `gate`/incompleto y el motivo nombra las rutas que faltan.
- T2 con las dos rutas editadas y `node --test` en verde puede cerrar normalmente.
- Una corrida que sólo usa `fs.propose.*` no cuenta como trabajo aplicado y recibe el aviso correspondiente.
- El `WorkGate` no se activa por heurísticas ni por el texto del objetivo: sólo por el contrato de la tarea.
- Los cuatro checks de T2, su enunciado y su casilla no cambian. La ficha no los usa para aprobar el gate.
- Tests: un caso de cierre bloqueado por ruta faltante, uno de cierre permitido con rutas aplicadas y verificación verde, y uno de tarea sin contrato que sigue cerrando. El caso de T2 se puede ejercitar con el fixture actual, sin cambiar sus checks.

## Qué no hace esta ficha

- **No hace pasar T2.** Si el modelo no implementa `maxLength`, el gate cerrará como incompleto; no escribirá el código por él. La capacidad del modelo y el gate son problemas distintos.
- **No cambia el criterio de T2**, sus cuatro checks, el enunciado ni la casilla. T2 sigue **0/3** hasta una corrida que cumpla los cuatro.
- **No globaliza** la exigencia de editar: T5 y T4 demuestran que hay tareas legítimas sin mutación de implementación.
- **No aplica propuestas.** `fs.propose.*` sigue siendo una salida de revisión, no una escritura.
- **No toca la guarda de lecturas** ni el umbral de `MAX_IDENTICAL_READS`; el problema medido aquí no fue un bucle de lecturas.
- **No reemplaza `VerifyGate`**: el gate de trabajo se suma antes; la verificación posterior sigue siendo la que decide si el cambio está en verde.

## Relación con otras fichas

- [`G1-T2-READ-LOOP`](G1-T2-READ-LOOP.md): mide el bucle de lecturas y ya concluyó que la guarda no explica el 0/3 actual. Esta ficha es el cierre sin trabajo, no otra guarda de repetición.
- [`G1-EMPTY-TURN`](G1-EMPTY-TURN.md): el turno vacío del proveedor es otra puerta; aquí hubo pasos y lecturas, y el cierre se aceptó por no haber mutación.
- [`G1-SUBAGENT-CLOSE`](G1-SUBAGENT-CLOSE.md): el contrato de cierre del subagente es texto para el hijo; esta ficha es una condición del workspace para el bucle de escritorio.

## Efecto en G1

- T2 sigue **0/3** y el issue de T2 sigue abierto; esta ficha no lo cierra.
- No mueve la tasa de las 24, el denominador, el p95 ni el umbral de 15 151 ms.
- No marca ninguna casilla. El gate, si se implementa, se medirá con una tanda nueva y el criterio de T2 se decidirá con sus cuatro checks, no con esta ficha.

## Evidencia posterior al gate (2026-12-05)

Misma tanda y mismo presupuesto que la evidencia original, ya con el `WorkGate` aplicado:

```bash
BASELINE_MODEL='nvidia/nvidia/nemotron-3.5-lightning-30b-a3b' \
EVAL_PORT=3280 npx tsx evals/baseline.ts --only T2 --runs 3
```

Presupuesto live por defecto: 300 s y 30 pasos por corrida. Medida sobre el árbol de `33e42bf` con `dirty: true` (el gate aún sin commitear); las tres filas quedaron en `evals/baseline-results.jsonl` (commit `fa99410`).

| Corrida | Pasos | Tools | Cierre | Checks | `diffs` |
| --- | ---: | ---: | --- | ---: | --- |
| T2-1 | 42 | 10 | `gate` / `error` | 1/4 | `[]` |
| T2-2 | 36 | 12 | `cap` / `error` | 1/4 | `[]` |
| T2-3 | 45 | 11 | `gate` / `error` | 1/4 | `[]` |

- **T2-1 y T2-3** llamaron sólo `fs.read`, `fs.glob` y `fs.list`, sin errores de tool. El cierre ya no es del modelo: `closeDetail` nombra las rutas que faltan («Gate de trabajo: faltan `slug.mjs`, `slug.test.mjs`…») y la corrida queda incompleta.
- **T2-2** no llegó al gate: intentó `fs.edit` con la ruta duplicada (`tests/tmp-evals/T2-…/tests/tmp-evals/T2-…/slug.mjs`, error de tool), luego `fs.propose.edit` —que no cuenta como trabajo aplicado— y agotó el tope de 30 pasos. Cierra como `cap`, también incompleta.

Ninguna corrida aplicó una mutación ni produjo diffs. Los cuatro checks de T2 siguen con sus nombres y criterios intactos, con el mismo 1/4; la casilla y el criterio de T2 no cambian y T2 sigue **0/3**.

## Evidencia tras el arreglo de rutas (2026-12-05)

Dos tandas más, mismo modelo y presupuesto (`--only T2 --runs 3`), después de corregir la resolución de rutas relativas al repo:

### Tanda A · commit `eef4c6e*` (árbol sucio)

| Corrida | Pasos | Tools | Cierre | Checks | `diffs` |
| --- | ---: | ---: | --- | ---: | --- |
| T2-1 | 54 | 13 | `cap` / `error` | 1/4 | `[]` |
| T2-2 | 28 | 7 | `gate` / `error` | 1/4 | `[]` |
| T2-3 | 53 | 11 | `no-progress` / `error` | 1/4 | `[]` |

Las tres se quedaron en lecturas (`fs.read`, `fs.list`, `fs.glob`): ninguna llamó `fs.edit`, `fs.write` ni `fs.propose.*`, así que el arreglo no llegó a ejercitarse. T2-1 agotó los pasos del modelo, T2-2 no cerró y T2-3 cortó por falta de progreso.

### Tanda B · commit `fe89a39` (árbol limpio)

| Corrida | Pasos | Tools | Cierre | Checks | `diffs` |
| --- | ---: | ---: | --- | ---: | --- |
| T2-1 | 45 | 10 | `gate` / `error` | 1/4 | `[]` |
| T2-2 | 48 | 11 | `gate` / `error` | 1/4 | `[]` |
| T2-3 | 51 | 11 | `gate` / `error` | 1/4 | `[]` |

Mismo patrón sin escrituras ni propuestas y `toolErrors` vacío: el gate bloqueó las tres. La sugerencia de ruta de `missingPathError` tampoco se usó, porque no hubo ningún error de ruta que corregir; esta tanda no muestra cambio atribuible a ella.

En ambas tandas los cuatro checks de T2 siguen con sus nombres y criterios, en 1/4; la casilla y el criterio no cambian y T2 sigue **0/3**. Las filas están en `evals/baseline-results.jsonl` (commits `f37e5f0` y `d0e0931`).

## Evidencia con un modelo más capaz (2026-12-05)

Mismo arnés, mismo presupuesto y mismo `--only T2 --runs 3`, cambiando sólo el modelo:

```bash
BASELINE_MODEL='nvidia/mistralai/mistral-large-4-1t-a52b' \
EVAL_PORT=3280 npx tsx evals/baseline.ts --only T2 --runs 3
```

Corrió sobre `fdde8f1` con el árbol limpio. Duración p50 81,3 s (54 s – 139,9 s).

| Corrida | Pasos | Tools | Cierre | Checks | `diffs` |
| --- | ---: | ---: | --- | ---: | --- |
| T2-1 | 27 | 10 | `model` / `completed` | 4/4 | `slug.mjs`, `slug.test.mjs` |
| T2-2 | 27 | 10 | `model` / `completed` | 4/4 | `slug.mjs`, `slug.test.mjs` |
| T2-3 | 27 | 10 | `model` / `completed` | 4/4 | `slug.mjs`, `slug.test.mjs` |

Las tres repitieron la misma secuencia: `fs.read`, `fs.grep`, `fs.list`, dos lecturas, un `fs.edit` por archivo, dos lecturas de verificación y `shell.run`. Sin `fs.propose.*`, sin errores de tool y sin `outOfScope`. El gate de trabajo no intervino porque las ediciones estaban aplicadas, y la sugerencia de ruta tampoco se usó: no hubo ningún error de ruta.

Esto separa los dos problemas: con el mismo código y el mismo presupuesto, T2 cierra `model`/`completed` cuando el modelo sabe editar, así que el bloqueo de T2 con el modelo de la baseline es del modelo, no de la resolución de rutas.

**No aprueba T2 en el sentido de la baseline:** la ficha mide el modelo de la baseline (`nemotron-3.5-lightning-30b-a3b`), que sigue **0/3** con 1/4 checks. Esta tanda sólo muestra que el arnés, el gate y los checks funcionan con otro modelo; los cuatro checks, su enunciado, la ficha y la casilla de T2 no cambian. Las filas están en `evals/baseline-results.jsonl` (commit `bb61975`).

### Nemotron 3 Ultra 550B (2026-12-05)

Para separar «30B es el límite» de «el modelo no edita» se repitió la tanda con el nemotron más grande del catálogo NIM, mismo comando y presupuesto:

```bash
BASELINE_MODEL='nvidia/nvidia/nemotron-3-ultra-550b-a55b' \
EVAL_PORT=3280 npx tsx evals/baseline.ts --only T2 --runs 3
```

Corrió sobre `9c2d3fd*` con el árbol sucio (el arreglo de `cwd` aún sin commitear). Duración p50 59,7 s. Las filas de esta tanda están en `evals/baseline-results.jsonl` (commit `008f954`).

| Corrida | Pasos | Tools | Cierre | Checks | `diffs` |
| --- | ---: | ---: | --- | ---: | --- |
| T2-1 | 34 | 14 | `cap` / `error` | 4/4 | `slug.mjs`, `slug.test.mjs` |
| T2-2 | 33 | 14 | `cap` / `error` | 4/4 | `slug.mjs`, `slug.test.mjs` |
| T2-3 | 33 | 13 | `cap` / `error` | 4/4 | `slug.mjs`, `slug.test.mjs` |

- Las tres aplican las dos ediciones y pasan los cuatro checks: el tamaño no era el obstáculo para producir el cambio.
- **Ninguna cierra limpio**: las tres agotan el tope de 30 pasos del modelo y terminan en `cap`/`error`, sin respuesta final. Tampoco cierran por gate, porque el trabajo sí está aplicado.
- T2-3 repite el vicio de ruta de la familia: dos errores de tool, `shell.run` con `cwd` y `fs.list` con `tests/tmp-evals/T2-…` —la ruta del workspace escrita desde la raíz del repo—. El arreglo de resolución cubre `fs.read`/`fs.edit`/`fs.write`; el `cwd` de `shell.run` se atiende aparte.

La tanda previa con `nvidia/llama-3.1-nemotron-70b-instruct` no se registra: ese id no figura en `/v1/models` de NIM (31 modelos), el endpoint devolvía turnos vacíos y sus filas se descartaron.

#### Tras el arreglo del `cwd` de `shell.run` (2026-12-05)

Misma tanda sobre `5f177c5` con el árbol limpio, ya con el `cwd` resuelto. Sus filas están en `evals/baseline-results.jsonl` (commit `6fc3e8f`):

| Corrida | Pasos | Tools | Cierre | Checks | `diffs` |
| --- | ---: | ---: | --- | ---: | --- |
| T2-1 | 30 | 12 | **`model` / `completed`** | 4/4 | `slug.mjs`, `slug.test.mjs` |
| T2-2 | 34 | 13 | `budget` / `error` | 4/4 | `slug.mjs`, `slug.test.mjs` |
| T2-3 | 34 | 14 | `budget` / `error` | 4/4 | `slug.mjs`, `slug.test.mjs` |

- **T2-1 cierra limpio en 30 pasos**, con las dos ediciones y `shell.run` al final: es el paso que antes fallaba por el `cwd` relativo al repo, y aquí corrió sin error.
- **T2-2 y T2-3 ya no agotan por `cap`** sino por `budget`, con el detalle «Se agotó el presupuesto de pasos antes de ejecutar las tools» a los 34 pasos.
- **Desaparecen los dos errores de `cwd`** de la tanda anterior. Queda uno distinto en T2-2: `fs.edit` sobre `tests/slug.test.mjs` —la ruta del workspace sin su tramo `tmp-evals/T2-…`—, que el recorte de prefijo no corrige porque no lo incluye; el modelo lo resolvió en el turno siguiente y las dos ediciones quedaron aplicadas.

#### Segunda tanda tras el arreglo (2026-12-05)

Repetición con el mismo modelo y presupuesto, sobre `5f177c5*` con el árbol sucio. Duración p50 59,8 s. Sus filas están en `evals/baseline-results.jsonl` (commit `6fc3e8f`, junto con las de la tanda anterior).

| Corrida | Pasos | Tools | Cierre | Checks | `diffs` | Errores |
| --- | ---: | ---: | --- | ---: | --- | ---: |
| T2-1 | 25 | 10 | `model` / `completed` | 4/4 | `slug.mjs`, `slug.test.mjs` | 0 |
| T2-2 | 23 | 9 | `model` / `completed` | 4/4 | `slug.mjs`, `slug.test.mjs` | 0 |
| T2-3 | 24 | 10 | `model` / `completed` | 4/4 | `slug.mjs`, `slug.test.mjs` | 0 |

- **T2 3/3 en `model`/`completed`**, con 23–25 pasos, muy por debajo del tope, y `toolErrors` vacío en las tres.
- Las tres siguieron la misma secuencia: lecturas, `fs.list`, un `fs.edit` por archivo, verificación y `shell.run` al final.
- Las filas no guardan el `cwd` que pasó el modelo, así que no puede afirmarse que usara la forma relativa al repo; lo que sí se ve es que `shell.run` corrió sin error en las tres. El caso concreto queda cubierto por el test de `tests/agentTools.test.ts`.

**No aprueba T2 ni cambia nada de su evaluación:** la ficha mide el modelo de la baseline (`nemotron-3.5-lightning-30b-a3b`), que sigue **0/3** con 1/4 checks. Los cuatro checks, su enunciado, la ficha y la casilla de T2 quedan intactos; las filas están en `evals/baseline-results.jsonl`: la primera tanda en `008f954` y las dos posteriores en `6fc3e8f`.

## Nota de modelo (2026-12-05)

El criterio de T2 se mide contra el modelo de la baseline, `nvidia/nvidia/nemotron-3.5-lightning-30b-a3b`. Las tandas con otros modelos son sondas de diagnóstico, no una segunda baseline: no se suman a su porcentaje ni cambian la casilla.

**Un 0/3 por tanda no es una imposibilidad.** El 30B pasó T2 una vez, el 2026-11-30 sobre `2b178ba`; lo que muestran las tandas es que la pasada es rara, no que el modelo no pueda lograrla.

| Modelo | Clase | Corridas T2 | Resultado | Uso |
| --- | --- | ---: | --- | --- |
| `nvidia/nvidia/nemotron-3.5-lightning-30b-a3b` | baseline | 24 | **1 pasada**, 0 con diffs | criterio de T2 |
| `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | capacidad alta | 9 | 9/9 checks; 4 `model`, 3 `cap`, 2 `budget` | sonda de tamaño |
| `nvidia/mistralai/mistral-large-4-1t-a52b` | capacidad alta | 3 | 3/3 `model`/`completed` | sonda de contraste |
| `nvidia/llama-3.1-nemotron-70b-instruct` | — | 0 | id ausente de `/v1/models`; filas descartadas | descartado |

Sobre el 1/24 del 30B:

- Esa única pasada es del 2026-11-30 sobre `2b178ba`, con 4/4 checks y `stopReason: completed`, pero **sin `diffs` ni `toolNames`**: la instrumentación llegó en `71f57aa`, así que no se puede saber qué editó.
- De las 24 filas, **ninguna registra diffs**: el 30B no aplicó un solo cambio en T2 en las corridas instrumentadas. Los cierres se reparten entre `null` (9, filas previas a `closeReason`), `model` (6), `gate` (6), `cap` (2) y `no-progress` (1).
- Las 15 corridas posteriores a los gates no incluyen ninguna pasada, mientras que las 9 anteriores a los gates incluyen una. La diferencia no es significativa con esta muestra y queda como pregunta abierta, no como regresión demostrada.
- El A/B del 2026-12-05 con el modelo de la baseline —3 corridas en `2b178ba`, donde había pasado, y 3 en `b8261ca`— dio **0/3 en los dos lados**: la pasada no se reprodujo. En `2b178ba` las tres cerraron `stopReason: completed` sin trabajo aplicado, que es exactamente el cierre que el gate ahora rechaza; en HEAD cerraron `no-progress`, `cap` y `gate`, con un diff en T2-2. Se amplió después a 6 + 6 (abajo).
- Por eso el 0/3 de las tandas se lee como «no reproducible con 3 corridas», no como «T2 es imposible para este modelo»: hace falta subir la muestra (6–9 corridas por lado) para estimar la tasa.
- Las filas mezclan esquemas (nueve sin `closeReason` ni `diffs`), así que cualquier agregado histórico hay que leerlo con esa salvedad.

### A/B controlado del 30B (6 + 6, 2026-12-05)

Mismo modelo, mismo comando y mismo presupuesto en los dos lados: `BASELINE_MODEL='nvidia/nvidia/nemotron-3.5-lightning-30b-a3b' EVAL_PORT=3280 npx tsx evals/baseline.ts --only T2 --runs 6`, primero sobre `2b178ba` (checkout detached) y después sobre `10e7574` (HEAD). Las filas están en `evals/baseline-results.jsonl` (commit `106aede`).

| Lado | Corridas | Pasadas | Pasos | Cierres | Diffs | Checks |
| --- | ---: | ---: | --- | --- | --- | --- |
| `2b178ba` | 6 | **0/6** | 7–32 | `stopReason: completed` en las seis, sin `closeReason` | 0 en todas | 1/4 |
| `10e7574` (HEAD) | 6 | **0/6** | 30–54 | `gate` 3, `no-progress` 2, `cap` 1 | `slug.mjs` en dos corridas | 3/4 en dos, 1/4 en cuatro |

- **El commit viejo cierra en falso**: una corrida “completó” con 7 pasos y 2 tool calls y otra con 23 pasos, ninguna con diff aplicado. Es el bug de G1, no una pasada legítima.
- **HEAD cierra con motivo**: tres rechazos del gate, dos cortes por falta de progreso y un tope de pasos; dos corridas sí editaron `slug.mjs` y se quedaron sin el test (3/4).
- **El presupuesto de pasos no se endureció**: `budgetedStepCount()` excluye los avisos de repetición, así que hay más margen que cuando se comparaba `steps.length`; que HEAD use más pasos es conducta del modelo, no un límite más ajustado.
- Con esto, la pasada única del 2026-11-30 sigue siendo una entre 9 corridas pre-gate (3 de la primera sonda + 6 de este A/B): los gates no la explican. Los cuatro checks de T2, su enunciado y la casilla quedan intactos.

## Arreglo del aviso del gate y sonda de rescate (2026-12-06)

El aviso del gate se empujaba con `pushTurn('user', 'SISTEMA: …')`, igual que el gate de verificación. Con el objetivo pidiendo cerrar, ese turno competía y perdía: el modelo leía primero el enunciado y cerraba igual. Por eso el rechazo bloqueaba la corrida sin producir la edición.

**Arreglo** (commit `5d51131`, ya en `main` y pusheado):

- La corrección se anexa al `OBJETIVO` del prompt (`promptGoal()`), que es lo que el modelo lee primero. Ambas vías —nativa y JSON— reciben el objetivo corregido, y es eso lo que se acredita como rescate, no el rol del turno.
- El aviso deja de empujarse como turno `user` con prefijo `SISTEMA:` y queda como turno `system` en el historial. Pero **el transporte no lo entrega como mensaje de sistema**: `src/agent/llm.ts` arma un solo prompt con `OBJETIVO: …`, `PLAN ACTUAL`, `PASOS RECIENTES` e `HISTORIAL:` (con líneas `SYSTEM: …` / `USER: …` dentro del mismo texto), y `sessionTypes.turnFrom` degrada ese rol a `user` al recargar un thread. Para el 30B el cambio de canal es la etiqueta, no un canal nuevo; por eso la medición de la sonda se apoya en el `OBJETIVO`.
- Límite conocido del arreglo: el rol `system` sólo ordena el historial interno. Si en el futuro se quiere que el proveedor reciba un mensaje de sistema real, hay que mandarlo por `systemInstruction`; hoy no se hace y este issue no lo afirma.
- `refusalForWork` reformula el objetivo («el objetivo de esta tarea es dejar aplicado el cambio en …») en vez de prohibir el cierre; se quitó «No cierres».
- El gate de verificación queda intacto: sigue como turno `user` con `SISTEMA:`, porque `tests/agentVerifyGate.api.test.ts` depende de ese texto.
- Tests: `tests/agentLoop.test.ts` exige el aviso en `ctx.history` con rol `system` (el array interno, no el payload del proveedor) y `CORRECCIÓN DEL OBJETIVO` en el goal; `tests/workContract.test.ts` repite T2 con un rechazo y exige el texto reformulado, sin «No cierres».

**Sonda.** `scripts/g1-gate-rescue.ts` con `RESCUE_MODEL='nvidia/mistralai/mistral-large-4-1t-a52b'`, el contrato de T2 y un objetivo que invita a cerrar antes del test (`RESCUE_VARIANT=early`). Mide las ediciones `fs.edit`/`fs.write` posteriores al primer rechazo del gate:

| Momento | Corridas | Edición tras el rechazo | Resultado |
| --- | ---: | ---: | --- |
| Antes del arreglo | 3 | **0/3** | cierre `gate` y 3/4 checks en las tres |
| Después del arreglo | 6 | **2/6** | dos rescates con `slug.test.mjs` editado y **4/4**; dos cierres `gate` fatales y dos `timeout` |

En la variante `defer` (3 corridas) ninguna llegó al rechazo: las tres agotaron pasos.

La muestra es **chica** (3 + 6 corridas, con un modelo distinto del de la baseline y `RESCUE_TIMEOUT_MS` propio para no cortar por el default de 5 min): indica que el aviso ahora puede convertirse en trabajo, no una tasa. No es una corrida de la baseline, no toca los cuatro checks, su enunciado ni la casilla, y T2 sigue **0/3** con el 30B.

## Evidencia de la instrumentación

- Commit de instrumentación y filas: `71f57aa` (`Instrumenta las corridas de T2 con tools, pasos, errores y diff`).
- Filas: `evals/baseline-results.jsonl`, `taskId: "T2"`, `subset: true`, `toolNames`, `stepTitles`, `toolErrors`, `diffs`.
- Verificación de la instrumentación: `npm run typecheck`, `npx vite build` y `npx vitest run tests/unit/isolatedRun.test.ts tests/unit/isolatedRunner.test.ts` (6/6).
