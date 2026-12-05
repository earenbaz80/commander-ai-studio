# Runbook — refresco real de GitHub (PL5)

> **Objetivo.** Verificar contra GitHub real lo que hoy sólo cubre el mock de
> `tests/unit/integrations.test.ts`: que un token vencido se refresca, que dos
> `getAccessToken('github')` concurrentes comparten **un solo** POST y que el
> refresh token rotado se guarda sin perder el anterior.
>
> **Estado: cerrado.** PL5 quedó en 7/7 el 2026-12-04 con la corrida anotada en
> [`receipts/PL5-GITHUB-REFRESH-2026-12-04.md`](receipts/PL5-GITHUB-REFRESH-2026-12-04.md),
> y la casilla de `ROADMAP.md` se marcó citándolo. Lo de abajo es el
> procedimiento tal como se escribió antes de esa corrida; **§5.1** cuenta cómo
> se usó de verdad y **§5.2** qué quedó sin medir.
>
> **Qué NO hace este runbook.** No mueve la casilla por sí solo ni sustituye al
> recibo. Una casilla se marca sólo con una corrida anotada en
> `docs/parity/receipts/`.
>
> **Precondición de código:** `src/integrations/github.ts` ya envía
> `grant_type=refresh_token` a `https://github.com/login/oauth/access_token`, y
> `oauth.ts` refresca cuando `expiresAt - now <= 60 s` con un único vuelo por
> proveedor. Ojo: sin `expires_in` en la respuesta, el vault guarda el token sin
> fecha y **nunca** se intenta refrescar; por eso hace falta una GitHub App con
> expiración activa.

## 1. Crear la GitHub App con tokens de usuario expirables

Una **OAuth App** no sirve: emite tokens sin `expires_in` ni `refresh_token`.
Hay que crear una **GitHub App**.

1. GitHub → Settings → Developer settings → **GitHub Apps** → *New GitHub App*.
2. Nombre y homepage libres; **User authorization callback URL**:
   `http://127.0.0.1:3280/api/integrations/github/callback`.
3. En *Identifying and authorizing users*: marca **Expire user access tokens**
   (es la casilla que activa `expires_in` y `refresh_token`; GitHub fija 8 h).
   No hace falta *Request user authorization (OAuth) during installation*.
4. En *Permissions*: **Pull requests: read**, **Issues: read and write**
   (para `github.comment`), **Metadata: read** (obligatorio).
5. *Create GitHub App* → anota el **App ID** y el **Client ID**.
6. Genera un **client secret** y guárdalo fuera del repo.
7. Instala la app en la cuenta y anota el **installation id** (Settings →
   Installations → la URL termina en él).

> **Desviaciones esperadas frente a la OAuth App actual.**
> - Los `scope` de `GITHUB_SCOPES` (`repo`, `read:user`) GitHub los ignora en
>   una App: el alcance real son los permisos de la app + la instalación.
> - `disconnectIntegration` revoca contra `DELETE /applications/{client_id}/token`
>   (endpoint de OAuth App). Con una App puede devolver error; el token local se
>   borra igual y la UI muestra el `warning`. Anótalo como comportamiento
>   observado, no como fallo del refresco.

## 2. Variables de entorno

En `.env` (nunca en el chat ni en un commit):

```bash
GITHUB_CLIENT_ID=<client_id de la GitHub App>
GITHUB_CLIENT_SECRET=<client secret de la GitHub App>
# opcionales, para aislar la medición:
# COMMANDER_VAULT_DIR=<carpeta temporal>
# COMMANDER_VAULT_KEY=<32 bytes base64 o 64 hex>
```

> **Cuidado con `COMMANDER_VAULT_DIR`.** Una carpeta nueva genera su propio
> `vault.key`, así que el `integrations.json` que haya dentro no se podrá
> descifrar con otra clave y el script dirá que no hay token (o fallará al
> descifrar). Para medir el **token real**, usa el vault por defecto
> (`~/.commander/vault`) o copia `integrations.json` **y** `vault.key` juntos a
> la carpeta temporal; nunca sólo uno de los dos. Al terminar, restaura el
> `COMMANDER_VAULT_DIR` que tuviera el servidor.

Reinicia el servidor con `PORT=3280` para que cargue el `.env` y comprueba
`GET /api/integrations`: `github.configured: true`. Conecta desde
**Ajustes → Extensiones → Integraciones** y verifica en
`GET /api/integrations/github/status` que aparece `connected: true`,
`account` y un `expiresAt` **numérico**. Si `expiresAt` no aparece, la app no
está emitiendo tokens expirables: revisa el paso 1.3 antes de seguir.

## 3. Forzar el vencimiento (sin tocar GitHub)

El token vive cifrado; no se edita el JSON a mano. Este script lee el token del
vault, imprime sólo huellas y reescribe `expiresAt` en el pasado.

Guárdalo como `scripts/pl5-refresh-check.ts` (**no lo commitees**) y córrelo con
el servidor **detenido** (el vault se reescribe entero; dos procesos escribiendo
a la vez se pisan):

```ts
// scripts/pl5-refresh-check.ts
import crypto from 'crypto';
import { getToken, saveToken } from '../src/integrations/tokenVault';
import { getAccessToken } from '../src/integrations/oauth';

const mode = process.argv[2] ?? 'show';
const digest = (v?: string) =>
  v ? crypto.createHash('sha256').update(v).digest('hex').slice(0, 12) : null;

async function main() {
const token = getToken('github');
if (!token) throw new Error('no hay token de GitHub en el vault');

if (mode === 'show' || mode === 'expire') {
  console.log(JSON.stringify({
    mode,
    access: digest(token.accessToken),
    refresh: digest(token.refreshToken),
    expiresAt: token.expiresAt ?? null,
    remainingMs: token.expiresAt ? token.expiresAt - Date.now() : null,
  }));
}
if (mode === 'expire') {
  saveToken('github', { ...token, expiresAt: Date.now() - 1_000 });
  console.log('expiresAt forzado al pasado');
}

if (mode === 'refresh') {
  let posts = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: any, init?: any) => {
    if (String(input).includes('/login/oauth/access_token')) posts += 1;
    return realFetch(input, init);
  }) as typeof fetch;

  const started = Date.now();
  const [a, b] = await Promise.all([getAccessToken('github'), getAccessToken('github')]);
  globalThis.fetch = realFetch;

  const after = getToken('github');
  console.log(JSON.stringify({
    mode,
    posts,
    elapsedMs: Date.now() - started,
    sameResult: a === b,
    result: digest(a),
    refreshBefore: digest(token.refreshToken),
    refreshAfter: digest(after?.refreshToken),
    rotated: digest(after?.refreshToken) !== digest(token.refreshToken),
    expiresAtAfter: after?.expiresAt ?? null,
    expiresInMs: after?.expiresAt ? after.expiresAt - Date.now() : null,
  }));
}
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
```

```bash
set -a; source .env; set +a
./node_modules/.bin/tsx scripts/pl5-refresh-check.ts show     # línea base
./node_modules/.bin/tsx scripts/pl5-refresh-check.ts expire   # fuerza vencimiento
./node_modules/.bin/tsx scripts/pl5-refresh-check.ts refresh  # dos llamadas concurrentes
```

> Si `npx tsx` se cuelga en esta máquina, usa el binario local como arriba.
> El script imprime sólo SHA-256 truncados: nunca el token ni el secreto.

## 4. Qué debe salir

| Campo de `refresh` | Esperado |
| --- | --- |
| `posts` | **1** — las dos llamadas comparten vuelo |
| `sameResult` | `true` |
| `rotated` | `true` (GitHub rota el refresh token en cada refresco) |
| `expiresInMs` | ≈ 8 h en positivo |
| `elapsedMs` | un solo viaje a GitHub, típicamente < 2 s |

Si `posts` = 2, el vuelo único no se está aplicando en esa ruta: **no** marques
PL5. Si `rotated` es `false` y `refresh` cambió igualmente, anota la diferencia
en vez de asumir rotación. Un `bad_refresh_token` en la segunda llamada es
síntoma de refresco duplicado, no de reloj.

## 5. Qué anotar en el recibo

Archivo `docs/parity/receipts/PL5-GITHUB-REFRESH-<AAAA-MM-DD>.md`, con:

- **Identificación:** fecha y hora local/UTC, SO, `node -v`, commit medido y
  `dirty: false`, ruta del vault (sin la clave).
- **App:** tipo *GitHub App*, App ID, installation id, casilla *Expire user
  access tokens* activa, `expires_in` recibido en la autorización. El Client
  secret no se menciona.
- **Antes:** `access`/`refresh` (huellas truncadas), `expiresAt`, `remainingMs`.
- **Después:** `posts`, `sameResult`, `result`, `refreshBefore`/`refreshAfter`,
  `rotated`, `expiresAtAfter`, `expiresInMs`, `elapsedMs`.
- **Desviaciones:** permisos reales frente a `GITHUB_SCOPES`, resultado de
  `disconnect` con la App (revocación remota), cualquier error del endpoint.
- **Alcance:** qué prueba (refresco real, vuelo único, rotación y persistencia
  en el vault) y qué no (otros proveedores, reinicio del servidor con el token
  refrescado, concurrencia entre procesos distintos).
- **Efecto en ROADMAP:** con `posts: 1`, `sameResult: true` y `rotated: true`,
  marcar la casilla de PL5 y citar el recibo; si falla un campo, dejar la
  viñeta en parcial con el motivo exacto.

### 5.1 Cómo se usó de verdad (corrida del 2026-12-04)

El procedimiento de §3 no se corrió como script suelto: el chequeo se integró al
verificador de pendientes y se ejecutó una sola vez, con el servidor detenido.

- **Comando:** `npm run verify:pending -- --expire-token`, con `VERCEL_TOKEN=` y
  `VERCEL_PROJECT_ID=` vacíos para que no disparara PL1 (quedó `bloqueada` en ese
  log, como se esperaba; PL1 se retiró el 2026-12-05 y no es un fallo de PL5).
- **Un paso en vez de tres:** el check lee la línea base, fuerza `expiresAt` al
  pasado, hace las dos llamadas concurrentes y comprueba la persistencia en el
  mismo proceso, en lugar de los modos `show`/`expire`/`refresh` de §3.
- **Persistencia:** el propio check lanza un proceso hijo con `--token-digest` y
  compara su huella con la del padre, así que no hizo falta un segundo comando a
  mano para leer el vault.
- **Salida real:** `posts`, las huellas `access`/`refresh` de antes y después, y
  los minutos restantes. El log quedó en `.commander/pl5-run-2026-12-04.log`
  (ignorado por git) y el recibo lo cita con su tamaño y SHA-256.
- **Lo que no se imprimió:** `sameResult` es una condición del check (falla si
  los dos tokens difieren), no un campo de salida, y `elapsedMs` no se mide. Por
  eso el recibo los deduce del exit 0 en vez de anotar números.
- **La App se infirió, no se leyó:** App ID, installation id y `expires_in`
  exacto no se registraron. La expiración activa se dedujo del `expiresAt` del
  vault y de la expiración nueva (≈ 8 h) que devolvió el refresco.
- **Corrida previa descartada:** hubo una corrida del mismo check antes de
  capturar la salida; rotó el token, así que el «antes» del recibo es el token
  que dejó esa corrida y no la autorización original. No se usa como evidencia.

> **Los flags de aquella corrida ya no existen.** Al cerrarse PL5, `pl5-refresh`
> salió del registro de `scripts/verify-pending.ts` (el guard exige una entrada
> por casilla `[ ]`), y con él `--expire-token` y `--token-digest`. Para repetir
> la medición hay que volver al script temporal de §3 o reañadir un check con su
> casilla abierta.

### 5.2 Qué quedó sin medir

El recibo cierra el criterio en su parte de refresco real; estos puntos siguen
abiertos y no deben darse por cubiertos:

- **Reinicio con el token refrescado.** El servidor estaba detenido durante la
  corrida: se probó que otro proceso lee el token persistido, no que el servidor
  arranque con él y lo use. La parte de «sobrevive a un reinicio» viene de una
  medición anterior con un token sintético en dos procesos.
- **Scopes reales de la App.** No se llamó a la API de GitHub con el token, así
  que los `scope` efectivos frente a `GITHUB_SCOPES` (`repo`, `read:user`) no se
  observaron. Mantener `repo` es una decisión de producto (ver `ROADMAP.md` §4 ·
  PL5), no una medición.
- **Revocación de la App.** No se probó `disconnect` con una GitHub App: no se
  sabe si `DELETE /applications/{client_id}/token` devuelve error, si la UI
  muestra el `warning` en ese caso, ni si el token se revoca del lado de GitHub.
- **Concurrencia entre procesos** distintos escribiendo el vault, y el resto de
  proveedores (Linear no está configurado), como ya decía §5.

Cerrar cualquiera de estos puntos requiere una corrida nueva con su propio
recibo; no cambia el estado de PL5, que ya cita estos límites.

## 6. Cierre

Restaura `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` de la OAuth App si quieres
volver al conector anterior, reconecta, y borra
`scripts/pl5-refresh-check.ts` (o déjalo sólo en `.commander/`, ignorado). No
publiques el vault, las huellas completas ni el client secret en el recibo.
