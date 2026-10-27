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
import { createHighlightErrorReporter } from './highlight-errors.js';
import { inspectGameInstallation, installGameIntegration } from './game-installation.js';
import { listGameSources } from './game-sources.js';
import { trashHighlight } from './highlight-files.js';
import { createCaptureHost } from './capture-host.js';
import { createSystemAudioCapture } from './system-audio-capture.js';
import {
  CAPTURE_PREVIEW_MAX_BYTES,
  CAPTURE_PREVIEW_MIN_INTERVAL_MS,
} from '../core/capture-preview.js';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, '../..');
const devURL =
  !app.isPackaged && process.env.CLUTCH_DEV_URL === 'http://127.0.0.1:5173'
    ? process.env.CLUTCH_DEV_URL
    : null;
const indexURL = devURL || pathToFileURL(path.join(root, 'dist/index.html')).href;
const captureSmoke = process.argv.includes('--capture-smoke-test');
const webcamSmoke = process.argv.includes('--webcam-smoke-test');
const workerSmoke = process.argv.includes('--worker-smoke-test');
const smoke = process.argv.includes('--smoke-test') || captureSmoke || webcamSmoke || workerSmoke;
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
let captureHost;
let captureStarting = false;
let captureStopping = false;
let captureEndPromise;
let captureDiagnostics = null;
let previewRequested = true;
let lastPreviewAt = 0;
let captureGeneration = 0;
let persistenceTail = Promise.resolve();
const deletingClips = new Set();
const detectors = new Map();
const gsiServers = [];
const serverStatuses = new Map();
const events = [];
const gameInstallations = new Map();
const installationRequests = new Map();
const installationEpochs = new Map();
const automaticHighlights = new Map();
let integrationOperations = 0;
let gameConfigurationMutation = false;
const systemAudioCapture = createSystemAudioCapture();

function automaticState(game, patch = {}) {
  const value = { ...automaticHighlights.get(game), ...patch };
  automaticHighlights.set(game, value);
  return value;
}

async function inspectInstallation(game, selectedPath = settings.gameExecutablePaths[game]) {
  const epoch = installationEpochs.get(game) || 0;
  const key = `${game}:${epoch}:${selectedPath}`;
  if (installationRequests.has(key)) return installationRequests.get(key);
  const operation = inspectGameInstallation(game, { token: authToken, selectedPath })
    .then((value) => {
      if (
        gameConfigurationMutation ||
        (installationEpochs.get(game) || 0) !== epoch ||
        settings.gameExecutablePaths[game] !== selectedPath
      )
        return value;
      const previous = gameInstallations.get(game);
      gameInstallations.set(game, { ...value, installedAt: previous?.installedAt || null });
      return value;
    })
    .finally(() => installationRequests.delete(key));
  installationRequests.set(key, operation);
  return operation;
}

function invalidateInstallation(game) {
  installationEpochs.set(game, (installationEpochs.get(game) || 0) + 1);
}

async function mutateIntegration(callback) {
  if (gameConfigurationMutation) throw new Error('Aguarde a configuração do jogo terminar.');
  if (engine.isBusy() || captureStarting || captureStopping)
    throw new Error('Pare a captura antes de alterar a integração do jogo.');
  const game = settings.game;
  gameConfigurationMutation = true;
  invalidateInstallation(game);
  try {
    return await integrationAction(callback);
  } finally {
    invalidateInstallation(game);
    gameConfigurationMutation = false;
  }
}

async function integrationAction(callback) {
  integrationOperations++;
  updateState();
  try {
    await callback();
  } finally {
    integrationOperations--;
    updateState();
  }
  return publicState();
}

function send(channel, value) {
  for (const win of [mainWindow, overlayWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, value);
  }
  const worker = captureHost?.getWindow();
  if (worker && !worker.isDestroyed() && ['app:state', 'app:error'].includes(channel)) {
    worker.webContents.send(
      channel,
      channel === 'app:state'
        ? {
            ...engine?.getStatus(),
            busy: captureStarting || captureStopping,
          }
        : value,
    );
  }
}
function reportError(error) {
  const message = error instanceof Error ? error.message : String(error);
  send('app:error', message);
  console.error('[Clutch]', message);
}
const reportHighlightError = createHighlightErrorReporter({
  onNotice: (message) => send('app:notice', message),
  onError: reportError,
});
function publicState() {
  const detector = detectors.get(settings.game);
  const gsi = { ...(detector?.getStatus() || {}), ...serverStatuses.get(settings.game) };
  gsi.connected = Boolean(gsi.connected && gsi.listening);
  const installation = gameInstallations.get(settings.game) || null;
  return {
    appVersion: app.getVersion(),
    platform: process.platform,
    ...settings,
    ...engine?.getStatus(),
    busy:
      captureStarting ||
      captureStopping ||
      Boolean(engine?.isBusy() && !engine.getStatus().recording),
    captureDiagnostics,
    cameraInfo: captureDiagnostics?.cameraInfo || null,
    clips,
    events: [...events],
    gsi,
    gameInstallation: installation,
    integrationBusy: integrationOperations > 0,
    integrationConfiguration: installation
      ? {
          gameFound: installation.found,
          installed:
            ['ready', 'outdated', 'unreadable'].includes(installation.configStatus) &&
            installation.found,
          matches: installation.configured,
          restartRequired: Boolean(
            installation.installedAt &&
            (!gsi.lastAcceptedAt || gsi.lastAcceptedAt < installation.installedAt),
          ),
          launchOptionConfigured: installation.launchOptionConfigured,
        }
      : null,
    automaticHighlights: automaticHighlights.get(settings.game) || {},
    setupInfo: { ...GAME_INFO[settings.game] },
  };
}
function syncCapturePreview() {
  const enabled =
    previewRequested &&
    (workerSmoke ||
      Boolean(
        mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.isVisible() &&
        !mainWindow.isMinimized() &&
        mainWindow.isFocused(),
      ));
  void captureHost?.setPreviewEnabled(enabled).catch(reportError);
  return enabled;
}
async function endCapture() {
  if (captureEndPromise) return captureEndPromise;
  captureGeneration++;
  captureStopping = true;
  updateState();
  captureEndPromise = (async () => {
    try {
      await captureHost?.stop();
    } finally {
      try {
        try {
          await systemAudioCapture.stop();
        } finally {
          await engine.stop();
        }
      } finally {
        selectedSource = null;
        stopBlocker();
        captureDiagnostics = null;
        captureStopping = false;
        updateState();
      }
    }
    return publicState();
  })();
  try {
    return await captureEndPromise;
  } finally {
    captureEndPromise = null;
  }
}
function requestClose() {
  if (closing) return;
  closing = true;
  void (async () => {
    try {
      await endCapture();
    } catch (error) {
      reportError(error);
    } finally {
      await captureHost?.destroy().catch(reportError);
      stopBlocker();
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
      app.quit();
    }
  })();
}
function updateState() {
  send('app:state', publicState());
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (settings.overlayEnabled && engine?.getStatus().recording) {
    if (!overlayWindow.isVisible()) overlayWindow.showInactive();
  } else if (overlayWindow.isVisible()) overlayWindow.hide();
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
function handleCapture(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!captureHost?.isSender(event)) {
      if (!smoke) throw new Error('Origem de captura não autorizada.');
      assertMain(event);
    }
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
    if (gameConfigurationMutation && ('game' in patch || 'gameExecutablePaths' in patch))
      throw new Error(
        'Aguarde a configuração do jogo terminar antes de trocar o jogo ou executável.',
      );
    if (
      (engine.isBusy() || captureStarting || captureStopping) &&
      Object.keys(patch).some((key) => key !== 'overlayEnabled')
    ) {
      throw new Error('Pare a captura antes de alterar jogo, áudio ou duração.');
    }
    const oldGame = settings.game;
    const oldExecutables = settings.gameExecutablePaths;
    settings = normalizeSettings({ ...settings, ...patch });
    for (const game of ['dota2', 'cs2']) {
      if (oldExecutables[game] !== settings.gameExecutablePaths[game]) {
        invalidateInstallation(game);
        gameInstallations.delete(game);
      }
    }
    if (oldGame !== settings.game) selectedSource = null;
    await persistSettings();
    updateState();
    return publicState();
  });
  handle('game:inspect', () => integrationAction(() => inspectInstallation(settings.game)));
  handle('game:install', () =>
    mutateIntegration(async () => {
      if (engine.isBusy() || captureStarting || captureStopping)
        throw new Error('Pare a captura antes de instalar a integração do jogo.');
      const game = settings.game;
      const installation = await installGameIntegration(game, authToken, {
        selectedPath: settings.gameExecutablePaths[game],
      });
      gameInstallations.set(game, { ...installation, installedAt: Date.now() });
      mainWindow.webContents.send(
        'app:notice',
        `Configuração do ${GAME_INFO[game].name} instalada. Abra novamente o jogo para ele carregar a integração.`,
      );
    }),
  );
  handle('game:select-executable', () =>
    mutateIntegration(async () => {
      if (engine.isBusy() || captureStarting || captureStopping)
        throw new Error('Pare a captura antes de escolher o executável do jogo.');
      const game = settings.game;
      const executable = game === 'cs2' ? 'cs2.exe' : 'dota2.exe';
      const selection = await dialog.showOpenDialog(mainWindow, {
        title: `Localizar ${executable}`,
        defaultPath: gameInstallations.get(game)?.executablePath || app.getPath('documents'),
        filters: [{ name: executable, extensions: ['exe'] }],
        properties: ['openFile'],
      });
      if (selection.canceled || !selection.filePaths[0]) return;
      const installation = await inspectGameInstallation(game, {
        token: authToken,
        selectedPath: selection.filePaths[0],
      });
      if (!installation.found)
        throw new Error(`Escolha o ${executable} dentro da instalação do ${GAME_INFO[game].name}.`);
      settings = normalizeSettings({
        ...settings,
        gameExecutablePaths: {
          ...settings.gameExecutablePaths,
          [game]: installation.executablePath,
        },
      });
      await persistSettings();
      gameInstallations.set(game, installation);
    }),
  );
  handle('capture:sources', async () =>
    (await gameSources()).map((source) => ({
      id: source.id,
      name: source.name,
    })),
  );
  handle('audio:devices', () => systemAudioCapture.listOutputDevices());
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
  handle('capture:begin', async ({ sourceId } = {}) => {
    if (gameConfigurationMutation)
      throw new Error('Aguarde a configuração do jogo terminar antes de iniciar a captura.');
    if (captureStarting || captureStopping || engine.isBusy() || captureHost.getPhase() !== 'idle')
      throw new Error('Uma captura já está ativa ou sendo finalizada.');
    if (typeof sourceId !== 'string') throw new Error('Selecione a janela do jogo.');
    captureStarting = true;
    captureDiagnostics = null;
    updateState();
    try {
      const result = await captureHost.start({ ...settings, sourceId });
      syncCapturePreview();
      return { ...publicState(), notice: result?.notice || '' };
    } catch (error) {
      await captureHost.stop().catch(() => {});
      await engine.stop();
      stopBlocker();
      throw error;
    } finally {
      captureStarting = false;
      updateState();
    }
  });
  handle('capture:end', endCapture);
  handle('capture:preview-enabled', (enabled) => {
    previewRequested = enabled === true;
    return syncCapturePreview();
  });
  handleCapture('capture:diagnostics', (value) => {
    if (!value || typeof value !== 'object') return;
    const number = (entry, max = 1000000) =>
      Number.isFinite(entry) ? Math.max(0, Math.min(max, entry)) : 0;
    const camera = value.cameraInfo;
    captureDiagnostics = {
      previewEnabled: value.previewEnabled === true,
      recordingFormat: value.recordingFormat === 'mp4-h264' ? 'mp4-h264' : 'webm-vp8',
      microphoneName:
        typeof value.microphoneName === 'string' ? value.microphoneName.slice(0, 256) : '',
      systemAudioDeviceName:
        typeof value.systemAudioDeviceName === 'string'
          ? value.systemAudioDeviceName.slice(0, 512)
          : '',
      mainThreadLagMs: number(value.mainThreadLagMs),
      pendingBytes: number(value.pendingBytes, 24 * 1024 * 1024),
      audio: {
        system: number(value.audio?.system, 1),
        microphone: number(value.audio?.microphone, 1),
      },
      video: value.video
        ? Object.fromEntries(
            [
              'cameraFPS',
              'gameFPS',
              'outputFPS',
              'cameraFrames',
              'gameFrames',
              'cameraMaxGapMs',
              'drawAverageMs',
              'drawMaxMs',
            ].map((key) => [key, number(value.video[key])]),
          )
        : null,
      cameraInfo: camera
        ? {
            width: number(camera.width, 8192),
            height: number(camera.height, 8192),
            frameRate: number(camera.frameRate, 240),
          }
        : null,
    };
    if (typeof value.error === 'string' && value.error)
      reportError(new Error(value.error.slice(0, 1400)));
    if (typeof value.notice === 'string' && value.notice)
      mainWindow?.webContents.send('app:notice', value.notice.slice(0, 1000));
    updateState();
    if (
      value.recording === false &&
      value.busy === false &&
      !captureStarting &&
      !captureStopping &&
      captureHost.getPhase() === 'running'
    ) {
      void endCapture().catch(reportError);
    }
  });
  handleCapture('capture:preview', (bytes) => {
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength > CAPTURE_PREVIEW_MAX_BYTES ||
      Date.now() - lastPreviewAt < CAPTURE_PREVIEW_MIN_INTERVAL_MS
    )
      return false;
    if (!syncCapturePreview() || !engine.getStatus().recording) return false;
    lastPreviewAt = Date.now();
    mainWindow.webContents.send('capture:preview', bytes);
    return true;
  });
  handleCapture('audio:start', async (deviceKey) => {
    if (
      !selectedSource ||
      !settings.systemAudioEnabled ||
      !settings.systemAudioDeviceKey ||
      deviceKey !== settings.systemAudioDeviceKey
    )
      throw new Error('A saída de áudio não foi autorizada para esta captura.');
    const generation = captureGeneration;
    const contents = captureHost.getWindow()?.webContents;
    if (!contents || contents.isDestroyed()) throw new Error('A captura não está disponível.');
    const current = () =>
      generation === captureGeneration &&
      contents === captureHost.getWindow()?.webContents &&
      !contents.isDestroyed();
    const metadata = await systemAudioCapture.start({
      deviceKey,
      onPCM: (packet) => {
        if (current()) contents.send('audio:pcm', packet);
        else void systemAudioCapture.stop().catch(reportError);
      },
      onError: (error) => {
        if (current()) {
          const status = systemAudioCapture.getStatus();
          contents.send('audio:error', {
            sessionId: status.sessionId,
            message: String(error?.message || error).slice(0, 1000),
          });
        }
      },
    });
    if (!current()) {
      await systemAudioCapture.stop();
      throw new Error('O início da captura de áudio foi cancelado.');
    }
    return metadata;
  });
  handleCapture('audio:stop', (metadata = {}) => {
    const current = systemAudioCapture.getStatus();
    if (metadata.sessionId && metadata.sessionId !== current.sessionId) return false;
    return systemAudioCapture.stop();
  });
  handleCapture('audio:ack', (metadata) => systemAudioCapture.ack(metadata));
  handleCapture('capture:prepare', async (id) => {
    if (engine.getStatus().recording) throw new Error('Uma captura já está ativa.');
    if (workerSmoke && id === 'synthetic-dota') {
      selectedSource = { id };
      return true;
    }
    const generation = captureGeneration;
    const sources = await gameSources();
    if (generation !== captureGeneration) throw new Error('A preparação da captura foi cancelada.');
    selectedSource = sources.find((source) => source.id === id) || null;
    if (!selectedSource) throw new Error('Abra o jogo e selecione novamente sua janela.');
    return true;
  });
  handleCapture('capture:start', async (options = {}) => {
    if (process.platform !== 'win32')
      throw new Error('Esta primeira versão suporta captura no Windows.');
    if (!selectedSource) throw new Error('Selecione a janela do jogo.');
    const generation = captureGeneration;
    const source = selectedSource;
    const sources = workerSmoke ? [source] : await gameSources();
    if (generation !== captureGeneration) throw new Error('A preparação da captura foi cancelada.');
    if (!sources.some((item) => item.id === source.id))
      throw new Error('A janela do jogo foi fechada.');
    const recordingFormat = options.recordingFormat || 'webm-vp8';
    if (!['webm-vp8', 'mp4-h264'].includes(recordingFormat))
      throw new Error('Formato de captura inválido.');
    const recordingStartedAt = options.recordingStartedAt;
    if (
      recordingStartedAt !== undefined &&
      (!Number.isFinite(recordingStartedAt) ||
        recordingStartedAt < Date.now() - 30000 ||
        recordingStartedAt > Date.now() + 1000)
    )
      throw new Error('Relógio de captura inválido.');
    await engine.start({ ...settings, recordingFormat, recordingStartedAt });
    if (generation !== captureGeneration) {
      await engine.stop();
      throw new Error('A preparação da captura foi cancelada.');
    }
    detectors.get(settings.game)?.resetCaptureSequence();
    automaticState(settings.game, {
      captureStartedAt: Date.now(),
      lastTriggerStatus: null,
      lastSaveErrorAt: null,
    });
    blocker = powerSaveBlocker.start('prevent-app-suspension');
    updateState();
    return engine.getStatus();
  });
  handleCapture('capture:chunk', async (data) => {
    if (!(data instanceof Uint8Array) || data.byteLength > 8 * 1024 * 1024)
      throw new Error('Bloco de captura inválido.');
    await engine.writeChunk(data);
  });
  handleCapture('capture:stop', async () => {
    try {
      try {
        await systemAudioCapture.stop();
      } finally {
        await engine.stop();
      }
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
      await endCapture();
      await captureHost?.destroy();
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
  captureHost = createCaptureHost({
    createWindow: () => {
      captureGeneration++;
      const win = new BrowserWindow({
        title: 'Clutch Capture · captura',
        width: 640,
        height: 360,
        show: false,
        skipTaskbar: true,
        webPreferences,
      });
      secureWindow(win);
      return win;
    },
    url: `${indexURL}?capture-worker=1${workerSmoke ? '&synthetic-capture=1' : ''}`,
    onUnexpectedClose: (error) => {
      reportError(error);
      return endCapture().catch(reportError);
    },
  });
  mainWindow = new BrowserWindow({
    title: 'Clutch Capture',
    width: 1440,
    height: 960,
    minWidth: 1000,
    minHeight: 760,
    backgroundColor: '#101211',
    show: false,
    // The capture has its own unthrottled window. Let the dashboard sleep
    // while minimized/hidden instead of competing with the game for frames.
    webPreferences: { ...webPreferences, backgroundThrottling: true },
  });
  secureWindow(mainWindow);
  mainWindow.on('close', (event) => {
    if (
      engine.isBusy() ||
      captureStarting ||
      captureStopping ||
      captureHost.getPhase() !== 'idle'
    ) {
      event.preventDefault();
      requestClose();
    }
  });
  mainWindow.on('closed', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.destroy();
    void captureHost.destroy().catch(reportError);
    app.quit();
  });
  mainWindow.webContents.on('render-process-gone', async () => {
    try {
      await endCapture();
    } catch (error) {
      reportError(error);
    }
    stopBlocker();
  });
  mainWindow.once('ready-to-show', () => {
    if (!smoke) mainWindow.show();
  });
  for (const event of ['show', 'hide', 'focus', 'blur', 'minimize', 'restore'])
    mainWindow.on(event, syncCapturePreview);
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
      (contents === mainWindow.webContents || contents === captureHost.getWindow()?.webContents) &&
      details?.isMainFrame !== false &&
      (permission === 'media' || (permission === 'display-capture' && selectedSource !== null))
    );
  });
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowed =
      (contents === mainWindow.webContents || contents === captureHost.getWindow()?.webContents) &&
      details.isMainFrame !== false &&
      (permission === 'media' || (permission === 'display-capture' && selectedSource !== null));
    callback(allowed);
  });
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const allowedFrame =
        request.frame === captureHost.getWindow()?.webContents.mainFrame ||
        (smoke && request.frame === mainWindow.webContents.mainFrame);
      if (!allowedFrame || !selectedSource) return callback({});
      const generation = captureGeneration;
      const sourceId = selectedSource.id;
      const source = (await gameSources()).find((item) => item.id === sourceId);
      if (!source || generation !== captureGeneration) return callback({});
      callback({
        video: source,
        ...(settings.systemAudioEnabled && !settings.systemAudioDeviceKey && request.audioRequested
          ? { audio: 'loopback' }
          : {}),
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
        onPlayerActivity: (event) => {
          events.unshift(event);
          events.splice(50);
          send('game:event', event);
        },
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
          automaticState(game, {
            lastEventAt: event.timestamp,
            lastEventType: event.type,
            label: event.label,
          });
          if (settings.game === game && engine.getStatus().recording) {
            try {
              engine.trigger(event);
              automaticState(game, { lastTriggerAt: Date.now(), lastTriggerStatus: 'pending' });
            } catch (error) {
              automaticState(game, {
                lastTriggerAt: Date.now(),
                lastTriggerStatus: error?.code === 'HIGHLIGHT_QUEUE_FULL' ? 'queue-full' : 'error',
              });
              reportHighlightError(error);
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
      onError: (error) => {
        automaticState(settings.game, { lastSaveErrorAt: Date.now() });
        reportError(error);
      },
      onClip: (clip) => {
        clips.unshift(clip);
        if (clip.sequenceKind)
          automaticState(clip.game, {
            lastSavedAt: Date.now(),
            lastSavedEventAt: Date.parse(clip.createdAt),
            lastSaveErrorAt: null,
          });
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
              reportHighlightError(error);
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
      if (workerSmoke) {
        settings = normalizeSettings({
          ...settings,
          preSeconds: 5,
          postSeconds: 5,
          fps: 60,
          webcamEnabled: true,
          micEnabled: true,
          systemAudioEnabled: true,
        });
        const { runWorkerSmoke } = await import('./worker-smoke.js');
        await runWorkerSmoke({
          mainWindow,
          captureHost,
          engine,
          ffmpegPath,
          settings,
          sendGamePayload: async (payload, authorized = true) => {
            const address = serverStatuses.get('dota2');
            const response = await fetch(`http://127.0.0.1:${address.port}/gsi`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...payload,
                auth: { token: authorized ? authToken : 'synthetic-invalid-token' },
              }),
            });
            return response.status;
          },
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
  if (
    (engine?.isBusy() ||
      captureStarting ||
      captureStopping ||
      !['idle', 'destroyed'].includes(captureHost?.getPhase() || 'idle')) &&
    mainWindow &&
    !mainWindow.isDestroyed()
  ) {
    event.preventDefault();
    requestClose();
  }
});
app.on('will-quit', () => {
  clearInterval(statusTimer);
  globalShortcut.unregisterAll();
  stopBlocker();
  for (const server of gsiServers) void server.stop();
  void systemAudioCapture.stop().catch(() => {});
});
