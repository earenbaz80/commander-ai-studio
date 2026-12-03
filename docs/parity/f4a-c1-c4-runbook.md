# F4A · Runbook para cerrar C1–C4 en VS Code — 2026-12-03

**Fase:** F4 (4A) · **Criterios:** C1–C4 de 5 (C5 ya medido) · **Artefacto:** VSIX reconstruido
**desde `310a368`** · **Quién ejecuta:** el usuario. Lo que exige clics, teclas o la ventana de
VS Code lo hacen tus manos: este guion no conduce la ventana real ni lee capturas de apps
nativas. Lo único automatizado de antemano es la construcción del `.vsix` y su hash (§1).

**Estado al 2026-12-03 — C1–C3 ya no dependen de tu ventana.** Los tres criterios los corre el job
`vscode-e2e` de [`.github/workflows/tests.yml`](../../.github/workflows/tests.yml) con el harness
`npm run test:vscode` (§13.2), sobre un perfil temporal, el servidor empaquetado y `VS Code`
portable. Lo único que falta para verlos en verde es cargar el secreto **`GEMINI_API_KEY`**
(Settings → Secrets and variables → Actions): sin él el job falla en su primer paso, `Verificar
GEMINI_API_KEY`, a propósito —un verde con los tres specs saltados sería un falso verde— y el
resto de los pasos queda `skipped`. **C4 sigue siendo a mano** (§13.3): el harness no lo repite.
Los tres criterios quedaron medidos el 2026-12-03 en el run
[#338](https://github.com/earenbaz80/commander-ai-studio/actions/runs/47169422143), intento 2:
`3 passed (1.9m)` y capturas en `vscode-e2e-capturas` ([recibo §10](receipts/F4A-VSCODE-2026-11-30.md)).

**Qué se gana:** C1–C3 ya están marcados (4A en **4/5**, F4 en **10/11**); marcar C4 deja 4A en **5/5** y la fase F4 en **11/11**
(4B ya tiene sus seis criterios). C5 no se re-mide: sigue sostenido por
[`../vscode-extension-f4a.md`](../vscode-extension-f4a.md) y el
[recibo parcial](receipts/F4A-VSCODE-2026-11-30.md).

El guion general de evidencia sigue siendo [`f4a-evidence-runbook.md`](f4a-evidence-runbook.md);
éste es el camino corto y concreto para C1–C4 sobre este commit, con el recibo ya esqueletado.

## 0 · Qué prueba cada criterio

| # | Criterio del roadmap | Lo que hay que ver con los ojos | Se guarda en el recibo |
| --- | --- | --- | --- |
| C1 | VSIX instalado en un VS Code limpio + tres tareas reales (leer, editar, revisar) | Tres corridas completas en el panel, cada una con su `sesión sess_…`; `git status` igual tras leer y revisar | Tabla de tres filas con comando, id, estado, captura y `git status` |
| C2 | Una aprobación aplica el diff y el archivo abierto lo refleja | Tarjeta con diff → **Denegar** no escribe → nueva edición → **Permitir** escribe y el editor abre el archivo cambiado | Captura de la tarjeta (diff), de la tarjeta denegada, de `git diff`, del archivo abierto |
| C3 | «Ir a la definición» desde un resultado abre archivo y línea correctos | Botón `ruta:línea — texto` en un `tool_result`; al pulsarlo se abre el archivo con esa línea y el cursor en `Ln N, Col M` | Símbolo buscado, ref pulsada, posición final, captura |
| C4 | La sesión de VS Code aparece en el escritorio con el mismo id | Mismo `id` en la cabecera del panel, en `GET /api/agent/sessions` y en el listado del escritorio; cerrar y reabrir el panel no crea otra | Id antes/después, salida del `curl`, captura del listado |

## 1 · Artefacto que se prueba (ya construido)

| Dato | Valor |
| --- | --- |
| Commit | `310a3686b50d47768a79977647b3d55b13e1af96` |
| VSIX | `vscode-extension/commander-ai-studio-0.4.0.vsix` |
| Tamaño · archivos | 9.749.076 bytes · 92 archivos (paquete de `vsce`) |
| SHA-256 | `afe29982c9e143827d3e1eeb7b7e86a3c2a48d98a17c1ed74e7380960315d6c0` |
| Plataforma | win32-x64 (el prebuild de `node-pty` es el de la máquina que empaqueta) |

Si el código se mueve antes de la corrida, se reconstruye entero y se actualizan commit, tamaño y
hash en el recibo; el `.vsix` conserva el nombre `0.4.0`, así que lo que identifica la build es el
hash:

```bash
npm run build && npm run build:cli
cd vscode-extension && npm run package
sha256sum commander-ai-studio-0.4.0.vsix && ls -l commander-ai-studio-0.4.0.vsix
```

`.vsix` y `cli/` están ignorados por git (`vscode-extension/.gitignore`): reconstruirlos no ensucia
el árbol.

## 2 · VS Code limpio

Perfil desechable, sin extensiones y sin `commander` global. En Windows (Git Bash):

```bash
F4A=$(mktemp -d)
echo "$F4A"   # anotar: es la ruta que se cita en el recibo como <perfil>
cd "G:/Proyectos AI/commander-ai-studio-2.5.1"

code --user-data-dir "$F4A/data" --extensions-dir "$F4A/ext" \
  --install-extension vscode-extension/commander-ai-studio-0.4.0.vsix

code --user-data-dir "$F4A/data" --extensions-dir "$F4A/ext" --list-extensions --show-versions
command -v commander || echo "sin commander global (correcto)"
code --version | head -1
```

Mirar y capturar:

- `--list-extensions` devuelve **sólo** `commander-ai-studio.commander-ai-studio@0.4.0`. Si hay
  otra extensión, el perfil no está limpio y C1 no vale.
- `command -v commander` no imprime nada: la gracia es que el VSIX no necesite el CLI global.
- La versión de VS Code (primera línea de `code --version`) y `win32-x64`.

## 3 · Workspace de prueba (fuera de este repo)

El servidor empaquetado arranca con **cwd = la carpeta abierta en VS Code**, así que el workspace
que se abra es lo que el agente ve. Que no sea este repo:

```bash
WS=$(mktemp -d)/f4a-workspace
mkdir -p "$WS/src"
cat > "$WS/src/saludo.ts" <<'TS'
export function saludar(nombre: string): string {
  return `hola, ${nombre}`;
}
TS
cat > "$WS/src/despedida.ts" <<'TS'
export function despedir(nombre: string): string {
  return `adios, ${nombre}`;
}
TS
printf '# Notas\n\n- pendiente: revisar el saludo\n' > "$WS/NOTAS.md"
git -C "$WS" init -q
git -C "$WS" add -A
git -C "$WS" -c user.name=F4A -c user.email=f4a@example.invalid commit -qm "base"
printf '\n- cambio sin commitear para la tarea de revisar\n' >> "$WS/NOTAS.md"
echo "$WS"
```

Por qué este workspace: dos archivos versionados, un símbolo (`saludar`) que sirve para C3, un
archivo chico donde editar una línea sin arrastrar medio árbol y un cambio sin commitear para la
tarea de revisar.

Abrirlo como **única** carpeta: `File → Open Folder…` → `"$WS"` (o
`code --user-data-dir "$F4A/data" --extensions-dir "$F4A/ext" "$WS"`).

## 4 · Puerto, servidor y clave

**Quién sirve el puerto 3280 decide dos cosas:** el `cwd` de las corridas y qué listado ve el
escritorio. Hay dos caminos válidos; elegí uno y anotalo en el recibo.

- **Camino A — servidor empaquetado (default).** Nada responde en 3280; la extensión arranca
  `cli/server.mjs serve` con cwd = workspace de prueba. El escritorio, si lo abrís después, levanta
  **otro** proceso y no ve estas sesiones: para C4 se usa `GET /api/agent/sessions` del servidor
  que usó la extensión (es el mismo listado que el escritorio muestra cuando es él quien sirve).
- **Camino B — escritorio primero (recomendado para C4 literal).** Abrí la app de escritorio
  Commander y dejá su servidor en 3280; después abrí VS Code con el perfil limpio. La    extensión **reutiliza** ese servidor y crea la sesión con `cwd` = tu workspace de prueba, así que el
   escritorio lista el mismo `id` y las tareas siguen corriendo sobre el workspace y no sobre el repo.
   Si en el listado del escritorio la sesión cae bajo «Sin proyecto» o marcada como sesión del
   servidor (`SRV`), capturá esa fila igual: lo que se prueba es el `id`, no la agrupación.

Comprobaciones antes de empezar:

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3280/api/health   # 200 = hay servidor
```

Detalle de esta máquina al escribir el guion: **3280 libre**, y el dev server del repo escucha en
**3283**. No apuntes `commander.serverUrl` a 3283: ese proceso corre con cwd = este repo y las
tareas tocarían el repo en vez del workspace de prueba.

**Clave y ajustes** (paleta, `Ctrl+Shift+P`):

1. `Commander: Configurar clave de modelo` → variable (`GEMINI_API_KEY` por defecto) → pegar clave.
   Se guarda en `SecretStorage`, nunca en `settings.json`.
2. Settings → `commander.model`: dejarlo vacío (modelo por defecto del CLI) o poner uno con cuota.
   Si aparece un 429/503 de cuota, cambiá acá a un `…-flash-lite` y repetí la tarea.
3. `commander.serverUrl` = `http://127.0.0.1:3280` (default del camino A) o el que corresponda al
   camino B. `commander.autoStartServer` = `true`.
4. Verificar que la clave no quedó en disco:

```bash
grep -c "AIza\|sk-\|apiKey" "$F4A/data/User/settings.json" || echo "sin claves en settings (correcto)"
```

## 5 · C1 — tres tareas reales

Abrí el panel una vez: **`Commander: Abrir chat del agente`**. Las tres tareas van como **tres
turnos de la misma sesión**: la primera la crea (`POST /api/agent/sessions`) y las siguientes usan
`POST …/message` sobre ese id. O sea que el `sess_…` de la cabecera **se repite** en las tres: es lo
correcto, y conviene anotar el turno junto al id. Esperá a que el panel deje de girar; el estado se
lee en la línea `sesión sess_… · completed` (o `error`).

Si querés además una sesión **distinta** para alguna tarea, reiniciá el panel (cerrar VS Code
entero crea otra al volver, porque el servidor empaquetado se reinicia): no es necesario para C1 y
complica C4, así que la corrida por defecto usa una sola sesión.

Antes de la primera tarea, y después de leer y de revisar:

```bash
git -C "$WS" status --short
curl -s http://127.0.0.1:3280/api/agent/sessions \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const x of JSON.parse(s).sessions)console.log(x.id,x.status,'pasos='+x.steps,x.model)})"
```

### 5.1 Leer

1. Abrí `src/saludo.ts` y poné el cursor dentro de la función.
2. `Commander: Leer y explicar el archivo`.
3. Mirar: explicación de qué hace y de qué depende; **ninguna** tarjeta de aprobación; `git status`
   sigue mostrando sólo `NOTAS.md` modificado (el cambio sin commitear de §3).
4. Capturar: panel con la respuesta + `sesión sess_… · completed`, salida del `curl` con ese id y
   `git status --short`.

### 5.2 Editar (produce la tarjeta para C2)

1. Con `src/saludo.ts` abierto: `Commander: Editar el archivo…`.
2. En el cuadro de texto (`¿Qué cambio querés en el archivo?`) escribir, tal cual:
   `cambia el saludo de «hola, » a «buenas, » en la función saludar`
3. Mirar: tarjeta `⚠ Aprobación: fs.edit · src/saludo.ts` con el diff (`-` y `+`), botones
   **Permitir** / **Denegar** y el estado vacío. **No decidas todavía**: primero se captura para C1,
   después se decide en C2.
4. Capturar la tarjeta con el diff y el id de la sesión.

### 5.3 Revisar

1. Cerrá el panel (`Commander: Abrir chat del agente` lo reabre; el id se conserva, ver C4) y
   lanzá `Commander: Revisar los cambios sin commitear`.
2. Mirar: lee `git diff` y menciona el cambio sin commitear de `NOTAS.md`; no escribe nada;
   `git status --short` idéntico al de antes.
3. Capturar el panel con esa respuesta y su `sesión sess_…`.

## 6 · C2 — denegar y permitir

Sobre la tarjeta de 5.2 (o repitiendo la edición si ya la cerraste):

1. Capturar la tarjeta con el diff visible.
2. Pulsar **Denegar**. Mirar: el estado de la tarjeta pasa a `denegado` y los botones quedan
   deshabilitados. En terminal: `git -C "$WS" diff -- src/saludo.ts` **vacío** (nada se aplicó).
3. Repetir `Commander: Editar el archivo…` con la misma instrucción y pulsar **Permitir**. Si el
   modelo no vuelve a proponer el cambio (ya lo intentó en el turno anterior), pedilo explícito en
   el chat: `vuelve a proponer el mismo cambio en src/saludo.ts`; lo que hace falta es una tarjeta
   nueva, no la misma denegada.
4. Mirar: estado `permitido: el servidor aplica el cambio`; el editor abre `src/saludo.ts`
   (`showTextDocument`) con la línea cambiada a `buenas,`; el explorador marca el archivo modificado.
5. En terminal: `git -C "$WS" diff -- src/saludo.ts` muestra `-  return \`hola, ${nombre}\`;` /
   `+  return \`buenas, ${nombre}\`;` y `cat "$WS/src/saludo.ts"` lo confirma en disco.
6. Capturar: tarjeta denegada, tarjeta permitida, `git diff`, archivo abierto con el cambio.

Quien decide y aplica es el servidor (mismo motor de permisos del escritorio); la extensión sólo
reenvía `POST /api/agent/sessions/:id/approvals/:approvalId`.

## 7 · C3 — «ir a la definición»

1. En el panel: `Commander: Ejecutar agente sobre una tarea` (o el chat libre) y escribir:
   `Busca dónde se define saludar en este workspace y dime archivo y línea.`
2. Mirar: una fila de `tool_result` (`✓ …`) con botones `ruta:línea — texto`; el de la definición
   debe ser `src/saludo.ts:1 — export function saludar(...)`. El `title` del botón dice
   `Abrir src/saludo.ts en la línea 1`.
3. Pulsar ese botón. Mirar: se abre `src/saludo.ts` con la línea de `saludar` seleccionada y el
   cursor en ella; anotar la posición exacta de la barra de estado (`Ln N, Col M`).
4. Capturar: el panel con las refs y el editor con la línea resaltada.

Si el modelo no usa `fs.grep`/`code.analyze` y no produce `refs`, pedilo explícito:
`usa fs.grep para buscar "export function saludar" y muéstrame la ruta y la línea`.

## 8 · C4 — mismo id en el escritorio

1. Con una sesión abierta, anotar el id de la cabecera del panel (`sesión sess_…`).
2. `curl -s http://127.0.0.1:3280/api/agent/sessions` → ese id aparece **una sola vez**.
   Si elegiste el camino B, abrí el listado del escritorio y capturá el mismo id ahí.
3. Cerrar el panel y reabrirlo con `Commander: Abrir chat del agente`: la cabecera muestra **el
   mismo id** y el panel avisa del estado recuperado; el `curl` sigue listándolo una sola vez.
4. Enviar otro turno (`¿qué archivo acabas de cambiar?`): responde sobre la misma sesión, con SSE
   nuevo y mismo id; el listado sigue sin duplicados.

**No reinicies VS Code ni mates el servidor en este paso.** Al desactivarse la extensión se detiene
el servidor empaquetado: el id se conserva en `workspaceState`, pero el proceso nuevo arranca sin
sesiones en memoria y el listado general queda vacío hasta que algo la recargue
(`GET /api/agent/sessions/:id`, que es lo que hace el panel al reabrir). Para el criterio alcanza
con cerrar y reabrir el panel con el servidor vivo.

Capturar: cabecera antes y después, `curl` antes y después, respuesta del turno posterior.

## 9 · Qué anotar en el recibo

Archivo: `docs/parity/receipts/F4A-VSCODE-2026-11-30.md` (hoy parcial; se completa con una sección
nueva al final, p. ej. `## 9 · Cierre de C1–C4 (2026-12-03)`). Capturas en
`docs/parity/evidence/f4a/` con nombre `c1-leer.png`, `c1-editar.png`, `c1-revisar.png`,
`c2-denegar.png`, `c2-permitir.png`, `c2-diff.png`, `c3-refs.png`, `c4-id.png`.

Reglas del recibo: nada de claves, tokens ni rutas de usuario completas (`<perfil>`, `<ws>`); cada
captura con el commit y el hash del VSIX al lado; una fila por criterio con veredicto explícito
(`cumple` / `no cumple` / `sin medir`), sin prosa que sustituya la captura.

Esqueleto para pegar y rellenar:

```markdown
## 9 · Cierre de C1–C4 (2026-12-03)

**Artefacto:** VSIX 0.4.0 · 9.749.076 bytes · sha256 `afe2998…` · commit `310a368`
**Entorno:** VS Code <versión> · win32-x64 · perfil `<perfil>` (sin extensiones) ·
workspace `<ws>` · servidor en `127.0.0.1:3280` (<camino A: empaquetado | camino B: escritorio>) ·
modelo `<modelo>`

### C1 · instalación y tres tareas

| Tarea | Comando | `sesión` (turno) | Estado final | `git status` antes → después | Captura | Veredicto |
| --- | --- | --- | --- | --- | --- | --- |
| Leer | `Commander: Leer y explicar el archivo` | `sess_…` (1) | completed | `M NOTAS.md` → `M NOTAS.md` | `c1-leer.png` | cumple |
| Editar | `Commander: Editar el archivo…` | `sess_…` (2) | completed | `M NOTAS.md` → `M NOTAS.md` | `c1-editar.png` | cumple |
| Revisar | `Commander: Revisar los cambios sin commitear` | `sess_…` (3) | completed | `M NOTAS.md` → `M NOTAS.md` | `c1-revisar.png` | cumple |

Instalación: `--list-extensions` → sólo `commander-ai-studio.commander-ai-studio@0.4.0`;
`command -v commander` sin salida; clave ausente de `settings.json` (`<perfil>/User/settings.json`).

### C2 · la aprobación aplica el diff

| Paso | Qué se vio | Evidencia | Veredicto |
| --- | --- | --- | --- |
| Tarjeta con diff | `⚠ Aprobación: fs.edit · src/saludo.ts`, diff con `-`/`+` | `c1-editar.png` | cumple |
| Denegar | estado `denegado`; `git diff` vacío | `c2-denegar.png` | cumple |
| Permitir | estado `permitido: el servidor aplica el cambio`; editor abre el archivo cambiado | `c2-permitir.png` | cumple |
| En disco | `git diff` con `-hola` / `+buenas`; `cat src/saludo.ts` | `c2-diff.png` | cumple |

### C3 · «ir a la definición»

Símbolo buscado: `saludar` · ref pulsada: `src/saludo.ts:1` · posición final: `Ln 1, Col 17`
Evidencia: `c3-refs.png` · Veredicto: cumple

### C4 · mismo id

| Comprobación | Antes | Después de reabrir | Veredicto |
| --- | --- | --- | --- |
| Cabecera del panel | `sess_…` | `sess_…` (mismo) | cumple |
| `GET /api/agent/sessions` | 1 vez | 1 vez | cumple |
| Listado del escritorio | `sess_…` | `sess_…` | cumple |
| Turno posterior | — | responde con el mismo id | cumple |

Veredicto de 4A: **5/5**. F4: **11/11**.
```

## 10 · Después de la corrida

1. Completar el recibo (§9) y subir las capturas a `docs/parity/evidence/f4a/`.
2. Marcar las cuatro casillas en `ROADMAP.md` §3 → `#### 4A · Extensión de VS Code útil (5)`, y
   actualizar la fila/estado de [`../vscode-extension-f4a.md`](../vscode-extension-f4a.md)
   (`Medidos: 5/5`) y la cabecera de [`f4a-evidence-runbook.md`](f4a-evidence-runbook.md).
3. Chequeos de docs: `npm run check:criteria` y `npm run check:index`. `check:issue-status` toca
   GitHub y sin token está limitado a 60 peticiones/hora: si falla por 403, se corre en CI.
4. Si tocaste código además de docs: `tsc --noEmit`, `vite build` y `npm run test:node`.

## 11 · Si algo no sale

| Síntoma | Causa probable | Qué hacer |
| --- | --- | --- |
| El panel no arranca y Output «Commander» dice `EADDRINUSE` | ya hay algo en 3280 (dev server, otra app) | cerrar ese proceso o cambiar `commander.serverUrl` a otro puerto libre; si es el dev server de 3283, no lo apuntes ahí |
| `El VSIX no trae el servidor embebido (cli/server.mjs)` | empaquetaste sin `bundle:cli` | `cd vscode-extension && npm run package` (el prepublish compila y empaqueta `cli/`) |
| Error de clave / 401 del proveedor | clave no configurada o modelo sin cuota | repetir `Commander: Configurar clave de modelo`; cambiar `commander.model` |
| 429/503 del proveedor | cuota diaria o modelo saturado | repetir con `commander.model` en un `…-flash-lite`; anotarlo en el recibo |
| La tarjeta dice `(sin diff: la tool no escribe un archivo)` | la tool aprobada no es de escritura | para C2 hace falta `fs.edit`/`fs.write` sobre el workspace |
| El agente ve el repo en vez del workspace | 3280 lo servía otro proceso con otro cwd, o abriste este repo | cerrar ese servidor y repetir desde §4; el `cwd` del servidor es la carpeta abierta |
| Tras reiniciar VS Code el listado está vacío | el servidor empaquetado se reinició (sesiones en memoria) | no es parte de C4: se comprueba cerrando y reabriendo el **panel**, no reiniciando el editor |
| No aparecen refs en `tool_result` | el modelo no usó una tool que produzca `refs` | pedir explícitamente `fs.grep` (§7) |

## 12 · Límites de este guion

- No cubre C5: se re-mide sólo si cambia el código de la extensión, con
  `npm run test:node -- tests/vscodeExtensionBoundary.test.ts` y los tres `grep` de
  [`../vscode-extension-f4a.md`](../vscode-extension-f4a.md).
- No convierte el criterio 4 en «el escritorio se conecta a un servidor remoto»: sigue siendo la
  misma máquina y el mismo `serverUrl`.
- Fuera del mínimo de 4A: marketplace, LSP propio, JetBrains/Zed/Xcode y VSIX multiplataforma.
- C1–C3 tienen un harness automático (§13) que repite este guion sin manos; el recibo y el
  veredicto siguen siendo de una persona.

## 13 · Lo que ya está automatizado (C1–C3)

Dos piezas, ambas fuera del pre-push a propósito: abren un editor real y gastan cuota de modelo.

### 13.1 · `npm run vscode:profile` — perfil limpio con el VSIX

`scripts/vscode-clean-profile.mjs` crea un perfil temporal (`--user-data-dir` y `--extensions-dir`
bajo `%TEMP%`), escribe los settings quietos, instala el `.vsix` más nuevo de `vscode-extension/` y
**verifica**:

- `--list-extensions` contra ese `extensions-dir` muestra `commander-ai-studio.commander-ai-studio`
  y ninguna otra extensión;
- la carpeta del artefacto quedó en el `extensions-dir` temporal (no en el perfil real);
- el sha256 y el tamaño del `.vsix` son los del artefacto, y si se pasa `--sha256` coinciden
  exactamente con ese valor.

**Sale con 1** si algo de eso falla (falta la extensión, hay ajenas, el sha no coincide). El perfil
real del usuario no se toca: todo va bajo el `%TEMP%` del perfil temporal. Imprime versión de VS
Code, sha256, tamaño, extensiones instaladas y la ruta del perfil.

| Flag | Efecto |
| --- | --- |
| `--vsix <ruta>` | usa ese artefacto en vez del más reciente |
| `--dir <ruta>` | reutiliza/crea el perfil en esa ruta |
| `--sha256 <hex>` | exige ese artefacto (también `F4A_VSIX_SHA256`) |
| `--clean` | borra el perfil al final |
| `--json` | salida legible por máquina (`clean`, `sha256Ok`, `problems`) |

Ejemplo para el recibo: `npm run vscode:profile -- --sha256 afe29982c9e143827d3e1eeb7b7e86a3c2a48d98a17c1ed74e7380960315d6c0`.
Es la mitad de C1 (y el paso 2 de C4: perfil limpio con el artefacto correcto) hecha comando.

### 13.2 · `npm run test:vscode` — el harness

`playwright.vscode.config.ts` corre `tests/e2e/vscode/f4a.spec.ts` (3 tests, en serie, sin
reintentos, `test-results/vscode/`). Lo que hace:

1. Perfil temporal + VSIX instalado; workspace git temporal (con `.commander/` ignorado) y el
   servidor **empaquetado** (`cli-dist/commander.mjs serve`) en un home propio, con
   `commander.serverUrl` apuntándole. La clave se lee de entorno o `.env` y nunca se imprime.
2. Lanza VS Code con `--remote-debugging-port` y maneja la ventana por CDP: paleta con
   `Input.dispatchKeyEvent` + `Input.insertText`, y el webview del chat por `Target.setAutoAttach`
   → `#active-frame` (el panel no está en `/json/list`).

| Test | Qué afirma |
| --- | --- |
| **C1** | sólo nuestra extensión instalada · `Commander: Leer y explicar el archivo` y `Revisar los cambios sin commitear` completan un turno y no escriben (`git status` idéntico) · `Commander: Editar el archivo` abre la tarjeta de aprobación con el diff, y el id del panel es el de la sesión que lista el servidor |
| **C2** | `Denegar` deja el estado en «denegado» y el archivo **sin** tocar · `Permitir` escribe `buenas, ` en disco, el editor abierto lo refleja y `git status` muestra `src/saludo.ts` |
| **C3** | una tarea con `fs.grep` produce refs; pulsar `saludo.ts:N` abre el archivo y la barra marca `Ln N` |

Cada escenario arranca **sesión nueva**: cierra los editores, reinicia el servidor con un home
limpio y reabre el panel. No es adorno — con `gemini-3.5-flash-lite` el modelo repite la respuesta
del turno anterior si arrastra contexto, y el escenario deja de ser determinista.

Variables: `F4A_MODEL` (por defecto `gemini-3.5-flash-lite`), `F4A_VSIX`, `F4A_KEEP=1` (conserva
perfil y workspace para inspeccionar), `VSCODE_EXE` / `VSCODE_BIN`. Si falta el VSIX, VS Code, la
clave o `cli-dist/commander.mjs`, los tres tests se **saltan con el motivo**. Las capturas de cada
paso quedan en `test-results/vscode/*.png` y son la evidencia visual del recibo.

Cuota medida el 2026-12-03 con la clave gratuita: `gemini-3.5-flash` y `gemini-3.1-pro-preview`
→ 429, `gemini-3.8-flash` → 503; sólo `gemini-3.5-flash-lite` responde. Con ese modelo los tres
tests tardan ~2–3 min.

### 13.3 · CI y lo que sigue siendo manual

Job **`vscode-e2e`** en [`.github/workflows/tests.yml`](../../.github/workflows/tests.yml): aparte de
`e2e`, con `needs: lint-and-test`, en push y en PRs contra `main` **del propio repo**,
`windows-latest`, 40 minutos de tope. No está en el pre-push.

**Este job es el que corre C1–C3.** No hay que repetirlos a mano: su contenido es
`npm run test:vscode`, es decir los tres tests del harness (§13.2) —perfil limpio, servidor
empaquetado y CDP—, y el artefacto `vscode-e2e-capturas` guarda las capturas de cada paso. Lo
único que falta para verlos en verde es el secreto `GEMINI_API_KEY`; **C4 no está en el job** y
sigue siendo manual (ver el final de esta sección).

Estado del 2026-12-03: el job ya corre, pero se corta en el paso 1. En el run
[#337](https://github.com/earenbaz80/commander-ai-studio/actions/runs/47146176492) el log de
`Verificar GEMINI_API_KEY` muestra `GEMINI_API_KEY: ` vacío, el `Write-Error` «Falta el secreto
GEMINI_API_KEY: sin clave no corren C1-C3 y el job no puede salir verde» y
`Process completed with exit code 1`; los pasos 2–7 quedaron `skipped`. En el mismo run el job
general de Playwright salió en verde con el spec F4A excluido (`--grep-invert`), así que C1–C3
tienen un solo camino en CI: este job.

Pasos, en orden:

1. **`Verificar GEMINI_API_KEY`**: si el secreto falta, el job falla ahí mismo (con el motivo) en
   vez de terminar verde con los specs saltados. Un verde del job significa que C1–C3 corrieron.
2. `npm ci --ignore-scripts`, `npm run build` y `npm run build:cli` en la raíz (el harness apunta al
   servidor empaquetado, no al de dev).
3. **`npm ci --ignore-scripts` con `working-directory: vscode-extension`**: la extensión tiene su
   propio `package-lock.json` y sin sus dependencias `vsce` no está en PATH.
4. **`npm run package:vscode` desde la raíz**, que es `npm --prefix vscode-extension run package`;
   el `prepublish` de la extensión compila y empaqueta `cli/` dentro del VSIX. No se llama
   `npm run package` desde la carpeta de la extensión: ese script vive en el `package.json` de
   `vscode-extension/`, no en el de la raíz, y el guardia de `tests/workflows.test.ts` rechaza
   cualquier `npm run <script>` del workflow que no exista en la raíz.
5. VS Code portable (`win32-x64-archive`) en `.vscode-test/`, exportando `VSCODE_EXE` y `VSCODE_BIN`.
6. `npm run test:vscode` con `GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}`. El spec también falla
   (en vez de saltarse) si corre bajo `CI` y falta alguna de sus cuatro precondiciones: el VSIX, el
   VS Code portable, `cli-dist` o la clave. Las cuatro pasan por el mismo helper `faltaEnCI`.
7. Subida de `test-results/vscode/` como artefacto `vscode-e2e-capturas`, con `if: always()`
   (también en verde), retención de 7 días.

**En PRs desde un fork el job no corre**: los secretos no llegan a esos jobs, así que el preflight
fallaría siempre por una clave que el autor no puede cargar y el rojo permanente enseña a ignorar el
rojo. Que C1–C3 no corrieron en ese PR se avisa en
[`.github/pull_request_template.md`](../../.github/pull_request_template.md), que es lo que ve quien abre
el PR; el `if:` del job lo comprueba `tests/workflows.test.ts`.

Sigue necesitando mano humana:

- **C4**: lo cubre `tests/vscodeExtensionBoundary.test.ts` y `agentSessionReattach.test.ts`; el
  harness no lo repite.
- **El recibo y el veredicto** (§9): leer las capturas, decidir si el panel «se ve bien» y firmar.
- **La config global** (`~/.config/commander/config.json`): el harness usa un home propio y no la
  toca; comprobar que sigue intacta es parte del guion manual.
- **Fuera de Windows**: el harness usa `taskkill` y `%TEMP%`; no se midió en macOS/Linux.
- **Calidad de la respuesta del modelo**: los tests afirman mecánica (turno, diff, archivo, refs),
  no que el texto sea bueno.
