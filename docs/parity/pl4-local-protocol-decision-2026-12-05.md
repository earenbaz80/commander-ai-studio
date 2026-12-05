# PL4 — Hoja de decisión: cierre local de los criterios de protocolo

> **Retirada:** PL4 salió del roadmap el 2026-12-05 junto con las demás fases de proveedor o acceso
> remoto. Esta hoja y sus recibos quedan como registro histórico; no describen estado actual.
>
> **Fecha:** 2026-12-05
> **Estado:** **decidida y aceptada (2026-12-05).** Cuatro de los cinco criterios de PL4 se cerraron
> con el adaptador local y su recibo ([`receipts/PL4-REALTIME-LOCAL-2026-12-05-2.md`](receipts/PL4-REALTIME-LOCAL-2026-12-05-2.md));
> el quinto —dos clientes recibiendo eventos— quedó sin verificar antes del retiro de la fase.
> **Base histórica:** PL4, retirada de [`ROADMAP.md`](../../ROADMAP.md) §4 el 2026-12-05 ·
> `deploy/realtime/routes.ts` ·
> `deploy/realtime/localAdapter.ts` · `deploy/realtime/stateStore.ts` ·
> `tests/realtimeTicket.test.ts` · `tests/realtimeEndpoints.test.ts`.
> **Qué es:** la regla previa que separa qué parte del realtime es del servidor y qué parte es del
> proveedor, para que una corrida local no se confunda con una integración.
> **Qué no es:** no es un recibo, no marca casillas, no crea el comando de la corrida y no adelanta
> ninguna decisión de proveedor ni autoriza `--remote`.

## 1. La decisión

| Criterio de PL4 | ¿Cierra con el adaptador local? |
| --- | --- |
| Dos clientes autenticados en la misma sala reciben eventos | **No** — sin verificar |
| Un cliente que no pertenece a la sala recibe 403 | **Sí** |
| El ticket expira y no se puede reutilizar | **Sí** |
| Tras reconectar, el cliente recarga el snapshot authoritative | **Sí** |
| Los eventos no se usan como fuente de verdad para permisos ni para reglas de negocio | **Sí** |

La línea de corte es **autoridad frente a transporte**. Los cuatro criterios que cierran describen
reglas que el servidor decide y aplica antes de que exista un proveedor: quién es el usuario (sale
del ticket firmado, nunca del cuerpo), quién pertenece a la sala, cuándo caduca un ticket, de dónde
se lee el estado. El adaptador local reproduce esas reglas del contrato —su cabecera lo dice: «reglas
que sí son del contrato, no del doble»— y por eso una corrida contra él mide el comportamiento real
del servidor. El quinto criterio mide **entrega**: que dos clientes reciban el evento a través del
servicio, con su fan-out, su presencia y su reconexión. Eso el adaptador local lo hace en un solo
proceso y no lo puede probar.

## 2. Por qué cada uno

| Criterio | Dónde vive la regla | Qué prueba la corrida local | Qué no prueba |
| --- | --- | --- | --- |
| 403 para quien no es miembro | `createTicket` y `redeem` exigen membresía (`RealtimeError` 403); el `userId` sale del ticket, no del cuerpo | Que un tercero con identidad propia no entra ni pidiendo ticket ni canjeando uno ajeno, y que el token no aparece en el error | ACL del proveedor, presencia real entre máquinas |
| Ticket que caduca y no se reutiliza | `createTicket` firma con HMAC y escribe `expiresAt`; `redeem` responde 410 al vencido y 409 al ya usado, marcándolo **antes** de cualquier otra comprobación | Ambos códigos, con un ticket forzado a vencer y otro canjeado dos veces | Emisión y validación del lado del proveedor, claves gestionadas, rotación |
| Snapshot authoritative al reconectar | `sync` lee `stateStore.read(roomId)` y devuelve los eventos desde `afterSeq`, con `resync` cuando el cursor quedó desalojado | Que el estado viene del store y no del adaptador, y que tras cortar y volver el cliente recibe el snapshot completo | Durabilidad entre reinicios (eso es la base de PL3), semántica de retención y reconexión del proveedor |
| Eventos no autoritativos | `publish` sólo agrega a la cola de la sala; `writeState` escribe primero el store y después notifica; `snapshot` nunca lee eventos | Que publicar no cambia el snapshot y que sólo `writeState` lo cambia, con el store como única fuente | Escala, orden entre regiones, garantías del servicio |

El adaptador local **no** es un mock de red: sirve las mismas rutas y aplica las mismas reglas. Lo
que no tiene es un segundo proceso ni un servicio detrás, y por eso no puede acreditar entrega.

## 3. Condiciones para que una corrida cuente

Todas obligatorias; si falta una, la corrida es evidencia local y no cierra nada.

1. **Comando documentado y repetible.** `npm run verify:realtime-local`
   (`scripts/verify-realtime-local.ts`, 2026-12-05) levanta el servidor real en loopback con
   `COMMANDER_REALTIME_LOCAL=1` y ejecuta la secuencia de los cuatro criterios. Una suite con `fetch`
   inyectado no cuenta.
2. **Servidor real en loopback con `COMMANDER_REALTIME_LOCAL=1`.** Sin la bandera las rutas responden
   503 y no hay nada que medir; con ella, el adaptador local es el sistema bajo prueba.
3. **Un recibo por corrida**, `docs/parity/receipts/PL4-REALTIME-LOCAL-<AAAA-MM-DD>.md`, con una
   sección por criterio. Cada casilla cita su sección; no se cierra por bloque.
4. **Identificación completa:** fecha local/UTC, commit medido, `dirty: false`, `node -v`, SO y el
   comando exacto con su bandera.
5. **Los códigos, escritos:** 403 del no miembro, 410 del ticket vencido, 409 del reusado, y el
   `resync`/snapshot de la reconexión. Sin códigos, «funciona» no es medible. El TTL acortado de la
   corrida (`COMMANDER_REALTIME_TICKET_TTL_MS`) se declara frente al default de 60 s.
6. **Declaración de alcance:** el recibo dice que no hubo proveedor, que todo corrió en un proceso y
   que el store del snapshot fue el doble en memoria. Sin eso, el recibo se lee como integración.
7. **El quinto criterio no se toca.** Su casilla quedó `[ ]` con su requisito de corrida real; la fase se
   retiró sin verificarlo.

## 4. Qué queda fuera de esta hoja

- **Entrega real:** dos clientes recibiendo eventos a través del servicio, con su fan-out.
- **Presencia entre máquinas** y reconexión contra el servicio del proveedor, con su retención.
- **Tickets y claves del proveedor:** emisión, validación, rotación y revocación gestionadas.
- **Operación:** cuotas, límites, latencia, multi-región y TLS.
- **Cualquier afirmación sobre producción** o sobre habilitar `--remote`; nada de esto habilitaba G2, retirada el 2026-12-05.

## 5. Consecuencias al ejecutarse (2026-12-05)

- PL4 quedó en **4/5** y **Parcial** hasta su retiro el 2026-12-05; no llegó a cerrar el quinto criterio.
- §1 quedó entonces en Plataforma **29/38** y total **79/95 (83 %)**. Tras la poda de fases remotas,
  hoy es Plataforma **20/20** y total **62/62**.
- Al retirarse la fase, sus cinco casillas salieron del roadmap y el registro de
  `scripts/verify-pending.ts` quedó vacío.
- La vista ya no incluye `V4-1`; esta hoja no la modifica.

## 6. Lo que esta hoja no cambia

- La hoja no verifica por sí sola: la corrida que cerró cuatro casillas está en el recibo citado y la
  quinta quedó `[ ]`; la fase se retiró sin cerrarla.
- El adaptador local sigue apagado sin `COMMANDER_REALTIME_LOCAL=1` y las rutas siguen respondiendo
  503 sin él: no se enciende por defecto para «poder medir».
- La decisión de PL3 del 2026-11-24 —el doble del backend no cierra sus criterios— quedó como
  precedente histórico; PL3 se retiró el 2026-12-05 y esta hoja sólo habla de PL4.
- El quinto criterio quedó `[ ]` y sin verificar; esta hoja no lo movió.

## 7. Vigencia

Decidida el 2026-12-05 y retirada del roadmap ese mismo día. Queda como registro histórico y no se
revierte desde esta hoja; una casilla se movía con su corrida anotada, según la regla de
`docs/parity/README.md`.
