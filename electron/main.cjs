// Electron Main Process for Commander AI Studio
// Author: Edel Arencibia Baez (October 2, 2026)

const { app, BrowserWindow, ipcMain, shell, Menu, Tray, session, dialog, webContents, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
// El asar del paquete excluye node_modules, así que electron-updater viaja
// bundleado en updater.cjs (lo genera build:updater). En desarrollo se resuelve
// del node_modules normal.
let autoUpdater = null;
try {
  ({ autoUpdater } = require('./updater.cjs'));
} catch {
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    /* sin updater: la UI dice «no disponible» en vez de romperse */
  }
}

// LSP Bridge
const {
  spawnTypeScriptLSP,
  shutdownLSP,
  notifyDidOpen,
  notifyDidChange,
  notifyDidClose,
  requestHover,
  requestDefinition,
  requestCompletion,
  requestRename,
  requestReferences,
  requestDocumentSymbols,
  requestWorkspaceSymbols,
} = require('./lspBridge.cjs');

let mainWindow = null;
let tray = null;
// El server embebido corre en un proceso hijo (utilityProcess) que elige su
// propio puerto. Con el 3001 fijo dos instancias del paquete se peleaban el
// puerto (ERR_CONNECTION_REFUSED) y el proceso principal sólo se enteraba del
// número por una línea de log. Ahora el hijo anuncia el puerto real por
// `process.parentPort` y la ventana se crea con ese.
let serverPort = 0;
let serverProcess = null;

// Versión con una sola fuente: package.json la escribe `npm version` y
// electron-builder la reescribe dentro del paquete. Antes estaba copiada a mano
// aquí y el "Acerca de" se quedaba en la versión vieja.
let appVersion = '2.5.1';
try {
  appVersion = require('../package.json').version || appVersion;
} catch {
  /* sin package.json legible: se queda el valor por defecto */
}

// Log de arranque best-effort: vive en userData, que Electron ya creó. Si
// igual falla (permisos, disco), el servidor embebido sigue igual.
function debugLog(message, truncate = false) {
  try {
    const logFile = path.join(app.getPath('userData'), 'electron-debug.log');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    if (truncate) fs.writeFileSync(logFile, message);
    else fs.appendFileSync(logFile, message);
  } catch {
    /* sin log de debug, la app sigue */
  }
}

// El origen del renderer (`http://localhost:N`) es lo que identifica su
// IndexedDB: con un puerto distinto en cada arranque los artifacts guardados
// quedarían en otro origen, invisibles. Por eso se persiste el último puerto
// usado y se intenta primero.
const PORT_FILE = 'server-port.json';

function readPreferredServerPort() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), PORT_FILE), 'utf8'));
    const port = Number(saved && saved.port);
    if (Number.isInteger(port) && port > 1023 && port < 65536) return port;
  } catch {
    /* primera ejecución, o archivo ilegible: queda el 3001 */
  }
  return 3001;
}

function savePreferredServerPort(port) {
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), PORT_FILE), JSON.stringify({ port }));
  } catch {
    /* sin persistencia: el próximo arranque vuelve a intentar el 3001 */
  }
}

// server.cjs viaja en extraResources (fuera del asar) con node-pty al lado; en
// el repo está en electron/. Se prueban las dos rutas en vez de asumir una.
function embeddedServerScript() {
  const base = app.isPackaged
    ? (fs.existsSync(path.join(__dirname, 'server.cjs')) ? __dirname : (fs.existsSync(path.join(process.resourcesPath, 'server.cjs')) ? process.resourcesPath : __dirname))
    : __dirname;
  return path.join(base, 'server.cjs');
}

function launchServerProcess(script, port) {
  const child = utilityProcess.fork(script, [], {
    serviceName: 'Commander AI Studio server',
    stdio: 'pipe',
    // PORT=0 deja que el SO elija uno libre; si no, se pide el preferido.
    env: { ...process.env, PORT: String(port), NODE_ENV: 'production' },
  });
  child.stdout?.on('data', (chunk) => debugLog(String(chunk)));
  child.stderr?.on('data', (chunk) => debugLog(String(chunk)));
  serverProcess = child;
  return child;
}

// Espera el `{ type: 'server-ready', port }` de server.ts. Si el puerto estaba
// ocupado el server no llega a escuchar y el anuncio nunca viene: el silencio
// también resuelve, para poder relanzar en un puerto libre.
function waitForServerPort(script, port, timeoutMs) {
  return new Promise((resolve) => {
    const child = launchServerProcess(script, port);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!value) {
        try {
          child.kill();
        } catch {
          /* ya terminó */
        }
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(0), timeoutMs);
    // Si el puerto preferido está tomado el server lo dice de inmediato: no
    // hace falta esperar el timeout entero para relanzarlo en uno libre.
    const onOutput = (chunk) => {
      if (/listen EADDRINUSE/.test(String(chunk))) finish(0);
    };
    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.on('message', (message) => {
      const announced = Number(message && message.port);
      if (message && message.type === 'server-ready' && announced > 0) finish(announced);
    });
    child.once('exit', (code) => {
      debugLog('server hijo terminó (código ' + code + ')\n');
      finish(0);
    });
  });
}

async function startEmbeddedServer() {
  // En desarrollo con ELECTRON_START_URL no hay server embebido: la ventana
  // apunta al Vite de `npm run electron:dev`.
  if (!app.isPackaged && process.env.ELECTRON_START_URL) return 0;
  const script = embeddedServerScript();
  debugLog('server.cjs: ' + script + '\nisPackaged: ' + app.isPackaged + '\n', true);
  if (!fs.existsSync(script)) {
    debugLog('No server.cjs found\n');
    return 0;
  }
  const preferred = readPreferredServerPort();
  const first = await waitForServerPort(script, preferred, 15_000);
  if (first > 0) {
    savePreferredServerPort(first);
    debugLog('server listo en el puerto ' + first + '\n');
    return first;
  }
  debugLog('sin respuesta en el puerto ' + preferred + ': arranco en uno libre\n');
  const fallback = await waitForServerPort(script, 0, 30_000);
  if (fallback > 0) savePreferredServerPort(fallback);
  debugLog(fallback > 0 ? 'server listo en el puerto ' + fallback + '\n' : 'el server no arrancó\n');
  return fallback;
}

function stopEmbeddedServer() {
  if (!serverProcess) return;
  try {
    serverProcess.kill();
  } catch {
    /* ya terminó */
  }
  serverProcess = null;
}

function createWindow() {
  const iconPath = app.isPackaged
    ? (fs.existsSync(path.join(process.resourcesPath, 'icon.ico')) ? path.join(process.resourcesPath, 'icon.ico') : path.join(process.resourcesPath, 'icon.png'))
    : (fs.existsSync(path.join(__dirname, '../build/icon.ico')) ? path.join(__dirname, '../build/icon.ico') : path.join(__dirname, '../build/icon.png'));

  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    title: 'Commander AI Studio',
    backgroundColor: '#000080', // Norton Commander DOS Blue
    frame: false, // Frameless retro style: uses application in-app titlebar and control buttons
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  const hasEmbeddedServer = serverPort > 0;

  let loadAttempts = 0;
  const maxAttempts = 25;

  function loadApp() {
    const targetUrl = process.env.ELECTRON_START_URL ||
      (!app.isPackaged && process.env.NODE_ENV === 'development' ? 'http://localhost:3001' : null);

    if (targetUrl) {
      console.log('[Electron] Intentando cargar URL de desarrollo:', targetUrl);
      mainWindow.loadURL(targetUrl);
    } else if (hasEmbeddedServer) {
      console.log('[Electron] Cargando servidor embebido en puerto:', serverPort);
      mainWindow.loadURL(`http://localhost:${serverPort}`);
    } else {
      console.log('[Electron] Cargando dist/index.html directo');
      mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    }
  }

  // Si la carga falla porque el servidor aún está iniciando, reintentar automáticamente
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.warn(`[Electron] Carga pendiente (${errorCode}: ${errorDescription}) en ${validatedURL}`);
    if (loadAttempts < maxAttempts && (validatedURL.startsWith('http://localhost') || validatedURL.startsWith('http://127.0.0.1'))) {
      loadAttempts++;
      console.log(`[Electron] Reintentando conectar con el servidor (${loadAttempts}/${maxAttempts}) en 800ms...`);
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          loadApp();
        }
      }, 800);
    } else {
      const distIndexPath = path.join(__dirname, '../dist/index.html');
      if (fs.existsSync(distIndexPath)) {
        console.log('[Electron] Fallback activado: cargando ../dist/index.html');
        mainWindow.loadFile(distIndexPath);
      }
    }
  });

  // DevTools solo en dev (nunca en empaquetado)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (app.isPackaged) return;
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  loadApp();

  // Open external links solo https en browser OS
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:') shell.openExternal(url, { activate: true });
    } catch { /* bloquea */ }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Auto-updater configuration
//
// Un log propio en userData: la app instalada no tiene consola visible y sin
// esto no hay forma de saber si el updater cargó o por qué falló un chequeo.
function updaterLog(...parts) {
  const line = parts.map((x) => (x instanceof Error ? x.message : String(x))).join(' ');
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'updater.log'), new Date().toISOString() + ' ' + line + '\n');
  } catch { /* sin permiso de escritura: queda el console */ }
  console.log('[AutoUpdater] ' + line);
}

function initAutoUpdater() {
  if (!app.isPackaged) return updaterLog('desarrollo: no se buscan actualizaciones');
  if (!autoUpdater) return updaterLog('módulo no disponible (falta updater.cjs)');

  // Feed alternativo (pruebas locales u hosting propio) sin reempaquetar.
  const feedOverride = process.env.COMMANDER_UPDATE_URL;
  if (feedOverride) {
    try {
      autoUpdater.setFeedURL({ provider: 'generic', url: feedOverride });
      updaterLog('feed alternativo: ' + feedOverride);
    } catch (err) {
      updaterLog('feed alternativo rechazado:', err);
    }
  }

  autoUpdater.on('checking-for-update', () => {
    console.log('[AutoUpdater] Checking for update...');
  });

  autoUpdater.on('update-available', (info) => {
    updaterLog('disponible', info.version);
    if (mainWindow) {
      mainWindow.webContents.send('update-available', { version: info.version, releaseNotes: info.releaseNotes });
    }
  });

  autoUpdater.on('update-not-available', (info) => {
    updaterLog('sin actualizaciones', info.version);
  });

  autoUpdater.on('error', (err) => updaterLog('error:', err));

  autoUpdater.on('download-progress', (progressObj) => {
    if (mainWindow) {
      mainWindow.webContents.send('update-download-progress', { percent: progressObj.percent });
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    updaterLog('descargada', info.version);
    if (mainWindow) {
      mainWindow.webContents.send('update-downloaded', { version: info.version, releaseNotes: info.releaseNotes });
    }
  });

  // El chequeo va al final, con los listeners ya puestos: antes se lanzaba antes
  // de registrarlos y una actualización temprana se perdía sin dejar rastro.
  Promise.resolve(autoUpdater.checkForUpdatesAndNotify()).catch((err) => updaterLog('chequeo inicial falló:', err));
}

// IPC Handlers for Native Titlebar controls (Minimize, Maximize, Close)
ipcMain.handle('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.handle('window:maximize', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.handle('window:close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('window:isMaximized', () => {
  return mainWindow ? mainWindow.isMaximized() : false;
});

ipcMain.handle('app:getInfo', () => {
  return {
    name: 'Commander AI Studio',
    version: appVersion,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  };
});

// Abrir la carpeta local de un artifact. Sólo rutas absolutas que ya existan
// y sean directorios: la ruta viene de IndexedDB, no de la red.
ipcMain.handle('app:openFolder', async (_event, folderPath) => {
  const value = typeof folderPath === 'string' ? folderPath.trim() : '';
  if (!value || value.length > 4096 || !path.isAbsolute(value)) {
    return { success: false, error: 'ruta inválida' };
  }
  try {
    if (!fs.statSync(value).isDirectory()) {
      return { success: false, error: 'no es una carpeta' };
    }
  } catch {
    return { success: false, error: 'la carpeta no existe' };
  }
  const error = await shell.openPath(value);
  return error ? { success: false, error } : { success: true };
});

// Auto-updater IPC handlers
ipcMain.handle('update:check', async () => {
  if (!app.isPackaged || !autoUpdater) return { success: false, message: 'No disponible en desarrollo' };
  try {
    const result = await autoUpdater.checkForUpdates();
    return { success: true, updateInfo: result?.updateInfo };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('update:download', async () => {
  if (!app.isPackaged || !autoUpdater) return { success: false, message: 'No disponible en desarrollo' };
  try {
    await autoUpdater.downloadUpdate();
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('update:install', async () => {
  if (!app.isPackaged || !autoUpdater) return { success: false, message: 'No disponible en desarrollo' };
  autoUpdater.quitAndInstall(false, true);
  return { success: true };
});

ipcMain.handle('update:getStatus', () => {
  if (!app.isPackaged) return { status: 'development' };
  return {
    status: 'idle',
    version: appVersion,
    updater: Boolean(autoUpdater),
    // Estado real se comunica via eventos
  };
});

// ==================== LSP IPC Handlers ====================

// Initialize LSP for a project
ipcMain.handle('lsp:initialize', async (event, projectRoot) => {
  const wcId = event.sender.id;
  try {
    await spawnTypeScriptLSP(wcId, projectRoot);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Shutdown LSP
ipcMain.handle('lsp:shutdown', async (event) => {
  const wcId = event.sender.id;
  shutdownLSP(wcId);
  return { success: true };
});

// Document sync notifications
ipcMain.handle('lsp:didOpen', async (event, { filePath, languageId, version, text }) => {
  const wcId = event.sender.id;
  notifyDidOpen(wcId, filePath, languageId, version, text);
  return { success: true };
});

ipcMain.handle('lsp:didChange', async (event, { filePath, version, changes }) => {
  const wcId = event.sender.id;
  notifyDidChange(wcId, filePath, version, changes);
  return { success: true };
});

ipcMain.handle('lsp:didClose', async (event, { filePath }) => {
  const wcId = event.sender.id;
  notifyDidClose(wcId, filePath);
  return { success: true };
});

// LSP Requests
ipcMain.handle('lsp:hover', async (event, { filePath, line, character }) => {
  const wcId = event.sender.id;
  try {
    const result = await requestHover(wcId, filePath, line, character);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('lsp:definition', async (event, { filePath, line, character }) => {
  const wcId = event.sender.id;
  try {
    const result = await requestDefinition(wcId, filePath, line, character);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('lsp:completion', async (event, { filePath, line, character, triggerKind }) => {
  const wcId = event.sender.id;
  try {
    const result = await requestCompletion(wcId, filePath, line, character, triggerKind);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('lsp:rename', async (event, { filePath, line, character, newName }) => {
  const wcId = event.sender.id;
  try {
    const result = await requestRename(wcId, filePath, line, character, newName);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('lsp:references', async (event, { filePath, line, character, includeDeclaration }) => {
  const wcId = event.sender.id;
  try {
    const result = await requestReferences(wcId, filePath, line, character, includeDeclaration);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('lsp:documentSymbols', async (event, { filePath }) => {
  const wcId = event.sender.id;
  try {
    const result = await requestDocumentSymbols(wcId, filePath);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('lsp:workspaceSymbols', async (event, { query }) => {
  const wcId = event.sender.id;
  try {
    const result = await requestWorkspaceSymbols(wcId, query);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Handle window close to shutdown LSP
ipcMain.on('lsp:windowClosed', (event) => {
  const wcId = event.sender.id;
  shutdownLSP(wcId);
});

// App Lifecycle
app.whenReady().then(async () => {
  // Permisos mínimos: solo media, resto denegado
  try {
    const allowed = new Set(['media']);
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      callback(allowed.has(permission));
    });

    session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
      return allowed.has(permission);
    });
  } catch (e) {
    console.warn('[Electron] Error configuring session permissions:', e);
  }

  serverPort = await startEmbeddedServer();
  createWindow();
  // Después de crear la ventana: los eventos del updater avisan al renderer.
  initAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// El server embebido es un utilityProcess: no muere con el proceso principal
// por sí solo, asi que cerrar la app tiene que levantarle el pie.
app.on('before-quit', () => {
  stopEmbeddedServer();
});
