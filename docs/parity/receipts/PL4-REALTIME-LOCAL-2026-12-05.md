# PL4 · Realtime local: criterios de protocolo — 2026-12-05

> **Estado:** **medido y en verde (4/4).** Una corrida de `npm run verify:realtime-local` contra el
> servidor real en loopback, con el adaptador local en memoria y **sin proveedor**: 403 del no
> miembro, ticket vencido y de un solo uso, snapshot al reconectar y eventos que no son fuente de
> verdad. El log completo queda en `.commander/pl4-realtime-local-2026-12-05.log` (ignorado por git).
>
> **No marca casillas.** Las cinco casillas de PL4 siguen `[ ]` en `ROADMAP.md`; este recibo cubre
> cuatro y deja fuera la entrega entre clientes. El efecto está en §7.
> Hoja de decisión: [`../pl4-local-protocol-decision-2026-12-05.md`](../pl4-local-protocol-decision-2026-12-05.md).

## 1 · Identificación

| Dato | Valor |
| --- | --- |
| Fecha/hora local | 2026-12-05 ≈ 04:52 (UTC+1) |
| Fecha/hora UTC | 2026-12-05T03:52:21Z |
| SO | Windows, `win32-x64` |
| Node | `v26.13.0` |
| Commit medido | `092c0d50a62f661d925f194dd274f7bb82f642e4` (`092c0d5`) |
| Árbol | `dirty: false` (sin archivos modificados ni sin preparar al lanzar) |
| Servidor | `http://127.0.0.1:65131`, puerto efímero (`PORT=0`), proceso propio con base y releases temporales |
| Comando | `npm run verify:realtime-local` |
| Banderas | `COMMANDER_REALTIME_LOCAL=1` · TTL de ticket **3000 ms** (default del contrato: 60 000 ms) |
| Proveedor | **ninguno**: adaptador local en memoria |
| Log | `.commander/pl4-realtime-local-2026-12-05.log` · 1282 B · SHA-256 `495c5fc187fe97dbbb0286a492487fb2af62b95a565bfc6321a99bd1d2101108` |
| Salida | exit 0; `Resumen: 4/4 criterios en verde.` |

El TTL acortado se declara a propósito: el ticket vence de verdad, pero a 3 s en vez de a los 60 s
del contrato, para no esperar un minuto por corrida. No cambia el código bajo prueba.

## 2 · Los cuatro criterios

| Criterio de la hoja | Observado en esta corrida |
| --- | --- |
| Un cliente que no pertenece a la sala recibe 403 | Ticket de `u-duena` (miembro) → **200**; ticket de `u-intruso` → **403** con `code: forbidden`; el cuerpo del error no repite el token (`rt1.`); una sesión de otra sala no ve la clave `solo-sala-a` |
| El ticket expira y no se puede reutilizar | Primer canje → **200**; segundo canje del mismo ticket → **409** `ticket-used`; ticket nuevo esperado `TTL + 1,2 s` → **410** `ticket-expired`; ningún error repite el token |
| Tras reconectar, el cliente recarga el snapshot authoritative | `writeState contador=7` → `seq 1`; sync sin marca → `state.contador = 7` y evento `state`; sync con `afterSeq=1` → **sin eventos** y estado intacto; sync con `afterSeq=51` (cursor perdido) → **`resync: true`** y `state.contador = 7` |
| Los eventos no son fuente de verdad | `publish cursor` → 200; el snapshot sigue en `contador = 1` y no aparece la clave `cursor`; `publish contador=999` (un evento que imita estado) → el snapshot sigue en **1**; `writeState contador=2` → el snapshot pasa a **2** |

## 3 · Salida de la corrida

```text
PL4 · verificación local de los criterios de protocolo
fecha        2026-12-05T03:52:21Z
commit       092c0d50a62f661d925f194dd274f7bb82f642e4 (dirty: false)
node         v26.13.0
SO           win32-x64
comando      npm run verify:realtime-local
banderas     COMMANDER_REALTIME_LOCAL=1 · TTL de ticket 3000 ms (default 60000)
servidor     http://127.0.0.1:65131 (proceso propio, base y releases temporales)
proveedor    ninguno: adaptador local en memoria

PASA  403 para quien no pertenece a la sala · ticket de ajeno → 403 forbidden; ticket de miembro → 200; el error no repite el token; otra sala no ve el estado
PASA  ticket vencido y de un solo uso · reuso → 409 ticket-used; vencido a 3000 ms → 410 ticket-expired; ningún error repite el token
PASA  snapshot authoritative al reconectar · state 7 en sync completo, sin repetir eventos con afterSeq=1 y resync=true con el cursor perdido
PASA  eventos que no son fuente de verdad · publicar (cursor y un evento que imita estado) deja el snapshot en 1; sólo writeState lo lleva a 2

Resumen: 4/4 criterios en verde.
Sin proveedor: adaptador local en memoria. El criterio de entrega entre clientes sigue abierto hasta G3.
```

## 4 · Condiciones de la hoja de decisión

| Condición | Cómo se cumplió |
| --- | --- |
| Comando documentado y repetible | `npm run verify:realtime-local` (`scripts/verify-realtime-local.ts`), el único camino de esta corrida |
| Servidor real en loopback con la bandera | `PORT=0` en `127.0.0.1:65131`, `COMMANDER_REALTIME_LOCAL=1`; sin `fetch` inyectado |
| Una sección por criterio | §2, con un escenario y una sala únicos por criterio |
| Identificación completa | §1 y la cabecera de §3 |
| Los códigos escritos | 403, 409, 410 y `resync: true`, con lo observado en §2 |
| Declaración de alcance | cabecera, §1 y §6: sin proveedor, un proceso, store en memoria |
| El quinto criterio no se toca | sigue `[ ]`; esta corrida no lo menciona como medido |
| TTL declarado | 3 000 ms frente al default de 60 000 ms, en §1 y en la salida |

## 5 · Desviaciones y límites

- **Sin proveedor.** Todo corrió en un proceso con `LocalRealtimeAdapter`; no hubo fan-out, presencia
  entre máquinas ni servicio detrás. Es exactamente el alcance que la hoja permite, no una integración.
- **El store del snapshot fue el doble en memoria** (`InMemoryRealtimeStateStore`), no la base de una
  app publicada. Se midió la frontera —el snapshot sale del store y no del adaptador—, no la
  durabilidad entre reinicios, que pertenece a PL3.
- **Puerto efímero y base temporal.** El servidor se levanta por corrida y se apaga al terminar; los
  ids de sala llevan un sufijo único para no chocar con nada.
- **TTL acortado:** 3 000 ms en vez de 60 000 ms. El vencimiento es real, el valor no es el de
  producción.
- **Una sola corrida.** No hay repetición ni comparación entre corridas; el resultado es el de este log.

## 6 · Alcance

- **Prueba:** que el servidor aplica estas cuatro reglas por HTTP con el adaptador local: 403 al no
  miembro y aislamiento entre salas; ticket de un solo uso (409) y vencimiento (410); snapshot
  authoritative con `resync` al reconectar; y que publicar eventos no cambia el estado, sólo
  `writeState`.
- **No prueba:** entrega de eventos entre dos clientes reales, presencia, reconexión contra un
  servicio, cuotas, latencia, TLS, tickets gestionados por un proveedor ni nada de producción o
  `--remote`. Tampoco la durabilidad del estado entre reinicios.

## 7 · Efecto en ROADMAP

Con los cuatro criterios en verde, este recibo respalda —si se revisa y se acepta— las casillas
«Un cliente que no pertenece a la sala recibe 403», «El ticket expira y no se puede reutilizar»,
«Tras reconectar, el cliente recarga el snapshot authoritative» y «Los eventos no se usan como
fuente de verdad para permisos ni para reglas de negocio».

**La casilla no se tocó:** las cinco siguen `[ ]`. Al marcarlas debe citarse este archivo, y el
recuento de §1 pasaría a Plataforma 29/38 y total 79/95 (83 %), con PL4 en 4/5 y la fase todavía
Parcial. La quinta casilla —«Dos clientes autenticados en la misma sala reciben eventos»— sigue
abierta con su requisito de G3 y no la cubre esta corrida.
