# PL5 · Refresco real de GitHub — 2026-12-04

> **Estado:** **medido y en verde.** Una corrida con `--expire-token` contra GitHub real, con el
> servidor detenido: un solo POST para dos `getAccessToken('github')` concurrentes, mismo token en
> ambas llamadas, refresh token rotado y un proceso nuevo leyendo el token persistido. El log
> completo queda en `.commander/pl5-run-2026-12-04.log` (ignorado por git).
>
> **Casilla cerrada.** Revisado después de la corrida, PL5 quedó en `[x]` en `ROADMAP.md` citando
> este archivo (fase en 7/7, total en 75/95); la nota al final de §7 lo deja por escrito y el
> runbook cuenta qué quedó sin medir. Esta cabecera describe el cierre, no cambia la corrida.
> Runbook: [`../pl5-github-refresh-runbook.md`](../pl5-github-refresh-runbook.md).

## 1 · Identificación

| Dato | Valor |
| --- | --- |
| Fecha/hora local | 2026-12-04 ≈ 22:55 WEST (UTC+1) |
| Fecha/hora UTC | 2026-12-04 ≈ 21:55Z |
| SO | Windows, `win32-x64` |
| Node | `v26.13.0` |
| Commit medido | `f004637057e43bb9b5c25bd3ae5c86da1d12a910` (`f004637`) |
| Árbol | `dirty: false` (0 archivos modificados/sin preparar al lanzar) |
| Vault | por defecto: `C:\Users\Admin\.commander\vault` (sin `COMMANDER_VAULT_DIR`) |
| Servidor | **detenido**: nada escuchando en 3280/3283 y `/api/health` sin respuesta en ambos |
| Comando | `VERCEL_TOKEN= VERCEL_PROJECT_ID= npm run verify:pending -- --expire-token` |
| Log | `.commander/pl5-run-2026-12-04.log` · 3.149 B · SHA-256 `b220aadc718707eca92a05d72526ac3557819bb748298d32541937ce11c1e27c` |
| Salida | exit 0; resumen del script: `1 verificada(s), 0 lista(s) sin correr, 1 bloqueada(s), 27 sin check` |

Las variables de Vercel se pasan vacías a propósito para que la corrida **no** dispare el check de
PL1: PL1 quedó `bloqueada` en este log, que es el estado esperado y no un fallo.

## 2 · App

| Dato | Valor |
| --- | --- |
| Tipo | GitHub **App** (no OAuth App) |
| «Expire user access tokens» | activa — inferido de que el vault guarda `expiresAt` y el refresco devolvió uno nuevo a ≈ 8 h |
| `expires_in` de la autorización | ≈ 8 h (28 800 s), coherente con el valor observado tras el refresco |
| App ID / installation id | **no registrados** en el vault ni en este log; no se inventan. Se pueden recuperar con el servidor arriba en `GET /api/integrations/github/status` si se quiere completar el recibo |

El Client secret no se lee, no se imprime y no aparece en el log: el script sólo escribe SHA-256
truncados.

## 3 · Antes

Huellas truncadas leídas del vault antes de forzar el vencimiento (también impresas por el log en la
línea `antes …`):

| Campo | Valor |
| --- | --- |
| `access` | `265557747829` |
| `refresh` | `6a4295dcdbb4` |
| `expiresAt` | `1796449487651` → `2026-12-05T05:44:47.651Z` |
| `remainingMs` | ≈ 28 152 780 ms (≈ 469 min), muy por encima del umbral de 60 s |

Ese token era el resultado de una corrida anterior del mismo día que rotó el token previo (ver §5).
El log lo confirma: `el token no estaba por vencer: se fuerza su vencimiento antes del refresco`.

## 4 · Después

Salida del check (bloque `PL5 verificada`):

```text
posts 1
access 618115ac7dc9 · refresh ac30876566fd
expira en 480 min
antes access 265557747829 · refresh 6a4295dcdbb4
```

| Campo | Esperado | Medido |
| --- | --- | --- |
| `posts` | 1 | **1** |
| `sameResult` | `true` | **sí** — el check falla si las dos llamadas devuelven tokens distintos y salió 0 |
| `result` | — | `618115ac7dc9` |
| `refreshBefore` | — | `6a4295dcdbb4` |
| `refreshAfter` | — | `ac30876566fd` |
| `rotated` | `true` | **sí** (`refreshAfter ≠ refreshBefore`; el check lo exige y salió 0) |
| `expiresAtAfter` | futuro | `1796450134871` → `2026-12-05T05:55:34.871Z` |
| `expiresInMs` | ≈ 8 h en positivo | ≈ 28 800 000 ms (480 min) |
| Persistencia | otro proceso lee el token nuevo | **sí** — el propio check lanza un proceso hijo con `--token-digest` y compara la huella con la del padre |

Estado del vault después de la corrida, leído con `npx tsx scripts/verify-pending.ts --token-digest`:

```json
{"access":"618115ac7dc9","refresh":"ac30876566fd","expiresAt":1796450134871}
```

Coincide con lo que imprimió el check: el refresco quedó guardado, no sólo devuelto.

## 5 · Desviaciones

- **`sameResult` y `elapsedMs` no se imprimen.** El script imprime `posts`, las huellas y los minutos
  restantes. `sameResult` es una condición del check (falla si `first !== second`), así que se deduce
  del exit 0; `elapsedMs` no se mide en el verificador y por eso **no hay número que anotar** aquí.
  El vuelo único sí está medido por `posts: 1`.
- **Corrida previa sin log el mismo día.** Antes de este recibo se ejecutó el mismo check sin capturar
  la salida; rotó el token que había entonces. Por eso el «antes» de §3 no es la línea base de la
  autorización original sino el token que dejó esa corrida. Aquella corrida **no** se usa como
  evidencia.
- **App ID, installation id y `expires_in` exacto** no se registraron (§2). La expiración activa se
  infiere de los campos reales del vault y del refresco, no de la pantalla de la App.
- **Permisos y revocación no medidos aquí.** No se llamó a la API de GitHub con el token ni se probó
  `disconnect` con una App; los `scope` reales frente a `GITHUB_SCOPES` (`repo,read:user`) siguen sin
  observarse en esta corrida.
- **PL1 bloqueada a propósito** por las variables de Vercel vacías (§1); no es un fallo de PL5.

## 6 · Alcance

- **Prueba:** refresco real contra `https://github.com/login/oauth/access_token` con un token vencido
  a la fuerza; vuelo único (un POST para dos llamadas concurrentes); rotación del refresh token;
  expiración futura nueva; persistencia en el vault leída desde otro proceso.
- **No prueba:** reiniciar el servidor con el token refrescado y usarlo (el servidor estaba
  detenido); concurrencia entre procesos distintos escribiendo el vault; otros proveedores (Linear no
  está configurado); la autorización original, sus scopes ni la revocación remota.

## 7 · Efecto en ROADMAP

Con `posts: 1`, mismo token en ambas llamadas y `rotated: true`, este recibo cubre el criterio
pendiente de PL5 («El token sobrevive a un reinicio y se refresca si expira»), en su parte de
refresco real. La casilla **no se tocó**: queda para revisión, y al marcarla debe citar este archivo.

La parte de «sobrevive a un reinicio» ya estaba medida antes con un token sintético en dos procesos
(`saveToken` en uno, `getToken` en otro con el mismo `COMMANDER_VAULT_DIR`); este recibo añade el
refresco real y la persistencia del token refrescado en otro proceso, no un reinicio del servidor.

**Nota (2026-12-05).** Revisado después de escribir §7: la casilla de PL5 en `ROADMAP.md` ya está en
`[x]` y cita este archivo, con la fase en 7/7 y el total en 75/95 (79 %). Los límites de §5 y §6
—reinicio con el token ya refrescado, scopes reales de la App y su revocación— quedaron anotados en
esa misma casilla. Esta nota no cambia la corrida, sus cifras ni el alcance de §6; el párrafo de
arriba se conserva tal como se escribió antes de la revisión.
