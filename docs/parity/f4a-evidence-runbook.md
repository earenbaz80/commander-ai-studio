# F4A · Guion de evidencia manual en VS Code — 2026-11-25

**Fase:** F4 (4A) · **Criterios:** 5 · **Estado del código:** los cinco implementados
(`vscode-extension/src`, ver [`../vscode-extension-f4a.md`](../vscode-extension-f4a.md)) ·
**Estado de las casillas:** **5/5 medidas** al 2026-12-04 — C5 al 2026-11-30 (test de frontera y
auditoría de greps), C1–C3 el 2026-12-03 en CI (run #338) y C4 el 2026-12-04 en el cuarto test
del harness, en **local** (VS Code 1.149.0, modelo `nvidia/mistralai/mistral-large-4-1t-a52b`,
`1 passed`). C4 todavía no corrió en CI: el secreto de Gemini del job estaba vencido. Todo en el
[recibo §10–§11](receipts/F4A-VSCODE-2026-11-30.md).

**Camino corto para C1–C4 (2026-12-03):** [`f4a-c1-c4-runbook.md`](f4a-c1-c4-runbook.md) — VSIX
pinneado (commit `310a368`, sha256 `afe2998…`), workspace de prueba fuera del repo, las tres
tareas, la aprobación denegar/permitir, las refs, el cierre y reapertura del panel y el bloque del
recibo en [`f4a-c4-runbook.md`](f4a-c4-runbook.md), listo para completar. Este guion sigue siendo
la referencia de los cinco criterios; el runbook corto sólo concreta C1–C4 sobre el artefacto
actual.

Completar las cinco casillas de 4A cerró la fase F4: de **7/11** al 2026-11-30 (con C5 medido) a
**11/11** al 2026-12-04.
Al 2026-11-30 había **1/5**: marcar C5 sale de §2.1 —cada criterio pasa a hecho con su propia evidencia— y
**no** cierra 4A ni la fase. El resto se ejecuta **una vez, a mano, con clave de modelo real**;
lo que salga se guarda en [`receipts/F4A-VSCODE-2026-11-30.md`](receipts/F4A-VSCODE-2026-11-30.md),
hoy parcial, y recién entonces se marcan los `[x]` (§2.1 del ROADMAP: cada fase se cierra con la evidencia de
sus propios criterios).

## 0 · Artefacto que se prueba

| Dato | Valor |
| --- | --- |
| Commit | `528219f7f3b9e0866fd5fd00de726ffdfc66b19e` |
| VSIX | `vscode-extension/commander-ai-studio-0.4.0.vsix` |
| Tamaño / archivos | 9,29 MB · 92 archivos en el paquete (90 de payload; `vsce ls` no lista los dos de manifiesto) |
| SHA-256 | `e64f0abf264d55a300126fcf49fc2626f2e74cd52134b34dadfec2aeeac67735` |
| Contenido verificado | `out/*.js`, `cli/commander.mjs`, `cli/server.mjs` (con `STREAM_EVENT_TOO_LARGE`, `pairAudit`, `MAX_STREAM_EVENT_BYTES` y `X-Forwarded-Proto`: el bundle es posterior a C3–C6, y con `<base href` y el fallback `no se pudo leer dist/index.html`: también lleva el arreglo del enlace profundo del pair, `faa40c3`), `cli/dist/index.html`, `cli/node_modules/node-pty/prebuilds/win32-x64/` |
| Plataforma | **win32-x64** (el prebuild de `node-pty` es el de la máquina que empaqueta) |

Reconstruido desde HEAD con:

```bash
npm run build && npm run build:cli          # raíz: tsc + vite + cli-dist
cd vscode-extension && npm run package      # vsce prepublish: compile + bundle:cli
```

Si se cambia código después, se repite entero: el `.vsix` copia `cli-dist/` tal cual y un
build viejo invalidaría toda la evidencia. La tabla es la foto de `528219f`, reconstruida el
2026-11-27 sobre un HEAD que ya incluye C3–C6, con el enlace profundo del pair ya arreglado
(`faa40c3`); si el código vuelve a moverse se reconstruye y se actualizan commit, tamaño y
hash. El archivo conserva el nombre `0.4.0`, así que lo que identifica la build es el hash,
no el nombre. El `.vsix` anterior, hecho sobre `a6af9df`, no llevaba ese arreglo y se
descartó.

## 1 · Preparar un VS Code limpio

Un perfil desechable, sin extensiones y sin `commander` global. En Windows (Git Bash):

```bash
TMPD=$(mktemp -d)
code --user-data-dir "$TMPD/data" --extensions-dir "$TMPD/ext" \
  --install-extension "vscode-extension/commander-ai-studio-0.4.0.vsix"
code --user-data-dir "$TMPD/data" --extensions-dir "$TMPD/ext" --list-extensions
command -v commander || echo "sin commander global (correcto)"
```

Capturar: salida de `--list-extensions` (**sólo** `commander-ai-studio.commander-ai-studio`)
y el `echo` de `commander`. Si existe un `commander` global, el criterio 1 no vale: la
gracia es que el VSIX no lo necesite.

**Workspace de prueba**: un proyecto git aparte (no este repo) con al menos dos archivos
versionados, un cambio sin commitear para la tarea de revisar, y un archivo pequeño donde
el agente pueda editar una línea sin arrastrar medio repo. Anotar la ruta absoluta.

**Clave y modelo** (paleta, `Ctrl+Shift+P`):

1. `Commander: Configurar clave de modelo` → elegir `commander.apiKeyName`
   (`GEMINI_API_KEY` por defecto) y pegar la clave. Se guarda en `SecretStorage`.
2. Settings → `commander.model` (vacío = modelo por defecto del CLI) y
   `commander.serverUrl` = `http://127.0.0.1:3280` (default) salvo que ya haya un servidor.
3. Verificar que la clave **no** quedó en settings: abrir
   `"$TMPD/data/User/settings.json"` y confirmar que no contiene la clave; capturar el archivo.

Documentar versión de VS Code (`code --version`, primera línea) y SO/arquitectura.

## 2 · Criterio 1 — instalación y tres tareas reales (leer, editar, revisar)

Por cada tarea: abrir un archivo del workspace, ejecutar el comando de la paleta y esperar
el turno en el panel.

| Tarea | Comando | Qué debe pasar |
| --- | --- | --- |
| Leer | `Commander: Leer y explicar el archivo` | Explica sin tocar archivos; `git status` queda igual |
| Editar | `Commander: Editar el archivo…` (pedir un cambio mínimo, p. ej. cambiar un texto) | Llega una tarjeta de aprobación con `diff` (criterio 2) |
| Revisar | `Commander: Revisar los cambios sin commitear` | Lee `git diff` y señala errores/riesgos; no escribe |

Capturar por tarea:

- captura del panel con la respuesta y la cabecera `sesión <id> · <estado>`;
- los ids del servidor, que deben incluir ese `<id>`:

```bash
curl -s http://127.0.0.1:3280/api/agent/sessions \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const x of JSON.parse(s).sessions)console.log(x.id,x.status,'pasos='+x.steps,x.model)})"
```

La respuesta es `{ success, sessions: [{ id, goal, model, status, steps, createdAt }] }` y
lista las sesiones **cargadas en memoria** por ese servidor. Si el servidor se reinició, una
sesión vieja aparece en el listado sólo cuando algo la vuelve a cargar
(`GET /api/agent/sessions/:id`, que es lo que hace el panel al reabrir). Por eso el criterio 4
se comprueba **sin reiniciar el servidor**: cerrar y reabrir el panel, no matar el proceso.

- `git status --short` del workspace **antes y después** de leer y de revisar (idénticos);
- salida de la extensión: panel Output → canal **Commander** (arranque/reuso del servidor,
  `127.0.0.1`, sin `npx`).

## 3 · Criterio 2 — la aprobación aplica el diff y el editor refleja el cambio

Con la tarea de editar del punto anterior:

1. Capturar la tarjeta de aprobación **con el diff visible** y su `approvalId`.
2. Pulsar **Denegar** primero: capturar la tarjeta con la decisión y
   `git status --short` + `git diff` sin cambios (nada se aplicó).
3. Repetir la edición y pulsar **Permitir**: el servidor aplica la tool, la extensión abre
   el archivo tocado (`showTextDocument`) y el cambio se ve en el editor.
4. Capturar `git status --short` y `git diff` con el cambio aplicado, más la captura del
   archivo abierto y modificado.

Nota: quien decide y aplica es el servidor (mismo motor de permisos del CLI); la extensión
sólo reenvía la decisión a `POST /api/agent/sessions/:id/approvals/:approvalId`.

## 4 · Criterio 3 — «ir a la definición» desde un resultado

Pedir en el chat algo que produzca referencias reales, por ejemplo:

> Busca dónde se define `<símbolo>` en este workspace y dime archivo y línea.

En la respuesta aparecen botones `ruta:línea — texto` (los `refs` los calcula el servidor en
`tool_result`). Hacer click en uno y capturar:

- el archivo que se abre y la **línea resaltada** (debe coincidir con el texto del botón);
- el evento `tool_result` del panel con las refs.

Para que sea reproducible, anotar el símbolo buscado, la ref pulsada (`ruta:línea`) y la
posición final del cursor (`Ln N, Col M`) en la barra de estado.

## 5 · Criterio 4 — misma sesión en el escritorio con el mismo id

1. Con una sesión abierta, apuntar el id de la cabecera.
2. `curl -s http://127.0.0.1:3280/api/agent/sessions` → ese id aparece **una sola vez**.
   Si el escritorio (Electron) está abierto contra el mismo `serverUrl`, abrir allí el
   listado de sesiones y capturar el mismo id.
3. Cerrar el panel del chat y reabrirlo (`Commander: Abrir chat del agente`): la cabecera
   muestra **el mismo id** y el panel avisa del estado recuperado; la sesión sigue en el
   listado (no se creó otra).
4. Enviar otro turno tras reabrir: responde sobre la misma sesión (SSE nuevo, mismo id) y
   el listado sigue sin duplicados.

Reiniciar VS Code entero es un caso distinto: al desactivarse la extensión se detiene el
servidor embebido. El id igual se conserva (`workspaceState`) y `attach` lo recupera de
disco, pero el proceso nuevo arranca sin sesiones en memoria: si se prueba ese camino,
capturar también el `GET /api/agent/sessions/:id` que hace el panel y no exigir que el id
aparezca en el listado general antes de esa carga. Para el criterio 4 basta el cierre y
reapertura del panel con el servidor vivo.

Capturar: cabecera antes/después, salida del `curl` antes/después y la respuesta del turno
posterior.

## 6 · Criterio 5 — invariante de cliente fino

No requiere clicks: es la auditoría automatizada del código que viaja en el VSIX.

```bash
npm run test:node -- tests/vscodeExtensionBoundary.test.ts

cd vscode-extension/src
grep -rnE "child_process|spawn\(|executeAgentTool|TOOL_REGISTRY|EventSequencer|SessionStore|node-pty|from ['\"]\.\./src" .
grep -rnE "requiresApproval|sessionApprovalRules|allow-session|permissionRules" .
grep -rnE "while \(|for \(;;\)" .
```

Esperado: el primer `grep` devuelve **sólo** `server.ts:2` (import de `child_process`) y
`server.ts:129` (spawn del servidor empaquetado con `serve`); el segundo, vacío; el tercero,
los tres `while` (vaciado de `disposables`, espera de `/api/health`, parseo de frames SSE).
Cualquier otra línea es un hallazgo, no una variante.

Capturar: la salida de los cuatro comandos y el `git rev-parse HEAD` usado.

## 7 · Recibo y cierre

1. Crear `docs/parity/receipts/F4A-VSCODE-2026-11-30.md` con: commit, VSIX (tamaño/hash
   `sha256sum`), versión de VS Code, SO/arquitectura, y una tabla criterio → evidencia
   (captura o salida pegada) → veredicto. Sin claves, tokens ni rutas de usuario completas.
2. Solo si **los cinco** tienen evidencia, actualizar el ROADMAP (abajo). Si alguno no se
   pudo ejecutar, se deja `[ ]` y el recibo dice por qué: no se marca por código.
3. Commit con la firma única de siempre, sin trailers, y correr `npm run check:index`
   después.

### Archivos a actualizar (y sólo si el recibo está completo)

| Archivo | Qué cambia |
| --- | --- |
| `docs/parity/f4a-evidence-runbook.md` | Este guion: agregar al final «Ejecutado: <fecha>, recibo en …» |
| `docs/parity/receipts/F4A-VSCODE-2026-11-30.md` | Recibo: hoy parcial (C5 medido); se completa con la evidencia de C1–C4 |
| `docs/vscode-extension-f4a.md` | Estado final: los cinco criterios verificados en VS Code limpio, enlace al recibo; reemplazar «Evidencia que falta» y la nota de «no se ejecutaron las tres tareas» |
| `ROADMAP.md` §3 · F4 | Encabezado `7/11` → `11/11` y «Parcial» → «Hecho y verificado en VS Code»; las casillas C1–C4 de 4A pasan a `[x]` (C5 ya está) |
| `ROADMAP.md` §1 | Paridad `39/47` → `40/47`; total `73/95 (77 %)` → `74/95 (78 %)`; «4 fases cerradas» → «5 fases cerradas» (F0, PL0, UX 1.0, F2, F4); «7 parciales» → «6 parciales», de donde sale F4 — **hecho el 2026-12-04** |
| `ROADMAP.md` §10 | «Ahora»: F4A deja de figurar como pendiente de evidencia; F3, G2 y PL3 se retiraron el 2026-12-05, así que sólo queda G1 |

Las cifras de esta tabla son las de esa actualización (2026-12-04); el estado vigente está en
`ROADMAP.md` §1 (62/62). El punto de PL5 sobre los scopes ya está decidido (2026-12-04: se mantiene `repo`; ver
`ROADMAP.md` §4 · PL5), así que no hay nada que mezclar aquí. PL5 tampoco se cerró en F4: su
7/7 llegó por separado, con la corrida real contra GitHub del 2026-12-04 anotada en
[`receipts/PL5-GITHUB-REFRESH-2026-12-04.md`](receipts/PL5-GITHUB-REFRESH-2026-12-04.md)
(guion en [`pl5-github-refresh-runbook.md`](pl5-github-refresh-runbook.md)).

## 8 · Smoke headless del servidor empaquetado (opcional, no mueve casillas)

`scripts/smoke-f4a-headless.mjs` repite sin ventana la secuencia que dispara el panel contra el
servidor empaquetado: crea la sesión por HTTP con el `cwd` del workspace, abre el SSE, espera el
`approval_request` con `diff`, aprueba con
`POST /api/agent/sessions/:id/approvals/:approvalId {decision:"allow"}`, comprueba el archivo en
disco y coteja el id en `GET /api/agent/sessions/:id` y en el listado.

No sustituye a §2–§5: no hay webview, ni editor, ni clic en refs, ni reapertura del panel, y el
servidor lee la clave del `.env` en vez del `SecretStorage`. Sirve para comprobar de una que el
servidor empaquetado, la clave y la cuota responden antes de sentarse a la corrida manual, y para
repetir la medición del [recibo §7](receipts/F4A-VSCODE-2026-11-30.md).

```bash
npm run build:cli                       # regenera cli-dist/commander.mjs y server.mjs
node cli-dist/commander.mjs serve --port 3299 --host 127.0.0.1   # otra terminal, desde la raíz
SMOKE_BASE=http://127.0.0.1:3299 node scripts/smoke-f4a-headless.mjs
```

| Variable | Default | Qué hace |
| --- | --- | --- |
| `SMOKE_BASE` | `http://127.0.0.1:3299` | Servidor ya arrancado a mano desde la raíz del repo. |
| `SMOKE_MODEL` | vacío = modelo por defecto del CLI | Fija el modelo, útil si el default está en 429. |
| `SMOKE_WS` | `.commander/f4a-vscode/smoke-ws` | Workspace desechable; el script lo recrea en cada corrida. |

Sale 0 con los once chequeos en verde (`SMOKE OK`) y 1 con los fallos listados. Desde el
2026-12-01 imprime además `closeReason`, `stopReason`, `answeredBy` y `modelCalls` tal como
vienen en `GET /api/agent/sessions/:id`: la corrida se lee headless sin pasar por el arnés de
evals, y una respuesta del motor local falla el chequeo en vez de contar como corrida válida. Se
corre desde la raíz del repo y nunca imprime la clave. Si el modelo devuelve 429, la sesión termina `failed` en
pocos pasos y sin `approval_request`: eso mide la cuota, no el camino (§7 del recibo).

### 8.1 Ejemplo de la salida con los once chequeos

Forma de la transcripción de una corrida **válida** (una respuesta del proveedor). Los ids y los
conteos cambian en cada corrida; lo que no cambia son las once líneas `OK` y la de `cierre:`.

```text
workspace: <repo>\.commander\f4a-vscode\smoke-ws
antes  nota.txt = "hola mundo\n"
POST /api/agent/sessions -> 200 sessionId=sess_XXXXXXXX model=gemini-3.5-flash status=running
GET /stream -> 200 text/event-stream; charset=utf-8
approval_request id=apr_XXXXXXXX tool=fs.edit input={"path":"nota.txt","oldString":"hola","newString":"adios"}
diff presente: 6 lineas
  | --- a/nota.txt
  | +++ b/nota.txt
  | @@ -1,2 +1,2 @@
  | -hola mundo
  | +adios mundo
  |
POST /approvals/apr_XXXXXXXX {allow} -> 200 {"success":true,"approvalId":"apr_XXXXXXXX","decision":"allow"}
GET /sessions/sess_XXXXXXXX -> 200 status=completed pasos=5
despues nota.txt = "adios mundo\n"
pasos (5): Inicio | fs.read | fs.edit | Razonamiento | Finalizado
respuesta: listo
cierre: closeReason=model stopReason=completed answeredBy=provider modelCalls=3
GET /api/agent/sessions -> 200 sesiones=1 ocurrencias_de_sess_XXXXXXXX=1
eventos SSE: 11 · tipos: status, tool_call, tool_result, approval_request, approval_result, thought, answer, gone
approval_result: allow latencyMs=?
OK   SSE abre con 200 y text/event-stream
OK   llega approval_request por SSE
OK   la aprobacion trae diff
OK   la decision se confirma con approval_result
OK   el diff se aplico: nota.txt dice "adios"
OK   el estado devuelve el mismo id (sess_XXXXXXXX)
OK   el listado contiene el id exactamente una vez
OK   la sesion cierra completed (fue completed)
OK   la sesion cierra por el modelo (closeReason=model)
OK   stopReason=completed (fue completed)
OK   la corrida no la respondio el motor local (answeredBy=provider)

SMOKE OK
exit=0
```

### 8.2 Qué falla cuando responde el motor local

Misma secuencia, pero el proveedor agotó la cuota: los diez primeros chequeos siguen en verde
porque el respaldo local escribe el archivo y contesta, y **sólo el undécimo** distingue la
corrida. Cierre medido el 2026-12-01 12:44 UTC (`sess_e2c3e86a`, dos respuestas de Gemini y 429 en
el tercer turno):

```text
respuesta: ⚡ *[Aviso: La cuota gratuita de tu API Key de Google se ha agotado … Inferencia Local …]*

listo
cierre: closeReason=model stopReason=completed answeredBy=local modelCalls=3
…
OK   la sesion cierra completed (fue completed)
OK   la sesion cierra por el modelo (closeReason=model)
OK   stopReason=completed (fue completed)
FALLO la corrida no la respondio el motor local (answeredBy=local)

SMOKE CON 1 FALLO(S)
exit=1
```

Cómo leerlo:

- **`answeredBy` es el único campo que delata el respaldo.** `closeReason=model` y
  `stopReason=completed` son ciertos también acá: el bucle terminó porque el turno de cierre llegó,
  sólo que lo produjo el motor local.
- **`modelCalls=3` no alcanza para detectarlo.** Cuenta los turnos pedidos, y el turno que recibió
  429 y cayó al respaldo también cuenta; por eso hay que mirar `answeredBy` y no el número.
- **Una corrida así no es evidencia de T2** ni de ninguna tarea que mida al proveedor: el archivo
  queda escrito y los checks de la tarea pueden pasar, pero el turno final no lo dio el modelo.
- **Si el 429 llega antes de la aprobación**, la corrida no tiene motor local disponible: termina
  `failed` en 3 pasos, sin `approval_request` ni `diff`, y el smoke sale con 7 fallos. Eso mide la
  cuota, no el camino.
- **Para contar el gasto**, el log del servidor dice cuántas respuestas dio Gemini:
  `grep -c "Gemini API Response received" <log>`; una corrida válida gasta 2–3.

### 8.3 Cuándo contesta la cadena de respaldo: mismo verde, otro modelo

Tercera forma de cerrar una corrida, medida el 2026-12-03: el modelo pedido no responde, la cadena
cae a un `lite` y **el turno lo sigue dando el proveedor**. Transcurre igual que §8.1 —los once
chequeos en verde, `SMOKE OK`, exit 0— y no hace falta tratarla como fallo; lo que cambia es quién
contestó, y eso hay que leerlo.

```text
POST /api/agent/sessions -> 200 sessionId=sess_bd36c16d model=gemini-3.5-flash status=running
GET /stream -> 200 text/event-stream; charset=utf-8
approval_request id=apr_39013d2a tool=fs.edit input={"path":"nota.txt","oldString":"hola","newString":"adios"}
diff presente: 6 lineas
…
GET /sessions/sess_bd36c16d -> 200 status=completed pasos=7
despues nota.txt = "adios mundo\n"
pasos (7): Inicio | Razonamiento | fs.read | Razonamiento | fs.edit | Razonamiento | Finalizado
respuesta: ⚡ *[Aviso: gemini-3.5-flash no respondió (cuota agotada o modelo retirado). Respuesta generada con gemini-3.5-flash-lite]*

listo
cierre: closeReason=model stopReason=completed answeredBy=provider modelCalls=3
eventos SSE: 13 · tipos: status, thought, tool_call, tool_result, approval_request, approval_result, answer, gone
…
OK   la corrida no la respondio el motor local (answeredBy=provider)

SMOKE OK
exit=0
```

Cómo leerlo:

- **El aviso del texto nombra al que contestó.**
  `⚡ [Aviso: gemini-3.5-flash no respondió (cuota agotada o modelo retirado). Respuesta generada con
  gemini-3.5-flash-lite]` es la única marca visible en la respuesta; el `model=` del `POST` sigue
  diciendo el modelo **pedido**, no el que respondió.
- **`answeredBy=provider` y la corrida es válida.** El campo distingue proveedor de motor local; un
  `lite` de Gemini sigue siendo el proveedor. Por eso pasa el undécimo chequeo: lo que invalida una
  corrida es `answeredBy=local` (§8.2), no una sustitución de modelo dentro del proveedor.
- **Los pasos suben de 5 a 7 por el modelo, no por el respaldo.** §8.1 muestra
  `Inicio | fs.read | fs.edit | Razonamiento | Finalizado`; acá es
  `Inicio | Razonamiento | fs.read | Razonamiento | fs.edit | Razonamiento | Finalizado`. Son **dos
  pasos `Razonamiento` más** porque este lite devuelve texto de razonamiento junto con cada tool
  call antes de pedir la siguiente; la aprobación, el diff y el cierre son idénticos.
- **Para el gasto**, el log suma tres respuestas de Gemini
  (`grep -c "Gemini API Response received"`) y una línea
  `[Auto-Fallback]: gemini-3.5-flash no disponible, respondiendo con gemini-3.5-flash-lite` por
  turno: en dos corridas, 6 y 6.
- **La cadena sale de la config, no del smoke.** El camino de sesión no manda `fallbackModels`: lo
  resuelve el servidor contra `providers.google.fallbackModels`. Ese día se declaró la cadena de
  fábrica en el `commander.json` del proyecto para estas dos corridas y después se revirtió; la
  config global de esa máquina la tiene en `[]`, que es la decisión «sin respaldo» (`4ccf87e`), no
  un hueco. Repetir el caso exige cuota del default o volver a declarar la cadena.

Lo que el smoke **no** cubre sigue siendo lo que decide las casillas: la clave en
`SecretStorage`, el arranque/reuso del servidor por `ensureServer`, el webview, el editor y la
reapertura del panel. Por eso correrlo no cambia ninguna casilla.

## Estado al 2026-11-30

C5 está **medido y marcado** en `ROADMAP.md` §3: `tests/vscodeExtensionBoundary.test.ts` (8/8,
corre dentro de `npm run test:node` y de CI) más los tres greps de §6, con su salida en el
[recibo parcial](receipts/F4A-VSCODE-2026-11-30.md). C1–C4 siguen `[ ]`: la corrida se cortó
por falta de clave de modelo y porque esa parte exige manejar la ventana de VS Code. Por §2.1,
esto no cierra 4A ni la fase: al 2026-11-30, 4A queda **1/5** y F4 **7/11**, **Parcial**.

**Estado actual (2026-12-04).** C1–C3 quedaron medidos en el job `vscode-e2e` de CI (run #338,
intento 2, `3 passed`) y C4 en el cuarto test del harness, corrido en **local** (VS Code 1.149.0,
`nvidia/mistralai/mistral-large-4-1t-a52b`, `1 passed`): 4A queda **5/5** y F4 **11/11**. C4
todavía no corrió en CI. Cifras vivas en [`ROADMAP.md` §3](../../ROADMAP.md); evidencia en el
[recibo §10–§11](receipts/F4A-VSCODE-2026-11-30.md).

La tabla de «Archivos a actualizar» arranca de las cifras del 2026-11-30 (`7/11`, `36/47`, `70/95`);
con C1–C3 medidos eran `10/11`, `39/47` y `73/95`, y las de llegada (`11/11`, `40/47`, `74/95`) fueron
las que rigieron desde el 2026-12-04, con C4 medido. Antes
de tocar §1, recalcularlo desde las casillas y volver a correr
`tests/unit/roadmapFigures.test.ts`: el guard exige que la fila del total sea la suma de los
frentes y que el porcentaje se derive de ella.
