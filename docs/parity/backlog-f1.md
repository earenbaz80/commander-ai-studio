# Backlog ejecutable — Fase 1 (CLI/TUI de primera clase y sesión única)

> **Base:** fase **F1** de [ROADMAP.md](../../ROADMAP.md) §3.
> **Estado:** los **14 issues están cerrados como completados** (#2–#15; el #1 es un PR ajeno a este backlog). La tabla de §2 enlaza cada ID con su issue; los cuerpos versionados están en [docs/parity/issues/](issues/README.md).
> **G1: NO CERRADO.** El cierre de los issues acredita la implementación y sus pruebas, no el dogfooding de 5 días. Ver §7.
> **Estimaciones:** días-persona, ±30 %. Suman **21,0 d-persona**, que con 2 personas en paralelo son ≈ 11–12 días de calendario; el gate G1 añade 5 días de dogfooding.
> **Regla de cierre de cada issue:** `tsc --noEmit` + pruebas focalizadas en verde. Si toca UI, además `vite build`. Ningún issue se cierra con mocks que sustituyan una aserción real.

## 1. Punto de partida real (lo que hay hoy)

| Pieza | Estado actual | Consecuencia para F1 |
| --- | --- | --- |
| `bin/commander.ts` | Comandos `serve`, `build`, `config`, `doctor`, `session`, `mcp`, `agent`, `completion`, `skills` | `agent` es de una pasada; no hay REPL ni `--resume`/`--fork` |
| `src/cli/agentClient.ts` | Bucle propio del CLI: piensa → `/api/agent/run-tool` → repite | No pasa por el motor de sesión del servidor; `ask_user` ya se resuelve en el cliente y `update_plan` sigue filtrado |
| `src/cli/tui.ts` | Spinner, render ANSI y prompt de preguntas | Falta REPL y diff |
| `src/cli/sessionStorage.ts` | Sesiones JSON de chat en `.commander/sessions` | No guarda plan, approvals ni pasos del agente |
| `agentSession.ts` (servidor) | `AgentSession` con plan y pasos | Sin approvals, sin `ask_user` en el bucle del servidor y sin persistencia durable |
| `POST /api/agent/sessions` | Crea un **contexto padre** para subagentes | No arranca ni reanuda un bucle |
| `src/agent/permissionRules.ts` | Reglas `allow`/`ask`/`deny` en `localStorage` | El CLI no las ve: sólo aplica el modo y la allowlist del servidor |
| `src/agent/subagentTemplates.ts` | 6 roles: `file-explorer`, `researcher`, `reviewer`, `planner`, `coder`, `tester` | Allowlist/modo validados y worktree opcional por subagente |
| Pruebas del CLI | Suite de contrato, E2E y `ask_user` | Todo entregable nace con su prueba |

## 2. Tabla de issues

| ID | Issue | Estado | Título | d-persona | Depende de | PR |
| --- | --- | --- | --- | --- | --- | --- |
| F1-01 | [#2](https://github.com/earenbaz80/commander-ai-studio/issues/2) | Cerrado | Contrato de eventos y estado de sesión (v2, compatible) | 1,0 | — | PR1 |
| F1-02 | [#3](https://github.com/earenbaz80/commander-ai-studio/issues/3) | Cerrado | Sesión autoritativa en el servidor con persistencia durable | 2,5 | F1-01 | PR1 |
| F1-03 | [#4](https://github.com/earenbaz80/commander-ai-studio/issues/4) | Cerrado | Stream de eventos reanudable (`Last-Event-ID`) | 1,5 | F1-02 | PR1 |
| F1-04 | [#5](https://github.com/earenbaz80/commander-ai-studio/issues/5) | Cerrado | Canal de aprobaciones servidor ↔ CLI (allow/deny/allow-session) | 2,5 | F1-02 | PR2 |
| F1-05 | [#6](https://github.com/earenbaz80/commander-ai-studio/issues/6) | Cerrado | Diff por hunk en terminal | 1,0 | F1-04 | PR2 |
| F1-06 | [#7](https://github.com/earenbaz80/commander-ai-studio/issues/7) | Cerrado | `ask_user` en el CLI | 1,5 | F1-04 | PR2 |
| F1-07 | [#8](https://github.com/earenbaz80/commander-ai-studio/issues/8) | Cerrado | Reglas de permisos del escritorio aplicadas en el CLI | 1,5 | F1-04 | PR2 |
| F1-08 | [#9](https://github.com/earenbaz80/commander-ai-studio/issues/9) | Cerrado | REPL interactivo con comandos | 2,5 | F1-02, F1-06 | PR3 |
| F1-09 | [#10](https://github.com/earenbaz80/commander-ai-studio/issues/10) | Cerrado | Selección de modelo/agente y preferencias | 1,0 | F1-08 | PR3 |
| F1-10 | [#11](https://github.com/earenbaz80/commander-ai-studio/issues/11) | Cerrado | `--resume` y `--fork` sin duplicar tool calls | 1,0 | F1-02 (flags), F1-08 (comandos) | PR3 |
| F1-11 | [#12](https://github.com/earenbaz80/commander-ai-studio/issues/12) | Cerrado | Regresión del contrato `--json`/NDJSON | 0,5 | F1-01 | PR3 |
| F1-12 | [#13](https://github.com/earenbaz80/commander-ai-studio/issues/13) | Cerrado | Seis subagentes con allowlist y worktree opcional | 2,0 | F1-02 | PR4 |
| F1-13 | [#14](https://github.com/earenbaz80/commander-ai-studio/issues/14) | Cerrado | Plan persistente con estados, archivos y criterios | 1,0 | F1-02 | PR4 |
| F1-14 | [#15](https://github.com/earenbaz80/commander-ai-studio/issues/15) | Cerrado | Arnés E2E del CLI con proveedor falso determinista | 1,5 | F1-02, F1-04, F1-08 | PR5 |

## 3. Issues

### F1-01 — Contrato de eventos y estado de sesión (v2, compatible)

**Labels:** `f1`, `p0`, `area:cli`, `area:agent`
**Estimación:** 1,0 d-persona · **Depende de:** nada

**Por qué.** Hoy los eventos del CLI son un `switch` de tipos sin versión y el estado de sesión no está definido en ningún sitio compartido. Sin contrato, cada issue posterior inventa su forma y el NDJSON se rompe para la extensión y para `scripts/github-agent.ts`.

**Alcance**
- Definir en `src/agent/sessionTypes.ts` (nuevo) `SessionStateV2`: `id`, `goal`, `cwd`, `model`, `mode`, `status`, `turns`, `steps[]`, `plan[]`, `pendingApproval`, `schemaVersion: 2`.
- Definir `CliEventV2` conservando los `type` actuales (`status`, `chunk`, `thought`, `tool_call`, `tool_result`, `answer`, `error`) y añadiendo `plan`, `approval_request`, `approval_result`, `question`, `session`.
- Serializador único (`encodeEvent`) usado por `--json`, por el SSE y por la TUI.
- Validación de lectura tolerante: un campo desconocido no rompe al consumidor.

**Fuera de alcance:** cambiar el transporte, añadir dependencias, tocar la UI.

**Criterios de aceptación**
- [x] Todo evento emitido lleva `schemaVersion: 2` y un `seq` monotónico por sesión.
- [x] Un consumidor que ignore campos nuevos sigue funcionando con el flujo actual.
- [x] `SessionStateV2` se puede serializar y volver a leer sin pérdida (round-trip).

**Pruebas**
- `tests/cli/eventContract.test.ts`: round-trip de estado; todos los `type` documentados; campo desconocido tolerado; `seq` estrictamente creciente.
- `tests/cli/ndjson.golden.test.ts`: una corrida guionizada produce exactamente las líneas del golden (se actualiza a mano, no con `--update`).

**Archivos:** `src/agent/sessionTypes.ts` (nuevo), `src/cli/agentClient.ts`, `src/cli/tui.ts`, `docs/API.md`.

---

### F1-02 — Sesión autoritativa en el servidor con persistencia durable

**Labels:** `f1`, `p0`, `area:agent`, `area:server`
**Estimación:** 2,5 d-persona · **Depende de:** F1-01

**Por qué.** El CLI reimplementa el bucle (`agentClient.ts`) y el servidor sólo guarda un contexto padre para subagentes. Sin una sesión que viva en el servidor, `--resume`, approvals y plan no tienen dónde persistir.

**Alcance**
- `POST /api/agent/sessions` crea una sesión **ejecutable** cuando llega `run: true`; sin `run` mantiene el comportamiento actual (contexto para subagentes).
- `POST /api/agent/sessions/:id/message` añade un turno y arranca el bucle; `GET /api/agent/sessions/:id` devuelve `SessionStateV2`; `POST .../cancel` ya existe y se reutiliza.
- Persistencia write-through en `.commander/agent-sessions/<id>.json` con escritura atómica (`tmp` + `rename`) y `schemaVersion`.
- Cargar una sesión existente al arrancar el servidor (lazy, por id) y no ejecutar nada sola.
- Límites: 50 sesiones, 200 pasos y 2 MB por archivo de estado; al superarlos se trunca lo viejo, nunca se corrompe el JSON.

**Fuera de alcance:** approvals (F1-04), streaming reanudable (F1-03), plan con estados (F1-13).

**Criterios de aceptación**
- [x] Una sesión creada con `run: true` avanza pasos y termina en `completed`, `failed` o `cancelled`.
- [x] Reiniciar el servidor y pedir `GET /api/agent/sessions/:id` devuelve el mismo estado (pasos, turnos, plan).
- [x] Dos peticiones concurrentes a `message` sobre la misma sesión no duplican pasos (la segunda recibe 409).
- [x] Un `id` inexistente responde 404 y uno con `..` responde 400.

**Pruebas**
- `tests/agentSessions.api.test.ts` (arnés `startServer()`): crear, ejecutar con proveedor falso, estado, cancelar, 404/400, 409 concurrente.
- `tests/agent/sessionPersistence.test.ts`: escritura atómica, truncado por límites y relectura tras “reinicio” (instancia nueva).
- Comando: `npm run test:node -- tests/agentSessions.api.test.ts` y `vitest run --project node tests/agent/sessionPersistence.test.ts`.

**Archivos:** `agentSession.ts`, `server.ts`, `src/agent/sessionStore.ts` (nuevo), `src/agent/sessionTypes.ts`.

---

### F1-03 — Stream de eventos reanudable

**Labels:** `f1`, `p0`, `area:server`, `area:cli`
**Estimación:** 1,5 d-persona · **Depende de:** F1-02

**Por qué.** El SSE actual de subagentes manda la lista completa al conectar. Para que el CLI muestre una corrida lanzada desde el escritorio hace falta un stream con cursor, y para que una caída de red no duplique pasos.

**Alcance**
- `GET /api/agent/sessions/:id/stream` con `id: <seq>` en cada evento y soporte de `Last-Event-ID` (cabecera) y `?after=<seq>`.
- Buffer en memoria por sesión de los últimos 1 000 eventos; si el cliente pide un `seq` ya desalojado, se emite `event: resync` con `SessionStateV2` completo.
- Keep-alive cada 15 s y cierre limpio al cancelar o borrar la sesión (`event: gone`).
- El cliente del CLI reconecta una vez por caída con backoff 250 ms → 1 s → 2 s (máximo 3 intentos) y deduplica por `seq`.

**Criterios de aceptación**
- [x] Cortar la conexión a mitad de corrida y reconectar con `Last-Event-ID` no repite ni pierde eventos.
- [x] Un `seq` desalojado produce `resync` y el cliente reconstruye el estado sin ejecutar tools.
- [x] `GET .../stream` de una sesión inexistente responde 404 antes de abrir el stream.
- [x] El stream no mantiene viva la sesión si el cliente se va; la corrida sigue en el servidor.

**Pruebas**
- `tests/agent/sessionStream.test.ts`: secuencia completa, reconexión con `Last-Event-ID`, `resync`, `gone`, keep-alive (timer falso).
- `tests/cli/reconnect.test.ts`: cliente con `AbortController` que corta y reconecta; cuenta de `tool_call` idéntica.

**Archivos:** `server.ts`, `agentSession.ts`, `src/cli/agentClient.ts`.

---

### F1-04 — Canal de aprobaciones servidor ↔ CLI

**Labels:** `f1`, `p0`, `area:agent`, `area:cli`, `security`
**Estimación:** 2,5 d-persona · **Depende de:** F1-02

**Por qué.** Es el hueco de seguridad y de producto más grande: el CLI no puede aprobar nada, y el servidor ejecuta tools peligrosas con sólo el modo y la allowlist. Sin canal, `--write` y las tools que piden aprobación no son equivalentes al escritorio.

**Alcance**
- `ApprovalRequestV2`: `{id, sessionId, tool, input, diff?, hunks?, createdAt, expiresAt}`; `POST /api/agent/sessions/:id/approvals/:approvalId` con `{decision: 'allow'|'deny'|'allow-session', reason?}`.
- El bucle pide aprobación para toda tool marcada `danger`, `github.comment`, `shell.run` fuera de allowlist y toda escritura; las de lectura no preguntan.
- Timeout de 5 min → `deny` con motivo `timeout`; cancelar la sesión resuelve todas las pendientes como `deny`.
- Idempotencia: repetir la misma decisión devuelve 200 con el mismo resultado; una decisión distinta sobre una ya resuelta devuelve 409.
- `allow-session` recuerda la regla sólo para esa sesión, nunca en disco.

**Criterios de aceptación**
- [x] Denegar una escritura no modifica ni un byte (hash del árbol antes/después idéntico).
- [x] Aprobar aplica el cambio y el paso queda en el estado con su decisión.
- [x] `allow-session` no vuelve a preguntar la misma tool+patrón dentro de la sesión y no afecta a otra sesión.
- [x] Un timeout deniega y la corrida continúa sin ejecutar la tool.
- [x] Una decisión repetida es idempotente; una contradictoria responde 409.
- [x] Ningún approval incluye tokens ni rutas fuera del proyecto en el mensaje de error.

**Pruebas**
- `tests/agent/approvalChannel.test.ts`: allow, deny, allow-session, timeout, idempotencia, 409, cancelación en bloque.
- `tests/agent/approvalEndpoints.test.ts` (arnés HTTP): contrato y códigos de estado.
- `tests/agent/denyWritesNothing.test.ts`: hash de `tmpdir` antes/después de denegar `fs.write`, `fs.edit` y `shell.run`.

**Archivos:** `agentSession.ts`, `src/agent/types.ts`, `server.ts`, `src/cli/agentClient.ts`, `docs/API.md`.

---

### F1-05 — Diff por hunk en terminal

**Labels:** `f1`, `p0`, `area:cli`
**Estimación:** 1,0 d-persona · **Depende de:** F1-04
**Estado:** Implementado y cerrado — 2026-11-09.

**Por qué.** Aprobar sin ver el cambio es peor que no aprobar. El escritorio ya muestra diff; el CLI necesita el mismo contenido, con contexto y sin dependencias nuevas.

**Alcance**
- Generador de diff unificado propio (contexto 3 líneas) para `fs.write` y `fs.edit`, reutilizando la lectura previa del archivo.
- Render por hunk con número de línea, `+`/`-`, color sólo si TTY y `NO_COLOR` ausente.
- Respuesta en el REPL: `a` aprobar, `d` denegar, `s` aprobar para la sesión, `?` detalle del hunk, `q` denegar y detener.
- Tope de 400 líneas mostradas con aviso de truncado explícito.

**Criterios de aceptación**
- [x] Un `fs.edit` de varias regiones muestra hunks separados y correctos.
- [x] `NO_COLOR=1` produce una salida estable, sin secuencias ANSI.
- [x] Un diff mayor que el tope lo dice y nunca finge estar completo.
- [x] Aprobar desde el diff aplica exactamente el contenido mostrado.

**Implementación.** `src/cli/diff.ts` pinta el diff por hunk con números de línea, signos y color condicionado a TTY/`NO_COLOR`, con tope de 400 líneas y aviso explícito de truncado. El prompt acepta `a`/`d`/`s`, `?` recorre hunks y `q` deniega y detiene. El servidor genera el preview con `diffLines`/`toUnifiedDiff` (contexto 3), así que las ediciones multi-región llegan separadas.

**Pruebas**
- `tests/cli/diffRender.test.ts`: 7/7 — hunks, CRLF, archivo nuevo, truncado, `NO_COLOR` y aplicación exacta.
- `tests/cli/approvalPrompt.test.ts`: 10/10 — teclas nuevas y menú anterior.
- `tests/agent/approvalChannel.test.ts` + `approvalEndpoints.test.ts`: 7/7 — contrato de aprobaciones.
- `tests/cli/e2e.test.ts`: 16/16 — regresión del CLI.
- `tsc --noEmit`, `vite build` y `check:rules` en verde.

**Archivos:** `src/cli/diff.ts` (nuevo), `src/cli/tui.ts`, `agentSession.ts`, `tests/cli/diffRender.test.ts`.

---

### F1-06 — `ask_user` en el CLI

**Labels:** `f1`, `p0`, `area:cli`, `area:agent`
**Estimación:** 1,5 d-persona · **Depende de:** F1-04
**Estado:** Implementado y cerrado — commit `4a7098b` (2026-11-09).

**Por qué.** El CLI filtra `ask_user` explícitamente, así que el agente supone en vez de preguntar. En el escritorio ya existe el modal y el canal.

**Alcance**
- Ofrecer `ask_user` al modelo en el CLI y resolverlo en el cliente con el contrato `QuestionV2` (`kind: 'question'`), sin enviarlo a `/api/agent/run-tool`.
- Pregunta con `header`, hasta 6 opciones numeradas y texto libre si `allowFreeText`; opción vacía reintenta; `q` cancela la pregunta (la tool devuelve error, la corrida sigue).
- Timeout de 10 min → cancela la pregunta con motivo `timeout`.
- La pregunta y la respuesta quedan en `turns` y en el NDJSON (`question`, `tool_result` y la respuesta final).

**Criterios de aceptación**
- [x] La corrida queda bloqueada hasta que hay respuesta o timeout.
- [x] La respuesta viaja como resultado de la tool y queda en el historial reanudable.
- [x] Cancelar no ejecuta ninguna tool posterior con datos inventados.
- [x] En `--json` la pregunta sale como evento, nunca como prompt interactivo.

**Implementación.** `runAgent` incluye `ask_user` en las function declarations y lo intercepta antes de `/api/agent/run-tool`: emite `question`, espera un `AskUserHandler` y persiste la respuesta en `turns` y en un paso `tool_result`. `promptQuestionAnswer` en `src/cli/tui.ts` implementa opciones numeradas, texto libre, reintento, `q`/Esc/Ctrl+C y timeout de 10 min; `bin/commander.ts` sólo lo conecta con dos TTY reales. Sin callback (`--json` o sin terminal) la pregunta se emite y la tool se cancela sin bloquear la corrida. El contrato `QuestionV2` es el mismo del canal de aprobaciones del escritorio; el bucle local no tiene `ApprovalQueue`.

**Pruebas**
- `tests/cli/askUser.test.ts`: 7/7 — opción, texto libre, opción inválida que reintenta, timeout, cancelación y `--json`; también comprueba que `ask_user` se ofrece al modelo y no se manda a `/api/agent/run-tool`.
- `tests/cli/e2e.test.ts`: 16/16 — regresión completa del CLI.
- `tests/cli/ndjson.golden.test.ts`: 1/1 — el contrato NDJSON no cambió.

**Archivos:** `src/cli/agentClient.ts`, `src/cli/tui.ts`, `bin/commander.ts`, `tests/cli/askUser.test.ts`, `tests/helpers/fakeAgentServer.ts`.

---

### F1-07 — Reglas de permisos del escritorio aplicadas en el CLI

**Labels:** `f1`, `p0`, `area:agent`, `security`
**Estimación:** 1,5 d-persona · **Depende de:** F1-04
**Estado:** Implementado y cerrado — 2026-11-09.

**Por qué.** `src/agent/permissionRules.ts` evalúa reglas `allow`/`ask`/`deny` en `localStorage`; el servidor no las conoce, así que el CLI puede ejecutar algo que el escritorio bloquearía. La paridad de permisos es criterio explícito de F1.

**Alcance**
- Persistir las reglas también en `.commander/permissions.json` (`rules[]`), manteniendo la UI como editor y una migración única desde `localStorage`.
- Evaluar `decide()` en el servidor antes de aprobar o ejecutar; `deny` gana siempre, `allow` evita el prompt, `ask` fuerza aprobación.
- La regla `deny` no se puede saltar con `allow-session` ni con una aprobación previa.
- Exponer `GET/PUT /api/agent/permission-rules?root=` para que la UI y el CLI lean la misma fuente.

**Criterios de aceptación**
- [x] Una regla `deny` del escritorio bloquea la misma tool en el CLI.
- [x] Una regla `allow` evita el prompt en CLI y en escritorio.
- [x] `ask` fuerza prompt aunque la tool no sea `danger`.
- [x] Las reglas son por proyecto y no viajan con el repo si `.commander/` está ignorado.
- [x] 10 casos adversariales (shell, escritura, red, MCP, subagente) no ejecutan nada fuera de política.

**Pruebas**
- `tests/permissions.test.ts`: 22/22 — `deny`/`allow`, aislamiento por proyecto y 12 casos adversariales con verificación de efectos laterales.
- `tests/unit/permissionRules.test.ts`: 11/11 — normalización, fusión sin duplicados, `needsHumanApproval` y migración desde `localStorage` con una sola importación.
- `tests/cli/e2e.test.ts`: 16/16 — regresión del CLI.
- `tsc`, `vite build`, `check:rules` y `check:criteria` en verde.

**Archivos:** `src/agent/permissionRules.ts`, `permissions.ts`, `agentTools.ts`, `agentSession.ts`, `server.ts`, `src/components/AgentApprovalModal.tsx`, `tests/permissions.test.ts`, `tests/unit/permissionRules.test.ts`.

---

### F1-08 — REPL interactivo con comandos

**Labels:** `f1`, `p0`, `area:cli`
**Estimación:** 2,5 d-persona · **Depende de:** F1-02, F1-06
**Estado:** Implementado y cerrado — 2026-11-09.

**Por qué.** `commander agent "<tarea>"` es de una pasada. OpenCode y Antigravity venden la terminal como superficie completa; sin REPL no hay continuidad ni comandos.

**Alcance**
- `commander` sin subcomando abre REPL; `commander agent` sigue siendo headless y no cambia.
- `node:readline/promises` (sin dependencias nuevas): prompt, historial en memoria, multilínea con `\` final, `Ctrl+C` cancela el turno actual sin salir, `Ctrl+D` sale.
- Comandos: `/help`, `/plan`, `/build`, `/review`, `/compact`, `/undo`, `/resume [id]`, `/fork [id]`, `/model`, `/agent`, `/exit`.
- `/compact` resume el historial con el presupuesto de `contextBudget.ts`; `/undo` reutiliza `undoRedo`.
- Sin TTY (pipe/CI): modo por líneas, sin colores ni spinner, misma semántica.

**Criterios de aceptación**
- [x] Una sesión de varios turnos conserva contexto y no reinicia el bucle.
- [x] `Ctrl+C` cancela la tool en vuelo y deja el REPL usable.
- [x] `/plan` y `/build` cambian de modo y el siguiente turno lo respeta.
- [x] `/exit` cierra sin dejar procesos ni sesiones huérfanas.
- [x] El modo sin TTY produce la misma secuencia de eventos que el interactivo.

**Implementación.** `ReplSession` reutiliza `runAgent` con `resumeFrom`, así que los turnos comparten sesión, plan y contador de pasos. `node:readline/promises` da prompt, historial y multilínea con `\` final; `Ctrl+C` aborta el `AbortSignal` del turno en vuelo y `Ctrl+D` cierra. Los once comandos (`/help`, `/plan`, `/build`, `/review`, `/compact`, `/undo`, `/resume`, `/fork`, `/model`, `/agent`, `/exit`) están implementados; `/compact` usa `compactTurns` y `/undo` reutiliza `nextUndoCandidate`. Con un pipe no hay ANSI ni spinner y la secuencia de eventos es la misma que con TTY.

**Pruebas**
- `tests/cli/repl.test.ts`: 7/7 — continuidad de sesión, `Ctrl+C` y siguiente turno, abort de tool, proceso real por stdin, `Ctrl+D` y equivalencia TTY/pipe.
- `tests/cli/replCommands.test.ts`: 4/4 — `/plan`→`/build` contra las tools, `/compact`, `/undo`, `/resume`, `/fork`, `/model`, `/agent` y `/exit`.
- `tests/cli/e2e.test.ts`: 16/16 — regresión del CLI headless con proveedor falso.
- `tsc --noEmit`, `vite build` y `check:rules` en verde.

**Archivos:** `bin/commander.ts`, `src/cli/repl.ts` (nuevo), `src/cli/tui.ts`.

---

### F1-09 — Selección de modelo/agente y preferencias

**Labels:** `f1`, `p1`, `area:cli`
**Estimación:** 1,0 d-persona · **Depende de:** F1-08
**Estado:** Implementado y cerrado — commit `7a5755f` (2026-11-09).

**Por qué.** Hoy el modelo sólo se elige por flag. En una sesión larga hay que poder cambiarlo sin salir, y el agente (plantilla) debe poder fijarse.

**Alcance**
- `/model <id>` y `/agent <plantilla>`; `/model` sin argumento lista los disponibles y marca el actual.
- Precedencia: flag > sesión > `commander.json` (`cli.lastModel`, `cli.lastAgent`, `cli.lastMode`) > defecto.
- Persistir al cambiar cada preferencia, con escritura atómica.

**Criterios de aceptación**
- [x] Cambiar de modelo a mitad de sesión afecta al turno siguiente, no al que está en vuelo.
- [x] La preferencia sobrevive a reiniciar el CLI.
- [x] Un id inválido responde con la lista y no cambia nada.

**Implementación.** `cli` es un bloque opcional del schema con `lastModel`, `lastAgent` y `lastMode`, sin defaults, así que las configs existentes no cambian. `getCliPreferences` lee el JSON crudo sin fusionar el entorno, y `saveCliPreferences` escribe sólo `cli.*` en un temporal que reemplaza con `renameSync`: no se guarda una API key que venga de una variable y no queda ningún `.tmp` si la escritura falla. El REPL resuelve la precedencia al arrancar, valida `/model` y `/agent` contra el catálogo y persiste en cada cambio; sin argumento o con un id desconocido responde con la lista y el actual sin tocar nada. `runTurn` captura el modelo al construir las opciones, así que el cambio entra en el turno siguiente y no en el que está en vuelo. `--mode` y `--agent` acompañan a `--model` en el subcomando `repl`.

**Pruebas**
- `tests/cli/modelSelection.test.ts`: 5/5 — precedencia flag/sesión/config/defecto, persistencia atómica sin `.tmp`, id inválido que no cambia nada y cambio de modelo durante un turno en vuelo.
- `tests/cli/repl.test.ts` + `tests/cli/replCommands.test.ts`: 10/10 — el REPL y sus comandos siguen verdes con las preferencias inyectadas.
- `tests/cli/e2e.test.ts`: 16/16 — regresión del CLI con proveedor falso.
- `tsc --noEmit`, `vite build` y `check:rules` en verde.

**Archivos:** `src/cli/repl.ts`, `src/config/index.ts`, `src/config/schema.ts`, `bin/commander.ts`, `tests/cli/modelSelection.test.ts`.

---

### F1-10 — `--resume` y `--fork` sin duplicar tool calls

**Labels:** `f1`, `p0`, `area:cli`, `area:server`
**Estimación:** 1,0 d-persona · **Depende de:** F1-02 (flags), F1-08 (comandos)

**Por qué.** Sin reanudar, cerrar la terminal pierde el trabajo. Es el criterio de continuidad de la fase y una de las cuatro pruebas críticas (T9).

**Alcance**
- `commander agent --resume <id> [--json]` continúa desde el estado persistido; `--fork <id>` crea una sesión nueva con copia inmutable del historial.
- `/resume` y `/fork` en el REPL; con id omitido muestran las últimas sesiones del proyecto.
- El estado reanudado conserva plan, approvals resueltas y contador de pasos; no repite tool calls ya ejecutadas.

**Criterios de aceptación**
- [x] Reanudar una sesión con 3 tools ejecutadas no repite ninguna.
- [x] `--fork` no muta la sesión original (hash del estado idéntico antes/después).
- [x] `--resume` de una sesión cancelada la deja reanudable, no la resucita en segundo plano.
- [x] `--json` con `--resume` mantiene el contrato de eventos.

**Pruebas**
- `tests/cli/e2e.test.ts`: resume con tres tools sin repetirlas, resume de una sesión cancelada, fork que no muta la original (estado idéntico antes/después) y sobre NDJSON v2 con `seq` creciente en los resume.

**Archivos:** `bin/commander.ts`, `src/cli/agentClient.ts`, `src/cli/repl.ts`, `agentSession.ts`.

---

### F1-11 — Regresión del contrato `--json`/NDJSON

**Labels:** `f1`, `p0`, `area:cli`, `contract`
**Estimación:** 0,5 d-persona · **Depende de:** F1-01

**Por qué.** La extensión de VS Code y `scripts/github-agent.ts` consumen NDJSON. Un cambio silencioso rompe CI sin que falle ningún test del agente.

**Alcance**
- Golden del flujo completo en `--json` (eventos y línea final `done`).
- Test de consumidor que parsea línea a línea y falla ante un `type` desconocido o una línea no-JSON.
- Ajustar `scripts/github-agent.ts` y `vscode-extension/` sólo si el contrato añade campos; nunca romper `answer`, `steps`, `errors`.

**Criterios de aceptación**
- [x] El golden cubre `status`, `thought`/`chunk`, `tool_call`, `tool_result`, `answer`, `error` y `done`.
- [x] Añadir un campo no rompe al consumidor; quitar uno existente sí falla el test.
- [x] `scripts/github-agent.ts` sigue extrayendo la respuesta final con el nuevo stream.

**Pruebas**
- `tests/cli/ndjsonCompat.test.ts` y `tests/unit/githubAgent.test.ts` (extender, no reescribir).

**Archivos:** `src/cli/agentClient.ts`, `scripts/github-agent.ts`, `src/github/agentCommand.ts`.

---

### F1-12 — Seis subagentes con allowlist y worktree opcional

**Labels:** `f1`, `p1`, `area:agent`
**Estimación:** 2,0 d-persona · **Depende de:** F1-02
**Estado:** Implementado y cerrado — 2026-11-09.

**Por qué.** Hoy hay 4 plantillas y ninguna puede escribir; el plan pide seis roles (explorer, planner, coder, reviewer, tester, researcher) con allowlist, modo y `maxSteps`.

**Alcance**
- Añadir `coder` (build: `fs.*`, `shell.run`, `read_diagnostics`) y `tester` (build: `fs.read`, `shell.run`, `read_diagnostics`, `fs.edit`).
- Validar en el servidor que `allowedTools` es subconjunto del registro y del modo; una tool denegada falla cerrado con error estructurado.
- `worktree: true` por subagente, reutilizando `worktrees.ts`; el worktree se limpia al terminar salvo `keepWorktree`.
- Mantener los nombres actuales (`file-explorer`, `researcher`, `reviewer`, `planner`) para no romper `spawn_agents`.

**Criterios de aceptación**
- [x] Los 6 roles se pueden lanzar y cada uno respeta su allowlist.
- [x] Un subagente con tool denegada no la ejecuta y devuelve error, no éxito vacío.
- [x] 6 subagentes corren en paralelo sin pisarse el estado.
- [x] El worktree de un subagente no contamina el árbol principal y se limpia al cerrar.

**Pruebas**
- `tests/unit/subagentTemplates.test.ts`: 4/4 — seis roles, allowlist válida, modo coherente, `maxSteps` en rango y rechazo de plantilla/tool desconocidas.
- `tests/agent/subagents.test.ts`: 4/4 — proveedor falso, tool denegada sin efecto lateral, seis en paralelo y worktree aislado y limpiado.
- `tests/agentTaskIntegration.test.ts`: 3/3 — el executor previo sigue verde.
- `tsc --noEmit`, `vite build`, `tests/cli/e2e.test.ts` 16/16, `check:rules` y `check:criteria` en verde.

**Archivos:** `src/agent/subagentTemplates.ts`, `src/agent/tools/task.ts`, `src/agent/tools/spawnAgents.ts`, `src/agent/fnTools.ts`, `agentSession.ts`, `agentTools.ts`, `worktrees.ts`, `tests/unit/subagentTemplates.test.ts`, `tests/agent/subagents.test.ts`.

---

### F1-13 — Plan persistente con estados, archivos y criterios

**Labels:** `f1`, `p1`, `area:agent`, `area:cli`
**Estimación:** 1,0 d-persona · **Depende de:** F1-02
**Estado:** Implementado y cerrado — 2026-11-09.

**Por qué.** `PlanItem` sólo tiene `done: boolean`; el plan no distingue bloqueado de pendiente ni guarda archivos o criterios, y no sobrevive a reiniciar.

**Alcance**
- Extender a `{id, text, status: 'pending'|'in_progress'|'done'|'blocked', files?: string[], criteria?: string}`.
- Migración tolerante: `done: true` → `status: 'done'`; `done: false` → `'pending'`; un plan viejo se sigue leyendo.
- Render en REPL (`☐`, `▸`, `✔`, `!`) y evento `plan` con el estado completo.
- Persistir el plan con la sesión y exponerlo en `GET /api/agent/sessions/:id`.

**Criterios de aceptación**
- [x] Un plan viejo se migra sin perder pasos.
- [x] `blocked` nunca se pinta como completado.
- [x] El plan sobrevive a reiniciar el servidor y a `--resume`.
- [x] `update_plan` parcial (`{id, status}`) actualiza sin repetir el texto.

**Pruebas**
- `tests/unit/planStatus.test.ts`: 6/6 — normalización, migración, `blocked`, glifos, topes y actualización parcial.
- `tests/agent/planPersistence.test.ts`: 3/3 — plan viejo migrado de disco, estados tras reiniciar y `getOrLoadSession` (`--resume`).
- `tests/agentLoop.test.ts` 25/25 y `tests/cli/eventContract.test.ts` 9/9 — el bucle y el contrato v2 siguen verdes con `status`.
- `tests/cli/e2e.test.ts` 16/16; `tsc`, `vite build`, `check:rules` y `check:criteria` en verde.

**Archivos:** `src/agent/plan.ts`, `src/agent/sessionTypes.ts`, `src/agent/llm.ts`, `src/agent/fnTools.ts`, `agentSession.ts`, `src/cli/tui.ts`, `tests/unit/planStatus.test.ts`, `tests/agent/planPersistence.test.ts`.

---

### F1-14 — Arnés E2E del CLI con proveedor falso determinista

**Labels:** `f1`, `p0`, `area:cli`, `tests`
**Estimación:** 1,5 d-persona · **Depende de:** F1-02, F1-04, F1-08

**Estado:** Cerrado — arnés E2E completo (16/16); cerrado como completado.

**Por qué.** Sin clave de modelo no se puede verificar el flujo completo, y F1 necesita pruebas que no dependan de un proveedor real. Un servidor falso que responde guiones fijos permite probar approvals, preguntas, resume y reconexión de forma determinista.

**Alcance**
- Servidor HTTP local de prueba que implementa `/api/health`, `/api/gemini/generate`, `/api/agent/run-tool` y los endpoints de sesión, con guiones por caso.
- Casos: corrida feliz, escritura aprobada, escritura denegada, `ask_user`, timeout, `--resume`, `--fork`, reconexión SSE.
- Sin red externa y sin tocar el servidor real: puertos efímeros y `tmpdir`.

**Criterios de aceptación**
- [x] La suite corre sin `GEMINI_API_KEY` ni proveedor externo.
- [x] Cada caso deja un recibo legible (transcripción + estado final) en `tmpdir`, no en el repo.
- [x] Un fallo de aserción muestra la última línea NDJSON, no sólo el código de salida.

**Estado de la suite (2026-11-07)**
- Suite completa aislada (`HOME`/`USERPROFILE` temporal, Node en `PATH`): **729 tests, 729 pass, 0 fail, 0 todo** (38,6 s).
- El fallo de `shell.run en segundo plano devuelve id y log consultable con shell.job` por `npm` ya no existe: el test usa `echo hola` y valida el log del job. La suite completa queda sin fallos.
- E2E focalizados: **16/16**, sin `test.todo`. No usan `GEMINI_API_KEY` ni red externa.
- Fallos encontrados y corregidos: las credenciales `custom/` no viajaban en `callAgentLLMTools` y `apiRoutes` no extraía los routers de integraciones/backend. Ambos quedaron verificados.
- Aislamiento: el runner crea un `HOME` temporal; sin él, 3 tests de fallback de Gemini leían/escribían la config global y contaminaban la corrida. No es una regresión de producto.

**Cierre**
- Los 3 casos que quedaban —approval de escritura, `ask_user` en `--json` y reconexión SSE— ya están cubiertos en `tests/cli/e2e.test.ts` sobre `attach --json` y el fixture SSE; no quedan `test.todo` en F1-14.
- `ask_user` en el bucle de `agent` ya está implementado (F1-06, commit `4a7098b`); este arnés cubre el evento `question` en `attach --json` y el canal de sesión, no el prompt interactivo.

**Pruebas**
- `tests/cli/e2e.test.ts`: 16 casos implementados, sin `test.todo`, con `spawn` del CLI contra el falso. Escenarios: `final`, `tool`, `tool-three`, `tool-denied`, `max-steps`, `unknown-tool`, `stream`, `llm-error`, approvals, `question` y reconexión SSE.

**Archivos:** `tests/helpers/fakeAgentServer.ts` (nuevo), `tests/cli/e2e.test.ts`.

---

## 4. Dependencias

```
F1-01 ─┬─► F1-02 ─┬─► F1-03
       │          ├─► F1-04 ─┬─► F1-05
       │          │          ├─► F1-06 ─┐
       │          │          └─► F1-07  │
       │          ├─► F1-10 (flags)     │
       │          ├─► F1-12             │
       │          └─► F1-13             │
       │                                ▼
       └─► F1-11                 F1-08 ─► F1-09
                                   │        │
                                   └─► F1-10 (comandos)
                                            │
F1-02 + F1-04 + F1-08 ─────────────────────► F1-14
```

**Camino crítico:** F1-01 → F1-02 → F1-04 → F1-06 → F1-08 → F1-09 (11 d-persona). F1-12 y F1-13 pueden correr en paralelo desde F1-02.

## 5. Orden de ejecución con 2 personas

| Semana | Dev A | Dev B |
| --- | --- | --- |
| 1 | F1-01 → F1-02 | F1-13 (tras F1-02) → F1-12 |
| 2 | F1-03 → F1-04 → F1-07 | F1-05 → F1-06 → F1-08 |
| 3 | F1-10 → F1-11 → F1-14 | F1-09 + revisión de F1-14 |
| 4 | Gate G1: 5 días de dogfooding con el CLI como superficie principal | idem |

## 6. Riesgos específicos de F1

| Riesgo | Prob. | Mitigación |
| --- | --- | --- |
| El REPL duplica el bucle del servidor | Media | F1-08 consume la sesión de F1-02; prohibido implementar un segundo loop |
| Aprobaciones en terminal bloquean CI | Media | `--json` nunca pregunta: sin decisión explícita, `deny` |
| `allow-session` se filtra entre sesiones | Baja | Regla en memoria por sesión, test de aislamiento |
| Migración del plan rompe sesiones viejas | Media | Lectura tolerante + test con plan `{done}` |
| El worktree por subagente deja ramas huérfanas | Media | Limpieza en `finally` + test de árbol limpio |
| La suite E2E se vuelve lenta | Baja | Puertos efímeros, guiones cortos, < 60 s por caso |

## 7. Definición de terminado de F1 (gate G1)

- [x] `commander` abre REPL; una edición pide aprobación con diff y denegar no escribe.
- [x] `ask_user` bloquea hasta respuesta y queda en el historial (F1-06, commit `4a7098b`).
- [x] Una tarea del CLI aparece en el escritorio con el mismo `sessionId`, pasos y plan.
- [x] `--resume` continúa sin duplicar tool calls; `--fork` no muta la original.
- [x] El plan sobrevive a reiniciar el servidor.
- [x] 6 subagentes en paralelo; una tool denegada falla cerrado; worktree aislado.
- [x] 10 casos adversariales de permisos sin escritura fuera de política.
- [x] `--json` mantiene su contrato y los consumidores siguen funcionando.
- [x] `tsc --noEmit` y todas las pruebas focalizadas en verde.
- [ ] Dogfooding de 5 días sin regresión de latencia de aprobación ni tasa de éxito frente a F0.

### Estado de G1 (2026-11-09)

**G1: NO CERRADO.** La implementación de F1 está cerrada; el dogfooding de 5 días no se ejecutó.

- **Implementación:** 14/14 issues cerrados como completados. `npm run check:criteria` confirma que los 14 tienen sus criterios completos.
- **Evidencia automatizada:** 70/70 tests del CLI (`node:test`: contrato v2, NDJSON, REPL, diff, approvals, `--resume`, `--fork` y E2E) y 30/30 tests de agente/sesiones (Vitest: approvals, persistencia de sesión y plan, subagentes y denegación de escrituras). `npm run build` (`tsc --noEmit` + `vite build`) está verde.
- **Dogfooding:** no ejecutado. F0/G0 está cerrado con la baseline NVIDIA de 24 corridas (8/24, 0 timeouts, 0 inválidas), pero falta el dogfooding de 5 días. No se puede declarar que G1 pase ni que haya paridad con F0.
- **Excepción registrada:** F2-01 (contrato/store) y F2-02 (evidencia de tests en `shell.run`) avanzaron con G1 pendiente. F2-02 añade campos opcionales al resultado de la tool y una lectura de git sólo para comandos de tests; no cambia el bucle, las aprobaciones ni la política de permisos. G1 sigue abierto y no se declara paridad; F5 se retiró del roadmap el 2026-12-05.

## 8. Issues en GitHub

Los 14 issues están cerrados como completados (#2–#15). El #1 es un PR ajeno a este backlog. No vuelvas a ejecutar `gh issue create`, porque duplicaría el backlog. El mapeo está en la tabla de §2 y el cuerpo versionado de cada issue, en [`docs/parity/issues/`](issues/README.md).

Para actualizar el cuerpo de un issue ya creado:

```bash
gh issue edit 2 --body-file docs/parity/issues/F1-01.md
```

Los cuerpos mantienen las dependencias como `F1-xx`; para enlazarlas en GitHub, añade un comentario «Depends on #N» con los números de §2.
