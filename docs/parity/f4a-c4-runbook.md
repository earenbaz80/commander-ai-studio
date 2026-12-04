# F4A · Guion manual de C4 — mismo id tras cerrar y reabrir el panel

**Fase:** F4 (4A) · **Criterio:** C4 de 5 (C1–C3 y C5 ya medidos) · **Quién ejecuta:** el job
`vscode-e2e` de CI, cuarto test de `tests/e2e/vscode/f4a.spec.ts`; este guion queda como respaldo
manual y diagnóstico. · **Estado:** automatizado y **medido en local el 2026-12-04** (`1 passed`,
modelo `nvidia/mistralai/mistral-large-4-1t-a52b`, VS Code 1.149.0); la casilla pasó a `[x]` y
4A quedó en **5/5** y F4 en **11/11**. Falta su corrida en verde en CI, porque el secreto de Gemini
del job estaba vencido ([recibo §11](receipts/F4A-VSCODE-2026-11-30.md)).

El harness cierra y reabre el panel con `View: Close All Editors`, exige el mismo id en
`sesión <id> · <status>`, pasos y turnos intactos tras reabrir y que un turno posterior los suba
sin crear otra sesión. Si preferís hacerlo a mano (o el job falla y hay que diagnosticar), este
guion es el camino corto sobre la corrida de C1–C3: una sola sesión viva, el panel
cerrado y reabierto sin tocar el servidor, y un turno más sobre el mismo id. El protocolo general
sigue en [`f4a-c1-c4-runbook.md`](f4a-c1-c4-runbook.md) (§8) y [`f4a-evidence-runbook.md`](f4a-evidence-runbook.md)
(§5); lo que se anota en el recibo está en §8 de este documento.

## 0 · Qué mide y qué no

| Sí mide | No mide |
| --- | --- |
| Que el id de la sesión sobreviva a cerrar y reabrir el **panel** (`workspaceState` → `attach`) | Que sobreviva a reiniciar VS Code o a matar el servidor (otro caso, ver §9) |
| Que `GET /api/agent/sessions` siga listando ese id **una sola vez** | Que el escritorio Electron pinte la fila: si está abierto, se captura; si no, el listado HTTP es el mismo dato |
| Que un turno posterior use `POST …/message` sobre el mismo id, con SSE nuevo y sin crear otra sesión | Que el panel repinte el historial anterior (no lo hace, ver §4) |

El código que lo sostiene: `vscode-extension/src/chatPanel.ts` guarda el id en `workspaceState`
bajo `commander.sessionId` y, al reconstruir el panel, `restoreSession()` llama a
`AgentSession.attach(id)` (`vscode-extension/src/session.ts`), que hace
`GET /api/agent/sessions/:id` y reabre el SSE sólo si la sesión sigue `running`. `message()` usa
`POST /api/agent/sessions/:id/message` y reconecta el stream con el mismo id.

## 1 · Requisitos

- La sesión de la corrida de C1, **viva en el servidor** y en estado `completed` (con al menos un
  turno). Si ya cerraste VS Code desde entonces, no sirve: el servidor empaquetado se reinició y
  las sesiones en memoria se perdieron (el id queda en `workspaceState` y `attach` lo recupera de
  disco, pero el listado general arranca vacío; ver §9).
- El servidor vivo y **el mismo** que usa el panel: camino A (empaquetado por la extensión) o
  camino B (escritorio primero). Anotá cuál en el recibo.
- El panel abierto en la pestaña `Commander AI Studio — Chat`, sin un turno en curso.

## 2 · Foto de partida (antes de cerrar)

```bash
BASE=http://127.0.0.1:3280
SID=sess_xxxxxxxx          # el id de la cabecera del panel
curl -s -o /dev/null -w "health %{http_code}\n" "$BASE/api/health"
```

Guardá el listado y el estado en un temporal (fuera del repo) para comparar después:

```bash
OUT=$(mktemp -d)/f4a-c4
curl -s "$BASE/api/agent/sessions" > "$OUT/antes-lista.json"
curl -s "$BASE/api/agent/sessions/$SID" > "$OUT/antes-estado.json"

node -e "const a=require(process.argv[1]).sessions||[];const id=process.argv[2];console.log('sesiones='+a.length);for(const x of a)console.log(' ',x.id,x.status,'pasos='+x.steps,x.model);console.log('ocurrencias de '+id+' = '+a.filter(x=>x.id===id).length)" "$OUT/antes-lista.json" "$SID"

node -e "const j=require(process.argv[1]);const st=j.state||{};console.log('running='+j.running,'status='+st.status,'pasos='+(st.steps||[]).length,'turnos='+(st.turns||[]).length,'goal='+JSON.stringify(st.goal))" "$OUT/antes-estado.json"
```

Anotá: `SID`, `status`, número de **pasos**, número de **turnos**, `goal`, y la ruta del perfil y
del workspace (para el recibo) y la **captura del panel** con el id visible
(`docs/parity/evidence/f4a/c4-antes.png`).

## 3 · Cerrar el panel (sin tocar el servidor)

1. Clic en la **X de la pestaña** `Commander AI Studio — Chat`. No cierres VS Code, no cierres la
   carpeta y no mates ningún proceso.
2. Comprobar que el panel se cerró y el servidor sigue igual:

```bash
curl -s -o /dev/null -w "health %{http_code}\n" "$BASE/api/health"   # 200
curl -s "$BASE/api/agent/sessions" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const a=JSON.parse(s).sessions||[];const id=process.argv[1];console.log('sesiones='+a.length,'ocurrencias='+a.filter(x=>x.id===id).length)})" "$SID"
```

Esperado: el id sigue listado **una vez**. Al cerrar el panel se cierra su SSE, no la sesión del
servidor; la corrida sigue siendo del servidor.

Captura opcional: panel cerrado + `health 200` en la terminal (`c4-cerrado.png`). No es
imprescindible si la de antes y la de después muestran el mismo id.

## 4 · Reabrir el panel

`Ctrl+Shift+P` → **`Commander: Abrir chat del agente`**.

Qué debe verse:

- La pestaña vuelve y, en la cabecera del panel, el id de la sesión. Según qué mensaje llegue
  último, la barra superior muestra `http://127.0.0.1:3280 · <workspace>` (mensaje `config`) o
  directamente `sess_…` (mensaje `session`); en cualquier caso el id queda escrito en la **línea
  de estado** que añade `resync`:

  ```text
  — sesión sess_xxxxxxxx · completed —
  ```

  Capturá la que lo muestre con claridad. El criterio es el id, no qué renglón lo pinta.
- **El historial anterior no se repinta.** El webview es nuevo y `resync` sólo añade la línea de
  estado (y la tarjeta si quedó una aprobación pendiente). Un panel «vacío» con esa línea es lo
  correcto, no un fallo.
- Si en su lugar aparece `— la sesión anterior ya no está; la próxima tarea crea una nueva —`, el
  `GET /api/agent/sessions/:id` devolvió error: estás hablando con otro servidor (otro puerto,
  otro proceso) o el estado ya no existe. Eso **no** vale como C4; volvé a §1.

Captura: `docs/parity/evidence/f4a/c4-reabierto.png` (id visible en el panel reabierto).

## 5 · Comprobar el listado y el estado después de reabrir

```bash
curl -s "$BASE/api/agent/sessions" > "$OUT/despues-lista.json"
curl -s "$BASE/api/agent/sessions/$SID" > "$OUT/despues-estado.json"

node -e "const a=require(process.argv[1]).sessions||[];const id=process.argv[2];const g=process.argv[3];console.log('sesiones='+a.length);console.log('ocurrencias de '+id+' = '+a.filter(x=>x.id===id).length);console.log('con el mismo goal = '+a.filter(x=>x.goal===g).length)" "$OUT/despues-lista.json" "$SID" "$(node -e "const j=require(process.argv[1]);console.log((j.state||{}).goal||'')" "$OUT/antes-estado.json")"

node -e "const j=require(process.argv[1]);const st=j.state||{};console.log('running='+j.running,'status='+st.status,'pasos='+(st.steps||[]).length,'turnos='+(st.turns||[]).length)" "$OUT/despues-estado.json"
```

Esperado: el mismo `status`, los mismos pasos y turnos que en §2, **una** ocurrencia del id y
**una** sesión con ese `goal` (ninguna nueva). `sesiones=` puede haber cambiado respecto de §2 si
otro cliente creó sesiones; lo que no puede cambiar es la ocurrencia del id ni el conteo por
`goal`.

## 6 · Un turno más sobre la misma sesión

1. En el input del panel, escribí: `¿qué archivo acabas de cambiar y en qué línea?` y enviá con el
   botón o `Ctrl+Enter`. (Equivale a `Commander: Ejecutar agente sobre una tarea` con ese texto;
   el panel va a `POST /api/agent/sessions/:id/message` sobre el id abierto.)
2. Mirar: el panel se pone ocupado, llega la respuesta y aparece `— Listo (N paso/s) —`; el id no
   cambia en ningún momento.
3. Repetir el bloque de §5: `ocurrencias de <SID> = 1`, `con el mismo goal = 1`, **pasos y turnos
   mayores** que en §2, `status=completed` al terminar.
4. Si la respuesta pide una aprobación (no debería para una pregunta), decidila y anotalo; el
   turno sigue siendo de la misma sesión.

Captura: `docs/parity/evidence/f4a/c4-turno.png` (respuesta nueva + id + `Listo`).

## 7 · Variante opcional (no necesaria para el veredicto)

Reabrir el panel **mientras un turno está corriendo**: `attach` ve `running`, reengancha el SSE y
el panel sigue recibiendo eventos del mismo id. Si la probás, capturá el id antes de cerrar y los
eventos que llegan tras reabrir; se anota como nota, no cambia el veredicto.

## 8 · Qué anotar en el recibo

Archivo: `docs/parity/receipts/F4A-VSCODE-2026-11-30.md`. Ya tiene §1–§10; agregá **§11** al final
con este bloque (y las capturas en `docs/parity/evidence/f4a/`). Nada de claves, tokens ni rutas
completas de usuario: `<perfil>`, `<ws>`.

```markdown
## 11 · C4 medido a mano: mismo id tras cerrar y reabrir (2026-12-XX)

**Artefacto:** VSIX 0.4.0 · sha256 `<hash>` · commit `<sha>`
**Entorno:** VS Code `<versión>` · win32-x64 · perfil `<perfil>` · workspace `<ws>` ·
servidor `127.0.0.1:3280` (<camino A: empaquetado | camino B: escritorio>) · modelo `<modelo>`

| Comprobación | Antes de cerrar | Después de reabrir | Evidencia | Veredicto |
| --- | --- | --- | --- | --- |
| Cabecera del panel | `sess_…` (turno N, `completed`) | `sess_…` (mismo) | `c4-antes.png`, `c4-reabierto.png` | cumple |
| `GET /api/agent/sessions` | 1 ocurrencia | 1 ocurrencia | `c4-curl.txt` | cumple |
| `GET /api/agent/sessions/:id` | `status=…`, pasos N | `status=…`, pasos N | `c4-curl.txt` | cumple |
| Turno posterior | — | responde, mismo id, pasos N+1 | `c4-turno.png` | cumple |

Cierre y reapertura del **panel** con el servidor vivo: ni VS Code ni el proceso se reiniciaron,
el listado general no se vació y no apareció una segunda sesión con el mismo `goal`.
El panel reabierto no repinta el historial: muestra la línea `— sesión sess_… · completed —`, que
es el estado recuperado por `attach`.

Veredicto de C4: **cumple**. 4A: **5/5**. F4: **11/11**.
```

Guardá también la salida de los `curl` como texto si querés adjuntarla: `c4-curl.txt` con las
líneas `sesiones=`, `ocurrencias=`, `con el mismo goal=`, `running=`, `status=`, `pasos=`,
`turnos=` de §2, §5 y §6 (sin claves ni rutas completas).

**Después de firmar el recibo**, y sólo entonces, actualizar:

| Archivo | Cambio |
| --- | --- |
| `ROADMAP.md` §3 · F4 | casilla C4 `[x]`; 4A **5/5**; F4 **11/11** y «Hecho y verificado en VS Code» |
| `ROADMAP.md` §1 | paridad **40/47**, total **74/95 (78 %)** — recalcularlo desde las casillas |
| `docs/vscode-extension-f4a.md` | cabecera `Medidos: 5/5` y estado final |
| `docs/parity/f4a-c1-c4-runbook.md` y `f4a-evidence-runbook.md` | cabeceras: F4 cerrada por C4 |
| `tests/unit/roadmapFigures.test.ts` | el guard cruza §1 con las casillas: debe pasar sin tocarlo |

Chequeos: `npx vitest run --project node tests/unit/roadmapFigures.test.ts`, `npm run check:criteria`
y `npm run check:index`. Si no se tocó código, no hace falta más.

## 9 · Qué invalida la medición

- **Reiniciar VS Code** entre §3 y §4: al desactivarse la extensión se detiene el servidor
  empaquetado; el proceso nuevo arranca sin sesiones en memoria, el listado general queda vacío
  hasta que el panel haga `GET /api/agent/sessions/:id`, y el id sólo aparece en el listado
  después de esa carga. Para C4 alcanza con cerrar y reabrir el **panel** con el servidor vivo.
- **Matar el servidor** o cambiar `commander.serverUrl` a otro puerto: el `attach` iría a otro
  proceso y podría recuperar de disco otra sesión o ninguna.
- **Cerrar VS Code entero** y volver a abrirlo: es el caso de §9, no el de C4; si se prueba igual,
  hay que capturar el `GET :id` que hace el panel y no exigir el listado general antes de esa
  carga, y anotarlo como variante.
- **Abrir el panel dos veces**: `createOrShow` reutiliza la instancia; no duplica.

## 10 · Diagnóstico rápido

| Síntoma | Causa probable | Qué hacer |
| --- | --- | --- |
| `— la sesión anterior ya no está… —` al reabrir | otro servidor en ese puerto, o estado borrado | comprobar `health` y que el panel use el mismo `serverUrl`; repetir desde §1 con la sesión viva |
| El id cambia al reabrir | `workspaceState` sin id (perfil distinto) o la sesión anterior falló | usar el mismo perfil; no cambiar de ventana/workspace |
| Aparecen dos sesiones con el mismo `goal` | se creó otra porque `restoreSession` no encontró el id | no vale como C4: anotar el caso y repetir con el perfil correcto |
| El panel reabierto está vacío y sin línea de estado | `attach` aún en vuelo | esperar unos segundos; la línea llega con el `resync` |
| `POST …/message` devuelve 404 | el id no existe en ese servidor | mismo diagnóstico que la primera fila |
| El turno posterior responde con otro id | se creó una sesión nueva en vez de usar la guardada | capturar el id de la respuesta y no firmar C4 |

## 11 · Límites

- No cubre el escritorio remoto ni LSP: mismo `serverUrl`, misma máquina.
- No mueve C1–C3 ni C5: ya están medidos (run #338, recibo §10) y no se re-miden acá.
- El veredicto y la firma son de una persona: este guion no conduce la ventana ni lee capturas de
  apps nativas.
