import { test, expect, type Page } from '@playwright/test';

/**
 * Auditoría de contraste real.
 *
 * A diferencia de `tests/unit/themeContrast.test.ts` (que valida los tokens),
 * esto mide el color computado en el DOM: pilla clases literales, remaps que
 * no aplican y fondos que tapan la cabecera. Recorre las superficies donde más
 * texto hay y falla si algún texto baja de 4,5:1 (o 3:1 si es grande).
 */

interface Falla {
  ratio: number;
  need: number;
  tag: string;
  cls: string;
  text: string;
  fg: string;
  bg: string;
}

interface Resultado {
  checked: number;
  fallos: Falla[];
}

/**
 * Se ejecuta dentro del navegador. Convierte OKLCH a sRGB porque Chromium
 * serializa los colores de Tailwind así y un parser sólo de rgb los ignoraría.
 */
function medirContrasteDom(): Resultado {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));

  const desdeHex = (h: string) => {
    let limpio = h.replace('#', '');
    if (limpio.length === 3) limpio = [...limpio].map((c) => c + c).join('');
    return {
      r: parseInt(limpio.slice(0, 2), 16),
      g: parseInt(limpio.slice(2, 4), 16),
      b: parseInt(limpio.slice(4, 6), 16),
      a: 1,
    };
  };

  const oklchARgb = (L: number, C: number, grados: number, a: number) => {
    const h = (grados * Math.PI) / 180;
    const l_ = L + 0.3963377774 * C * Math.cos(h) + 0.2158037573 * C * Math.sin(h);
    const m_ = L - 0.1055613458 * C * Math.cos(h) - 0.0638541728 * C * Math.sin(h);
    const s_ = L - 0.0894841775 * C * Math.cos(h) - 1.291485548 * C * Math.sin(h);
    const l = l_ ** 3;
    const m = m_ ** 3;
    const s = s_ ** 3;
    const lineales = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    const [r, g, b] = lineales.map(
      (v) => clamp(v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255
    );
    return { r, g, b, a };
  };

  const parsear = (color: string) => {
    const c = (color || '').trim();
    if (c.startsWith('#')) return desdeHex(c);

    let m = /^rgba?\(([^)]+)\)/.exec(c);
    if (m) {
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
    }

    m = /^oklch\(([^)]+)\)/.exec(c);
    if (m) {
      const p = m[1].split(/[ ,/]+/).filter(Boolean);
      const L = p[0].endsWith('%') ? parseFloat(p[0]) / 100 : parseFloat(p[0]);
      const C = parseFloat(p[1]);
      const h = parseFloat(p[2]);
      const a = p[3] === undefined ? 1 : p[3].endsWith('%') ? parseFloat(p[3]) / 100 : parseFloat(p[3]);
      return oklchARgb(L, C, h, a);
    }

    m = /^color\(srgb ([^)]+)\)/.exec(c);
    if (m) {
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p[3] === undefined ? 1 : p[3] };
    }

    return null;
  };

  const luminancia = ({ r, g, b }: { r: number; g: number; b: number }) => {
    const lineal = (v: number) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lineal(r) + 0.7152 * lineal(g) + 0.0722 * lineal(b);
  };

  const ratio = (
    a: { r: number; g: number; b: number },
    b: { r: number; g: number; b: number }
  ) => {
    const la = luminancia(a);
    const lb = luminancia(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };

  const fondoDe = (el: Element) => {
    let nodo: Element | null = el;
    while (nodo && nodo !== document.documentElement) {
      const estilo = getComputedStyle(nodo);
      const color = parsear(estilo.backgroundColor);
      if (color && color.a > 0.5) return color;
      if (estilo.backgroundImage !== 'none' && !/none|initial/.test(estilo.backgroundImage)) {
        return null;
      }
      nodo = nodo.parentElement;
    }
    return parsear(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  };

  const vistos = new Set<string>();
  const fallos: Falla[] = [];
  let checked = 0;

  for (const el of document.querySelectorAll('body *')) {
    const texto = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent?.trim() ?? '')
      .join(' ')
      .trim();
    if (!texto) continue;

    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;

    const estilo = getComputedStyle(el);
    if (estilo.visibility === 'hidden' || estilo.display === 'none' || Number(estilo.opacity) < 0.1) {
      continue;
    }

    const frente = parsear(estilo.color);
    if (!frente || frente.a < 0.5) continue;

    const fondo = fondoDe(el);
    if (!fondo) continue;

    const tamano = parseFloat(estilo.fontSize);
    const negrita = Number(estilo.fontWeight) >= 700;
    const minimo = tamano >= 24 || (negrita && tamano >= 18.66) ? 3 : 4.5;
    const valor = ratio(frente, fondo);
    checked += 1;

    if (valor < minimo) {
      const clave = String(el.className) + texto.slice(0, 20);
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      fallos.push({
        ratio: Math.round(valor * 100) / 100,
        need: minimo,
        tag: el.tagName.toLowerCase(),
        cls: String(el.className).slice(0, 110),
        text: texto.slice(0, 60),
        fg: estilo.color,
        bg: `rgb(${Math.round(fondo.r)},${Math.round(fondo.g)},${Math.round(fondo.b)})`,
      });
    }
  }

  fallos.sort((a, b) => a.ratio - b.ratio);
  return { checked, fallos };
}

async function descartarInvitado(page: Page) {
  const invitado = page.locator('button:has-text("ENTRAR COMO INVITADO")');
  if (await invitado.isVisible({ timeout: 3000 }).catch(() => false)) {
    await invitado.click();
    await expect(invitado).toBeHidden();
  }
}

/**
 * Espera a que la UI deje de animar antes de medir: una transición a medias
 * devuelve colores intermedios. Las animaciones infinitas se ignoran, porque
 * con el cursor que parpadea el poll no terminaría nunca.
 *
 * Pide las dos cosas a la vez: varios frames seguidos sin animaciones finitas
 * y una ventana mínima de silencio. Sólo con los frames, una transición que
 * arranca un par de frames después del montaje (o de un cambio de estado) no
 * existe todavía cuando el contador se cumple, y se mediría el color de antes.
 */
async function esperarQuieto(page: Page, framesSeguidos = 4, limiteMs = 10000, asentadoMs = 500) {
  await page.evaluate(
    ({ frames, limite, asentado }) =>
      new Promise<void>((resolve, reject) => {
        // Las animaciones infinitas (el cursor que parpadea) quedan fuera del
        // conteo: con ellas el contador no subiría nunca.
        const finita = (a: Animation) => a.effect?.getTiming().iterations !== Infinity;
        const arranque = performance.now();
        let seguidos = 0;
        let ultimaAnimacion = arranque;
        const paso = () => {
          const ahora = performance.now();
          const animando = document
            .getAnimations()
            .some((a) => finita(a) && a.playState === 'running');
          if (animando) {
            ultimaAnimacion = ahora;
            seguidos = 0;
          } else {
            seguidos += 1;
          }
          if (seguidos >= frames && ahora - ultimaAnimacion >= asentado) return resolve();
          if (ahora - arranque > limite) {
            return reject(
              new Error(`la UI no quedó quieta ${frames} frames seguidos en ${limite} ms`)
            );
          }
          requestAnimationFrame(paso);
        };
        requestAnimationFrame(paso);
      }),
    { frames: framesSeguidos, limite: limiteMs, asentado: asentadoMs }
  );
}

async function abrirApp(page: Page, tema: string) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="app-root"], .nc-header', { timeout: 45000 });
  await descartarInvitado(page);

  await page.evaluate((t) => localStorage.setItem('ai_studio_theme', JSON.stringify(t)), tema);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.nc-header', { timeout: 45000 });
  await descartarInvitado(page);
  // Norton es el tema por defecto: `applyThemeToDOM` no le pone clase. Se
  // comprueba que no queda ninguna clase de otro tema, que es lo observable.
  if (tema === 'norton') {
    await expect(page.locator('html')).not.toHaveClass(/theme-(matrix|amber|dos|light|solarized)/);
  } else {
    await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${tema}`));
  }
  await esperarQuieto(page);
}

async function auditar(page: Page, superficie: string) {
  const resultado = await page.evaluate(medirContrasteDom);

  expect(resultado.checked, `${superficie}: no se midió ningún texto`).toBeGreaterThan(10);

  const detalle = resultado.fallos
    .map(
      (f) =>
        `${f.ratio}:1 (mínimo ${f.need}:1) · ${f.text} · ${f.tag}.${f.cls} · ${f.fg} sobre ${f.bg}`
    )
    .join('\n');

  expect(detalle, `${superficie}: ${resultado.fallos.length} textos por debajo del mínimo`).toBe('');
}

test.describe('Contraste de los temas', () => {
  // El contraste no depende del motor: el resto de la suite ya ejerce Firefox
  // y móvil. Repetirlo seis veces sólo añade minutos al job.
  test.skip(({ browserName }) => browserName !== 'chromium', 'El contraste se mide sólo en Chromium');

  test.setTimeout(150000);

  // Norton es el tema por defecto: si sólo se miden los claros, el que más se
  // usa queda sin red.
  for (const tema of ['norton', 'light', 'solarized']) {
    test(`chat, paleta, preferencias y agente legibles en ${tema}`, async ({ page }) => {
      await abrirApp(page, tema);
      await auditar(page, `chat (${tema})`);

      await page.keyboard.press('Control+K');
      await expect(page.locator('[data-command-palette]')).toBeVisible();
      await esperarQuieto(page);
      await auditar(page, `paleta (${tema})`);

      const entradaPaleta = page.locator('[data-command-palette] input');
      await entradaPaleta.fill('configuración');
      // La opción se elige por su texto y no por posición, como en el test de
      // la paleta de Core: el orden depende del filtro.
      const configuracion = page
        .locator('[data-command-palette] button[role="option"]', {
          hasText: 'Configuración',
        })
        .first();
      await expect(configuracion).toBeVisible();
      await configuracion.click();
      // El modal entra por `React.lazy` (`PreferencesModal`): la espera es la
      // carga de un chunk, no una acción, y lleva el mismo margen que el panel
      // del agente (30 s, dentro de los 150 s del describe).
      await expect(page.getByText('Apariencia e idioma')).toBeVisible({ timeout: 30000 });
      await esperarQuieto(page);
      await auditar(page, `configuración (${tema})`);

      // exact: el Header también tiene «Cerrar aplicación», que cerraría la app.
      await page.getByRole('button', { name: 'Cerrar', exact: true }).first().click();
      // La paleta se abre con el modal todavía en el DOM, así que se espera a
      // que se vaya en vez de contar 200 ms.
      await expect(page.getByText('Apariencia e idioma')).toBeHidden();

      await page.keyboard.press('Control+K');
      await expect(page.locator('[data-command-palette]')).toBeVisible();
      await page.locator('[data-command-palette] input').fill('agente');
      await page
        .locator('[data-command-palette] button[role="option"]', { hasText: 'Agente autónomo' })
        .first()
        .click();
      // El panel entra por `React.lazy`: el margen cubre la descarga del chunk.
      await expect(page.getByText('MODO AGENTE')).toBeVisible({ timeout: 30000 });
      await esperarQuieto(page);
      await auditar(page, `agente (${tema})`);
    });
  }

  // El criterio de `esperarQuieto` no tenía prueba: se daba por bueno que
  // esperar dejaba el modal en su color final. Este caso monta una transición
  // de color real sobre el modal, toma una muestra con la transición a medias y
  // comprueba que lo que termina midiendo es el color final.
  //
  // Ojo: cubre esa propiedad, no la de la transición tardía. Este caso pasa
  // también con un helper de sólo frames: la transición arranca 100 ms después
  // y cualquier criterio que siga observando la ve. El que falla cuando el
  // criterio deja de observar es el de más abajo.
  test('no da el modal por quieto antes de que arranque su transición', async ({ page }) => {
    await abrirApp(page, 'norton');

    // El modal de atajos entra por `React.lazy`, de ahí el margen de 30 s.
    await page.keyboard.press('Control+/');
    const modal = page.locator('.nc-panel').filter({ hasText: 'Atajos' }).first();
    await expect(modal).toBeVisible({ timeout: 30000 });
    await esperarQuieto(page);

    // La transición de color se monta aquí: así es real, dura lo que hace
    // falta y no depende de que el modal anime por sí solo. En inline para no
    // pelear con la especificidad del tema.
    await modal.evaluate((el) => {
      const panel = el as HTMLElement;
      panel.dataset.e2eTransicion = '';
      panel.style.setProperty('transition', 'none', 'important');
      panel.style.setProperty('color', 'rgb(255, 0, 0)', 'important');
    });
    await expect(modal).toHaveCSS('color', 'rgb(255, 0, 0)');
    await modal.evaluate((el) =>
      (el as HTMLElement).style.setProperty('transition', 'color 1400ms linear', 'important')
    );

    // La espera arranca con el modal todavía en rojo; el cambio de color llega
    // 100 ms después, ya con el contador de frames quietos en marcha.
    const FRAMES = 24;
    const espera = esperarQuieto(page, FRAMES);

    const arranque = Date.now();
    await page.evaluate(() => {
      const panel = document.querySelector('[data-e2e-transicion]') as HTMLElement;
      const marca = window as unknown as { __intermedio?: string };
      setTimeout(() => panel.style.setProperty('color', 'rgb(0, 255, 0)', 'important'), 100);
      setTimeout(() => {
        marca.__intermedio = getComputedStyle(panel).color;
      }, 400);
    });

    await espera;
    const transcurrido = Date.now() - arranque;

    const final = await page.evaluate(() => {
      const panel = document.querySelector('[data-e2e-transicion]') as HTMLElement;
      return {
        color: getComputedStyle(panel).color,
        intermedio: (window as unknown as { __intermedio?: string }).__intermedio,
        animando: document.getAnimations().filter(
          (a) => a.effect?.getTiming().iterations !== Infinity && a.playState === 'running'
        ).length,
      };
    });

    // La transición se vio a medias: había un color intermedio que medir.
    expect(final.intermedio, 'la transición no llegó a verse a medias').toBeTruthy();
    expect(final.intermedio).not.toBe('rgb(255, 0, 0)');
    expect(final.intermedio).not.toBe('rgb(0, 255, 0)');

    expect(final.color, 'midió el color de antes de que la transición arrancara').toBe(
      'rgb(0, 255, 0)'
    );
    expect(final.animando).toBe(0);
    expect(transcurrido, 'volvió antes de que la transición terminara').toBeGreaterThan(1200);
  });

  // Análogo al test del chunk lento: la transición no existe todavía cuando la
  // espera arranca, así que un criterio de unos pocos frames quietos devolvería
  // el modal por terminado y se mediría el color de antes.
  //
  // Qué cubre: que la espera no vuelve antes de que termine una transición que
  // arranca 300 ms después de llamarla, y que después se mide el color final con
  // la muestra intermedia de los 700 ms ya tomada.
  //
  // Por qué discrimina: la transición va sobre una sonda hoja y la corrida
  // espera a que no quede ninguna animación ajena. Sin eso, el `waitForFunction`
  // del helper viejo se entretiene con las transiciones que dispara el tema al
  // cambiar el color del panel y a veces llega a ver la tardía: pasaba sin
  // probar nada. Con la página quieta, el preámbulo de dos frames vuelve a los
  // ~35 ms, la muestra todavía no existe y el caso falla.
  //
  // Qué no cubre: un preámbulo de dos frames delante de un bucle que sigue
  // observando. Devuelve lo mismo que sin preámbulo, así que no hay diferencia
  // observable que exigir sin instrumentar el helper.
  test('espera una transición que arranca después del primer silencio', async ({ page }) => {
    await abrirApp(page, 'norton');

    await page.keyboard.press('Control+/');
    const modal = page.locator('.nc-panel').filter({ hasText: 'Atajos' }).first();
    await expect(modal).toBeVisible({ timeout: 30000 });
    await esperarQuieto(page);

    // La transición va sobre una sonda hoja: cambiar el color del panel entero
    // lo propaga a sus hijos y dispara las transiciones de cada uno, que un
    // helper con poll puede confundir con la que hay que esperar.
    const sonda = modal.locator('[data-e2e-tarde]');
    await modal.evaluate((el) => {
      const panel = el as HTMLElement;
      const span = document.createElement('span');
      span.dataset.e2eTarde = '';
      span.textContent = 'sonda';
      span.style.setProperty('transition', 'none', 'important');
      span.style.setProperty('color', 'rgb(255, 0, 0)', 'important');
      panel.appendChild(span);
    });
    await expect(sonda).toHaveCSS('color', 'rgb(255, 0, 0)');
    await sonda.evaluate((el) =>
      (el as HTMLElement).style.setProperty('transition', 'color 1200ms linear', 'important')
    );

    // Sin animaciones ajenas la corrida discrimina: un helper con preámbulo fijo
    // vuelve enseguida. Con animaciones propias de la app, su poll se entretiene
    // con ellas y puede llegar a ver la transición tardía, con lo que el caso
    // pasaría sin probar nada.
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              document
                .getAnimations()
                .filter(
                  (a) =>
                    a.effect?.getTiming().iterations !== Infinity && a.playState === 'running'
                ).length
          ),
        { timeout: 10000, message: 'quedaron animaciones ajenas antes de arrancar la espera' }
      )
      .toBe(0);

    // El cambio de color se programa antes de llamar a la espera y llega a los
    // 300 ms: cuando cualquier criterio de frames quietos ya se habría cumplido
    // varias veces y todavía no existe ninguna animación que ver.
    const arranque = Date.now();
    await page.evaluate(() => {
      const panel = document.querySelector('[data-e2e-tarde]') as HTMLElement;
      const marca = window as unknown as { __tarde?: string };
      setTimeout(() => panel.style.setProperty('color', 'rgb(0, 255, 0)', 'important'), 300);
      setTimeout(() => {
        marca.__tarde = getComputedStyle(panel).color;
      }, 700);
    });

    await esperarQuieto(page);
    const transcurrido = Date.now() - arranque;

    const final = await page.evaluate(() => {
      const panel = document.querySelector('[data-e2e-tarde]') as HTMLElement;
      return {
        color: getComputedStyle(panel).color,
        intermedio: (window as unknown as { __tarde?: string }).__tarde,
        animando: document.getAnimations().filter(
          (a) => a.effect?.getTiming().iterations !== Infinity && a.playState === 'running'
        ).length,
      };
    });

    expect(final.intermedio, 'la transición tardía no llegó a verse a medias').toBeTruthy();
    expect(final.intermedio).not.toBe('rgb(255, 0, 0)');
    expect(final.intermedio).not.toBe('rgb(0, 255, 0)');
    expect(final.color, 'dio por terminada una transición que aún no había empezado').toBe(
      'rgb(0, 255, 0)'
    );
    expect(final.animando).toBe(0);
    expect(transcurrido, 'volvió sin esperar la transición tardía').toBeGreaterThan(1200);
  });
});
