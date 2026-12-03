/**
 * Configuración del e2e de la extensión de VS Code (F4A C1–C3).
 *
 * Separada de `playwright.config.ts` (navegadores + `vite preview`) y de
 * `playwright.electron.config.ts` (paquete de escritorio) a propósito: aquí se
 * lanza un VS Code real con un perfil temporal, en serie y sin reintentos. Un
 * arranque de editor no debe repetirse a ciegas: tarda decenas de segundos y un
 * fallo suele ser real (clave sin cuota, panel que no abre, diff que no aplica).
 *
 * No entra en el pre-push: lo corre `npm run test:vscode` y el job aparte de CI.
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e/vscode',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 1_200_000,
  reporter: [['list']],
  outputDir: 'test-results/vscode',
  use: {
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
});
