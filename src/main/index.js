import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  powerSaveBlocker,
  screen,
  session,
  shell,
} from 'electron';
import { access, mkdir, readFile, readdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import {
  DEFAULT_SETTINGS,
  GAME_INFO,
  normalizeSettings,
  buildGsiConfig,
} from '../core/settings.js';
import { GameEventDetector } from '../core/game-events.js';
import { createGsiServer } from './gsi-server.js';
import { CaptureEngine } from './capture-engine.js';
import { listGameSources } from './game-sources.js';
import { trashHighlight } from './highlight-files.js';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, '../..');
const devURL =
  !app.isPackaged && process.env.CLUTCH_DEV_URL === 'http://127.0.0.1:5173'
    ? process.env.CLUTCH_DEV_URL
    : null;
const indexURL = devURL || pathToFileURL(path.join(root, 'dist/index.html')).href;
const captureSmoke = process.argv.includes('--capture-smoke-test');
const webcamSmoke = process.argv.includes('--webcam-smoke-test');
const smoke = process.argv.includes('--smoke-test') || captureSmoke || webcamSmoke;
app.setName('Clutch Capture');
if (!smoke && !app.requestSingleInstanceLock()) app.exit(0);
if (smoke) app.setPath('userData', path.join(os.tmpdir(), `clutch-smoke-${randomUUID()}`));
let mainWindow, overlayWindow, engine, clipsDir, settingsFile, authToken;
let settings = { ...DEFAULT_SETTINGS };
let selectedSource = null;
let clips = [];
let blocker = null;
let closing = false;
let statusTimer;
let persistenceTail = Promise.resolve();
const deletingClips = new Set();
const detectors = new Map();
const gsiServers = [];
const serverStatuses = new Map();
const events = [];

function send(channel, value) {
  for (const win of [mainWindow, overlayWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, value);
  }
}
function reportError(error) {
  const message = error instanceof Error ? error.message : String(error);
  send('app:error', message);
  console.error('[Clutch]', message);
}
function publicState() {
  const detector = detectors.get(settings.game);
  const gsi = { ...(detector?.getStatus() || {}), ...serverStatuses.get(settings.game) };
  gsi.connected = Boolean(gsi.connected && gsi.listening);
  return {
    platform: process.platform,
    ...settings,
    ...engine?.getStatus(),
    clips,
    events: [...events],
    gsi,
    setupInfo: { ...GAME_INFO[settings.game] },
  };
}
function updateState() {
  send('app:state', publicState());
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (settings.overlayEnabled && engine?.getStatus().recording) overlayWindow.showInactive();
  else overlayWindow.hide();
}
function persistSettings() {
  const snapshot = JSON.stringify({ ...settings, authToken }, null, 2);
  const operation = persistenceTail.then(async () => {
    const tmp = `${settingsFile}.tmp`;
    await writeFile(tmp, snapshot, 'utf8');
    await rename(tmp, settingsFile);
  });
  persistenceTail = operation.catch(() => {});
  return operation;
}
async function loadSettings() {
  await mkdir(app.getPath('userData'), { recursive: true });
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  let stored = {};
  try {
    stored = JSON.parse(await readFile(settingsFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Configuração inválida; usando padrões.');
  }
  settings = normalizeSettings(stored);
  authToken = /^[a-f0-9]{64}$/.test(stored.authToken)
    ? stored.authToken
    : randomBytes(32).toString('hex');
  clipsDir = path.join(app.getPath('videos'), 'Clutch Capture');
  if (smoke) clipsDir = path.join(app.getPath('userData'), 'clips');
  await mkdir(clipsDir, { recursive: true });
  await persistSettings();
  await loadClips();
}
async function loadClips() {
  const entries = await readdir(clipsDir);
  const found = await Promise.all(
    entries
      .filter((name) => name.endsWith('.json'))
      .map(async (name) => {
        try {
          const clip = JSON.parse(await readFile(path.join(clipsDir, name), 'utf8'));
          if (typeof clip.id !== 'string' || typeof clip.path !== 'string') return null;
          if (
            path.dirname(path.resolve(clip.path)) !== path.resolve(clipsDir) ||
            path.extname(clip.path) !== '.mp4'
          )
            return null;
          await access(clip.path);
          return clip;
        } catch {
          return null;
        }
      }),
  );
  clips = found.filter(Boolean).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}
function assertMain(event) {
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    throw new Error('Origem não autorizada.');
  }
}
function handle(channel, callback, allowOverlay = false) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (
      allowOverlay &&
      event.sender === overlayWindow?.webContents &&
      event.senderFrame === overlayWindow.webContents.mainFrame
    ) {
      return callback(...args);
    }
    assertMain(event);
    return callback(...args);
  });
}
async function gameSources() {
  return listGameSources(desktopCapturer, settings.game);
}
function stopBlocker() {
  if (blocker !== null && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
  blocker = null;
}
function manualHighlight() {
  const event = {
    id: randomUUID(),
    label: 'Jogada marcada',
    game: settings.game,
    timestamp: Date.now(),
    type: 'manual',
  };
  engine.trigger(event);
  events.unshift(event);
  events.splice(50);
  send('game:event', event);
  updateState();
  return event;
}
function installHandlers() {
  handle('app:initial', () => publicState(), true);
  handle('app:settings', async (patch) => {
    if (!patch || typeof patch !== 'object') throw new Error('Configuração inválida.');
    if (
      engine.getStatus().recording &&
      Object.keys(patch).some((key) => key !== 'overlayEnabled')
    ) {
      throw new Error('Pare a captura antes de alterar jogo, áudio ou duração.');
    }
    const oldGame = settings.game;
    settings = normalizeSettings({ ...settings, ...patch });
    if (oldGame !== settings.game) selectedSource = null;
    await persistSettings();
    updateState();
    return publicState();
  });
  handle('capture:sources', async () =>
    (await gameSources()).map((source) => ({
      id: source.id,
      name: source.name,
    })),
  );
  handle('clips:delete', async (id) => {
    if (typeof id !== 'string' || deletingClips.has(id)) return { deleted: false };
    const clip = clips.find((item) => item.id === id);
    if (!clip) throw new Error('O highlight não foi encontrado.');
    deletingClips.add(id);
    try {
      const confirmation = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'Excluir highlight',
        message: `Mover “${clip.label || 'Highlight'}” para a Lixeira?`,
        detail:
          'O vídeo e seus metadados serão removidos da biblioteca. Você pode restaurá-los pela Lixeira do Windows.',
        buttons: ['Cancelar', 'Mover para a Lixeira'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (confirmation.response !== 1) return { deleted: false };
      const result = await trashHighlight(clip, {
        clipsDir,
        trashItem: (file) => shell.trashItem(file),
      });
      clips = clips.filter((item) => item.id !== id);
      updateState();
      return result;
    } finally {
      deletingClips.delete(id);
    }
  });
  handle('capture:prepare', async (id) => {
    if (engine.getStatus().recording) throw new Error('Uma captura já está ativa.');
    selectedSource = (await gameSources()).find((source) => source.id === id) || null;
    if (!selectedSource) throw new Error('Abra o jogo e selecione novamente sua janela.');
    return true;
  });
  handle('capture:start', async () => {
    if (process.platform !== 'win32')
      throw new Error('Esta primeira versão suporta captura no Windows.');
    if (!selectedSource) throw new Error('Selecione a janela do jogo.');
    if (!(await gameSources()).some((source) => source.id === selectedSource.id))
      throw new Error('A janela do jogo foi fechada.');
    await engine.start(settings);
    blocker = powerSaveBlocker.start('prevent-app-suspension');
    updateState();
    return engine.getStatus();
  });
  handle('capture:chunk', async (data) => {
    if (!(data instanceof Uint8Array) || data.byteLength > 8 * 1024 * 1024)
      throw new Error('Bloco de captura inválido.');
    await engine.writeChunk(data);
  });
  handle('capture:stop', async () => {
    try {
      await engine.stop();
    } finally {
      selectedSource = null;
      stopBlocker();
      updateState();
    }
    return publicState();
  });
  handle('capture:trigger', manualHighlight);
  handle('clips:folder', async () => {
    const error = await shell.openPath(clipsDir);
    if (error) throw new Error(error);
  });
  handle('clips:open', async (id) => {
    const clip = clips.find((item) => item.id === id);
    if (!clip) throw new Error('Clipe não encontrado.');
    const error = await shell.openPath(clip.path);
    if (error) throw new Error(error);
  });
  handle('gsi:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: `Configuração ${GAME_INFO[settings.game].name}`,
      defaultPath: path.join(app.getPath('documents'), 'gamestate_integration_clutch_capture.cfg'),
      filters: [{ name: 'Configuração do jogo', extensions: ['cfg'] }],
    });
    if (canceled || !filePath) return { canceled: true };
    await writeFile(filePath, buildGsiConfig(settings.game, authToken), 'utf8');
    return { canceled: false, path: filePath, ...GAME_INFO[settings.game] };
  });
  handle('app:close-ready', async () => {
    if (!closing) return;
    try {
      await engine.stop();
    } catch (error) {
      reportError(error);
    }
    stopBlocker();
    mainWindow.destroy();
    app.quit();
  });
}
function secureWindow(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== indexURL && !url.startsWith(`${indexURL}?`)) event.preventDefault();
  });
}
async function createWindows() {
  Menu.setApplicationMenu(null);
  const webPreferences = {
    preload: path.join(dirname, 'preload.cjs'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    backgroundThrottling: false,
  };
  mainWindow = new BrowserWindow({
    title: 'Clutch Capture',
    width: 1440,
    height: 960,
    minWidth: 1000,
    minHeight: 760,
    backgroundColor: '#101211',
    show: false,
    webPreferences,
  });
  secureWindow(mainWindow);
  mainWindow.on('close', (event) => {
    if (engine.isBusy()) {
      event.preventDefault();
      if (!closing) {
        closing = true;
        mainWindow.webContents.send('app:close-request');
      }
    }
  });
  mainWindow.on('closed', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.destroy();
    app.quit();
  });
  mainWindow.webContents.on('render-process-gone', async () => {
    try {
      await engine.stop();
    } catch (error) {
      reportError(error);
    }
    stopBlocker();
  });
  mainWindow.once('ready-to-show', () => {
    if (!smoke) mainWindow.show();
  });
  const area = screen.getPrimaryDisplay().workArea;
  overlayWindow = new BrowserWindow({
    x: area.x + 24,
    y: area.y + 24,
    width: 330,
    height: 112,
    transparent: true,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    webPreferences,
  });
  overlayWindow.setContentProtection(true);
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  secureWindow(overlayWindow);
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
    return (
      contents === mainWindow.webContents &&
      details?.isMainFrame !== false &&
      (permission === 'media' || (permission === 'display-capture' && selectedSource !== null))
    );
  });
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowed =
      contents === mainWindow.webContents &&
      details.isMainFrame !== false &&
      (permission === 'media' || (permission === 'display-capture' && selectedSource !== null));
    callback(allowed);
  });
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (request.frame !== mainWindow.webContents.mainFrame || !selectedSource)
        return callback({});
      const source = (await gameSources()).find((item) => item.id === selectedSource.id);
      if (!source) return callback({});
      callback({
        video: source,
        ...(settings.systemAudioEnabled && request.audioRequested ? { audio: 'loopback' } : {}),
      });
    } catch {
      callback({});
    }
  });
  await Promise.all([mainWindow.loadURL(indexURL), overlayWindow.loadURL(`${indexURL}?overlay=1`)]);
}
async function startGsi() {
  for (const game of Object.keys(GAME_INFO)) {
    detectors.set(
      game,
      new GameEventDetector({
        game,
        onSequenceClosed: (value) => engine?.closeSequence(value),
        onSequenceActivity: (value) => engine?.extendSequence(value),
      }),
    );
    const server = createGsiServer({
      game,
      port: smoke ? 0 : GAME_INFO[game].port,
      token: authToken,
      onStatus: (value) => {
        serverStatuses.set(game, value);
        updateState();
      },
      onPayload: (payload) => {
        const detected = detectors.get(game).ingest(payload);
        for (const event of detected) {
          events.unshift(event);
          events.splice(50);
          send('game:event', event);
          if (settings.game === game && engine.getStatus().recording) {
            try {
              engine.trigger(event);
            } catch (error) {
              reportError(error);
            }
          }
        }
        updateState();
      },
    });
    gsiServers.push(server);
    try {
      await server.start();
    } catch (error) {
      reportError(error);
    }
  }
}

app
  .whenReady()
  .then(async () => {
    await loadSettings();
    const ffmpegPath = ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
    engine = new CaptureEngine({
      ffmpegPath,
      clipsDir,
      tempDir: path.join(app.getPath('temp'), 'clutch-capture-buffer'),
      onStatus: updateState,
      onError: reportError,
      onClip: (clip) => {
        clips.unshift(clip);
        updateState();
      },
    });
    installHandlers();
    await createWindows();
    await startGsi();
    if (!smoke) {
      for (const [key, callback] of [
        [
          'CommandOrControl+Shift+F8',
          () => {
            try {
              manualHighlight();
            } catch (error) {
              reportError(error);
            }
          },
        ],
        [
          'CommandOrControl+Shift+F9',
          async () => {
            settings.overlayEnabled = !settings.overlayEnabled;
            try {
              await persistSettings();
              updateState();
            } catch (error) {
              reportError(error);
            }
          },
        ],
      ])
        if (!globalShortcut.register(key, callback))
          reportError(new Error(`Atalho indisponível: ${key}`));
      statusTimer = setInterval(() => {
        for (const detector of detectors.values()) detector.tick();
        updateState();
      }, 1000);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const check = await mainWindow.webContents.executeJavaScript(
        `({title:document.title,app:!!document.querySelector('.app-shell'),bridge:typeof window.clutch?.getInitialState==='function'})`,
      );
      console.log('CLUTCH_SMOKE', JSON.stringify(check));
      await writeFile(
        path.join(app.getPath('userData'), 'smoke.png'),
        (await mainWindow.webContents.capturePage()).toPNG(),
      );
      console.log('CLUTCH_SMOKE_IMAGE', path.join(app.getPath('userData'), 'smoke.png'));
      if (captureSmoke || webcamSmoke) {
        const { runCaptureSmoke } = await import('./capture-smoke.js');
        await runCaptureSmoke({
          mainWindow,
          ffmpegPath,
          webcam: webcamSmoke,
          indexURL,
          startSyntheticRecording: () => engine.start(settings),
        });
      }
      for (const server of gsiServers) await server.stop();
      app.exit(check.app && check.bridge ? 0 : 1);
    }
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
app.on('window-all-closed', () => app.quit());
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});
app.on('before-quit', (event) => {
  if (engine?.isBusy() && mainWindow && !mainWindow.isDestroyed()) {
    event.preventDefault();
    if (!closing) {
      closing = true;
      mainWindow.webContents.send('app:close-request');
    }
  }
});
app.on('will-quit', () => {
  clearInterval(statusTimer);
  globalShortcut.unregisterAll();
  stopBlocker();
  for (const server of gsiServers) void server.stop();
});
