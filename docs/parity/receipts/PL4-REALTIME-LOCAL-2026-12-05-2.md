# PL4 · Realtime local: criterios de protocolo — 2026-12-05 (corrida 2)

> **Estado:** **medido y en verde (4/4), pendiente de revisión.** Segunda corrida del día de
> `npm run verify:realtime-local` contra el servidor real en loopback, con el adaptador local en
> memoria y **sin proveedor**, ahora sobre `06faec6`: 403 del no miembro, ticket vencido y de un solo
> uso, snapshot al reconectar y eventos que no son fuente de verdad.
>
> **No marca casillas.** Las cinco casillas de PL4 siguen `[ ]` en `ROADMAP.md`; este recibo cubre
> cuatro y deja fuera la entrega entre clientes. Su efecto, si se acepta, está en §7.
> Hoja de decisión: [`../pl4-local-protocol-decision-2026-12-05.md`](../pl4-local-protocol-decision-2026-12-05.md).
> Corrida anterior del mismo día: [`PL4-REALTIME-LOCAL-2026-12-05.md`](PL4-REALTIME-LOCAL-2026-12-05.md)
> (commit `092c0d5`), que no se modifica.

## 1 · Identificación

| Dato | Valor |
| --- | --- |
| Fecha/hora local | 2026-12-05 ≈ 06:15 (UTC+1) |
| Fecha/hora UTC | 2026-12-05T05:15:54Z |
| SO | Windows, `win32-x64` |
| Node | `v26.13.0` |
| Commit medido | `06faec68f034192449eba91f082e98801e83eb10` (`06faec6`) |
| Árbol | `dirty: false` (sin archivos modificados ni sin preparar al lanzar) |
| Servidor | `http://127.0.0.1:51030`, puerto efímero (`PORT=0`), proceso propio con base y releases temporales |
| Comando | `npm run verify:realtime-local` |
| Banderas | `COMMANDER_REALTIME_LOCAL=1` · TTL de ticket **3000 ms** (default del contrato: 60 000 ms) |
| Proveedor | **ninguno**: adaptador local en memoria |
| Log | `.commander/pl4-realtime-local-2026-12-05-head.log` · 1303 B · SHA-256 `1ca5e51d77369eab79404fbc8015bc5e00e687c45e17bd84b880fe4e85624a8e` |
| Salida | exit 0; `Resumen: 4/4 criterios en verde.` |

El TTL acortado se declara a propósito: el ticket vence de verdad, pero a 3 s en vez de a los 60 s
del contrato, para no esperar un minuto por corrida. No cambia el código bajo prueba.

Entre `092c0d5` y `06faec6`, el código de producción de realtime sólo cambió en textos: la referencia
a G3 en `deploy/realtime/configuredAdapter.ts`, `deploy/realtime/routes.ts` y el mensaje final del
propio verificador. La suite de tickets se movió de `tests/unit/` a `tests/` (`4917dc1`, rename del
96 %), sin cambiar sus casos. Las reglas medidas (tickets, membresía, snapshot y autoridad del
estado) son las mismas; esta corrida las vuelve a medir sobre el árbol actual en vez de citar la
anterior.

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
fecha        2026-12-05T05:15:54Z
commit       06faec68f034192449eba91f082e98801e83eb10 (dirty: false)
node         v26.13.0
SO           win32-x64
comando      npm run verify:realtime-local
banderas     COMMANDER_REALTIME_LOCAL=1 · TTL de ticket 3000 ms (default 60000)
servidor     http://127.0.0.1:51030 (proceso propio, base y releases temporales)
proveedor    ninguno: adaptador local en memoria

PASA  403 para quien no pertenece a la sala · ticket de ajeno → 403 forbidden; ticket de miembro → 200; el error no repite el token; otra sala no ve el estado
PASA  ticket vencido y de un solo uso · reuso → 409 ticket-used; vencido a 3000 ms → 410 ticket-expired; ningún error repite el token
PASA  snapshot authoritative al reconectar · state 7 en sync completo, sin repetir eventos con afterSeq=1 y resync=true con el cursor perdido
PASA  eventos que no son fuente de verdad · publicar (cursor y un evento que imita estado) deja el snapshot en 1; sólo writeState lo lleva a 2

Resumen: 4/4 criterios en verde.
Sin proveedor: adaptador local en memoria. El criterio de entrega entre clientes sigue abierto hasta que haya proveedor real.
```

## 4 · Condiciones de la hoja de decisión

| Condición | Cómo se cumplió |
| --- | --- |
| Comando documentado y repetible | `npm run verify:realtime-local` (`scripts/verify-realtime-local.ts`), el único camino de esta corrida |
| Servidor real en loopback con la bandera | `PORT=0` en `127.0.0.1:51030`, `COMMANDER_REALTIME_LOCAL=1`; sin `fetch` inyectado |
| Una sección por criterio | §2, con escenarios y salas únicos por criterio |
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
- **Mismo día que la corrida anterior.** Se conserva aquel recibo (`092c0d5`); éste es el que
  corresponde al árbol actual. No se reescribió el anterior.

## 6 · Alcance

- **Prueba:** que el servidor aplica estas cuatro reglas por HTTP con el adaptador local: 403 al no
  miembro y aislamiento entre salas; ticket de un solo uso (409) y vencimiento (410); snapshot
  authoritative con `resync` al reconectar; y que publicar eventos no cambia el estado, sólo
  `writeState`.
- **No prueba:** entrega de eventos entre dos clientes reales, presencia, reconexión contra un
  servicio, cuotas, latencia, TLS, tickets gestionados por un proveedor ni nada de producción o
  `--remote`. Tampoco la durabilidad del estado entre reinicios.

## 7 · Qué quedaría marcado y qué no

**Quedaría marcado —sólo si se revisa y se acepta este recibo—:**

1. Un cliente que no pertenece a la sala recibe 403 → §2 y §3.
2. El ticket expira y no se puede reutilizar → §2 y §3 (409 y 410).
3. Tras reconectar, el cliente recarga el snapshot authoritative → §2 y §3 (`resync: true`).
4. Los eventos no se usan como fuente de verdad para permisos ni para reglas de negocio → §2 y §3.

**No quedaría marcado:**

- **«Dos clientes autenticados en la misma sala reciben eventos»**: sigue `[ ]`. El adaptador local
  entrega dentro de un solo proceso; falta la corrida con proveedor real, con su fan-out y su
  presencia. Esta corrida no lo cubre aunque el script haya usado dos sesiones para otros checks.

**Efecto en el recuento, si se aceptan las cuatro:** PL4 pasaría a **4/5** y seguiría **Parcial**;
§1 pasaría a Plataforma **29/38** y total **79/95 (83 %)**, con las mismas 6 fases cerradas. Del
registro de `scripts/verify-pending.ts` saldrían las cuatro entradas cerradas —el guard exige una por
casilla `[ ]`— y quedaría sólo la del quinto criterio.

**La casilla no se tocó:** las cinco siguen `[ ]`. Al marcarlas debe citarse este archivo por
criterio; no se cierra PL4 en bloque.
