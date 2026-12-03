/**
 * Los workflows son el tercer código del repo que ningún compilador mira: `tsc`
 * no ve YAML y los tests de `scripts/` sólo cubren las funciones puras. Un `if:`
 * cambiado de sitio no rompe nada hasta que el lunes llega un issue que nunca se
 * cierra, o una corrida en verde cierra uno sin haber medido la cadena.
 *
 * Aquí se fijan las guardas —qué outcome abre, qué outcome cierra y cuándo no se
 * hace nada— y el acoplamiento con el script: el prefijo del título y los nombres
 * `issue.md` / `cierre.md` están escritos en dos sitios, y si uno cambia sin el
 * otro el workflow deja de publicar en silencio.
 *
 * Se lee la estructura, no el texto literal: los comentarios cambian a menudo y
 * no son contrato. Los bloques se extraen por indentación (2 espacios = job,
 * 6 = paso), que es la forma de saber a qué job pertenece una línea sin añadir un
 * parser de YAML como dependencia.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WATCH = '.github/workflows/audit-watch.yml';
const CI = '.github/workflows/tests.yml';
const RELEASE = '.github/workflows/release.yml';
const PAGES = '.github/workflows/pages.yml';

/**
 * Lee texto del repo con los saltos de línea normalizados.
 *
 * Estas pruebas fijan la estructura de los workflows con expresiones que cruzan
 * líneas (`workflow_dispatch:\n  inputs:`). Un checkout con `core.autocrlf=true`
 * —el de Windows por defecto— entrega `\r\n`, así que sin normalizar el mismo
 * YAML pasaba o fallaba según la configuración de git de quien corriera la suite.
 */
const leer = (rel: string): string =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n');

/** Cuerpo de un job de primer nivel, sin la línea del nombre. */
function jobDe(yml: string, nombre: string): string {
  const lineas = yml.split('\n');
  const inicio = lineas.indexOf(`  ${nombre}:`);
  assert.ok(inicio >= 0, `falta el job \`${nombre}\``);
  let fin = lineas.length;
  for (let i = inicio + 1; i < lineas.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:/.test(lineas[i])) {
      fin = i;
      break;
    }
  }
  return lineas.slice(inicio + 1, fin).join('\n');
}

/** Pasos de un job, en orden: cada uno empieza con `      - `. */
function pasosDe(job: string): string[] {
  const pasos: string[] = [];
  for (const linea of job.split('\n')) {
    if (/^ {6}- /.test(linea)) pasos.push(linea.slice(8));
    else if (pasos.length > 0) pasos[pasos.length - 1] += `\n${linea}`;
  }
  return pasos;
}

/**
 * El único paso que contiene todos los marcadores. Falla si hay cero (el paso
 * desapareció) o más de uno (la guarda quedó ambigua: no se sabe cuál manda).
 */
function pasoCon(pasos: string[], ...marcadores: string[]): string {
  const encontrados = pasos.filter((p) => marcadores.every((m) => p.includes(m)));
  assert.equal(
    encontrados.length,
    1,
    `esperaba un solo paso con ${marcadores.map((m) => `«${m}»`).join(', ')}, hay ${encontrados.length}`
  );
  return encontrados[0];
}

/**
 * Comandos de un paso, en orden: la línea `run:` o cada línea de un bloque
 * `run: |`. El bloque se reconoce por indentación (8 espacios el `run: |`,
 * 10 el contenido) para no confundir un comentario con el comando.
 */
function comandosDe(paso: string): string[] {
  const comandos: string[] = [];
  let bloque = false;
  for (const linea of paso.split('\n')) {
    if (/^ {8}run: \|$/.test(linea)) {
      bloque = true;
      continue;
    }
    if (bloque) {
      if (/^ {10}\S/.test(linea)) {
        comandos.push(linea.trim());
        continue;
      }
      bloque = false;
    }
    const recortada = linea.trim();
    if (/^ {8}run: \S/.test(linea)) comandos.push(recortada.slice('run: '.length));
  }
  return comandos;
}

/**
 * Igual que la comparación por línea del `run:`: el comando base identifica al
 * paso aunque agregue argumentos (`-- --reporter=json …`), y `npm run test:node`
 * no cae en `npm run test` porque se compara la línea completa.
 */
function esComando(paso: string, comando: string): boolean {
  return comandosDe(paso).some((c) => c === comando || c.startsWith(`${comando} --`));
}

const watch = leer(WATCH);
const ci = leer(CI);
const release = leer(RELEASE);
const guion = leer('scripts/audit-watch.ts');
const guionProd = leer('scripts/audit-prod.ts');

test('audit-watch: el semanal audita y el de prueba no', () => {
  assert.match(watch, /cron: '0 6 \* \* 1'/, 'sigue siendo semanal');
  assert.match(watch, /^\s{2}contents: read$/m, 'permiso de lectura');
  assert.match(watch, /^\s{2}issues: write$/m, 'sin issues: write no puede abrir ni cerrar');

  assert.match(
    watch,
    /workflow_dispatch:\n\s+inputs:\n\s+self_test:\n\s+description:.*\n\s+type: boolean\n\s+default: false/,
    'el modo de prueba es un input booleano apagado por defecto'
  );

  const prueba = jobDe(watch, 'self-test');
  const audit = jobDe(watch, 'full-audit');

  // Los dos jobs se excluyen: si ambos corrieran, una prueba ensuciaría el gate
  // semanal y una corrida real haría el trabajo dos veces.
  assert.match(prueba, /if:\s*\$\{\{\s*inputs\.self_test == true\s*\}\}/, 'el de prueba sólo con el input');
  assert.match(audit, /if:\s*\$\{\{\s*inputs\.self_test != true\s*\}\}/, 'el semanal sólo sin el input');

  const pasosPrueba = pasosDe(prueba);
  assert.equal(pasosPrueba.length, 1, 'la prueba es un solo paso');
  assert.ok(!prueba.includes('actions/checkout'), 'la prueba no necesita el repo');
  assert.ok(!/\bnpm\b/.test(prueba), 'la prueba no audita: nada de npm');
  assert.ok(!prueba.includes('audit-watch.ts'), 'la prueba no corre el vigilante');

  const vigilante = pasoCon(pasosDe(audit), 'id: watch');
  assert.ok(vigilante.includes('continue-on-error: true'), 'seguir en rojo pero sin abortar el informe');
  assert.ok(vigilante.includes('npx tsx scripts/audit-watch.ts'), 'corre el vigilante');
  assert.ok(vigilante.includes('AUDIT_WATCH_ISSUE_DIR'), 'deja el informe donde el workflow lo recoge');
});

test('audit-watch: cada outcome tiene una sola acción y el verde parcial no actúa', () => {
  const pasos = pasosDe(jobDe(watch, 'full-audit'));

  const abre = pasoCon(pasos, 'gh issue create');
  assert.ok(abre.includes("steps.watch.outcome == 'failure'"), 'sólo un rojo abre o comenta el issue');
  assert.ok(abre.includes('! -f "$DIR/issue.md"'), 'sin informe no hay issue');
  assert.ok(abre.includes('issue.title'), 'el título lo pone el script');

  const cierra = pasoCon(pasos, 'gh issue close');
  assert.ok(cierra.includes("steps.watch.outcome == 'success'"), 'el cierre va por el camino verde');
  assert.ok(cierra.includes('cierre.md'), 'el verde sólo cierra con el archivo que exige veredicto completo');
  assert.ok(cierra.includes('! -f "$DIR/cierre.md"'), 'sin `cierre.md` no se cierra nada');
  // Un verde no puede publicar: si el cierre leyera `issue.md`, un registry
  // parcial (que no escribe informe) y un veredicto accionable se confundirían.
  assert.ok(!cierra.includes('issue.md'), 'el cierre no lee el informe de acción');

  const rojo = pasoCon(pasos, '::error::El audit completo');
  assert.ok(rojo.includes("steps.watch.outcome == 'failure'"), 'el rojo del job sigue la señal del vigilante');
  assert.ok(/exit 1\s*$/.test(rojo.trim()), 'el paso de rojo termina en 1');
});

test('audit-watch: el prefijo y los nombres de archivo son los del script', () => {
  const prefijo = guion.match(/PREFIJO_TITULO = '([^']+)'/)?.[1];
  const archivoIssue = guion.match(/ARCHIVO_ISSUE = '([^']+)'/)?.[1];
  const archivoCierre = guion.match(/ARCHIVO_CIERRE = '([^']+)'/)?.[1];
  assert.ok(prefijo && archivoIssue && archivoCierre, 'el script sigue exportando las tres constantes');

  // Renombrar una constante sin tocar el YAML deja el workflow mirando un
  // archivo o un título que ya no existen, y eso no falla: simplemente no pasa nada.
  const filtros = watch.match(new RegExp(`startswith\\("${prefijo}"\\)`, 'g')) ?? [];
  assert.equal(filtros.length, 2, 'los dos pasos que buscan el issue usan el prefijo del script');
  assert.ok(watch.includes(`$DIR/${archivoIssue}`), `el paso de acción espera ${archivoIssue}`);
  assert.ok(watch.includes(`$DIR/${archivoCierre}`), `el paso de cierre espera ${archivoCierre}`);
});

test('audit-watch: la corrida de prueba no se confunde con el issue real', () => {
  const titulo = pasosDe(jobDe(watch, 'self-test'))[0].match(/--title "([^"]+)"/)?.[1];
  const prefijo = guion.match(/PREFIJO_TITULO = '([^']+)'/)?.[1];
  assert.ok(titulo, 'la prueba crea el issue con un título');
  assert.ok(prefijo, 'prefijo del script');
  // Si el título cayera bajo el prefijo, una corrida real lo tomaría por su
  // issue abierto y le comentaría el informe encima.
  assert.ok(!titulo.startsWith(prefijo), `el título no puede empezar por «${prefijo}»: ${titulo}`);
});

test('audit-watch: la prueba ejercita crear, comentar, cerrar y verificar', () => {
  const paso = pasosDe(jobDe(watch, 'self-test'))[0];
  assert.ok(paso.includes('GH_TOKEN: ${{ github.token }}'), 'usa el mismo token que la corrida real');
  assert.ok(paso.includes('gh issue create'), 'abre el issue de mentira');
  assert.ok(paso.includes('gh issue comment'), 'comenta como el camino real');
  assert.ok(paso.includes('gh issue close') && paso.includes('--reason completed'), 'cierra como el camino real');
  // Salir 0 al cerrar no prueba que cerró: se lee el estado.
  assert.ok(paso.includes('gh issue view') && paso.includes('CLOSED'), 'verifica el estado, no el código de salida');
});

test('CI: el gate de producción va antes del lint y node:test antes de Vitest', () => {
  assert.match(ci, /push:\n\s+branches: \[main, develop\]/, 'push en main y develop');
  // El trigger de PR no filtra por rama base: con `branches: [main]` un PR
  // apilado —cuya base es otra rama del stack— no veía ni un check, y el único
  // CI que veía ese código era el del fondo del stack.
  assert.match(ci, /pull_request:\n\s+types: \[/, 'el trigger de PR acepta cualquier base');
  assert.ok(
    !/pull_request:\n\s+branches:/.test(ci),
    'el trigger de PR no vuelve a limitarse a una rama base'
  );

  const pasos = pasosDe(jobDe(ci, 'lint-and-test'));
  // Comparación exacta del `run:`: `npm run test:node` contiene `npm run test`
  // como subcadena, y con `includes` los dos pasos caían en el mismo índice.
  // Un paso puede agregar argumentos al script (`-- --reporter=json …`): el
  // comando base lo sigue identificando. `npm run test:node` no cae en
  // `npm run test` porque la comparación es por línea completa, no por prefijo
  // suelto.
  const posicion = (comando: string) => {
    const i = pasos.findIndex((p) => esComando(p, comando));
    assert.ok(i >= 0, `falta el paso «${comando}»`);
    return i;
  };

  // El workflow separa ESLint del check de reglas contra la rama base; el
  // contrato es que el lint vaya después del audit y antes del typecheck.
  const lintIndex = pasos.findIndex((p) =>
    p.split('\n').some((l) => ['run: npm run lint', 'run: npx eslint src'].includes(l.trim()))
  );
  assert.ok(lintIndex >= 0, 'falta el paso de lint');

  const orden = [
    'npm run check:index',
    'npx tsx scripts/audit-prod.ts',
  ].map(posicion).concat(lintIndex, [
    'npm run typecheck',
    'npm run test:node',
    'npm run test',
  ].map(posicion));

  // El comentario del workflow dice por qué: el índice barato primero, y
  // node:test antes de Vitest porque en Actions un paso que falla aborta los
  // siguientes. Invertirlos esconde la suite de node.
  for (let i = 1; i < orden.length; i++) {
    assert.ok(orden[i] > orden[i - 1], `el paso ${i + 1} debe ir después del ${i}: ${orden.join(', ')}`);
  }
});

test('CI: el gate audita producción, no la cadena de tooling', () => {
  const gate = pasosDe(jobDe(ci, 'lint-and-test')).find((p) => p.includes('audit-prod.ts'));
  assert.ok(gate, 'el paso del gate existe');
  // El gate completo no puede estar en cero (ver README § Dependencias y
  // auditoría); si alguien le quita el `--omit=dev` el CI se vuelve rojo para
  // siempre y se acaba ignorando.
  assert.match(guionProd, /'--omit=dev'/, 'audit-prod.ts sigue auditando sólo producción');
  assert.match(guionProd, /'--audit-level=low'/, 'umbral explícito, no el de npm por defecto');
});

test('Release: el tag debe coincidir con package.json antes del draft', () => {
  const pasos = pasosDe(jobDe(release, 'verify'));
  const version = pasoCon(
    pasos,
    'GITHUB_REF_NAME',
    "require('./package.json').version",
    'v$version'
  );

  // Un tag con otra versión publicaría artefactos que no corresponden al
  // paquete. Se corta antes de las otras guardas y de gastar los tres runners.
  assert.match(
    version,
    /if: startsWith\(github\.ref, 'refs\/tags\/'\)/,
    'la comprobación sólo aplica a tags'
  );
  assert.ok(
    version.includes('if [[ ! "$tag" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then'),
    'exige el formato vX.Y.Z'
  );
  assert.ok(
    version.includes('if [ "$tag" != "v$version" ]; then'),
    'compara el tag con la versión exacta de package.json'
  );
  assert.equal(
    (version.match(/^\s+exit 1$/gm) ?? []).length,
    2,
    'los dos rechazos cortan el gate con exit 1'
  );

  // El formato se prueba sobre su propia expresión, no sobre una copia: si el
  // regex del workflow cambia, estas expectativas lo siguen.
  const fuente = version.match(/=~ (\^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$)/)?.[1];
  assert.ok(fuente, 'el paso conserva una expresión de formato reconocible');
  const formato = new RegExp(fuente);
  for (const tag of ['v0.0.0', 'v2.5.1', 'v10.20.30']) {
    assert.ok(formato.test(tag), `${tag} debe aceptarse`);
  }
  for (const tag of ['2.5.1', 'v2.5', 'v2.5.1-beta', 'v2.5.1.0']) {
    assert.ok(!formato.test(tag), `${tag} debe rechazarse`);
  }

  const indice = (marcador: string) => {
    const i = pasos.findIndex((p) => p.includes(marcador));
    assert.ok(i >= 0, `falta el paso con «${marcador}»`);
    return i;
  };
  const versionIndex = pasos.indexOf(version);
  assert.ok(
    versionIndex < indice('Verificar que el commit está en main') &&
      versionIndex < indice('Verificar CI verde del commit'),
    'la versión se comprueba antes que main y que CI'
  );

  // El draft es el último paso que podría publicar: sin `needs: verify` una
  // regresión podría construir y subir artefactos aunque la versión no coincida.
  const build = jobDe(release, 'build-release');
  assert.match(build, /needs: verify/, 'el build espera al gate');
  const publica = pasoCon(pasosDe(build), 'softprops/action-gh-release@');
  assert.match(publica, /draft: true/, 'la release sigue saliendo como borrador');
});

test('CI: no hay un job de build aparte y nada cuelga de él', () => {
  // `npm run build` es sólo el `vite build`: `package` (paso `Build web`) y
  // `e2e` ya lo corren cada uno con lo que necesitan (24s medidos en #290), así
  // que un job aparte costaba un `npm ci` y 2m10s de runner por corrida sin
  // adelantar el camino crítico, que es el `e2e`.
  assert.ok(!/^ {2}build:/m.test(ci), 'no queda un job `build` duplicado');
  assert.ok(!ci.includes('needs: build'), 'ningún job espera un build que ya no existe');
  for (const job of ['package', 'e2e']) {
    assert.ok(
      pasosDe(jobDe(ci, job)).some((paso) => paso.includes('npm run build')),
      `\`${job}\` construye la UI por su cuenta`
    );
  }
  assert.match(jobDe(ci, 'e2e'), /needs: lint-and-test/, 'el e2e espera los tests');
  // Sin job que lo consuma, un artifact `dist` sólo gastaría almacenamiento y
  // sugeriría un acoplamiento que no existe.
  assert.ok(!ci.includes('name: dist'), 'ningún job sube un artifact dist');
  // Los navegadores son el paso más caro del job: con el cache atado al
  // lockfile, una subida de Playwright lo invalida y el paso vuelve a instalar.
  const pasosE2E = pasosDe(jobDe(ci, 'e2e'));
  const restore = pasosE2E.find((p) => p.includes('actions/cache/restore@'));
  const save = pasosE2E.find((p) => p.includes('actions/cache/save@'));
  assert.ok(restore && save, 'el e2e restaura y guarda el cache de navegadores');
  for (const paso of [restore, save]) {
    assert.ok(
      paso.includes("hashFiles('package-lock.json')") && paso.includes('ms-playwright'),
      'la clave sigue al lockfile y guarda la carpeta de navegadores'
    );
  }
  // El post de `actions/cache` no corre si un paso anterior falló: #290 quedó
  // rojo en el gate y no guardó nada. El save va aparte y con `always()`.
  assert.ok(save.includes('if: always()'), 'el save corre aunque el run esté en rojo');
  assert.ok(
    save.includes("steps.playwright-install.outcome == 'success'"),
    'no se guarda una instalación a medias'
  );
  const instala = pasosE2E.find((p) => p.includes('npx playwright install --with-deps'));
  assert.ok(
    instala?.includes('chromium firefox'),
    'se instalan los mismos dos motores de siempre'
  );
  // Lo caro se paga una vez por stack, no una por nivel: build, package y e2e
  // corren en los PRs contra `main` (y en `push`), no en los PRs apilados. Sin
  // esta guarda, correr CI en cada nivel del stack multiplica minutos de runner.
  for (const job of ['package', 'e2e']) {
    assert.match(
      jobDe(ci, job),
      /if: github\.event_name != 'pull_request' \|\| github\.base_ref == 'main'/,
      `\`${job}\` sólo corre en PRs contra \`main\``
    );
  }
});

test('CI: cada job acota su tiempo en el runner', () => {
  // Sin `timeout-minutes` el default son 360 min: un preview o un merge colgado
  // se paga en horas de runner Windows. Los topes son holgados a propósito
  // (≥4x lo medido en #289): la idea es cortar un cuelgue, no fallar por lento.
  const topes: Record<string, number> = {
    'lint-and-test': 20,
    logic: 15,
    package: 15,
    e2e: 30,
  };
  for (const [job, esperado] of Object.entries(topes)) {
    const declarado = jobDe(ci, job).match(/^ {4}timeout-minutes: (\d+)$/m);
    assert.ok(declarado, `\`${job}\` declara timeout-minutes`);
    assert.equal(
      Number(declarado[1]),
      esperado,
      `\`${job}\` acota el runner a ${esperado} min`
    );
  }
});

test('CI: el job de lógica corre sólo el proyecto node y en paralelo', () => {
  const job = jobDe(ci, 'logic');
  const pasos = pasosDe(job);
  // Los argumentos del reporter no cambian qué corre: el script sigue siendo
  // `test:logic`, con su `--project node` dentro.
  const esRun = esComando;

  const logica = pasos.find((p) => esRun(p, 'npm run test:logic'));
  assert.ok(logica, 'el job de lógica corre `npm run test:logic`');
  // Sin el reporte JSON el resumen del job no tendría qué contar.
  assert.ok(
    logica.includes('--reporter=json') && logica.includes('--outputFile'),
    'el job de lógica deja el reporte JSON para el resumen'
  );
  // El flag es lo único que lo separa de la suite completa: sin él vuelve a
  // levantar jsdom y deja de ser el feedback rápido que justifica el job.
  assert.match(
    leer('package.json'),
    /"test:logic": "vitest run --project node"/,
    'test:logic sigue limitado al proyecto node'
  );
  // Con `needs` arrancaría cuando `lint-and-test` termine, que es justo lo que
  // el job evita.
  assert.ok(!job.includes('needs:'), 'corre en paralelo, sin `needs`');
  assert.ok(
    !pasos.some((p) => esRun(p, 'npm run test')),
    'no corre la suite completa: para eso ya está lint-and-test'
  );
});

test('los workflows no invocan scripts ni ficheros que no existan', () => {
  const pkg = JSON.parse(leer('package.json')) as { scripts: Record<string, string> };

  for (const [nombre, yml] of [
    ['audit-watch.yml', watch],
    ['tests.yml', ci],
  ] as const) {
    for (const [, script] of yml.matchAll(/npm run ([A-Za-z0-9:_.-]+)/g)) {
      assert.ok(pkg.scripts[script], `${nombre} llama a \`npm run ${script}\`, que no está en package.json`);
    }
    for (const [, fichero] of yml.matchAll(/npx tsx ([A-Za-z0-9:_.\-/]+\.ts)/g)) {
      assert.ok(fs.existsSync(fichero), `${nombre} ejecuta ${fichero}, que no existe`);
    }
  }
});

test('CI: una guardia construye y empaqueta el CLI', () => {
  const pasos = pasosDe(jobDe(ci, 'lint-and-test'));
  const esRun = (paso: string, comando: string) =>
    paso.split('\n').some((l) => l.trim() === `run: ${comando}`);

  // `prepack` construye el bundle, pero sin un job que empaquete nadie lo
  // ejecuta: el `bin`, `files` o el banner podían romperse en silencio. El
  // guardián construye la UI antes de `npm pack`; un `build:cli` separado
  // fallaría en un checkout limpio porque todavía no existe `dist/`.
  const pack = pasos.findIndex((p) => esRun(p, 'npm run check:cli-package'));
  assert.ok(pack >= 0, 'falta el paso que construye, empaqueta y prueba el CLI');

  // El script es el que mide: si se vacía, el job queda verde sin comprobar nada.
  const guion = leer('scripts/check-cli-package.mjs');
  assert.match(guion, /npm\(\['run', 'build'\]\)/, 'el guardián construye la UI antes de empacar');
  assert.match(guion, /'pack'/, 'el script corre npm pack');
  assert.match(guion, /cli-dist\/commander\.mjs/, 'comprueba el bundle en el tarball');
  assert.match(guion, /--version/, 'ejecuta el bundle empaquetado');
});
test('CI: el paquete de Electron se arma y se revisa su contenido', () => {
  const pasos = pasosDe(jobDe(ci, 'package'));
  const esRun = (paso: string, comando: string) =>
    paso.split('\n').some((l: string) => l.trim() === `run: ${comando}`);

  // El job empaquetaba con electron-builder a mano: si el script o el flag
  // cambian, el CI dejaría de medir lo que corre un humano.
  const empaqueta = pasos.findIndex((p) => esRun(p, 'npm run build:electron -- --dir --x64'));
  const revisa = pasos.findIndex((p) => esRun(p, 'npm run check:electron-package'));
  assert.ok(empaqueta >= 0, 'falta el paso que corre `npm run build:electron -- --dir`');
  assert.ok(revisa >= 0, 'falta el paso que revisa el contenido del paquete');
  assert.ok(revisa > empaqueta, 'el contenido se revisa después de empaquetar');

  // El e2e del paquete mide el arranque real (puerto preferido reusado y
  // caída a uno libre): sin este paso sólo se ejercita en una máquina de
  // desarrollo, que es justo lo que el puerto propio vino a dejar de depender.
  const e2ePaquete = pasos.findIndex((p) => esRun(p, 'npm run test:electron'));
  assert.ok(e2ePaquete >= 0, 'falta el paso que corre `npm run test:electron`');
  assert.ok(e2ePaquete > revisa, 'el e2e del paquete corre después de empaquetar');

  // Sin estas rutas el script queda verde mirando cualquier cosa.
  const guion = leer('scripts/check-electron-package.mjs');
  assert.match(guion, /node-pty/, 'exige node-pty en extraResources');
  assert.match(guion, /server\.cjs/, 'exige server.cjs en resources');
  assert.match(guion, /app\.asar/, 'exige el asar');
});
test('Pages: publica docs/ con los permisos mínimos', () => {
  const yml = leer(PAGES);
  const job = jobDe(yml, 'deploy');
  const pasos = pasosDe(job);

  // Sin el trigger, un cambio en el roadmap no llega nunca al sitio; y sin
  // `docs/**` en `paths` se redespliega por commits que no lo tocan.
  assert.match(yml, /^on:/m, 'declara el trigger');
  assert.match(yml, /workflow_dispatch:/, 'se puede publicar a mano');
  assert.match(yml, /^\s{2}push:/m, 'se dispara con push');
  assert.match(yml, /branches: \[main\]/, 'sólo desde main');
  assert.match(yml, /paths:\n(?:\s+- [^\n]+\n)*\s+- 'docs\/\*\*'/, 'los cambios en docs/** lo disparan');

  // Exacto, no «contiene»: un `contents: write` de más es un permiso que nadie
  // pidió, y el token de este job sólo necesita escribir el deployment.
  const permisos = (yml.match(/\npermissions:\n((?: {2}[^\n]+\n)+)/)?.[1] ?? '')
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  assert.deepEqual(permisos, ['contents: read', 'pages: write', 'id-token: write']);

  // Lo que se publica es la carpeta, sin build: el roadmap es HTML autocontenido
  // y si mañana se sube otro directorio el sitio queda vacío.
  const indice = (marcador: string) => {
    const i = pasos.findIndex((p) => p.includes(marcador));
    assert.ok(i >= 0, `falta el paso con ${marcador}`);
    return i;
  };
  const configura = indice('actions/configure-pages');
  const sube = indice('actions/upload-pages-artifact');
  const publica = indice('actions/deploy-pages');

  assert.ok(configura < sube && sube < publica, 'configura, sube y publica en ese orden');
  assert.match(pasos[sube], /path: docs/, 'sube docs/');

  // #18: `deploy-pages` consultó el artifact 18 ms después de que el upload lo
  // finalizara y la API todavía no lo veía ("Found 0 artifact(s)"). El deploy
  // no reintenta esa consulta, así que el run queda en rojo y el sitio sirve la
  // versión anterior. La espera consulta la misma API antes de publicar.
  const espera = pasos.findIndex((p) => p.includes('/artifacts') && p.includes('github.run_id'));
  assert.ok(espera >= 0, 'falta el paso que espera al artifact antes de publicar');
  assert.ok(espera > sube && espera < publica, 'la espera va entre subir y publicar');

  const esperando = pasos[espera];
  assert.match(esperando, /name=github-pages/, 'busca el artifact que sube upload-pages-artifact');
  assert.ok(
    !/^ {8}name:/m.test(pasos[sube]),
    'el upload conserva el nombre por defecto (`github-pages`): si lo renombra, la espera mira otro artifact'
  );
  assert.ok(esperando.includes('GH_TOKEN'), 'la consulta va autenticada');
  assert.match(esperando, /for i in \$\(seq 1 \d+\); do/, 'la espera es acotada, no un sleep fijo');
  assert.ok(esperando.includes('sleep 2'), 'reintenta sin martillar la API');
  assert.match(esperando, /exit 0/, 'sale en cuanto lo ve');
  assert.match(esperando, /::error::/, 'si no aparece, deja el motivo en el log');
  assert.match(esperando, /exit 1\s*$/m, 'y corta en rojo en vez de publicar a ciegas');
  // La primera corrida tiene que poder habilitar Pages: sin esto devuelve 404.
  assert.match(pasos[configura], /enablement: true/, 'habilita Pages si no lo está');
  assert.match(job, /url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/, 'el job expone la URL publicada');
});

test('CI: la firma de los commits se revisa con historia completa', () => {
  const job = jobDe(ci, 'lint-and-test');
  const pasos = pasosDe(job);
  const paso = pasos.find((p) =>
    p.split('\n').some((l) => l.trim() === 'run: npm run check:commit-signature')
  );
  assert.ok(paso, 'falta el paso que revisa la firma de los commits');
  // Sin historia completa el script no ve los commits viejos y pasaría en falso.
  assert.match(job, /fetch-depth: 0/, 'el job trae la historia completa');

  // El hook local es la primera barrera, pero se saltea con --no-verify: por
  // eso el paso de CI existe y por eso esto se comprueba junto.
  assert.ok(fs.existsSync('.husky/commit-msg'), 'existe el hook commit-msg');
  assert.match(
    leer('.husky/commit-msg'),
    /check:commit-signature/
    , 'el hook corre el mismo script'
  );
  assert.match(leer('scripts/check-commit-signature.ts'), /co-authored-by/i, 'el script mira co-autoría');
});

test('CI: cada suite deja sus conteos en el resumen del job', () => {
  const pasos = pasosDe(jobDe(ci, 'lint-and-test'));
  const delJob = (job: string[]) => (modo: string) => {
    const encontrados = job.filter((p) =>
      p.split('\n').some((l) => {
        const linea = l.trim();
        return (
          linea === `run: npm run ci:summary -- ${modo}` ||
          linea.startsWith(`run: npm run ci:summary -- ${modo} --`)
        );
      })
    );
    assert.equal(encontrados.length, 1, `esperaba un solo paso «ci:summary -- ${modo}»`);
    // Sin `always()` el resumen desaparece justo cuando la suite falla, que es
    // cuando sus conteos importan.
    assert.ok(encontrados[0].includes('if: always()'), `«${modo}» resume también en rojo`);
    return encontrados[0];
  };

  // El resumen no inventa nada: lee el reporte que deja cada suite. Si el paso
  // deja de escribirlo, la tabla queda vacía y nadie se entera.
  const nodeTest = pasos.find((p) => p.split('\n').some((l) => l.trim() === 'run: npm run test:node'));
  assert.ok(nodeTest?.includes('TEST_NODE_JUNIT'), 'node:test deja el reporte JUnit');
  const vitest = pasos.find((p) => esComando(p, 'npm run test'));
  assert.ok(
    vitest?.includes('--reporter=json') && vitest.includes('--outputFile'),
    'Vitest deja el reporte JSON'
  );

  delJob(pasos)('node-test');
  delJob(pasos)('vitest');
  const logica = delJob(pasosDe(jobDe(ci, 'logic')))('vitest');
  // Ese job sólo corre el proyecto node: con el rótulo por defecto se
  // confundiría con la suite completa que corre en `lint-and-test`.
  assert.ok(
    logica.includes('--title "Tests (Vitest, lógica)"'),
    'el resumen de lógica se rotula distinto del completo'
  );
  delJob(pasosDe(jobDe(ci, 'e2e')))('e2e');

  assert.match(
    leer('scripts/ci-summary.ts'),
    /GITHUB_STEP_SUMMARY/,
    'el script escribe en el archivo que Actions muestra como resumen'
  );
});

test('CI: un Vitest en rojo deja su informe como artefacto', () => {
  // El log del paso no se puede leer sin sesión en el repo: un `exit code 1`
  // sin test nombrado no dice qué rompió. El informe JSON y la salida del
  // reporter tienen que sobrevivir a la corrida.
  for (const [job, comando] of [
    ['lint-and-test', 'npm run test'],
    ['logic', 'npm run test:logic'],
  ] as const) {
    const pasos = pasosDe(jobDe(ci, job));
    const vitest = pasos.filter((p) => esComando(p, comando));
    assert.equal(vitest.length, 1, `${job}: un solo paso de Vitest`);
    // Sin `pipefail` el `| tee` devuelve 0 y el job queda verde en falso.
    assert.ok(vitest[0].includes('set -o pipefail'), `${job}: conserva el código de salida real`);
    assert.ok(
      vitest[0].includes('tee .ci/vitest-output.log'),
      `${job}: guarda la salida del reporter`
    );

    const artefacto = pasos.filter(
      (p) => p.includes('upload-artifact') && p.includes('.ci/vitest.json')
    );
    assert.equal(artefacto.length, 1, `${job}: sube el informe JSON`);
    // Subirlo siempre gastaría almacenamiento en cada corrida verde.
    assert.ok(artefacto[0].includes('if: failure()'), `${job}: sólo se sube cuando falla`);
    assert.ok(
      artefacto[0].includes('.ci/vitest-output.log'),
      `${job}: sube también la salida del reporter`
    );
  }
});

test('CI: vscode-e2e falla sin GEMINI_API_KEY en vez de saltarse C1-C3', () => {
  const job = jobDe(ci, 'vscode-e2e');
  const pasos = pasosDe(job);

  // Sin clave los tres specs se saltan y el job termina en verde sin haber
  // probado nada: el preflight es lo único que convierte esa ausencia en rojo.
  const preflight = pasoCon(pasos, 'GEMINI_API_KEY', 'exit 1');
  assert.match(
    preflight,
    /\$\{\{\s*secrets\.GEMINI_API_KEY\s*\}\}/,
    'la guardia mira el secreto del repo'
  );
  // Un secreto sin definir llega como cadena vacía, no como variable ausente.
  assert.match(preflight, /IsNullOrWhiteSpace/, 'detecta el secreto vacío, no sólo su ausencia');
  assert.match(preflight, /Write-Error/, 'deja el motivo en el log del paso');

  // Antes de los builds: si no, se gastan ~10 minutos para acabar en «skipped».
  const e2e = pasos.findIndex((p) => esComando(p, 'npm run test:vscode'));
  assert.ok(e2e >= 0, 'falta el paso que corre `npm run test:vscode`');
  assert.ok(pasos.indexOf(preflight) < e2e, 'la guardia corre antes del e2e');
  // La guardia no sustituye al secreto del paso real: los specs lo necesitan.
  assert.match(pasos[e2e], /secrets\.GEMINI_API_KEY/, 'el paso del e2e recibe el secreto');

  // Y el job no puede quedarse rojo para siempre en un PR desde un fork, donde
  // los secretos no llegan: un rojo que el autor no puede arreglar enseña a
  // ignorar el rojo. Ahí no corre, y el aviso de que C1–C3 no se midieron vive
  // en la plantilla del PR, que es lo que ve quien lo abre.
  assert.match(
    job,
    /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/,
    'el `if:` excluye los PRs desde forks'
  );
  assert.match(job, /github\.base_ref == 'main'/, 'en PRs del repo sigue limitado a `main`');
  assert.match(job, /github\.event_name != 'pull_request'/, 'en push corre siempre');
  const plantilla = leer('.github/pull_request_template.md');
  assert.match(plantilla, /C1–C3/, 'la plantilla del PR dice que C1–C3 no corren en forks');
  assert.match(plantilla, /fork/i, 'y por qué: los secretos no llegan');

  // Y el harness no puede devolver un verde por la puerta de atrás: bajo CI una
  // precondición que falta es un fallo, no un `test.skip`. Las cuatro —VSIX, VS
  // Code, `cli-dist` y clave— tienen que pasar por el mismo helper; si una se
  // escapa escribiendo `skipReason` a mano, vuelve el verde vacío.
  const spec = leer('tests/e2e/vscode/f4a.spec.ts');
  assert.match(
    spec,
    /function faltaEnCI\(motivo: string\): void \{\s*if \(process\.env\.CI\) throw new Error/,
    'existe el helper que convierte un skip en fallo bajo CI'
  );
  assert.equal(
    (spec.match(/^\s*faltaEnCI\(/gm) ?? []).length,
    4,
    'las cuatro precondiciones (VSIX, VS Code, clave y cli-dist) pasan por faltaEnCI'
  );
  assert.equal(
    (spec.match(/^\s*skipReason = /gm) ?? []).length,
    1,
    'nadie escribe skipReason fuera del helper: eso sería un skip que esquiva el rojo de CI'
  );
});

test('CI: el job general de Playwright no selecciona el spec F4A, que necesita el VSIX', () => {
  const pasos = pasosDe(jobDe(ci, 'e2e'));
  // Desde que el spec lanza bajo CI cuando falta una precondición (un skip era
  // verde falso), correrlo en un runner que no construye el VSIX es un rojo por
  // una precondición que ese job nunca va a tener. El run #335 y el #336
  // quedaron en rojo exactamente así: C1 falló en los tres proyectos.
  const general = pasoCon(pasos, 'npx playwright test', '--grep-invert');
  const comando = comandosDe(general).find((c) => c.startsWith('npx playwright test')) ?? '';
  assert.match(comando, /--grep-invert "[^"]*\bf4a\b/, 'el run general excluye `f4a.spec.ts`');
  // La exclusión previa (el spec del artifact ya corrió en su propio paso) no se
  // pierde al añadir la nueva: el patrón es el mismo `--grep-invert`, alternado.
  assert.match(
    comando,
    /Artifacts de verificación · productor real\|/,
    'el spec del artifact sigue fuera del run general'
  );
  assert.ok(
    !comando.includes('tests/e2e/vscode'),
    'y F4A no se pide por ruta: el filtro lo excluye, no lo incluye'
  );

  // El único job que puede correrlo es el que arma el VSIX; si esa premisa
  // cambia, la exclusión deja de estar justificada y esta guardia lo dice.
  const vscode = pasosDe(jobDe(ci, 'vscode-e2e'));
  assert.ok(
    vscode.some((p) => p.includes('npm run package:vscode')),
    '`vscode-e2e` construye el VSIX que el spec necesita'
  );
  assert.ok(
    vscode.some((p) => esComando(p, 'npm run test:vscode')),
    'y es el paso que corre el spec F4A'
  );
});
