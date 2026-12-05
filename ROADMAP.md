# Roadmap autónomo — Commander AI Studio

> **Instantánea:** 2026-12-04. **Éste es el único roadmap del proyecto.** Paridad F0–F6, plataforma PL0–PL7 y UX 1.0 viven aquí con sus criterios, su alcance, sus métricas y su evidencia; la comparación con los competidores está en §8 y las reglas de cierre en §9. No hay otros documentos de roadmap: `ROADMAP_PARITY.md`, `ROADMAP_PLATFORM.md` y `ROADMAP_UX.md` se retiraron y sus enlaces vivos apuntan a este archivo.
>
> **Vista publicada:** [roadmap autónomo](https://earenbaz80.github.io/commander-ai-studio/roadmap-autonomo.html) — 71 % hacia el multiagente autónomo (2026-12-04), 16 de 27 pasos cerrados, con el avance por paso y su evidencia (fuente: [docs/roadmap-autonomo.html](docs/roadmap-autonomo.html)). Es una vista de este mismo roadmap con su propia numeración; el mapeo está en §7.
>
> **Evidencia:** [baseline F0](docs/parity/baseline-2026-11.md) · [runbook G1/F0](docs/parity/runbook-g1-f0.md) · [recibo F0 local](docs/parity/receipts/F0-LOCAL-2026-11-10.md) · [recibo del dogfooding G1](docs/parity/receipts/G1-DOGFOOD-2026-11-12.md) · [hoja de decisión del p95](docs/parity/g1-approval-gate-decision.md) · [índice de `docs/parity`](docs/parity/README.md).

No promete fechas; los esfuerzos son órdenes de magnitud. Una fase o un criterio sólo pasa a **hecho** cuando existe evidencia en el árbol o un recibo verificable. Cuando no hay medición, se dice **sin medir**.

## 1. Estado en una vista

| Frente | Fases | Cerradas | Criterios en alcance |
| --- | ---: | ---: | ---: |
| Paridad | 7 | 2 (F0, F4) | 40/47 |
| Plataforma | 8 | 2 (PL0, PL5) | 29/38 |
| UX | 1 | 1 (UX 1.0) | 10/10 |
| **Total** | **16** | **6/13 en alcance** | **79/95 (83 %)** |

- **6 fases cerradas:** F0, PL0, UX 1.0, F2, F4 y PL5.
- **6 parciales:** F1, F3, PL2, PL3, PL4 y PL6.
- **1 pendiente:** F5.
- **Fuera del cómputo:** PL1 (fuera de alcance) y F6/PL7 (opcionales).
- **Puertas:** G0 cerrada; G1 abierta (dogfooding ejecutado; **no retiene fases**, §2.1); G2 no iniciada con revisión propuesta y sin firma.

El 83 % cuenta criterios de fase, no esfuerzo, tiempo ni valor de producto. Tampoco dice que la app esté al 83 %: dice que 79 de los 95 criterios en alcance tienen evidencia. Cada criterio es una casilla de este documento: cuenta el `[x]` o la cobertura que la fase declara (F2 cerró con sus siete criterios y su verificación en Electron; F3 suma ocho: seis con test y las dos de C8 con la corrida de dos dispositivos); los `[—]`, las fases opcionales y PL1 quedan fuera del numerador y del denominador. F0 cerró G0 con una baseline NVIDIA válida de 24 corridas (8/24, 0 timeouts y 0 inválidas); la paridad es baja. El dogfooding de G1 se ejecutó el 2026-11-12 (17/28, 60,7 %) y la puerta sigue abierta por una sola regla: el p95 de aprobación.

**El norte no es la cifra, es el producto:** un agente que corre local-first, que pide aprobación con diff antes de escribir, que deja evidencia revisable de lo que hizo y que puede instalarse y publicarse sin cuenta. Lo que sigue a §2 mide cuánto de eso está verificado.

## 2. Puertas

| Puerta | Exige | Estado | Qué la desbloquea |
| --- | --- | --- | --- |
| **G0** Verdad externa | GitHub verificado + línea base de 24 corridas | **Cerrada** | Baseline NVIDIA válida: 24 corridas, 0 timeouts |
| **G1** Dogfooding del CLI | 5 días y 24 corridas usando el CLI como superficie principal, sin retroceder frente a F0 | **Abierta** · dogfooding ejecutado; su única regla pendiente salió del roadmap | Sólo la cerraría un recibo humano de `latencyMs`; **no retiene ninguna fase** (§2.1) |
| **G2** Seguridad remota | Modelo de amenazas y revisión antes de habilitar `--remote` | **No iniciada** · revisión propuesta | Firmar la revisión del modelo ([`docs/parity/threat-model-remote.md`](docs/parity/threat-model-remote.md)), recorrido en [`receipts/G2-REVIEW-2026-11-25.md`](docs/parity/receipts/G2-REVIEW-2026-11-25.md) con veredicto propuesto y sin firma |

G1 no se cierra por ejecutar el dogfooding ni comparando contra una estimación: le falta que el producto cumpla el presupuesto de aprobación con una muestra humana válida. G2 bloquea `--remote` y con él el cierre de F3. Ninguna puerta se cierra por compilar o por tener tests con mocks.

### 2.1 Regla de cierre (2026-11-23)

**Cada fase se cierra con la evidencia de sus propios criterios y, si la tiene, con su puerta.** G1 rige **sólo F1**, la fase que existe para medir: por eso F1 queda «hecho en código» con G1 abierta y no se marca cerrada. Las fases posteriores **no heredan G1**: F2 se cierra con sus siete criterios y su verificación visual en Electron, automatizada en `npm run test:electron`; F3 con los suyos y con G2; F4 y PL3–PL6 con los suyos, sin puerta.

**Por qué.** El único rojo de G1 era el p95 de aprobación ≤ 15 151 ms, y ese bloque salió del roadmap por decisión del autor del 2026-11-23: no se ejecuta ni está agendado. Una puerta cuya única regla pendiente ya no se mide no puede quedar de guardia sobre fases que sí tienen evidencia; si lo hiciera, el roadmap quedaría bloqueado para siempre y la cifra de §1 dejaría de significar algo.

**Qué sigue significando G1.** No se declara cerrada por omisión: sigue abierta en §1, en la tabla de arriba y en los issues de §6, con el dogfooding del 2026-11-12 como recibo. Sólo la cerraría una muestra humana válida de `latencyMs` (n ≥ 40, ≤ 2 de 40 por encima) o una decisión explícita del autor que la retire como puerta. Mientras tanto, T10 y T2 se siguen trabajando por sus issues, no por la puerta.

**Lo que no cambia.** Ninguna fase se cierra por compilar, por tests con mocks o por «pasó una puerta que no le toca»: hace falta evidencia (ruta de código, test, recibo, URL) y, cuando la fase toca a un proveedor externo, una ejecución real.

## 3. Paridad — F0 a F6

Paridad significa **la misma capacidad de producto**, no la misma implementación, el mismo modelo ni la misma estética. Commander conserva local-first, Norton y Nono. De dónde sale cada exigencia está en §8 (matriz de competidores del 2026-11-07, que F0 revalida).

### F0 · Verdad y línea base — Hecho · G0 cerrada · P0 · 4–5 d · 6/6

**Alcance.** Verificar con cuentas reales dentro del alcance vigente: OAuth de GitHub (conectar, leer un PR, comentar con aprobación, revocar y comprobar que el token no aparece en UI/logs) y GitHub Actions (`/commander` en modo plan y `--write` en un repo de prueba, con PR y comentario reales). Medir 10 tareas canónicas (bugfix, feature pequeña, refactor, tests, revisión, browser, deploy, permiso denegado, resume y subagente) con 2 corridas, y 3 en las 4 críticas, registrando éxito, pasos, tokens/costo, aprobaciones, duración y fallos. Revisar la matriz de §8 marcando cada fila con evidencia o con «sin verificar». Corregir sólo los defectos que impidan la verificación, sin abrir features nuevas. **Fuera:** Vercel quedó fuera (su adaptador se retiró el 2026-12-05) y Linear fuera de alcance (2026-11-10); ninguna de las dos bloquea F0 ni se declara verificada.

- [x] GitHub completa OAuth real: lectura de un PR, comentario con aprobación y revocación que invalida el acceso (recibo `F0-LOCAL-2026-11-10` §8).
- [x] GitHub Actions ejecuta `/commander` en modo plan y `--write` en el repo de prueba; el comentario y el PR son reales (recibo `F0-LOCAL-2026-11-10` §11).
- [x] Ningún token, `.env`, source map ni secreto aparece en artifacts, logs o respuestas.
- [x] Existe `docs/parity/baseline-2026-11.md` con metodología, resultados y limitaciones.
- [x] `tsc --noEmit`, `vite build` y las pruebas focalizadas siguen en verde (recibo `F0-LOCAL-2026-11-10` §2).
- [x] La línea base de 24 corridas (T1–T10) está medida y registrada con NVIDIA (8/24, 0 timeouts, 0 inválidas).
- [—] ~~App Vite de ejemplo con URL real de preview y producción y content types correctos~~ **fuera de alcance (2026-11-10; adaptador retirado el 2026-12-05):** no hay cuenta ni proveedor.
- [—] ~~Rollback real en menos de 30 s y estado persistente tras reiniciar contra el proveedor~~ **fuera de alcance (2026-11-10; adaptador retirado el 2026-12-05).**
- [—] ~~Linear completa OAuth real~~ **fuera de alcance por decisión (2026-11-10):** no hay cuenta de Linear.

**G0 cerrada (2026-11-11).** GitHub verificado y baseline registrada; Vercel (retirado el 2026-12-05) y Linear fuera de alcance no forman parte de la puerta.

### F1 · Núcleo de agente y CLI — Hecho en código · G1 abierto · P0 · 10–12 d · 8/8

**Alcance.** Modo interactivo en `commander`/`commander agent` con prompt multi-turno, selección de modelo/agente y comandos `/plan`, `/build`, `/review`, `/compact`, `/undo`, `/resume`, `/fork`, `/exit`. Aprobaciones en terminal con diff por hunk (aprobar, denegar, recordar para la sesión) y `ask_user` con opciones y texto libre. Mantener `--json` y el contrato NDJSON de la extensión y CI, y añadir `--resume <id>`/`--fork <id>` sin romper flags existentes. Sesión autoritativa en el servidor: el CLI se conecta al servidor embebido y no reimplementa el bucle; al salir y volver, historial, plan y approvals se conservan. Activar `update_plan` en el CLI con estados (`pending`, `in_progress`, `done`, `blocked`), archivos y criterios. Ampliar el catálogo de subagentes a al menos 6 roles (explorer, planner, coder, reviewer, tester, researcher) con allowlist de tools, modo y `maxSteps`, con worktree por subagente cuando se pida. Reutilizar exactamente el motor de permisos del escritorio: el CLI no puede saltarse una regla `ask`/`deny`.

Los 14 issues de F1 están cerrados ([backlog](docs/parity/backlog-f1.md), 21,0 d-persona): `ask_user` en el CLI (`b01264a`), REPL multi-turno, diff por hunk, paridad de permisos del escritorio, seis roles de subagente con allowlist y worktree, y plan persistente con estados, archivos y criterios.

- [x] `commander agent "tarea" --json` conserva su salida y sus consumidores actuales.
- [x] `commander` abre una sesión interactiva; una edición pide aprobación con diff, y denegar no escribe ni un byte.
- [x] `ask_user` bloquea la corrida hasta recibir respuesta y la respuesta queda en el historial (F1-06, `b01264a`).
- [x] Una tarea iniciada en CLI aparece en el escritorio con el mismo `sessionId`, pasos y plan; `--resume` continúa sin duplicar tool calls y `--fork` no muta la original.
- [x] El plan se actualiza durante la corrida y sobrevive a un reinicio del servidor.
- [x] Un subagente con una tool denegada falla cerrado; 6 subagentes pueden correr en paralelo y el worktree no contamina el árbol principal.
- [x] 10 casos adversariales de permisos (shell, escritura, red, MCP, subagente) no ejecutan nada fuera de política.
- [x] Pruebas focalizadas del CLI/sesiones, `tsc --noEmit` y `vite build` en verde.

**G1 sigue abierta con el dogfooding ejecutado.** D1–D5 se corrieron el 2026-11-12 con modelo y `maxSteps` congelados: 24 corridas planificadas, 28 válidas y **17 `passed` (60,7 %)** frente a 8/24 (33,3 %) de F0, con 0 escrituras sin aprobación, 0 duplicadas en `--resume`, 0 secretos y 0 fallbacks ([recibo](docs/parity/receipts/G1-DOGFOOD-2026-11-12.md)). Siete de las ocho reglas están en verde; la única en rojo es el **p95 de aprobación ≤ 15 151 ms**: 76 982 ms (n=40, operador automatizado), 65 056 ms en CAL2 (n=6) y 26 501 ms en CAL4 (n=41), este último **no válido como muestra humana**. La [hoja de decisión](docs/parity/g1-approval-gate-decision.md) deja rigiendo la **salida B**: la referencia no se toca y la casilla sólo pasa a verde con `latencyMs`, n ≥ 40 y ≤ 2 de 40 por encima. **Ese bloque sale del roadmap por decisión del autor del 2026-11-23:** no se ejecuta, no está agendado y G1 sigue abierta sin fecha; por la regla de §2.1 retiene sólo a F1.

**T10 no es regla de puerta.** Sigue **0/3 en las 24** (0/9 con las extras) con issue propio; fuera de ellas, `G1-T10-15` dio **6/6 con los siete checks** y `G1-SUBAGENT-CLOSE` quedó cerrado con el riesgo residual de los worktrees `prunable` declarado. `G1-EMPTY-TURN` quedó cerrado con la re-medición `G1-T10-16` (6 corridas, `truncatedTurns: 0`, 0 de 18 hijos vacíos). Detalle en §6.

### F2 · Artifacts de verificación — Hecho y verificado en Electron · P1 · 6–8 d · 7/7

**Alcance.** Plan artifact (pasos, estado, archivos tocados, criterios y decisiones, enlazado a la sesión), diff artifact (parche completo, revisión por hunk, comentarios, aplicar/descartar y auditoría de lo aplicado), grabación de navegador (WebM con la misma sesión de Playwright y log JSON de consola/red; si no hay encoder, frames + informe, nunca un MP4 falso), evidencia de tests (comando, `exitCode`, duración, versión de Node/SO, commit y cola de stdout/stderr, con un test fallido que no puede pintarse verde), informe local HTML/Markdown autocontenido sin peticiones externas ni secretos, y visor de artifacts con filtros por proyecto/sesión y «abrir carpeta», sin subida remota por defecto.

Plan, diff, evidencia de tests, informe local, visor, revisión por hunk con auditoría y grabación WebM: F2-01 a F2-09 están hechos ([backlog](docs/parity/backlog-f2.md)) y la verificación visual ya no es manual: `npm run test:electron` (`tests/e2e/electron/artifacts.spec.ts`) lanza el ejecutable de `release/win-unpacked`, siembra los fixtures en IndexedDB, recarga el renderer y exige tarjetas, diff por hunk, evidencia con el test en rojo, «Reproducir el fallo», caja con tamaño, fondo con estilos, cero desborde horizontal, fuentes cargadas y ninguna excepción del renderer; deja la captura en `test-results/electron/artifacts-view.png`. El E2E de Chromium sigue cubriendo los tres proyectos de navegador.

- [x] Una tarea de código produce plan, diff, evidencia de tests y (si hubo navegador) grabación, todos enlazados al mismo `sessionId`.
- [x] El estado del plan coincide con las tool calls reales; un paso bloqueado se distingue de uno completado.
- [x] El diff se puede revisar por hunk y el artifact registra quién aplicó qué.
- [x] Una grabación de al menos 30 s se reproduce offline en Chromium y incluye consola/red con timestamps.
- [x] La evidencia de tests muestra `exitCode != 0` en rojo y no genera un “passed” si el comando falló o no llegó a ejecutarse.
- [x] El informe se abre desde el disco sin red, sin secretos y sin recursos externos.
- [x] Los artifacts sobreviven a reiniciar la app y siguen siendo locales; no requieren cuenta.

### F3 · Continuidad remota y PWA — Parcial · 8/8 · espera G2 para `--remote` · P1 · 10–14 d

**Alcance.** `commander pair` con enlace de un solo uso en el fragmento de la URL (el QR queda pendiente), caducidad de 5 minutos, cookie de sesión de 30 días y `--remote` explícito para exponer fuera de loopback. Cliente web responsive/PWA con sesiones, chat, plan, approvals, artifacts y estado de trabajos; no es un IDE ni un editor de código. **Control lease:** un dispositivo controla la sesión y los demás ven en lectura, con traspaso explícito y auditado. Registro de dispositivos, revocación, auditoría por dispositivo, rate limit, CSRF y `Origin` ajeno → 403. Streaming reanudable: al caer la red el cliente se reconecta y pide el estado, y las approvals son idempotentes.

Continuar la misma sesión desde el móvil o el navegador con la misma política de aprobación, sin convertir a Commander en una nube. Requisito previo: el modelo de amenazas remoto ([`docs/parity/threat-model-remote.md`](docs/parity/threat-model-remote.md)), **versionado, recorrido y con veredicto propuesto en [`receipts/G2-REVIEW-2026-11-25.md`](docs/parity/receipts/G2-REVIEW-2026-11-25.md), todavía sin firma**. Cubre T1–T12 con sus controles en §6 y una tabla de invariantes (§7) que mapea cada uno a uno de los ocho criterios de abajo. `--remote` no se habilita en una release hasta que esa revisión se firme.

**Estado (2026-11-26).** El tramo local del pair está en el árbol y probado: enlace de un solo uso (256 bits, 5 min), cookie de dispositivo con revocación, `commander pair --devices/--revoke`, lease de un solo escritor con traspaso por `ack`, `/pair/session` por SSE reanudable con tope por frame, rate limit, cupo de streams vivos y auditoría de emisión, canje y baja (`src/pair/`, `src/agent/sessionStream.ts`; commits `905710b…d1b8eaa` más el cierre de C3–C6). Funciona **sólo en loopback**: el canje exige un `Origin` de la allowlist, así que un teléfono en la LAN recibe 403 y `--remote` no existe. La continuidad de superficie ya está medida (C8, [§14 del recibo G2](docs/parity/receipts/G2-REVIEW-2026-11-25.md)): el móvil emparejado aprueba un diff sobre `sess_cdeb8ccd`, el escritorio ve los mismos 5 `steps` sin duplicarlos y la vista a 390×844 muestra las decisiones sin desbordar. El recorrido amenaza por amenaza vive en el [recibo G2](docs/parity/receipts/G2-REVIEW-2026-11-25.md); acá quedan sólo las casillas.

- [x] Se inicia una tarea en escritorio, se empareja el móvil, se ve la misma sesión y se aprueba un diff; el escritorio refleja la aprobación sin duplicar pasos. — Recibo G2 §14: el host inicia el turno, el móvil canjea su enlace, reclama el control y pulsa «Aprobar» sobre el diff de `nota.txt`; el servidor aplica la escritura (el archivo queda en disco), el escritorio ve los mismos 5 `steps` y hay un solo `tool_result` de `fs.write` (`tests/e2e/pairTwoDevices.spec.ts`).
- [x] El enlace caduca a los 5 minutos, no se puede reutilizar y un `Origin` ajeno recibe 403. — `tests/pairTokens.test.ts`, `tests/pairExpiryEndpoint.test.ts`, `tests/pairEndpoints.test.ts`, `tests/pairOrigin.test.ts`.
- [x] El servidor escucha sólo loopback por defecto; sin `--remote`/túnel explícito no hay puerto público. — `src/lib/bindHost.ts`, `tests/unit/bindHost.test.ts`, `tests/pairEndpoints.test.ts`.
- [x] Revocar un dispositivo invalida su cookie y queda registrado en la auditoría. — `tests/pairDevice.test.ts` (la cookie muere en el request siguiente) y `tests/pairAuditEndpoint.test.ts` (entrada `revoked` con el `deviceId`).
- [x] Dos clientes no pueden escribir a la vez; el traspaso de control se prueba y no se pierden eventos. — `tests/pairLease.test.ts`, `tests/pairSessionStreamEndpoint.test.ts`.
- [x] Tras una caída de red, el cliente se reconecta, recupera el estado y no repite una aprobación ya aplicada. — `tests/unit/pairSessionStream.test.ts`, `tests/pairSessionStreamEndpoint.test.ts`, `tests/agent/approvalChannel.test.ts`.
- [x] La vista de 390×844 no tiene scroll horizontal y permite aprobar/denegar con el diff visible. — Recibo G2 §14: la captura de esa corrida muestra el diff de `nota.txt` con «Aprobar», «Denegar» y «Permitir en la sesión» habilitados a ese ancho, y el spec exige `scrollWidth ≤ 390` ([`evidence/f3-c8-pair-session-390x844.png`](docs/parity/evidence/f3-c8-pair-session-390x844.png)).
- [x] Ningún token de emparejamiento, cookie o secreto aparece en la URL, logs o artifacts. — El token viaja sólo en el fragmento (no llega al servidor) y `tests/pairAuditEndpoint.test.ts` comprueba que ni el token ni la cookie aparecen en la auditoría ni en los logs del server.

**Qué falta para G2.** El recorrido T1–T12 está hecho y propone **pasa con condiciones, limitado a loopback**. Faltan la firma humana (residuales A3/A5 y parámetros abiertos), las condiciones C1, C2 y C7 —la evidencia de C8 ya está en §14 del recibo: el móvil aprueba el diff sobre `sess_cdeb8ccd`, 5 `steps` iguales en las dos vistas y la captura a 390×844 con las decisiones— y el proveedor TLS. Sin firma no se publica `--remote`: los ocho criterios marcados no cierran la fase.

### F4 · Editor y ecosistema — Hecho y verificado en VS Code · 11/11 · P1 · 12–15 d

**Alcance 4A (extensión VS Code).** Compilar e instalar el `.vsix`, arrancar/reutilizar el servidor embebido sin exigir `npx` en producción, webview de chat con streaming, modelo/modo, selección de código como contexto, plan y approvals con diff; abrir archivo/línea desde un resultado de tool, mostrar diagnósticos del editor y conservar la misma sesión del escritorio, sin duplicar el bucle del agente.

**Alcance 4B (hooks, plugins y política MCP).** Lifecycle `sessionStart`, `beforeModel`, `afterModel`, `beforeTool`, `afterTool`, `sessionEnd`, `stop` y `error` con timeout, orden y aislamiento de fallos; manifiesto de plugin con versión de API y permisos declarados, catálogo con instalación revisable y checksum, y nada de ejecutar código sin instalación explícita; MCP con política por tool (`allow`/`ask`/`deny`), salud/reintento, alcance por proyecto y errores visibles; importación de skills compatibles con `SKILL.md`, precedencia proyecto > global y validación de front matter.

Llevar el agente al editor dominante y convertir la extensibilidad en una API estable, no en dos hooks ad-hoc. Paridad de IDE limitada a VS Code: JetBrains/Zed/Xcode sólo con demanda.

#### 4A · Extensión de VS Code útil (5)

- [x] Instalación del VSIX en un VS Code limpio y tres tareas reales (leer, editar, revisar) completadas. — job `vscode-e2e` de CI (`.github/workflows/tests.yml`) con el harness `tests/e2e/vscode/f4a.spec.ts` sobre un perfil temporal, el servidor empaquetado y VS Code portable: run [#338](https://github.com/earenbaz80/commander-ai-studio/actions/runs/47169422143) (intento 2, `8db4f3d`), `3 passed (1.9m)` y capturas en el artefacto `vscode-e2e-capturas`; [`receipts/F4A-VSCODE-2026-11-30.md`](docs/parity/receipts/F4A-VSCODE-2026-11-30.md) §10.
- [x] Una aprobación aplica el diff al workspace y el archivo abierto refleja el cambio. — mismo run: el spec pulsa **Denegar** (el archivo conserva `hola, `) y después **Permitir** (disco y editor con `buenas, `); capturas `c2-denegar` y `c2-permitir` del artefacto.
- [x] “Ir a la definición” desde un resultado abre el archivo y la línea correctos. — mismo run: la ref `src/saludo.ts:<línea>` del `tool_result` abre la pestaña y la barra de estado marca `Ln N`; capturas `c3-refs` y `c3-definicion`.
- [x] La sesión iniciada en VS Code aparece en el escritorio con el mismo id. — Cuarto test del harness `tests/e2e/vscode/f4a.spec.ts`, corrido el 2026-12-04 en local sobre el VSIX 0.4.0 (sha256 `afe2998…`, commit `310a368`) con VS Code 1.149.0 y `nvidia/mistralai/mistral-large-4-1t-a52b` (no CI: el secreto de Gemini estaba vencido): `1 passed (1.1m)`, cierre y reapertura del panel con el mismo `sess_…`, pasos y turnos intactos, y un turno posterior que los sube sin duplicar la sesión; capturas `c4-antes`, `c4-reabierto` y `c4-turno` en [`evidence/f4a/`](docs/parity/evidence/f4a/), [`receipts/F4A-VSCODE-2026-11-30.md`](docs/parity/receipts/F4A-VSCODE-2026-11-30.md) §11.
- [x] No hay una segunda implementación del loop ni del motor de permisos. — `tests/vscodeExtensionBoundary.test.ts` (8/8, dentro de `npm run test:node` y de CI) recorre el AST de `vscode-extension/src`: un solo `spawn` (`server.ts:129`, `serve` del CLI empaquetado), cero símbolos de tools/permisos y cero imports del agente. Auditoría de greps del 2026-11-30 en [`receipts/F4A-VSCODE-2026-11-30.md`](docs/parity/receipts/F4A-VSCODE-2026-11-30.md) §3: `child_process` sólo en `server.ts:2`, segundo grep vacío y los tres `while` citados. C1–C3 (tareas reales, aprobación y refs) quedaron medidos en el job `vscode-e2e` (run #338, recibo §10); C4 (reopen) quedó medido el 2026-12-04 en el cuarto test del harness, en local (recibo §11).

#### 4B · Hooks, plugins y política MCP (6)

- [x] Un plugin de referencia ejecuta los hooks en orden y un hook que lanza no rompe la corrida (`tests/unit/pluginsRuntime.test.ts`, `tests/unit/pluginLifecycle.test.ts`).
- [x] Un plugin no puede saltarse una regla `deny` del motor de permisos (`tests/pluginDenyBypass.test.ts`: un `beforeTool` que reescribe la ruta o el servidor no rescata la llamada, y ni siquiera se despacha el hook).
- [x] Una tool MCP denegada no se ejecuta y el modelo recibe un error estructurado (`tests/pluginDenyBypass.test.ts` exige `MCP_TOOL_DENIED` + 403 sin red; `tests/mcpToolPolicy.test.ts` cubre la política por regla).
- [x] Se importan skills de tres formatos soportados y una skill inválida no se carga (`tests/unit/skillFormats.test.ts`; el layout en `skills/plugins/<id>/` lo fijan `tests/unit/skillLayout.test.ts` y la decisión de criterio 4).
- [x] Un plugin con versión de API incompatible se rechaza sin ejecutar código (`tests/unit/pluginsRuntime.test.ts`).
- [x] La instalación y desinstalación no dejan servidores MCP huérfanos ni tocan archivos fuera de las dos carpetas del plugin: `skills/plugins/<id>/` y `.commander/plugins/<id>{,.manifest.json,.mcp.json,.zip}` (`tests/unit/pluginUninstall.test.ts`: manifiesto corrupto + sidecar, baja de MCP persistida y `..` confinado; `tests/plugins.test.ts` instala y desinstala de verdad).

**Decisión de ubicación (F4B, criterio 4 — 2026-11-25).** Las skills instaladas **se quedan en `skills/plugins/<id>/`**; no se mueven bajo `.commander/`. `skills/` es el árbol que el proyecto versiona y revisa: el loader ya descubre ahí los tres formatos, la precedencia `proyecto > plugin` sale de leer un solo árbol y git puede ignorar `skills/plugins/` en bloque sin ocultar las skills propias. `.commander/` guarda estado de máquina (permisos, worktrees, la copia del plugin y sus manifiestos), no contenido que se edita o se revisa en un diff. Para que la decisión sea verificable, la ruta vive en una sola constante —`PLUGIN_SKILLS_DIR` y `pluginSkillsPath()` en `skills/layout.ts`— que usan el loader, la instalación y la desinstalación; `tests/unit/skillLayout.test.ts` fija que el loader lee de ahí y **no** de `.commander`, y `tests/unit/pluginUninstall.test.ts` que nada fuera de esas carpetas se borra ni se deja atrás.

### F5 · SSR, backend y realtime — Pendiente · sin verificar · P1 · 18–25 d · 0/7

**Alcance 5A (hosting SSR/Workers).** Extender `DeploymentAdapter` para `ssr`/`worker`, elegir proveedor (Vercel se retiró del árbol el 2026-12-05; Cloudflare Workers es sólo un candidato), variables públicas/secretas, logs, previews, dominios y rollback.

**Alcance 5B (backend gestionado).** Aprovisionar auth, DB y storage por app reutilizando el contrato y las garantías de aislamiento de `/api/backend`, con migraciones, cuotas, backup/export y borrado.

**Alcance 5C (realtime).** Salas autenticadas, snapshots durables y reconexión, con el cliente sin poder elegir `userId` ni capacidades y el estado crítico en el servidor.

Plantilla full-stack de referencia: registro/login/logout, CRUD, subida de archivo y una sala realtime. Que una app creada en Commander se pueda publicar completa (auth, datos, archivos y realtime) sin fingir que un build estático es full-stack.

- [ ] Una app SSR de ejemplo se despliega en preview y una ruta dinámica responde con variables de entorno correctas.
- [ ] Registro, login, logout y sesión funcionan; sin sesión, las rutas privadas responden 401.
- [ ] Dos usuarios no pueden leer ni modificar datos ni archivos del otro; un recurso ajeno responde 403.
- [ ] Dos clientes realtime reciben eventos; al desconectarse y volver, recuperan el snapshot sin perder el estado durable.
- [ ] Rollback y logs funcionan; los secretos no llegan al cliente, a la release ni a los logs.
- [ ] La app sigue funcionando en local sin cuenta y sin red; el camino local no depende del proveedor.
- [ ] No se publica en producción sin autorización explícita del usuario.

**Decisión pendiente:** proveedor y modelo de costo antes de 5A; Vercel se retiró del árbol el 2026-12-05 y Cloudflare Workers es sólo un candidato. Sin proveedor verificado, Commander publica local/estático y lo dice.

### F6 · Apuestas opcionales — no comprometido · P2 · 20–30 d · n/c

**No forma parte del compromiso P0/P1** y no se empieza por imitación. *Ejecución remota/cloud:* una tarea corre en un workspace aislado, sin acceso al FS del host, con upload/download explícito, logs, cancelación, reconexión y presupuesto; paridad funcional con Remote Agents/Freebuff Cloud, no con su escala. *Automatizaciones/cron:* horario, historial, política de approvals, presupuesto y parada, sin escrituras desatendidas sin opt-in. *Voz conversacional:* el dictado ya existe; full-duplex con interrupción sólo con demanda y un proveedor de audio verificable. *Equipos/SSO:* cuentas compartidas, roles, auditoría y SSO, que exigen un modelo de identidad que no existe y no se improvisa en F3. **Puertas para empezar:** demanda de usuarios, revisión de seguridad, modelo de costo y prueba de que no degrada el camino local-first.

## 4. Plataforma — PL0 a PL7

Hosting, backend, conectores y cuenta, sin dejar de ser local-first. Lo remoto es opt-in y el artefacto se construye una vez y se despliega tal cual. Cada fase trae su alcance, sus decisiones tomadas y sus criterios; el detalle de implementación y los recibos viven en `docs/parity/`.

### PL0 · Contrato de despliegue — Hecho · P0 · 2–3 d · 5/5

**Alcance.** `DeploymentAdapter` con `detectProject(root)` (estático, SPA, Workers/SSR o desconocido), `deploy(releaseDir, environment)`, `promote(deploymentId, environment)`, `rollback(environment)`, `status(environment)` y `logs(deploymentId)`. Extender el estado local sin romperlo: `state.json` sigue siendo la fuente de verdad y se añade `remote: { provider, preview, production, deployments }` con migración tolerante, donde un `release.id` local puede mapear a uno o varios IDs remotos. Manifiesto opcional `commander.app.json` (tipo de app `static`/`spa`/`worker`/`ssr`, comando de build, carpeta de salida, variables públicas y bindings de `database`, `storage`, `auth` y `realtime`). Test double en memoria para preview, promoción y rollback sin red; no es un backend de producción. Archivos: `deploy/types.ts`, `deploy/adapter.ts`, `deploy/fakeAdapter.ts`, `deploy/preflight.ts`, `deploy/stateStore.ts`, `publisher.ts`. **Decisión tomada:** sin proveedor elegido —Vercel se retiró del árbol el 2026-12-05 y el reemplazo queda por decidir—, builds `static`/`spa` y rechazo claro de `worker`/`ssr`, credenciales sólo en el servidor, entornos preview/producción fijos sin dominios personalizados ni previews por rama.

- [x] El publicador local actual sigue pasando sus pruebas sin cambios de comportamiento.
- [x] Un estado antiguo sin `remote` se lee y se guarda con migración.
- [x] El test double en memoria completa preview → producción → rollback.
- [x] Ninguna interfaz nueva exige credenciales para publicar en local.
- [x] `tsc --noEmit` y `vite build` en verde.

### PL1 · Hosting remoto de estáticos — Fuera de alcance · sin adaptador remoto · P1 · 1/4 + 3 fuera

El contrato, las rutas y la UI siguen; **no hay adaptador remoto**: Vercel se retiró del árbol el 2026-12-05 y mientras no se elija proveedor la publicación remota responde desactivada (`provider: none`). Fuera del cómputo.

**Alcance.** Primer `DeploymentAdapter` real para builds estáticas/SPA, reutilizando el artefacto de `createRelease` sin volver a compilar al promover. Rutas `GET /api/deploy/status?root=…`, `POST /api/deploy/preview`, `POST /api/deploy/production`, `POST /api/deploy/rollback` y `GET /api/deploy/logs`. UI en `PublishView.tsx` con selector Local/Remoto, URL por entorno, estado del deployment y botones de abrir, promover, rollback y ver logs. Persistir el mapeo release local ↔ deployment remoto. Preflight antes de subir: rechazar `.env*`, `.npmrc`, `.netrc`, symlinks y archivos fuera de la release, avisar de source maps o secretos evidentes y comprobar tamaño y número de archivos. **Fuera:** SSR/Workers, funciones serverless, dominios personalizados y CI/CD externo o deploys en cada push.

- [ ] Una app Vite de ejemplo se publica en preview y devuelve una URL pública que carga HTML, JS y CSS con los content types correctos. **Sin verificar:** el adaptador de Vercel y su demo por CLI se retiraron el 2026-12-05; sin adaptador remoto no hay corrida posible.
- [—] ~~Promover preview a producción no vuelve a compilar ni a copiar la release~~ **retirada con Vercel (2026-12-05):** no hay adaptador remoto que la mida.
- [ ] Rollback vuelve a la release anterior en menos de 30 segundos. **Sin verificar.**
- [ ] El estado sobrevive a reiniciar Commander. **Sin verificar.**
- [—] ~~Un fallo del proveedor deja el estado local en un estado recuperable, no en “publicado”~~ **retirada con Vercel (2026-12-05).**
- [—] ~~El token del proveedor no aparece en la respuesta HTTP, en el renderer ni en los logs~~ **retirada con Vercel (2026-12-05).**
- [x] La release no contiene `.env*`, `.npmrc`, `.netrc` ni symlinks. — El preflight es local y no depende de proveedor.

### PL2 · Navegador real y artifacts — Hecho con límites · P2 · 8/8

**Alcance.** Exponer la sesión de `browserSession.ts` al renderer (`POST /api/browser/session`, `GET /api/browser/session/:id/stream`, `POST /api/browser/session/:id/input`, `GET /api/browser/session/:id/logs`). Sustituir el iframe de `BrowserView.tsx` por una vista de frames y conservar la barra de URL. Reutilizar `LiveConsole` y `NetworkMonitor` con eventos reales, eliminando datos de demo y el comando simulado. Añadir selector de sesión, captura, grabación local e indicador de «agente controlando» / «usuario controlando». Mantener intacta la tool `browser` (`open`, `navigate`, `snapshot`, `click`, `type`, `press`, `scroll`, `screenshot`, `logs`, `close`) y respetar la guardia SSRF y la aprobación fuera de loopback. Implementado además: grabación de frames JPEG desde el SSE con botón **REC**, persistencia en IndexedDB con límite de 120 s y 180 frames, reproductor con timeline, marcadores y comentarios anclados a `atMs` y a coordenadas normalizadas, y auto-apertura de Artifacts al detener la grabación. **Límites:** ~1,4 fps (un frame cada 700 ms), sin captura bajo demanda, sin MP4, sin exportación ni visor remoto, y sin verificación visual en Electron.

- [x] Un dev server local se ve en el panel y el agente puede hacer clic en un elemento visible (fixture local en `browserSse.test.ts`; sin verificación visual en Electron).
- [x] La consola muestra un `console.error` real de la página.
- [x] El monitor de red muestra una petición 404 real, con método, URL, estado y duración.
- [x] Usuario y agente comparten la misma sesión; un clic del agente se refleja en el panel.
- [x] Al cerrar y reabrir el panel, la sesión se reconecta o se explica que expiró.
- [x] No queda ningún texto de “demo” ni de “simulate” en la ruta de preview.
- [x] Navegar fuera de loopback sigue pidiendo aprobación.
- [x] Grabar una sesión, guardar frames y comentarios, y revisarlos (UI e IndexedDB; sin verificación visual en Electron).

### PL3 · Backend gestionado — Parcial: contrato, app de ejemplo y panel · P0 · 2–3 sem · 5/7

**Alcance.** `BackendAdapter` con `provision(projectId, bindings)`, `migrate(projectId, migrations)`, `status(projectId)` y `rotateSecrets(projectId)`. Tres bindings iniciales: base de datos relacional/SQL, object storage y auth para la app publicada. Ampliar `commander.app.json` con `backend.database`, `backend.storage`, `backend.auth`, migraciones en `migrations/` y variables por entorno. Credenciales sólo en el entorno de despliegue, nunca en el bundle del cliente. Ejemplo funcional: registro/login, crear una fila propia, subir un archivo propio, cerrar sesión. Aislamiento: consultas filtradas por `user.id` en el servidor, IDs de recurso nunca confiados al cliente, 401 sin sesión y 403 para recursos ajenos. Archivos previstos: `deploy/backend/types.ts`, `deploy/backend/<provider>.ts`, `deploy/migrations.ts`, `PublishView.tsx`, `tests/unit/backendProvision.test.ts`, `tests/backendEndpoints.test.ts`, app de referencia en `examples/` o `templates/`. **Decisiones abiertas:** proveedor gestionado o también self-hosted; auth del proveedor o reutilizar la cuenta de Commander (recomendación: aislar, cada app su tenant); flujo explícito de exportación/borrado al borrar la app.

`BackendAdapter` con `provision`/`migrate`/`status`/`rotateSecrets`, bindings de base de datos, storage y auth por app, y una app de ejemplo con aislamiento entre cuentas. Hecho: el contrato y su doble en memoria (`deploy/backend/`), las rutas `/api/backend/manage`, el runner de migraciones SQLite real (`deploy/backend/migrations.ts`, `schema_migrations`, una transacción por migración) y la app de referencia `examples/pl3-backend-app` —registro/login, notas y archivos con 401/403 y una base y un storage por proyecto— con su suite (`tests/unit/pl3ExampleApp.test.ts`, 11 casos). Las rutas `/provision`, `/migrate` y `/rotate` están expuestas: la rotación entrega el valor al sink del adaptador y responde sólo nombres; al publicar preview, producción o volver atrás, ese valor se escribe en el entorno de la release (`<publish>/<slug>/env/…`, fuera del árbol servido) para que lo lea el runner de la app (`tests/unit/releaseEnv.test.ts`). La app de ejemplo lee ese archivo al arrancar por `--env-file <ruta>` o `PL3_RELEASE_ENV` y deja las credenciales en `process.env` antes de abrir la base; por HTTP y en el banner sólo salen los nombres (`tests/unit/pl3ExampleReleaseEnv.test.ts`). El panel de `PublishView` muestra estado, bindings y migraciones sin valores de credenciales y permite rotar; router, HTTP y UI están cubiertos en `tests/unit/backendManageRoutes.test.ts`, `tests/backendManageEndpoints.test.ts` y `tests/ui/BackendBindingsPanel.test.tsx`. Falta aprovisionar contra un proveedor real y que esos valores lleguen también al entorno de un despliegue remoto; hoy el único adaptador seleccionable es el doble tras `COMMANDER_BACKEND_FAKE=1` y el entorno se escribe junto a la release local.

**Sin proveedor elegido (2026-11-24).** El backend gestionado se queda en el contrato y su doble en memoria: por decisión del autor no se adopta Supabase —ni ningún otro proveedor— en este tramo, así que se retiraron el adaptador `deploy/backend/supabase.ts`, su verificador `npm run verify:g3-supabase`, su runbook y su test. Lo que sostiene los criterios ya marcados sigue en el árbol: `BackendAdapter` con `provision`/`migrate`/`status`/`rotateSecrets`, las rutas `/api/backend/manage`, el runner de migraciones SQLite, la app de ejemplo y el panel. Sin adaptador real, `createConfiguredBackendAdapter()` sólo enciende el doble con `COMMANDER_BACKEND_FAKE=1`; sin bandera, la ruta responde «deshabilitado» y no se finge un backend. La decisión de proveedor vuelve a quedar abierta y sin candidato: aprovisionar contra un proveedor real y llevar sus credenciales al entorno de un despliegue remoto es una decisión abierta, no un esqueleto pendiente de verificar. Por eso siguen `[ ]` los criterios «un proyecto nuevo aprovisiona base de datos, storage y auth» y «las credenciales no aparecen en el HTML, JS público, logs ni repositorio»: el doble no los cierra.

- [ ] Un proyecto nuevo aprovisiona base de datos, storage y auth desde la UI o un comando explícito.
- [x] Las migraciones se ejecutan en el servidor y son idempotentes.
- [x] La app de ejemplo permite registro, login, creación de datos y subida de archivo.
- [x] Dos cuentas distintas no ven datos ni archivos de la otra.
- [x] Una petición sin sesión recibe 401; una petición a un recurso ajeno recibe 403.
- [ ] Las credenciales no aparecen en el HTML, JS público, logs ni repositorio.
- [x] El estado del backend se puede consultar sin exponer secretos.

### PL4 · Realtime para apps — Parcial · 4/5 · depende de PL3 · 1 sem

**Alcance.** `RealtimeAdapter` con salas, presencia, publicación de eventos y tickets de conexión autenticados. Ticket de corta duración emitido por el servidor: el navegador nunca decide `userId` ni permisos. Persistencia authoritative en la base de datos y realtime sólo como notificación. Throttle de eventos interactivos, sin bucles de heartbeat. Pruebas con dos clientes, sala no autorizada, desconexión y reconexión. Archivos previstos: `deploy/realtime/types.ts`, `deploy/realtime/<provider>.ts`, ruta de ticket y `tests/realtimeEndpoints.test.ts`, `tests/realtimeTicket.test.ts`.

Salas, presencia y eventos con tickets autenticados; el estado crítico queda en la base y realtime sólo notifica.

**Sin proveedor elegido (2026-12-04).** Se empezó porque no dependía de la GitHub App ni de un proveedor externo: es la única fase abierta que se podía trabajar con el adaptador local en memoria (`deploy/realtime/localAdapter.ts`), las rutas `/api/realtime` y las dos suites (`tests/realtimeTicket.test.ts`, `tests/realtimeEndpoints.test.ts`). Sigue abierto hasta que haya proveedor real: conectar un proveedor —salas, presencia y tickets en su servicio— y medir la reconexión contra ese servicio. Hoy el adaptador local sólo se enciende con `COMMANDER_REALTIME_LOCAL=1` y sin la bandera la ruta responde deshabilitada; no finge un realtime y no acredita entrega entre clientes, así que ese criterio sigue `[ ]`.

**Frontera de `writeState` (2026-12-04).** Decidido: el adaptador de realtime **no guarda el estado**. `writeState` delega en un `RealtimeStateStore` cuya implementación pertenece a la base de la app publicada (PL3), y el snapshot de `sync` se lee de ahí; un evento publicado nunca lo cambia. La frontera se fija en la suite con dos adaptadores que comparten un store: el segundo ve lo escrito por el primero (`tests/realtimeTicket.test.ts`).

**Decisión de cierre local (2026-12-05).** Los criterios de protocolo —403 para quien no es miembro, ticket que caduca y no se reutiliza, snapshot authoritative al reconectar y eventos que no son fuente de verdad— se pueden cerrar con el adaptador local y un recibo que lo declare sin proveedor; el criterio de «dos clientes autenticados reciben eventos» sigue hasta que haya proveedor real. La regla y sus condiciones están en [`docs/parity/pl4-local-protocol-decision-2026-12-05.md`](docs/parity/pl4-local-protocol-decision-2026-12-05.md). La corrida está en [`PL4-REALTIME-LOCAL-2026-12-05-2.md`](docs/parity/receipts/PL4-REALTIME-LOCAL-2026-12-05-2.md) y respalda las cuatro casillas marcadas; la entrega entre clientes sigue `[ ]`.

- [ ] Dos clientes autenticados en la misma sala reciben eventos.
- [x] Un cliente que no pertenece a la sala recibe 403. — [`PL4-REALTIME-LOCAL-2026-12-05-2.md`](docs/parity/receipts/PL4-REALTIME-LOCAL-2026-12-05-2.md) §2 y §3.
- [x] El ticket expira y no se puede reutilizar. — [`PL4-REALTIME-LOCAL-2026-12-05-2.md`](docs/parity/receipts/PL4-REALTIME-LOCAL-2026-12-05-2.md) §2 y §3 (409 y 410).
- [x] Tras reconectar, el cliente recarga el snapshot authoritative. — [`PL4-REALTIME-LOCAL-2026-12-05-2.md`](docs/parity/receipts/PL4-REALTIME-LOCAL-2026-12-05-2.md) §2 y §3 (`resync: true`).
- [x] Los eventos no se usan como fuente de verdad para permisos ni para reglas de negocio. — [`PL4-REALTIME-LOCAL-2026-12-05-2.md`](docs/parity/receipts/PL4-REALTIME-LOCAL-2026-12-05-2.md) §2 y §3.

### PL5 · Conectores nativos — GitHub verificado · Linear fuera · P1 · 7/7

**Alcance.** Registro de conectores (`id`, nombre, icono, scopes, URLs de autorización/token, herramientas expuestas y permisos requeridos). Almacén de tokens cifrado con `safeStorage` de Electron cuando esté disponible y fallback a archivo cifrado con clave del sistema; nunca `localStorage`. OAuth con PKCE, state y callback loopback, con refresco automático y revocación. Conectores verticales: Linear (`whoami`, `list_teams`, `list_issues`, `create_issue`) y GitHub (OAuth para `github.pr`/`github.comment`, con fallback a `GITHUB_TOKEN`). UI con conectado/desconectado, cuenta y scopes, botón de revocar y último uso. Archivos: `src/integrations/*`, `src/components/settings/IntegrationsSettings.tsx`, `src/agent/tools/{linear,github}.ts`, `tests/unit/integrations.test.ts`, `tests/integrationsEndpoints.test.ts`.

OAuth con PKCE, vault AES-256-GCM, refresh y revocación remota. GitHub verificado con cuenta real (recibo §8 y §11); Linear no se configura.

- [x] Conectar, usar una herramienta y desconectar GitHub con una cuenta real (recibo §8). **Linear:** fuera de alcance (2026-11-10).
- [x] El token sobrevive a un reinicio y se refresca si expira. **Verificado (2026-12-04):** la persistencia se midió con un token sintético en dos procesos (`saveToken` en uno y `getToken` en otro con el mismo `COMMANDER_VAULT_DIR`: access y refresh intactos, cifrado en disco) y el refresco real contra GitHub se midió con el servidor detenido: un solo POST para dos `getAccessToken` concurrentes, el mismo token en ambas llamadas, refresh token rotado, expiración nueva de ≈ 8 h y el token refrescado leído desde otro proceso (recibo [`PL5-GITHUB-REFRESH-2026-12-04.md`](docs/parity/receipts/PL5-GITHUB-REFRESH-2026-12-04.md)). **Límite:** esa corrida no reinició el servidor con el token ya refrescado ni midió los scopes reales de la App ni su revocación. **Camino:** [`docs/parity/pl5-github-refresh-runbook.md`](docs/parity/pl5-github-refresh-runbook.md).
- [x] Revocar elimina el token local y no deja copias en logs.
- [x] Los scopes son visibles antes de autorizar (`repo,read:user` en GitHub).
- [x] Un fallo de OAuth no bloquea el resto de la app.
- [x] `src/mcp/oauth.ts` deja de ser la única vía de tokens persistentes.
- [x] Dos conectores comparten vault, callback y flujo PKCE.

**Decisión de scopes (2026-12-04): se mantiene `repo`; `public_repo` no se ofrece.** El conector hace tres llamadas: `GET /repos/{owner}/{repo}/pulls/{n}`, `GET …/pulls/{n}/files` y `POST …/issues/{n}/comments`. No lista repos, no lee el árbol ni crea PRs. `public_repo` alcanza para esas llamadas sólo en repos públicos: con uno privado GitHub responde 404 —a propósito, para no revelar que existe— y el conector parecería roto justo en el caso normal de trabajar sobre el proyecto del usuario. El riesgo de `repo` es real (el token puede leer y escribir en todo lo que el usuario alcanza), y se asume porque el scope se muestra antes de autorizar, el token vive cifrado en el vault, la revocación es explícita y el comentario siempre pide aprobación; no se piden scopes de administración. Si alguna vez se quiere `public_repo`, será un flujo explícito y separado, no el default. **Consecuencia:** PL5 quedaba 6/7 y su único criterio abierto pasaba a ser el refresco real; no cambiaba el recuento (74/95, 78 %) ni la vista (71 %, 16/27 pasos), porque la decisión no crea casilla nueva. **Actualizado el mismo día:** el refresco real se verificó después (recibo `PL5-GITHUB-REFRESH-2026-12-04`), así que PL5 pasa a 7/7 y el recuento a 75/95 (79 %); la vista sigue en 71 % (16/27 pasos) porque V3-3 también incluye clonar y abrir el repo.

### PL6 · Skills de cuenta y plantillas — Parcial · P2 · 1–2 sem · 0/6

**Alcance.** Formato de «skill pack» con manifiesto (`id`, versión, descripción, permisos, compatibilidad), contenido Markdown/recursos, checksum, origen y autor. Sincronización con la cuenta: instalar, actualizar, desinstalar, cache offline y resolución de conflictos por versión. Catálogo curado de plantillas con preview antes de crear, una plantilla = proyecto completo y categorías/búsqueda. Reutilizar `skills/loader.ts` y el marketplace de plugins, sin un segundo cargador paralelo. Permisos explícitos: una skill no puede ejecutar shell ni escribir fuera del proyecto sin declararlo. Archivos previstos: `skills/pack.ts`, `skills/sync.ts`, `ExtensionsSettings.tsx`, `src/data/composerTemplates.ts`, `tests/unit/skillPack.test.ts`, `tests/ui/ExtensionsSettings.skills.test.tsx`.

Hay catálogo de plugins y cinco plantillas locales; falta que skills y plantillas viajen con la cuenta.

- [ ] Una skill instalada en una máquina aparece en otra tras iniciar sesión.
- [ ] Se puede usar sin conexión con la última copia cacheada.
- [ ] Actualizar una skill no duplica archivos ni deja huérfanos.
- [ ] Desinstalar borra sólo lo que instaló.
- [ ] Una skill con permisos no declarados se rechaza o pide aprobación.
- [ ] Una plantilla crea un proyecto que compila sin pasos manuales ocultos.

### PL7 · Workspaces remotos — Opcional · no iniciar sin decisión · 4–6 sem · 0/5

**Alcance mínimo si se aprueba.** Runner remoto con Node, shell, PTY y filesystem efímero o persistente; sincronización explícita de workspace sin sync implícito de secretos; cola de trabajos y reconexión; auth de usuario y aislamiento por workspace; límites de CPU, memoria, disco y tiempo; visor de logs y artefactos **remotos** (los artifacts locales del navegador no cubren este caso). **Decisión previa:** cambia el modelo del producto; si Commander sigue siendo una app personal local-first, se queda fuera y se documenta como no objetivo. No se empieza «porque Freebuff lo tiene».

Ejecutar el agente fuera de la máquina cambia el modelo del producto y no se inicia por imitación.

- [ ] Un trabajo lanzado en la nube sobrevive a cerrar el portátil.
- [ ] Al reconectar, el usuario ve el estado y los artefactos.
- [ ] Un workspace no puede leer archivos de otro.
- [ ] Los secretos se inyectan en el runner, no en la imagen ni en el repositorio.
- [ ] Se puede cancelar y limpiar un workspace sin dejar procesos huérfanos.

## 5. UX 1.0 — Hecho · 10/10

Estilo retro Norton intacto (`#000080`, `#00ffff`, `#ffff55`), single-process y Nono como diferenciador. Cada punto está implementado con su archivo y su evidencia:

| # | Mejora | Estado | Evidencia |
| --- | --- | --- | --- |
| 1. | Command palette | **Hecho** | `CommandPalette.tsx` + `paletteSearch.ts` + `useCommandPaletteShortcut.ts` |
| 2. | Layout 3 paneles | **Hecho** | `ResizableSplit.tsx` + `layoutStore.ts` |
| 3. | Diff viewer | **Hecho** | `DiffViewer.tsx` en `AgentApprovalModal.tsx`, por hunk |
| 4. | Status bar | **Hecho** | `StatusBar.tsx` en `App.tsx` |
| 5. | Nono acoplable | **Hecho** | `NonoDock.tsx` sobre `ResizableSplit` |
| 6. | Streaming de shell.run | **Hecho** | `ShellJobLog.tsx` (polling de `shell.job` cada 1000 ms) |
| 7. | Sidebar de sesiones | **Hecho** | Historial del `Sidebar` por proyecto y resume con un clic |
| 8. | Atajos | **Hecho** | `useKeyboardShortcuts.ts` + modal de atajos |
| 9. | Empty states | **Hecho** | `EmptyState.tsx` en chat, árbol y agente |
| 10. | Consolidar playgrounds | **Hecho** | `Playground.tsx` monta los seis modos |

Fuera de alcance: LSP propio, file watcher, paleta, tipografía y el rol de Nono.

## 6. Issues de G1

Los cuatro son de diagnóstico o de producto: ninguno tiene número en GitHub, ninguno cambia un criterio de tarea y ninguno mueve el umbral de 15 151 ms. El detalle vive en [docs/parity/issues/](docs/parity/issues/README.md).

| Issue | Estado | Criterio o medición | Qué queda |
| --- | --- | --- | --- |
| [G1-EMPTY-TURN](docs/parity/issues/G1-EMPTY-TURN.md) | **Cerrado** (2026-11-30) | T9: turno vacío del proveedor (`finish_reason: "length"`, `content` vacío) que tumbó `G1-D4-03`/`03R` | Cerrado con la re-medición de T10: 6 corridas, `truncatedTurns: 0` y 0 de 18 hijos vacíos ([`G1-T10-16`](docs/parity/receipts/G1-T10-16-2026-11-30.md)); T10 sigue 0/3 en las 24 |
| [G1-T2-READ-LOOP](docs/parity/issues/G1-T2-READ-LOOP.md) | **Abierto** | T2 sigue **0/2** en F0 y en G1 | Guardas de lecturas, tope de avisos y cierre del callejón de `fs.propose` aplicados; el criterio no se toca |
| [G1-APPROVAL-SHELL-TAIL](docs/parity/issues/G1-APPROVAL-SHELL-TAIL.md) | **Abierto** | Cola de `shell.run` de CAL4 (10 de 21 `allow` > 15 151 ms, p95 26 820 ms), evidencia descriptiva | P0 y P1 implementados; el **P2 (CAL4H) en pausa** por decisión del 2026-11-23 |
| [G1-SUBAGENT-CLOSE](docs/parity/issues/G1-SUBAGENT-CLOSE.md) | **Cerrado** (2026-11-23) | T10 sigue **0/3** en las 24 (0/9 con las extras) | Cierre sobre el **6/6 con siete checks** de [`G1-T10-15`](docs/parity/receipts/G1-T10-15-2026-11-23.md); riesgo residual `prunable` declarado. La re-medición más reciente de T10 es [`G1-T10-16`](docs/parity/receipts/G1-T10-16-2026-11-30.md): 4/6, sin turno vacío, y el issue que cierra es `G1-EMPTY-TURN` |

### Cierres de sesión medidos el 2026-12-01

Cuatro corridas del servidor empaquetado con `gemini-3.5-flash`, leídas de `.commander/agent-sessions/` y de los logs del servidor. `closeReason` y `stopReason` ya estaban en el estado de las dos últimas; `answeredBy` y `modelCalls` se publicaron con el commit `b45c32d` el mismo día pero **después** de estas corridas, así que no quedaron persistidos: `modelCalls` se reconstruye del log (una respuesta de Gemini por turno pedido) y `answeredBy` del aviso que trae la respuesta. Es reconstrucción, no relectura del estado.

| Sesión | Hora (UTC) | Pasos | Tools | `closeReason` | `stopReason` | `answeredBy` | `modelCalls` | Desenlace |
| --- | --- | ---: | ---: | --- | --- | --- | ---: | --- |
| `sess_873e8e58` | 10:09 | 5 | 2 | sin persistir | sin persistir | `provider` | 3 | Aprobó el diff, `nota.txt` quedó en `adios mundo` y respondió `listo`; sin 429 |
| `sess_e917d70d` | 12:01 | 3 | 0 | `error` | `error` | — | sin medir | Falló el tool-use del proveedor antes de cualquier aprobación; el smoke dio 7 fallos |
| `sess_36a69a0d` | 12:14 | 5 | 2 | `model` | `completed` | `provider` | 3 | Calibración previa a T2: mismo camino corto que la primera, sin 429 |
| `sess_e2c3e86a` | 12:44 | 5 | 2 | `model` | `completed` | `local` | 3 | T2-A: 429 en el tercer turno, el turno lo contestó el motor local (`⚡ … Inferencia Local`); **evidencia de T2 invalidada** |

Lo que estos números dicen y lo que no:

- **Un cierre `completed` no prueba una corrida válida.** `sess_e2c3e86a` cerró `model`/`completed`, escribió el archivo y pasó los diez chequeos de entonces, pero el último turno lo produjo el motor local: el proveedor agotó la cuota en el segundo turno y el tercer pedido recibió 429. Por eso el smoke falla ahora si `answeredBy === 'local'` y muestra `modelCalls`.
- **El coste de las tres corridas completas es de 3 llamadas al modelo y 2 herramientas** (`fs.read` y `fs.edit`): el camino corto no es lo que falla.
- **T2 sigue 0/2.** Las dos corridas válidas que faltan no se ejecutaron: la cuota gratuita de Gemini es de 20 peticiones/día por proyecto y modelo, y volvía a las 08:00Z del 2026-12-02. Estas corridas no movieron ninguna casilla de F4A. **Estado actual:** C1–C4 ya están `[x]` — C1–C3 en el job `vscode-e2e` (run #338, recibo §10) y C4 en local el 2026-12-04 (recibo §11).

## 7. Vista gráfica y mapeo de etiquetas

El roadmap visual numera sus cinco bloques `V0`–`V4` y sus 27 pasos `V0-1`…`V4-3`; la `V` es de *vista*, justamente para no compartir letra con las fases. Esas etiquetas **no** son las fases `F0`–`F6` de §3, ni las `PL0`–`PL7` de §4, ni los issues `F1-01`…`F1-14` de §6: agrupan por otro criterio. Para citar un paso se escribe el id completo (`V2-4`, `V4-1`) y se dice de qué documento sale.

| Bloque del visual | Qué cubre aquí | Colisión a vigilar |
| --- | --- | --- |
| **V0 · Núcleo del agente** (`V0-1`…`V0-10`) | Paridad **F0** (verdad y línea base) y **F1** (núcleo de agente y CLI) | `V0` no es una fase: el visual reparte en diez pasos lo que aquí son dos fases con G0 y G1 |
| **V1 · Fiabilidad medida** (`V1-1`…`V1-6`) | Paridad **F1** y puerta **G1** | No es una fase nueva: mide F1 y su puerta |
| **V2 · Distribución del CLI** (`V2-1`…`V2-3`) | Sin fase equivalente: entrega del paquete (criterio de F1 y contrato de PL0) | No hay fase `V2`: la entrega vive como criterio, no como fase |
| **V2-4 · Extensión de VS Code** | Paridad **F4** (4A) | El paso `V2-4` cuelga de `V2` pero su fase es `F4` |
| **V3 · Continuidad de superficies** (`V3-1`…`V3-4`) | Paridad **F3**; la parte de hosting queda sujeta a **PL1** | Coincide en tema, no en criterios: aquí no hay G2 |
| **V4 · Plataforma** (`V4-2`, `V4-3`) | `V4-2` (marketplace) es la apuesta **F6**/PL6; `V4-3` (coste y tokens) no tiene fase | `V4` es plataforma; la fase **F4** es el editor (VS Code, hooks, plugins y MCP) |
| **V4-1 · Backend de las apps publicadas** | Plataforma **PL3**, con **PL4** detrás | El paso `V4-1` no es la fase `F4` de paridad: es `PL3` |

La página no es un segundo roadmap: es la vista publicada de este archivo, con pesos por paso y su evidencia. Se actualiza en el bloque `<script id="plan">` de `docs/roadmap-autonomo.html`.

## 8. Competencia — matriz del 2026-11-07

De dónde salen las exigencias de §3 y §4. **Foto fechada:** documentación oficial publicada, consultada el 2026-11-07; no se ejecutaron OpenCode, Antigravity ni Freebuff en esta máquina, así que describe capacidades **documentadas**, no rendimiento. F0 revalida lo que aquí se afirma y el producto comparado puede haber cambiado.

### 8.1 Cómo se construyó

- **Evidencia del árbol:** se leyó el código real (`bin/commander.ts`, `src/cli/`, `src/agent/`, `browserSession.ts`, `pluginsRuntime.ts`, `publisher.ts`, `deploy/`, `backend/`, `tests/`) y los roadmaps de la época.
- **Regla de honestidad:** una fila no pasa a «hecho» porque compile o tenga un test con un mock. Si depende de un proveedor externo, necesita una ejecución real y un recibo verificable (URL, issue, PR, captura o log sin secretos).
- **Alcance de la comparación:** se compara la mejor superficie de cada producto, no todas sus superficies a la vez. Una capacidad que sólo existe en la app de escritorio del competidor no se exige a cada superficie de Commander.

### 8.2 Leyenda

| Marca | Significado en Commander | Significado en competidores |
| --- | --- | --- |
| **V** | Implementado y con prueba local; si es externo, verificado contra el proveedor real | Documentado como disponible en la superficie indicada |
| **I** | Implementado, pero falta verificación externa o visual | — |
| **P** | Parcial, scaffold o límite conocido | Parcial o limitado a una superficie |
| **F** | Ausente | No documentado como primera parte |
| **—** | No aplica a Commander | No es la propuesta del producto |

### 8.3 Punto de partida de Commander (2026-11-07)

Foto del árbol en esa fecha; el estado actual está en §1 y §3.

| Área | Estado | Evidencia en el árbol | Límite actual |
| --- | --- | --- | --- |
| Bucle del agente, tools y subagentes | **V** | `src/agent/loop.ts`, `src/agent/fnTools.ts`, `src/agent/orchestrator.ts`; pruebas de agente | El CLI no expone todas las tools ni aprobaciones |
| Permisos, aprobaciones y undo | **V** | `permissionRules`, `AgentApprovalModal`, checkpoints y `undoStep`/`redo` | La política vive sobre todo en la UI de escritorio |
| Sesiones | **V** | `src/agent/sessions.ts`, rutas de sesiones y threads del servidor | No hay reanudación desde CLI ni desde un cliente remoto |
| Navegador y artifacts | **V/P** | `browserSession.ts`, `BrowserView.tsx`, `useBrowserRecording.ts`, `ArtifactsView.tsx` | Frames a ~1,4 fps; sin exportación, sin MP4 y sin verificación visual en Electron |
| Publicación estática/SPA | **V local; remoto desactivado** | `publisher.ts`, `deploy/unconfiguredAdapter.ts`, `deploy/preflight.ts` | Sin proveedor elegido; sin SSR/Workers |
| Backend multiinquilino | **V local** | `backend/tenantStore.ts`, `backend/routes.ts`, `tests/tenantBackend.test.ts` (6/6) | No aprovisiona bindings para apps publicadas |
| Integraciones GitHub/Linear | **V GitHub; Linear fuera de alcance** | `src/integrations/`, rutas OAuth, vault AES-256-GCM | GitHub con OAuth real verificado; Linear no se configura |
| GitHub Actions | **V** | `.github/workflows/commander-agent.yml`, `scripts/github-agent.ts` | Corrida real en el repo de prueba con PR y comentario (recibo `F0-LOCAL-2026-11-10` §11) |
| CLI | **P** | `bin/commander.ts`, `src/cli/repl.ts`, `src/cli/agentClient.ts`, `src/cli/tui.ts` | REPL multi-turno, `ask_user`, `--resume`/`--fork`, diff por hunk y paridad de permisos del escritorio operativos |
| Extensión de VS Code | **P** | `vscode-extension/` | Scaffold: webview que lanza `npx commander agent`; no es un IDE integrado |
| Skills/plugins/MCP | **V/P** | `skills/`, `pluginsRuntime.ts`, `src/agent/mcp.ts` | Lifecycle completo con timeout, orden y aislamiento; plugin de referencia; política MCP por tool; sin marketplace propio |

### 8.4 Superficies y continuidad

| Capacidad | Commander | OpenCode | Antigravity | Freebuff |
| --- | --- | --- | --- | --- |
| App de escritorio | **V** (Electron/Tauri) | **V** | **V** (App) | **V** (Desktop) |
| CLI/TUI interactivo | **P** (REPL multi-turno, `ask_user` y diff por hunk operativos; faltaba paridad de permisos) | **V** (TUI) | **V** (CLI) | **V** (CLI) |
| Web local / navegador | **V** (Workbench embebido) | **V** (web y `pair`) | **V** (Remote Control web) | **V** (Web) |
| Extensión de IDE | **P** (VS Code scaffold) | **—** | **V** (VS Code, JetBrains, VS, Zed, Xcode, Eclipse) | **—** |
| Móvil / control remoto | **F** | **P** (web pair/QR) | **V** (Remote Control) | **V** (Web/Chat) |
| Ejecución en nube | **F** | **F** (servidor propio; pair remoto no es nube) | **V** (Remote Agents/CLI cloud) | **V** (Cloud) |
| Cuenta, historial y compartir | **F** (todo local) | **P** (share V1; V2 aún no lo soporta) | **V** (historial/conversaciones) | **V** (hilos/cuenta) |
| SDK / automatización programática | **P** (CLI `--json` + HTTP) | **P** (API del servidor) | **V** (SDK Python) | **V** (`@codebuff/sdk`) |

### 8.5 Agente y verificación

| Capacidad | Commander | OpenCode | Antigravity | Freebuff |
| --- | --- | --- | --- | --- |
| Multi-proveedor / routing | **V** (muchos proveedores, fallback, modelos locales) | **V** | **P** (Gemini + Claude/GPT) | **P** (catálogo curado/financiado) |
| Modos plan / build / readonly | **V** | **V** | **V** | **V** |
| Subagentes | **V** (hasta 6 en paralelo; 6 plantillas) | **V** (custom, foreground/background) | **V** (async/swarms) | **V** (especializados) |
| Worktrees aislados | **V** (worktree por subagente y tool `git.worktree`) | **P** | **V** | **V** (workspaces paralelos) |
| Sesiones: resume / fork / rewind | **V** en escritorio; **P** en CLI | **V** (snapshots) | **V** | **V** |
| Compactación de contexto | **V** (`contextBudget.ts`) | **V** | **V** | **V** |
| Plan persistente / artifact de plan | **P** (tool de plan; no artifact de primera clase) | **P** (`todowrite`) | **V** (planes interactivos) | **P** |
| Diagnósticos / LSP | **P** (language service de TypeScript; no LSP genérico) | **F** (V2 sin runtime; V1 experimental) | **V** (integrado en el IDE) | **—** |
| Automatizaciones / cron | **P** (GitHub Actions; sin cron UI) | **P** (GitHub) | **V** (tareas programadas/sidecars) | **—** |
| Voz | **P** (dictado STT, sin conversación full-duplex) | **F** | **V** (voice mode) | **—** |
| Terminal / PTY / background | **V** | **V** | **V** | **V** |
| Browser agent | **V** (Playwright) | **F** (sólo webfetch) | **V** (Chromium sandbox) | **V** |
| Browser UI (consola/red/live) | **V** (con reserva: fixture SSE; sin verificación visual en Electron) | **P** (web UI, sin panel de navegador) | **V** | **V** |
| Artifacts (plan/diff/grabación) | **P** (grabación y comentarios locales; sin export) | **F** | **V** (planes, diffs, grabaciones) | **P** (previews) |
| Diff y aprobación por hunk | **V** | **V** | **V** | **V** |
| Evidencia de tests | **P** (tests y diagnósticos, no artifact de primera clase) | **P** | **V** (verification loops) | **P** |
| Preview de dev server | **V** | **P** (terminal) | **V** | **V** |

### 8.6 Extensibilidad

| Capacidad | Commander | OpenCode | Antigravity | Freebuff |
| --- | --- | --- | --- | --- |
| MCP | **V** | **V** | **V** | **V** |
| Skills | **V** local | **V** | **V** (`SKILL.md`) | **V** (`AGENTS.md`/skills) |
| Plugins / hooks | **V** (lifecycle y manifiesto versionado) | **V** | **V** (hooks/plugins) | **P** (MCP/skills; sin hooks documentados) |
| Agentes y comandos custom | **V** | **V** | **V** | **V** |
| Marketplace / ecosistema | **P** (catálogo de plugins de Claude) | **P** (comunidad) | **V** (plugins) | **—** |
| Integraciones nativas | **V** (GitHub con OAuth real; Linear fuera de alcance) | **P** (MCP/GitHub) | **V** (bundles de Google + MCP) | **P** (GitHub/repos; sin catálogo amplio documentado) |
| SSO / enterprise | **F** | **P** | **V** (SSO/BYOID, VPC-SC, residencia) | **—** |

### 8.7 Plataforma de apps

| Capacidad | Commander | OpenCode | Antigravity | Freebuff |
| --- | --- | --- | --- | --- |
| Hosting estático/SPA | **P** (local **V**; proveedor remoto fuera de alcance) | **—** | **—** | **V** |
| Hosting SSR/full-stack | **F** | **—** | **P** (Google Cloud) | **V** |
| Auth/DB/storage para apps publicadas | **P** (backend local; sin bindings desplegados) | **—** | **P** (Firebase/Google) | **V** |
| Realtime para apps | **F** | **—** | **P** | **—** (no documentado) |
| App builder / deploy en un clic | **P** (estático/SPA) | **—** | **P** | **V** |

### 8.8 Lectura competitiva

- **OpenCode** es el más cercano en el núcleo: TUI madura, agentes/subagentes custom, permisos granulares, snapshots, MCP, plugins y web/pair. No compite como plataforma de apps ni tiene browser/artifacts de primera clase. Su ventaja frente a Commander es la **superficie de terminal** y la **continuidad TUI ↔ web**; no la nube.
- **Antigravity** es el más cercano en **verificación**: planes interactivos, diffs multiarchivo, grabaciones de navegador, subagentes asíncronos con worktrees, Remote Control, CLI/IDE/SDK y tareas programadas. Su centro es Gemini/Google y su oferta empresarial; no es local-first ni multi-proveedor abierto.
- **Freebuff** es el más cercano en **producto de extremo a extremo**: Desktop/CLI/Web/Cloud/Chat, subagentes, browser, previews, auth/DB/storage y despliegue. Su ventaja es la app builder gestionada y la disponibilidad; su costo es depender de su nube y su catálogo.
- **Commander** no debe competir en modelos ni en infraestructura global. Su espacio defendible es **control local, aprobaciones visibles, reproducibilidad, costo y elección de proveedor**. La paridad debe reforzar eso, no diluirlo.

### 8.9 Fuentes

- OpenCode — introducción y superficies: <https://opencode.ai/v2/docs>
- OpenCode — agentes, subagentes y permisos: <https://opencode.ai/docs/agents/>
- OpenCode — web y `pair`: <https://opencode.ai/v2/docs/cli/web>
- OpenCode — sharing V1 y límites de V2: <https://opencode.ai/docs/share> y <https://opencode.ai/v2/docs/sharing>
- OpenCode — LSP: <https://opencode.ai/v2/docs/lsp>
- Antigravity — superficies y capacidades: <https://antigravity.google/docs/ide/overview>
- Antigravity — artifacts: <https://antigravity.google/docs/artifacts>
- Antigravity — permisos: <https://antigravity.google/docs/permissions/>
- Antigravity — subagentes: <https://antigravity.google/docs/subagents/>
- Antigravity — remote control: <https://antigravity.google/docs/remote-control/>
- Antigravity — enterprise: <https://antigravity.google/docs/enterprise/>
- Freebuff — repositorio y superficies: <https://github.com/CodebuffAI/freebuff>
- Freebuff — SDK: <https://github.com/CodebuffAI/freebuff/blob/main/sdk/README.md>

**Evidencia local principal:** `bin/commander.ts`, `src/cli/`, `src/agent/`, `browserSession.ts`, `pluginsRuntime.ts`, `publisher.ts`, `deploy/`, `backend/`, `vscode-extension/` y `tests/tenantBackend.test.ts`.

## 9. Métricas y definición de terminado

### 9.1 Métricas

Objetivos declarados el 2026-11-07; **no son estado medido**. La línea base se mide en F0 y no se inventa aquí; se actualiza con recibos, no con estimaciones.

| Dimensión | Métrica | Línea base | Objetivo |
| --- | --- | --- | --- |
| Verdad | Afirmaciones P0 con recibo real / total | F0 | 100 %; cero «hecho» sin verificación externa |
| Éxito | Tareas canónicas completadas | F0 | ≥ 8/10, sin regresión frente a la línea base |
| Eficiencia | Pasos y tokens por tarea | F0 | ≤ +10 % de la línea base; costo visible |
| Seguridad de permisos | Escrituras sin aprobación en casos adversariales | F0 | 0 |
| Continuidad | Reanudar la misma sesión en 3 superficies | F0 | p95 < 60 s; 0 tool calls duplicadas |
| Artifacts | Tareas de código con plan + diff + evidencia | F2 | ≥ 90 %; grabaciones 100 % reproducibles |
| Remoto | Enlaces caducados/reutilizados/Origin ajeno rechazados | F3 | 100 % |
| Aislamiento | Accesos cruzados entre inquilinos | F5 | 100 % denegados; 401 sin sesión |
| Realtime | Recuperación tras reconexión | F5 | 100 % con snapshot durable |
| Documentación | Filas de la matriz de §8 con estado y límite | Todas | 100 % |

### 9.2 Definición de terminado de una fase

Una fase termina sólo si:

- La funcionalidad existe y tiene pruebas focalizadas; no se sustituyen aserciones por mocks para pasar.
- Si toca un proveedor externo, hay una ejecución real con recibo y limitaciones escritas.
- El camino local-first sigue funcionando sin cuenta, sin red y sin proveedor cuando aplique.
- La documentación de usuario y la matriz de §8 reflejan el estado real, incluidos los límites.
- Hay revisión de seguridad para remote, plugins, backend o realtime.
- Hay rollback o feature flag para lo riesgoso.
- Las métricas de la fase se registraron antes/después.
- `tsc --noEmit`, `vite build` y las pruebas de la fase están en verde.
- No hay secretos en código, logs, artifacts, releases ni capturas.

## 10. Secuencia recomendada

**Ahora**

1. **Bloque de aprobación fuera del roadmap (2026-11-23):** por decisión del autor no se agenda; G1 queda **abierta**, la referencia de 15 151 ms intacta y, por §2.1, sólo retiene a F1. F2, F3, F4 y PL3 avanzan con su propia evidencia.
2. **PL3 (backend gestionado)**: sin puerta. Tiene contrato, doble, rutas, migraciones reales, app de ejemplo y panel; desde el 2026-11-24 no hay proveedor elegido, así que no hay adaptador real. **F2** quedó cerrada con su verificación automática en Electron (`npm run test:electron`).
3. T10 y T2 se trabajan por sus issues, no por la puerta: `G1-EMPTY-TURN` cerrado con la re-medición `G1-T10-16` (6 corridas sin turno vacío), `G1-T2-READ-LOOP` abierto (T2 en 0/2, guardas aplicadas) y `G1-APPROVAL-SHELL-TAIL` con P0/P1 hechos y P2 en pausa. `G1-SUBAGENT-CLOSE` quedó cerrado con el 6/6 de `G1-T10-15`.

**Después**

4. F3 está en 8/8 y no espera a G1: la prueba de dos dispositivos y la vista a 390×844 ya están corridas (C8, §14 del [recibo G2](docs/parity/receipts/G2-REVIEW-2026-11-25.md)); faltan C1, C2 y C7 y la firma de G2 para habilitar `--remote`. F4A (VS Code) quedó cerrada con C4 (recibo §11) y F4 en **11/11**.
5. Decidir proveedor de plataforma.
6. F5A (SSR/Workers) y 5B (backend gestionado).

**Más adelante**

7. F5C (realtime), PL4, PL6.
8. F6 y PL7 sólo con una decisión de producto explícita.

Con dos personas, el alcance P0 + P1 es del orden de 9–12 semanas de trabajo efectivo; con una, 12–16. Primeros 30 días: cerrar F0 (hecho), completar F1 y dejar F2 en revisión.

## 11. Riesgos y no objetivos

| Riesgo | Prob. | Impacto | Mitigación |
| --- | --- | --- | --- |
| Falta un proveedor de plataforma (Vercel retirado, Linear fuera) | Media | Medio | Se mide lo que sí hay (GitHub) y no se declara paridad con mocks; un proveedor nuevo exige su propio recibo |
| El alcance crece por comparar tres productos a la vez | Alta | Alto | Puertas G0–G2, no objetivos y fases separadas; F6 sólo con aprobación |
| El pair remoto expone código o approvals | Media | Alto | Loopback por defecto, enlace de un uso, caducidad, cookie, Origin/CSRF, control lease, revisión de seguridad |
| Un plugin ejecuta código no confiable | Media | Alto | Instalación explícita, manifiesto, permisos, revisión y aislamiento de fallos |
| El backend gestionado se dispara en costo | Media | Alto | Cuotas, presupuestos, opt-in, proveedor decidido |
| Migración de sesiones/artifacts rompe datos | Media | Alto | Esquema versionado, migración tolerante, backup y prueba de reinicio |
| Playwright/ffmpeg no empaqueta bien en Electron | Media | Medio | Vídeo opcional, fallback a frames + informe, prueba en el instalador |
| La UI de artifacts no se ve bien en Electron | Media | Medio | Verificación visual en el instalador, no sólo tests de jsdom |
| Cambian las APIs de los proveedores | Media | Medio | Adaptadores, tests de contrato, versiones y recibos por release |
| Un LSP genérico consume el proyecto | Alta | Medio | No construir un LSP propio; usar el language service de TS y los diagnósticos del editor |

**No objetivos:** nube por defecto o workspace siempre encendido; app móvil nativa iOS/Android en este horizonte (la apuesta es PWA); edición multiusuario en tiempo real; seis extensiones de IDE (VS Code primero); runtime LSP universal; SSO empresarial, VPC-SC o residencia regional; marketplace propio con pagos y ejecución automática de plugins de terceros; entrenar o poseer modelos fundacionales; inferencia gratuita financiada por anuncios; facturación, planes o créditos; multi-tenant SaaS para terceros; Kubernetes o contenedores arbitrarios en el hosting.

## 12. Cómo se mantiene

- Este archivo es el roadmap completo y el único. Los criterios viven aquí y sólo aquí: no se duplican en otros documentos, y las fases que se retiraron (`ROADMAP_PARITY.md`, `ROADMAP_PLATFORM.md`, `ROADMAP_UX.md`) no se recrean.
- Al cambiar el estado de una fase o puerta se actualiza su sección y se mueve la fecha de la instantánea. Todo «hecho» necesita evidencia: ruta de código, test, PR, issue, recibo o URL. Lo no medido se queda como **sin medir**.
- El cierre de fases sigue §2.1: la puerta de esa fase y sólo esa. G1 no se hereda hacia fases posteriores, y una puerta sin regla ejecutable no se usa para retener trabajo ya evidenciado.
- `docs/parity/` guarda la evidencia (baseline, dogfooding, recibos, backlogs, hojas de decisión) y `docs/parity/issues/` el cuerpo de cada issue; ningún documento de ahí es un roadmap paralelo.
- La vista publicada se actualiza en el bloque `<script id="plan">` de `docs/roadmap-autonomo.html` (peso y % por paso); los porcentajes de fase y el global se recalculan al abrir la página.
- Guardas en CI: `tests/unit/roadmapFigures.test.ts` comprueba que la vista y este documento citan las mismas cifras, que la tabla de §1 cuadra con las casillas de §3/§4/§5 y que se cita el recibo `G1-T10-*` más alto; `npm run check:criteria` falla si un issue cerrado conserva criterios sin marcar.
- Pendientes verificables: `npm run check:pending` recorre cada `- [ ]` de §3–§4 y falla si una casilla no tiene su entrada en `scripts/verify-pending.ts` (o al revés), con el requisito que la bloquea; `npm run verify:pending` ejecuta los checks que existan —hoy ninguno: Vercel se retiró el 2026-12-05 y PL5 ya no está pendiente desde el 2026-12-04—; rollback y reinicio de PL1 quedan como verificación manual porque no hay comando documentado del que delegar, y el resto queda bloqueado con su requisito. Cada check en verde deja un borrador de recibo en `docs/parity/receipts/` con lo que ya imprime y sin pisar un archivo existente (si ya hay uno para esa fecha, avisa y no escribe). No marca casillas: eso sigue necesitando su corrida anotada y revisada en `docs/parity/receipts/`.
- Gates mínimos antes de cerrar una fase: `npx tsc --noEmit`, `npx vite build` y las pruebas focalizadas de la fase, más la definición de terminado de §9.2. Los tests de endpoints usan el arnés compartido (`startServer()`), no un servidor propio.
- La línea base se ejecuta con `npm run baseline` y se registra en [docs/parity/baseline-2026-11.md](docs/parity/baseline-2026-11.md).
