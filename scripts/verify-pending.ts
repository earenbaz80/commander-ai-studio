/**
 * Verifica lo que queda pendiente en el roadmap.
 *
 * Cada casilla `- [ ]` de ROADMAP.md tiene una entrada en `PENDING_CHECKS`:
 * qué requisito externo falta y, cuando se puede, el comando real que la
 * comprueba. Sin `--run` sólo informa; con `--run` ejecuta los checks cuyo
 * requisito está presente (credenciales de Vercel para el preview de PL1,
 * token de una GitHub App en el vault) y deja el resto como bloqueado con el
 * requisito exacto. Un check sólo existe si delega en un comando o API ya
 * documentados; si habría que reimplementar el adaptador o el publisher sin
 * una corrida real, la entrada queda manual.
 *
 * Qué NO hace: no escribe en ROADMAP.md, no marca casillas y no sustituye un
 * recibo. Una casilla sólo se marca con su corrida anotada en
 * `docs/parity/receipts/`. Si el registro y el roadmap se separan (una
 * casilla nueva sin entrada o una entrada sin casilla), sale 1.
 *
 * Uso:
 *   npm run check:pending                 # informe y guardia de deriva
 *   npm run verify:pending                # ejecuta los checks con requisito
 *   npm run verify:pending -- --expire-token  # PL5: fuerza el vencimiento
 *   tsx scripts/verify-pending.ts --token-digest  # uso interno
 */
// Mismo origen de credenciales que `deploy-example.ts`: .env, no sólo el entorno.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROADMAP = 'ROADMAP.md';
const DEPLOY_EXAMPLE = path.resolve('scripts/deploy-example.ts');
const DEPLOY_TIMEOUT_MS = 180_000;
const SCRIPT_PATH = fileURLToPath(import.meta.url);

interface CheckContext {
  /** true sólo con `--expire-token`; escribe en el vault y exige el server parado. */
  expireToken: boolean;
  log: (message: string) => void;
}

interface CheckOutcome {
  summary: string;
  details: string[];
}

interface PendingCheck {
  id: string;
  /** Nombres de variables de entorno necesarias; nunca sus valores. */
  env: string[];
  /** Efectos reales del check, para que nadie lo corra por curiosidad. */
  effects: string;
  run: (context: CheckContext) => Promise<CheckOutcome>;
}

interface PendingEntry {
  phase: string;
  /** Subcadena única de la casilla; el resto del texto puede cambiar. */
  match: string;
  /** Lo que falta para verificar contra el mundo real. */
  requirement: string;
  /** Evidencia existente que no cuenta para la casilla. */
  note?: string;
  check?: PendingCheck;
}

/**
 * Las 29 casillas `[ ]` del roadmap, en el orden en que aparecen.
 * `check` sólo existe cuando hay código que ejecuta el criterio de verdad.
 */
const PENDING_CHECKS: PendingEntry[] = [
  // F5 · SSR, backend y realtime (§3)
  {
    phase: 'F5',
    match: 'Una app SSR de ejemplo se despliega en preview',
    requirement: 'falta un proveedor real de hosting (G3) y el adaptador SSR/Workers (F5A)',
  },
  {
    phase: 'F5',
    match: 'Registro, login, logout y sesión funcionan',
    requirement: 'falta un proveedor real de auth y base para la app publicada (G3)',
  },
  {
    phase: 'F5',
    match: 'Dos usuarios no pueden leer ni modificar',
    requirement: 'falta un proveedor real de auth y base para la app publicada (G3)',
  },
  {
    phase: 'F5',
    match: 'Dos clientes realtime reciben eventos',
    requirement: 'falta un proveedor real de realtime y el adaptador de F5C (G3)',
  },
  {
    phase: 'F5',
    match: 'Rollback y logs funcionan',
    requirement: 'falta un proveedor real de hosting con logs y rollback (G3)',
  },
  {
    phase: 'F5',
    match: 'La app sigue funcionando en local sin cuenta',
    requirement: 'falta la app SSR de ejemplo y su adaptador (F5A, con G3)',
  },
  {
    phase: 'F5',
    match: 'No se publica en producción sin autorización',
    requirement: 'falta un deploy real que pueda pedir (o negar) la autorización (G3)',
  },

  // PL1 · Hosting remoto de estáticos (§4)
  {
    phase: 'PL1',
    match: 'Una app Vite de ejemplo se publica en preview',
    requirement: 'faltan VERCEL_TOKEN y VERCEL_PROJECT_ID (Vercel en pausa hasta G3)',
    note: 'tests con `fetch` simulado en `tests/unit/vercelAdapter.test.ts`',
    check: {
      id: 'pl1-preview',
      env: ['VERCEL_TOKEN', 'VERCEL_PROJECT_ID'],
      effects:
        'ejecuta `npm run deploy:example` (build + release + deployment de preview) y comprueba la URL que imprime',
      run: runPl1Preview,
    },
  },
  {
    phase: 'PL1',
    match: 'Rollback vuelve a la release anterior',
    requirement:
      'no hay comando documentado que haga rollback; los tests con `fetch` simulado no miden los 30 s reales',
    note: 'la medición exige dos deployments de producción reales y todavía no hay recibo de esa corrida',
  },
  {
    phase: 'PL1',
    match: 'El estado sobrevive a reiniciar Commander',
    requirement:
      'no hay comando documentado que reinicie Commander sobre un preview real; leer el estado en otro proceso no prueba el reinicio',
    note: 'requiere un preview desplegado y un reinicio real que anotar en docs/parity/receipts/',
  },

  // PL3 · Backend gestionado (§4)
  {
    phase: 'PL3',
    match: 'Un proyecto nuevo aprovisiona base de datos',
    requirement: 'no hay proveedor de backend elegido (G3); sin adaptador real no se aprovisiona',
    note: 'el doble con `COMMANDER_BACKEND_FAKE=1` no cuenta',
  },
  {
    phase: 'PL3',
    match: 'Las credenciales no aparecen en el HTML',
    requirement: 'no hay proveedor de backend elegido (G3) que emita credenciales reales',
    note: 'el doble con `COMMANDER_BACKEND_FAKE=1` no cuenta',
  },

  // PL4 · Realtime para apps (§4)
  {
    phase: 'PL4',
    match: 'Dos clientes autenticados en la misma sala',
    requirement: 'no hay proveedor realtime real (G3); el adaptador local no cuenta',
    note: '`tests/unit/realtimeTicket.test.ts` y `tests/realtimeEndpoints.test.ts` con el adaptador local',
  },
  {
    phase: 'PL4',
    match: 'Un cliente que no pertenece a la sala',
    requirement: 'no hay proveedor realtime real (G3); el adaptador local no cuenta',
    note: '`tests/unit/realtimeTicket.test.ts` y `tests/realtimeEndpoints.test.ts` con el adaptador local',
  },
  {
    phase: 'PL4',
    match: 'El ticket expira y no se puede reutilizar',
    requirement: 'no hay proveedor realtime real (G3); el adaptador local no cuenta',
    note: '`tests/unit/realtimeTicket.test.ts` y `tests/realtimeEndpoints.test.ts` con el adaptador local',
  },
  {
    phase: 'PL4',
    match: 'Tras reconectar, el cliente recarga el snapshot',
    requirement: 'no hay proveedor realtime real (G3); el adaptador local no cuenta',
    note: '`tests/unit/realtimeTicket.test.ts` y `tests/realtimeEndpoints.test.ts` con el adaptador local',
  },
  {
    phase: 'PL4',
    match: 'Los eventos no se usan como fuente de verdad',
    requirement: 'no hay proveedor realtime real (G3); el adaptador local no cuenta',
    note: '`tests/unit/realtimeTicket.test.ts` con el adaptador local',
  },

  // PL5 · Conectores nativos (§4)
  {
    phase: 'PL5',
    match: 'El token sobrevive a un reinicio',
    requirement: 'falta una GitHub App con «Expire user access tokens» y la cuenta conectada',
    note: '`tests/unit/integrations.test.ts` fija vuelo único y rotación con `fetch` simulado',
    check: {
      id: 'pl5-refresh',
      env: [],
      effects:
        'lee el token del vault, pide dos refrescos concurrentes a GitHub y, con --expire-token, fuerza antes su vencimiento (server parado)',
      run: runPl5Refresh,
    },
  },

  // PL6 · Skills de cuenta y plantillas (§4)
  {
    phase: 'PL6',
    match: 'Una skill instalada en una máquina aparece en otra',
    requirement: 'falta el servicio de cuenta/sync de skills; no existe',
  },
  {
    phase: 'PL6',
    match: 'Se puede usar sin conexión con la última copia',
    requirement: 'falta el servicio de cuenta/sync de skills; no existe',
  },
  {
    phase: 'PL6',
    match: 'Actualizar una skill no duplica archivos',
    requirement: 'falta el servicio de cuenta/sync de skills; no existe',
  },
  {
    phase: 'PL6',
    match: 'Desinstalar borra sólo lo que instaló',
    requirement: 'falta el servicio de cuenta/sync de skills; no existe',
  },
  {
    phase: 'PL6',
    match: 'Una skill con permisos no declarados',
    requirement: 'falta el catálogo/backend de cuenta que apruebe permisos; no existe',
  },
  {
    phase: 'PL6',
    match: 'Una plantilla crea un proyecto que compila',
    requirement: 'falta que las plantillas viajen con la cuenta; el catálogo local no cuenta',
  },

  // PL7 · Workspaces remotos (§4)
  {
    phase: 'PL7',
    match: 'Un trabajo lanzado en la nube sobrevive',
    requirement: 'decisión de producto pendiente: el runner remoto no está aprobado',
  },
  {
    phase: 'PL7',
    match: 'Al reconectar, el usuario ve el estado',
    requirement: 'decisión de producto pendiente: el runner remoto no está aprobado',
  },
  {
    phase: 'PL7',
    match: 'Un workspace no puede leer archivos de otro',
    requirement: 'decisión de producto pendiente: el runner remoto no está aprobado',
  },
  {
    phase: 'PL7',
    match: 'Los secretos se inyectan en el runner',
    requirement: 'decisión de producto pendiente: el runner remoto no está aprobado',
  },
  {
    phase: 'PL7',
    match: 'Se puede cancelar y limpiar un workspace',
    requirement: 'decisión de producto pendiente: el runner remoto no está aprobado',
  },
];

interface PendingRow {
  text: string;
  line: number;
}

function readPendingRows(): PendingRow[] {
  const rows: PendingRow[] = [];
  fs.readFileSync(ROADMAP, 'utf8')
    .split(/\r?\n/)
    .forEach((line, index) => {
      const match = /^- \[ \] (.+)$/.exec(line);
      if (!match) return;
      const text = match[1].trim();
      if (!text) return;
      rows.push({ text, line: index + 1 });
    });
  return rows;
}

/** Devuelve 1 si el registro y el roadmap no cuentan lo mismo. */
function checkRegistryDrift(rows: PendingRow[]): string[] {
  const problems: string[] = [];
  const claimed = new Set<PendingEntry>();

  for (const row of rows) {
    const matches = PENDING_CHECKS.filter((item) => row.text.includes(item.match));
    if (matches.length !== 1) {
      problems.push(
        `ROADMAP.md:${row.line}: la casilla no tiene ${matches.length === 0 ? 'ninguna' : 'más de una'} entrada en el registro: «${row.text.slice(0, 90)}»`
      );
      continue;
    }
    claimed.add(matches[0]);
  }

  for (const entry of PENDING_CHECKS) {
    if (claimed.has(entry)) continue;
    problems.push(
      `registro: «${entry.match}» ya no es una casilla pendiente en ${ROADMAP}; quita la entrada o revisa si se marcó con su recibo`
    );
  }
  return problems;
}

function digest(value?: string): string {
  if (!value) return '—';
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function runChildScript(args: string[]): string {
  // `node --import tsx` evita el shim `.cmd` de Windows y sus comillas con
  // espacios en la ruta; el proceso hijo hereda el entorno y el cwd.
  const result = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT_PATH, ...args], {
    encoding: 'utf8',
    timeout: 120_000,
    cwd: process.cwd(),
  });
  if (result.status !== 0) {
    const detail = String(result.stderr || result.error || '').trim().slice(0, 400);
    throw new Error(`el proceso hijo falló (${result.status}): ${detail || 'sin detalle'}`);
  }
  const line = String(result.stdout || '')
    .split(/\r?\n/)
    .filter((item) => item.trim().startsWith('{'))
    .pop();
  if (!line) throw new Error('el proceso hijo no imprimió JSON');
  return line;
}

/**
 * Ejecuta `npm run deploy:example` (el script documentado) y devuelve su salida.
 * No reimplementa el adaptador: el check usa el mismo camino que un humano.
 */
function runDeployExample(): string {
  const result = spawnSync(process.execPath, ['--import', 'tsx', DEPLOY_EXAMPLE], {
    encoding: 'utf8',
    timeout: DEPLOY_TIMEOUT_MS,
    cwd: process.cwd(),
  });
  const stdout = String(result.stdout || '');
  if (result.status !== 0) {
    const detail = String(result.stderr || result.error || stdout).trim().slice(0, 400);
    throw new Error(`\`npm run deploy:example\` falló (${result.status}): ${detail || 'sin detalle'}`);
  }
  return stdout;
}

/** Comprueba que la URL devuelve HTML y que sus CSS/JS tienen content type. */
async function assertContentTypes(pageUrl: string): Promise<string[]> {
  const details: string[] = [];
  const page = await fetch(pageUrl, { signal: AbortSignal.timeout(20_000) });
  const pageType = String(page.headers.get('content-type') || '');
  if (!page.ok || !pageType.includes('text/html')) {
    throw new Error(`la URL respondió ${page.status} ${pageType || 'sin content type'}`);
  }
  const html = await page.text();
  details.push(`HTML ${page.status} ${pageType}`);

  const refs = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((match) => match[1]);
  const wanted = [
    { ext: '.css', type: /text\/css/i },
    { ext: '.js', type: /(?:java|ecma)script/i },
  ];
  for (const item of wanted) {
    const ref = refs.find((value) => value.split('?')[0].endsWith(item.ext));
    if (!ref) throw new Error(`la página no referencia un ${item.ext}: la release no está completa`);
    const response = await fetch(new URL(ref, pageUrl).toString(), {
      signal: AbortSignal.timeout(20_000),
    });
    const contentType = String(response.headers.get('content-type') || '');
    if (!response.ok || !item.type.test(contentType)) {
      throw new Error(`${ref} respondió ${response.status} ${contentType || 'sin content type'}`);
    }
    details.push(`${ref} ${response.status} ${contentType}`);
  }
  return details;
}

async function runPl1Preview(): Promise<CheckOutcome> {
  const output = runDeployExample();
  const line = output
    .split(/\r?\n/)
    .map((item) => /^(?:Preview|Producción): (\S+)$/.exec(item.trim()))
    .filter((item): item is RegExpExecArray => Boolean(item))
    .pop();
  if (!line) throw new Error('`npm run deploy:example` no imprimió una URL de preview');
  const url = line[1];
  const details = await assertContentTypes(url);
  return {
    summary: `\`npm run deploy:example\` publicó ${url} y carga HTML, CSS y JS con sus content types`,
    details,
  };
}

interface Pl5TokenDigest {
  access: string;
  refresh: string;
  expiresAt: number | null;
}

async function runPl5Refresh(context: CheckContext): Promise<CheckOutcome> {
  const { getToken, saveToken } = await import('../src/integrations/tokenVault');
  const { getAccessToken } = await import('../src/integrations/oauth');

  const token = getToken('github');
  if (!token) {
    throw new Error('no hay token de GitHub en el vault: conecta una GitHub App (no una OAuth App)');
  }
  if (!token.expiresAt) {
    throw new Error(
      'el token no trae expiresAt: falta una GitHub App con «Expire user access tokens» activo'
    );
  }

  const remainingMs = token.expiresAt - Date.now();
  if (remainingMs > 60_000 && !context.expireToken) {
    throw new Error(
      `el token vence en ${Math.round(remainingMs / 1000)} s; corre con --expire-token (server parado) para forzar el refresco`
    );
  }
  context.log(
    remainingMs > 60_000
      ? 'el token no estaba por vencer: se fuerza su vencimiento antes del refresco'
      : 'el token ya vencía: se refresca sin tocarlo'
  );
  if (remainingMs > 60_000) {
    saveToken('github', { ...token, expiresAt: Date.now() - 1_000 });
  }

  const before = getToken('github');
  if (!before) throw new Error('el token desapareció del vault antes del refresco');
  let posts = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/login/oauth/access_token')) posts += 1;
    return realFetch(input, init);
  }) as typeof fetch;

  let first = '';
  let second = '';
  try {
    [first, second] = await Promise.all([getAccessToken('github'), getAccessToken('github')]);
  } finally {
    globalThis.fetch = realFetch;
  }

  const after = getToken('github');
  const rotated = digest(after?.refreshToken) !== digest(before.refreshToken);
  const failures: string[] = [];
  if (posts !== 1) failures.push(`posts=${posts}: las dos llamadas no compartieron un vuelo único`);
  if (first !== second) failures.push('las dos llamadas concurrentes no devolvieron el mismo token');
  if (!rotated) failures.push('GitHub no rotó el refresh token en el refresco');
  if (!after?.expiresAt || after.expiresAt <= Date.now()) {
    failures.push('el token refrescado no trae una expiración futura');
  }

  const child = JSON.parse(runChildScript(['--token-digest'])) as Pl5TokenDigest;
  if (child.access !== digest(after?.accessToken)) {
    failures.push('otro proceso no ve el mismo access token: el vault no persistió el refresco');
  }
  if (failures.length > 0) throw new Error(failures.join('; '));

  return {
    summary: `un POST para dos refrescos, mismo token y refresh rotado; otro proceso lee el token guardado`,
    details: [
      `posts ${posts}`,
      `access ${digest(after?.accessToken)} · refresh ${digest(after?.refreshToken)}`,
      `expira en ${Math.round(((after?.expiresAt ?? 0) - Date.now()) / 60_000)} min`,
      `antes access ${digest(before.accessToken)} · refresh ${digest(before.refreshToken)}`,
    ],
  };
}

function printTokenDigest(): void {
  void (async () => {
    const { getToken } = await import('../src/integrations/tokenVault');
    const token = getToken('github');
    const digestOrNull = (value?: string): string | null =>
      value ? crypto.createHash('sha256').update(value).digest('hex').slice(0, 12) : null;
    console.log(
      JSON.stringify({
        access: digestOrNull(token?.accessToken),
        refresh: digestOrNull(token?.refreshToken),
        expiresAt: token?.expiresAt ?? null,
      })
    );
  })().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

function main(): void {
  const args = process.argv.slice(2);
  if (args[0] === '--token-digest') {
    printTokenDigest();
    return;
  }

  const run = args.includes('--run');
  const json = args.includes('--json');
  const expireToken = args.includes('--expire-token');
  if (expireToken && !run) {
    console.error('[check:pending] --expire-token sólo tiene sentido con --run');
    process.exitCode = 2;
    return;
  }

  const rows = readPendingRows();
  const problems = checkRegistryDrift(rows);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[check:pending] ${problem}`);
    console.error(
      '\n[check:pending] agrega o quita la entrada en scripts/verify-pending.ts; no marques la casilla sin su recibo.'
    );
    process.exitCode = 1;
    return;
  }

  void (async () => {
    const results: Array<{
      phase: string;
      text: string;
      /** `lista` es un check con credenciales pero sin `--run`. */
      kind: 'verificada' | 'lista' | 'bloqueada' | 'manual';
      requirement: string;
      /** Variables de entorno ausentes cuando está bloqueada por credenciales. */
      missing?: string[];
      summary?: string;
      details?: string[];
      failure?: string;
    }> = [];

    for (const row of rows) {
      const entry = PENDING_CHECKS.find((item) => row.text.includes(item.match));
      if (!entry) continue;
      const base = { phase: entry.phase, text: row.text, requirement: entry.requirement };

      if (!entry.check) {
        results.push({ ...base, kind: 'manual' });
        continue;
      }
      const missing = entry.check.env.filter((name) => !String(process.env[name] || '').trim());
      if (missing.length > 0) {
        results.push({ ...base, kind: 'bloqueada', missing });
        continue;
      }
      if (!run) {
        results.push({ ...base, kind: 'lista', requirement: entry.check.effects });
        continue;
      }

      try {
        const outcome = await entry.check.run({
          expireToken,
          log: (message) => console.log(`  ${message}`),
        });
        results.push({ ...base, kind: 'verificada', ...outcome });
      } catch (error) {
        results.push({
          ...base,
          kind: 'bloqueada',
          failure: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const failures = results.filter((item) => item.failure);
    const summary = {
      pending: rows.length,
      entries: PENDING_CHECKS.length,
      verified: results.filter((item) => item.kind === 'verificada').length,
      ready: results.filter((item) => item.kind === 'lista').length,
      blocked: results.filter((item) => item.kind === 'bloqueada').length,
      manual: results.filter((item) => item.kind === 'manual').length,
    };

    if (json) {
      console.log(JSON.stringify({ summary, pending: results }, null, 2));
    } else {
      console.log(
        `[check:pending] ${summary.pending} casilla(s) sin marcar · ${summary.entries} entrada(s) en el registro`
      );
      for (const item of results) {
        if (item.failure) {
          console.log(`  ${item.phase.padEnd(4)} falló      ${item.requirement}`);
          console.log(`            ${item.failure}`);
        } else if (item.kind === 'verificada') {
          console.log(`  ${item.phase.padEnd(4)} verificada ${item.summary}`);
          for (const detail of item.details ?? []) console.log(`            ${detail}`);
        } else if (item.kind === 'lista') {
          console.log(`  ${item.phase.padEnd(4)} lista      ${item.requirement}`);
        } else if (item.kind === 'bloqueada') {
          console.log(`  ${item.phase.padEnd(4)} bloqueada  ${item.requirement}`);
        } else {
          console.log(`  ${item.phase.padEnd(4)} manual     ${item.requirement}`);
        }
      }
      console.log(
        `\nResumen: ${summary.verified} verificada(s), ${summary.ready} lista(s) sin correr, ${summary.blocked} bloqueada(s), ${summary.manual} sin check.`
      );
      console.log(
        'El roadmap no cambia: una casilla se marca con su recibo en docs/parity/receipts/, nunca desde este script.'
      );
    }

    if (failures.length > 0) process.exitCode = 1;
  })().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

main();
