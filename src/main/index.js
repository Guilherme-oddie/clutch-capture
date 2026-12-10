import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
  powerSaveBlocker,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
} from 'electron';
import { mkdir, readFile, writeFile, rename, rm, rmdir } from 'node:fs/promises';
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
  isIntegratedGame,
  isAutomaticCaptureEnabled,
} from '../core/settings.js';
import { GameEventDetector } from '../core/game-events.js';
import { createGsiServer } from './gsi-server.js';
import { CaptureEngine } from './capture-engine.js';
import { createCaptureFinalizer } from './capture-finalizer.js';
import { createHighlightErrorReporter } from './highlight-errors.js';
import { inspectGameInstallation, installGameIntegration } from './game-installation.js';
import { createGameSourceCatalog, isScreenSourceId } from './game-sources.js';
import { createAutoCapture } from './auto-capture.js';
import { createLoginStartup, BACKGROUND_ARGUMENT } from './login-startup.js';
import { createClipLibrary } from './clip-library.js';
import { createClipPlayback } from './clip-playback.js';
import { createGameplayRecordings } from './gameplay-recordings.js';
import { createQuickCapture } from './quick-capture.js';
import { inspectQuickCapture } from './quick-capture-metrics.js';
import { createCaptureHost } from './capture-host.js';
import { createControllerShortcut } from './controller-shortcut.js';
import { createXInputReader } from './xinput-controller.js';
import { createSystemAudioCapture } from './system-audio-capture.js';
import { createUiStatePublisher, overlayState } from './ui-state.js';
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
const backgroundSmoke = process.argv.includes('--background-smoke-test');
const smoke =
  process.argv.includes('--smoke-test') ||
  captureSmoke ||
  webcamSmoke ||
  workerSmoke ||
  backgroundSmoke;
const background = backgroundSmoke || (!smoke && process.argv.includes(BACKGROUND_ARGUMENT));
protocol.registerSchemesAsPrivileged([
  { scheme: 'clutch-clip', privileges: { standard: true, secure: true, stream: true } },
]);
app.setName('Clutch Capture');
if (process.platform === 'win32') app.setAppUserModelId('com.clutchcapture.desktop');
if (!smoke && !app.requestSingleInstanceLock()) app.exit(0);
if (smoke) app.setPath('userData', path.join(os.tmpdir(), `clutch-smoke-${randomUUID()}`));
let mainWindow, overlayWindow, engine, clipsDir, settingsFile, authToken;
let settings = { ...DEFAULT_SETTINGS };
let selectedSource = null;
let requestedSourceId = null;
let clips = [];
let clipLibrary;
let clipPlayback;
let gameplayRecordings;
let gameplayCapture = null;
let recordings = [];
let quickCapture;
let quickTestDir;
let blocker = null;
let closing = false;
let closingPromise;
let shutdownComplete = false;
let foregroundRequested = !background;
let tray;
let traySignature = '';
let autoCapture;
let autoCaptureStatus = { phase: 'disabled', paused: false, error: '', game: null };
let startupStatus = { supported: false, enabled: false, error: '' };
let settingsMutation = false;
let cameraPreviewActive = false;
let backgroundSmokeSources = [];
const powerBlocks = new Set();
const loginStartup = createLoginStartup({ app, disabled: smoke });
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
const detectors = new Map();
const gsiServers = [];
const serverStatuses = new Map();
let events = [];
const gameInstallations = new Map();
const installationRequests = new Map();
const installationEpochs = new Map();
const automaticHighlights = new Map();
let integrationOperations = 0;
let gameConfigurationMutation = false;
const systemAudioCapture = createSystemAudioCapture();
const controllerShortcut =
  !smoke && process.platform === 'win32'
    ? createControllerShortcut({
        createReader: createXInputReader,
        onTrigger: triggerManualHighlightShortcut,
        onError: (error) => {
          console.warn('[Clutch controller shortcut]', error.message);
          send('app:notice', 'The controller shortcut is unavailable for this capture.');
        },
      })
    : null;
const uiStatePublisher = createUiStatePublisher();
const gameSourceCatalog = createGameSourceCatalog(desktopCapturer, {
  getExcludedWindowIds: () =>
    BrowserWindow.getAllWindows().map((window) => window.getMediaSourceId()),
});
const captureFinalizer = createCaptureFinalizer({
  stopAudio: () => systemAudioCapture.stop(),
  stopEngine: () => engine?.stop(),
  waitForInputClosed: () => engine?.waitForInputClosed(),
  onSettled: () => {
    clearGameplayCapture(gameplayCapture);
    selectedSource = null;
    stopBlocker();
    updateState();
    const worker = captureHost?.getWindow();
    // Never await host.stop() inside the worker's own stop IPC handler.
    queueMicrotask(() => {
      if (captureHost?.getWindow() === worker) void captureHost?.stop().catch(reportError);
    });
  },
  onError: reportError,
});

function automaticState(game, patch = {}) {
  const value = { ...automaticHighlights.get(game), ...patch };
  automaticHighlights.set(game, value);
  return value;
}

async function inspectInstallation(game, selectedPath = settings.gameExecutablePaths[game]) {
  if (!isIntegratedGame(game)) throw new Error('This capture mode has no game integration.');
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
  if (!isIntegratedGame(settings.game))
    throw new Error('This capture mode has no game integration.');
  if (gameConfigurationMutation) throw new Error('Wait for game configuration to finish.');
  if (engine.isBusy() || captureStarting || captureStopping)
    throw new Error('Stop capture before changing the game integration.');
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
  if (channel === 'app:state') {
    uiStatePublisher.publish({ dashboard: mainWindow, overlay: overlayWindow }, value);
  } else {
    for (const win of [mainWindow, overlayWindow]) {
      if (win && !win.isDestroyed()) win.webContents.send(channel, value);
    }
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
function reportCaptureError(error) {
  if (quickCapture?.fail(error)) console.error('[Clutch capture test]', error.message);
  else reportError(error);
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
    startWithWindows: startupStatus.supported ? startupStatus.enabled : settings.startWithWindows,
    startup: startupStatus,
    autoCapture: autoCaptureStatus,
    ...(selectedSource ? { sourceId: selectedSource.id } : {}),
    ...engine?.getStatus(),
    busy:
      captureStarting ||
      captureStopping ||
      Boolean(engine?.isBusy() && !engine.getStatus().recording),
    captureDiagnostics,
    gameplayRecording: Boolean(gameplayCapture),
    gameplayStartedAt: gameplayCapture?.startedAt ?? null,
    recordings,
    recordingsFolder: gameplayRecordings?.folder,
    quickCapture: quickCapture?.getState(),
    cameraInfo: captureDiagnostics?.cameraInfo || null,
    clips,
    events,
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
          missingWeaponData: installation.missingWeaponData,
          restartRequired: Boolean(
            installation.installedAt &&
            (!gsi.lastAcceptedAt || gsi.lastAcceptedAt < installation.installedAt),
          ),
          launchOptionConfigured: installation.launchOptionConfigured,
        }
      : null,
    automaticHighlights: automaticHighlights.get(settings.game) || {},
    setupInfo: isIntegratedGame(settings.game) ? { ...GAME_INFO[settings.game] } : null,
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
  const gameplay = gameplayCapture;
  clearInterval(gameplay?.spaceTimer);
  captureGeneration++;
  captureStopping = true;
  updateState();
  captureEndPromise = (async () => {
    try {
      await captureHost?.stop();
    } finally {
      try {
        await captureFinalizer.stop();
      } finally {
        clearGameplayCapture(gameplay);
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
function stopCurrentCapture() {
  return quickCapture?.isActive() ? quickCapture.cancel() : endCapture();
}

function clearGameplayCapture(request) {
  if (!request || gameplayCapture !== request) return;
  clearInterval(request.spaceTimer);
  gameplayCapture = null;
  autoCapture?.wake();
}

function watchGameplaySpace(request) {
  request.spaceTimer = setInterval(async () => {
    if (request.checkingSpace || request !== gameplayCapture || captureStopping) return;
    request.checkingSpace = true;
    const space = await gameplayRecordings.checkSpace().catch(() => null);
    request.checkingSpace = false;
    if (space?.hasSpace || request !== gameplayCapture || captureStopping) return;
    send(
      'app:notice',
      space
        ? 'Disk space is low. Saving the gameplay recorded so far.'
        : 'The recordings drive is unavailable. Stopping gameplay capture.',
    );
    void pauseAutomation().catch(reportError);
  }, 10_000);
  request.spaceTimer.unref();
}

function requestClose() {
  if (closingPromise) return closingPromise;
  closing = true;
  autoCapture?.dispose();
  closingPromise = (async () => {
    try {
      await stopCurrentCapture();
    } catch (error) {
      reportError(error);
    } finally {
      await captureHost?.destroy().catch(reportError);
      await quickCapture?.dispose();
      if (quickTestDir) await rmdir(quickTestDir).catch(() => {});
      await Promise.allSettled(gsiServers.map((server) => server.stop()));
      await persistenceTail;
      stopBlocker();
      tray?.destroy();
      tray = null;
      if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.destroy();
      shutdownComplete = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
      app.quit();
    }
  })();
  return closingPromise;
}
function updateState() {
  const state = publicState();
  controllerShortcut?.setEnabled(
    Boolean(state.recording && !state.busy && !closing && !quickCapture?.isActive()),
  );
  send('app:state', state);
  updateTray();
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (settings.overlayEnabled && engine?.getStatus().recording && !quickCapture?.isActive()) {
    if (!overlayWindow.isVisible()) overlayWindow.showInactive();
  } else if (overlayWindow.isVisible()) overlayWindow.hide();
}

function showDashboard() {
  foregroundRequested = true;
  if (!mainWindow || mainWindow.isDestroyed() || closing) return;
  startupStatus = loginStartup.getStatus();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  updateState();
}

async function pauseAutomation() {
  if (quickCapture?.isActive()) {
    await quickCapture.cancel();
    return publicState();
  }
  if (isIntegratedGame(settings.game)) autoCapture?.pause();
  await endCapture();
  updateState();
  return publicState();
}

function resumeAutomation() {
  if (isIntegratedGame(settings.game)) autoCapture?.resume();
  updateState();
  return publicState();
}

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  const recording = engine?.getStatus().recording;
  const testing = quickCapture?.isActive();
  const recordingGameplay = Boolean(gameplayCapture);
  const manualOnly = !isIntegratedGame(settings.game);
  const labels = {
    disabled: 'Automatic capture off',
    waiting: 'Waiting for game',
    starting: 'Starting capture',
    recording: 'Recording',
    paused: 'Automatic capture paused',
    ambiguous: 'Choose a game window in Clutch Capture',
    retrying: 'Retrying capture',
    error: 'Capture needs attention',
    stopping: 'Finishing capture',
  };
  let caption = manualOnly
    ? 'Manual capture'
    : labels[autoCaptureStatus.phase] || 'Waiting for game';
  if (testing) caption = 'Capture test';
  else if (recordingGameplay) {
    if (recording) caption = 'Recording gameplay';
    else caption = captureStarting ? 'Starting gameplay recording' : 'Saving gameplay recording';
  } else if (recording) {
    caption = manualOnly
      ? 'Recording selected window'
      : `Recording ${GAME_INFO[settings.game].name}`;
  }
  const signature = JSON.stringify([
    caption,
    autoCaptureStatus.paused,
    settings.autoCaptureEnabled,
    manualOnly,
    testing,
    recordingGameplay,
  ]);
  if (signature === traySignature) return;
  traySignature = signature;
  tray.setToolTip(`Clutch Capture · ${caption}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: caption, enabled: false },
      { type: 'separator' },
      { label: 'Open Clutch Capture', click: showDashboard },
      {
        label: 'Automatic capture',
        type: 'checkbox',
        checked: settings.autoCaptureEnabled,
        enabled: !manualOnly,
        click: (item) => void saveSettings({ autoCaptureEnabled: item.checked }).catch(reportError),
      },
      {
        label: testing
          ? 'Cancel capture test'
          : recordingGameplay
            ? 'Stop and save gameplay'
            : manualOnly
              ? 'Stop capture'
              : autoCaptureStatus.paused
                ? 'Resume automatic capture'
                : 'Pause and stop capture',
        enabled:
          testing || recordingGameplay || isAutomaticCaptureEnabled(settings) || Boolean(recording),
        click: () => {
          if (!testing && !recordingGameplay && !manualOnly && autoCaptureStatus.paused)
            resumeAutomation();
          else void pauseAutomation().catch(reportError);
        },
      },
      { type: 'separator' },
      { label: 'Exit', click: () => void requestClose().catch(reportError) },
    ]),
  );
}

async function createTray() {
  const icon = nativeImage.createFromPath(
    app.isPackaged
      ? path.join(process.resourcesPath, 'tray.png')
      : path.join(root, 'build', 'tray.png'),
  );
  if (icon.isEmpty()) throw new Error('The Clutch Capture tray icon is missing.');
  tray = new Tray(icon);
  tray.on('double-click', showDashboard);
  updateTray();
}

function assertCanStartCapture(sourceId, automaticGame) {
  if (closing || powerBlocks.size)
    throw new Error('Capture is unavailable while Windows is locked or suspended.');
  if (gameConfigurationMutation || settingsMutation)
    throw new Error('Wait for configuration to finish before starting capture.');
  if (cameraPreviewActive) throw new Error('Close the camera preview before starting capture.');
  if (captureStarting || captureStopping || engine.isBusy() || captureHost.getPhase() !== 'idle')
    throw new Error('A capture is already active or shutting down.');
  if (typeof sourceId !== 'string' || !sourceId.trim()) throw new Error('Select the game window.');
  if (isScreenSourceId(sourceId) && (settings.game !== 'other' || automaticGame))
    throw new Error('Screen capture is available only in Other games.');
  if (automaticGame && (!isAutomaticCaptureEnabled(settings) || autoCaptureStatus.paused))
    throw new Error('Automatic capture is paused.');
}

async function beginCapture({ sourceId } = {}, automaticGame = null, { testSpec, gameplay } = {}) {
  assertCanStartCapture(sourceId, automaticGame);
  if (quickCapture?.isActive() && (!testSpec || quickCapture.testSpec() !== testSpec))
    throw new Error('Wait for the capture test to finish.');
  const request = gameplay ? { spec: null, startedAt: null } : null;
  if (request) gameplayCapture = request;
  captureStarting = true;
  requestedSourceId = sourceId;
  const preparationGeneration = captureGeneration;
  captureDiagnostics = null;
  updateState();
  try {
    if (request) request.spec = await gameplayRecordings.prepare();
    if (automaticGame && automaticGame !== settings.game) {
      if (!isIntegratedGame(automaticGame)) throw new Error('Invalid game.');
      settings = normalizeSettings({ ...settings, game: automaticGame });
      selectedSource = null;
      await persistSettings();
    }
    if (
      closing ||
      powerBlocks.size ||
      preparationGeneration !== captureGeneration ||
      (automaticGame && (!isAutomaticCaptureEnabled(settings) || autoCaptureStatus.paused))
    )
      throw new Error('Capture preparation was cancelled.');
    const result = await captureHost.start({ ...settings, sourceId });
    if (request === gameplayCapture && request?.startedAt) watchGameplaySpace(request);
    syncCapturePreview();
    return { ...publicState(), notice: result?.notice || '' };
  } catch (error) {
    try {
      await captureHost.stop().catch(() => {});
      await engine.stop();
    } finally {
      if (request?.spec) {
        // A worker can fail before handing this reservation to the engine.
        await gameplayRecordings.finish(request.spec, { failed: true }).catch(reportError);
      }
      clearGameplayCapture(request);
      stopBlocker();
    }
    throw error;
  } finally {
    requestedSourceId = null;
    captureStarting = false;
    updateState();
  }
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

async function confirmLibraryTrash(selected, { multiple }, itemLabel) {
  const item = itemLabel.toLowerCase();
  const count = selected.length;
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: `Delete ${item}${multiple ? 's' : ''}`,
    message: multiple
      ? `Move ${count} selected ${item}${count === 1 ? '' : 's'} to the Recycle Bin?`
      : `Move “${selected[0].label || itemLabel}” to the Recycle Bin?`,
    detail:
      'The videos and their metadata will be removed from the library. You can restore them from the Windows Recycle Bin.',
    buttons: ['Cancel', 'Move to Recycle Bin'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return confirmation.response === 1;
}

async function loadSettings() {
  await mkdir(app.getPath('userData'), { recursive: true });
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  let stored = {};
  try {
    stored = JSON.parse(await readFile(settingsFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Invalid configuration; using defaults.');
  }
  settings = normalizeSettings(stored);
  authToken = /^[a-f0-9]{64}$/.test(stored.authToken)
    ? stored.authToken
    : randomBytes(32).toString('hex');
  clipsDir = path.join(app.getPath('videos'), 'Clutch Capture');
  if (smoke) clipsDir = path.join(app.getPath('userData'), 'clips');
  await mkdir(clipsDir, { recursive: true });
  await persistSettings();
  clipLibrary = createClipLibrary({
    clipsDir,
    onChange: (next) => {
      clips = next;
      if (engine) updateState();
    },
    trashItem: (file) => shell.trashItem(file),
    confirmDelete: (selected, options) => confirmLibraryTrash(selected, options, 'Highlight'),
  });
  await clipLibrary.refresh();
}
function assertMain(event) {
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    throw new Error('Unauthorized origin.');
  }
}
function handle(channel, callback, overlayCallback) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (
      overlayCallback &&
      event.sender === overlayWindow?.webContents &&
      event.senderFrame === overlayWindow.webContents.mainFrame
    ) {
      return overlayCallback(...args);
    }
    assertMain(event);
    return callback(...args);
  });
}
function handleCapture(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!captureHost?.isSender(event)) {
      if (!smoke) throw new Error('Unauthorized capture origin.');
      assertMain(event);
    }
    return callback(...args);
  });
}
function captureSourceType(id) {
  return isScreenSourceId(id) ? 'screen' : 'window';
}
async function gameSources(sourceType = 'window') {
  if (sourceType !== 'window' && sourceType !== 'screen')
    throw new Error('Invalid capture source type.');
  if (sourceType === 'screen' && settings.game !== 'other')
    throw new Error('Screen capture is available only in Other games.');
  if (backgroundSmoke) {
    return backgroundSmokeSources.filter(
      (source) =>
        captureSourceType(source.id) === sourceType &&
        (settings.game === 'other' || source.game === settings.game),
    );
  }
  return gameSourceCatalog.forGame(settings.game, sourceType);
}
function stopBlocker() {
  if (blocker !== null && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
  blocker = null;
}
function manualHighlight() {
  if (quickCapture?.isActive()) throw new Error('Wait for the capture test to finish.');
  const event = {
    id: randomUUID(),
    label: 'Manual highlight',
    game: settings.game,
    timestamp: Date.now(),
    type: 'manual',
  };
  engine.trigger(event);
  events = [event, ...events].slice(0, 50);
  send('game:event', event);
  updateState();
  return event;
}

function triggerManualHighlightShortcut() {
  if (quickCapture?.isActive()) return;
  try {
    manualHighlight();
  } catch (error) {
    reportHighlightError(error);
  }
}

async function saveSettings(patch) {
  if (closing) throw new Error('Clutch Capture is shutting down.');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    throw new Error('Invalid configuration.');
  if (settingsMutation) throw new Error('Wait for the previous settings change to finish.');
  if (gameConfigurationMutation && ('game' in patch || 'gameExecutablePaths' in patch))
    throw new Error(
      'Wait for game configuration to finish before changing the game or executable.',
    );
  const liveSettings = new Set(['overlayEnabled', 'startWithWindows', 'autoCaptureEnabled']);
  if (
    (engine.isBusy() || captureStarting || captureStopping || quickCapture?.isActive()) &&
    Object.keys(patch).some((key) => !liveSettings.has(key))
  )
    throw new Error('Stop capture before changing the game, audio or duration.');
  settingsMutation = true;
  const previous = settings;
  const next = normalizeSettings({ ...settings, ...patch });
  const changesStartup = 'startWithWindows' in patch;
  try {
    if (changesStartup) startupStatus = loginStartup.setEnabled(next.startWithWindows);
    settings = next;
    await persistSettings();
    for (const game of ['dota2', 'cs2']) {
      if (previous.gameExecutablePaths[game] !== settings.gameExecutablePaths[game]) {
        invalidateInstallation(game);
        gameInstallations.delete(game);
      }
    }
    if (previous.game !== settings.game) selectedSource = null;
    if (!isAutomaticCaptureEnabled(previous) && isAutomaticCaptureEnabled(settings))
      autoCapture?.resume();
    else if (
      isAutomaticCaptureEnabled(settings) &&
      !autoCaptureStatus.paused &&
      Object.keys(patch).some((key) => !liveSettings.has(key) && key !== 'gameExecutablePaths')
    )
      autoCapture?.resume();
    return publicState();
  } catch (error) {
    settings = previous;
    if (changesStartup) {
      try {
        startupStatus = loginStartup.setEnabled(previous.startWithWindows);
      } catch {
        startupStatus = loginStartup.getStatus();
      }
    }
    throw error;
  } finally {
    settingsMutation = false;
    autoCapture?.wake();
    updateState();
  }
}

function installHandlers() {
  handle(
    'app:initial',
    () => publicState(),
    () => overlayState(publicState()),
  );
  handle('app:settings', saveSettings);
  handle('automation:pause', pauseAutomation);
  handle('automation:resume', resumeAutomation);
  handle('camera:preview-active', (active) => {
    cameraPreviewActive = active === true;
    autoCapture?.wake();
    return true;
  });
  handle('game:inspect', () => integrationAction(() => inspectInstallation(settings.game)));
  handle('game:install', () =>
    mutateIntegration(async () => {
      if (engine.isBusy() || captureStarting || captureStopping)
        throw new Error('Stop capture before installing the game integration.');
      const game = settings.game;
      const installation = await installGameIntegration(game, authToken, {
        selectedPath: settings.gameExecutablePaths[game],
      });
      gameInstallations.set(game, { ...installation, installedAt: Date.now() });
      mainWindow.webContents.send(
        'app:notice',
        `Configuration installed for ${GAME_INFO[game].name}. Restart the game to load the integration.`,
      );
    }),
  );
  handle('game:select-executable', () =>
    mutateIntegration(async () => {
      if (engine.isBusy() || captureStarting || captureStopping)
        throw new Error('Stop capture before choosing the game executable.');
      const game = settings.game;
      const executable = game === 'cs2' ? 'cs2.exe' : 'dota2.exe';
      const selection = await dialog.showOpenDialog(mainWindow, {
        title: `Locate ${executable}`,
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
        throw new Error(`Choose ${executable} from the ${GAME_INFO[game].name} installation.`);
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
  handle('capture:sources', async (sourceType = 'window') =>
    (await gameSources(sourceType)).map((source) => ({
      id: source.id,
      name: source.name.slice(0, 200),
    })),
  );
  handle('audio:devices', () => systemAudioCapture.listOutputDevices());
  handle('clips:delete', (id) => clipLibrary.deleteOne(id));
  handle('clips:delete-many', (ids) => clipLibrary.deleteMany(ids));
  handle('clips:refresh', () => clipLibrary.refresh());
  handle('recordings:delete', (id) => gameplayRecordings.deleteOne(id));
  handle('recordings:delete-many', (ids) => gameplayRecordings.deleteMany(ids));
  handle('recordings:refresh', async () => {
    await gameplayRecordings.refresh();
    return publicState();
  });
  handle('recordings:folder', async () => {
    await mkdir(gameplayRecordings.folder, { recursive: true });
    const error = await shell.openPath(gameplayRecordings.folder);
    if (error) throw new Error(error);
  });
  handle('capture:begin', (options) => beginCapture(options));
  handle('capture:gameplay-start', (options) => beginCapture(options, null, { gameplay: true }));
  handle('capture:end', pauseAutomation);
  handle('capture:quick-start', async ({ sourceId } = {}) => {
    assertCanStartCapture(sourceId, null);
    await quickCapture.start(sourceId);
    return publicState();
  });
  handle('capture:quick-cancel', async () => {
    await quickCapture.cancel();
    return publicState();
  });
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
      reportCaptureError(new Error(value.error.slice(0, 1400)));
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
      if (
        !quickCapture?.fail(
          new Error('The window or a capture device disconnected. Try the test again.'),
        )
      )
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
      throw new Error('The audio output was not authorized for this capture.');
    const generation = captureGeneration;
    const contents = captureHost.getWindow()?.webContents;
    if (!contents || contents.isDestroyed()) throw new Error('Capture is unavailable.');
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
      throw new Error('Audio capture startup was cancelled.');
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
    if (engine.getStatus().recording) throw new Error('A capture is already active.');
    if ((!smoke || backgroundSmoke) && id !== requestedSourceId)
      throw new Error('Capture can open only the selected source.');
    const generation = captureGeneration;
    const sourceType = captureSourceType(id);
    const sources =
      workerSmoke && id === 'synthetic-dota' ? [{ id }] : await gameSources(sourceType);
    if (generation !== captureGeneration) throw new Error('Capture preparation was cancelled.');
    const source = sources.find((item) => item.id === id);
    if (!source) {
      selectedSource = null;
      throw new Error(
        sourceType === 'screen'
          ? 'Connect the display and select its screen again.'
          : 'Open the game and select its window again.',
      );
    }
    // Probe before the worker opens media sources or starts producing encoded chunks.
    await engine.prepareEncoder({ videoEncoder: settings.videoEncoder });
    if (generation !== captureGeneration) throw new Error('Capture preparation was cancelled.');
    selectedSource = source;
    return true;
  });
  handleCapture('capture:start', async (options = {}) => {
    if (process.platform !== 'win32') throw new Error('This version supports capture on Windows.');
    if (!selectedSource) throw new Error('Select the game window.');
    const generation = captureGeneration;
    const source = selectedSource;
    const sourceType = captureSourceType(source.id);
    const sources = workerSmoke ? [source] : await gameSources(sourceType);
    if (generation !== captureGeneration) throw new Error('Capture preparation was cancelled.');
    if (!sources.some((item) => item.id === source.id))
      throw new Error(
        sourceType === 'screen'
          ? 'The selected screen was disconnected.'
          : 'The game window was closed.',
      );
    const recordingFormat = options.recordingFormat || 'webm-vp8';
    if (!['webm-vp8', 'mp4-h264'].includes(recordingFormat))
      throw new Error('Invalid capture format.');
    const recordingStartedAt = options.recordingStartedAt;
    if (
      recordingStartedAt !== undefined &&
      (!Number.isFinite(recordingStartedAt) ||
        recordingStartedAt < Date.now() - 30000 ||
        recordingStartedAt > Date.now() + 1000)
    )
      throw new Error('Invalid capture clock.');
    const testSpec = quickCapture?.testSpec();
    const gameplay = gameplayCapture;
    await engine.start({
      ...settings,
      gameTitle: settings.game === 'other' ? source.name : undefined,
      recordingFormat,
      recordingStartedAt,
      quickTest: testSpec,
      gameplay: gameplay?.spec,
    });
    if (generation !== captureGeneration) {
      await engine.stop();
      throw new Error('Capture preparation was cancelled.');
    }
    if (gameplay) gameplay.startedAt = recordingStartedAt ?? Date.now();
    if (testSpec) quickCapture.noteRecordingStart(testSpec.id, recordingStartedAt);
    else if (isIntegratedGame(settings.game)) {
      detectors.get(settings.game)?.resetCaptureSequence();
      automaticState(settings.game, {
        captureStartedAt: Date.now(),
        lastTriggerStatus: null,
        lastSaveErrorAt: null,
      });
    }
    blocker = powerSaveBlocker.start('prevent-app-suspension');
    updateState();
    return engine.getStatus();
  });
  handleCapture('capture:chunk', async (data) => {
    if (!(data instanceof Uint8Array) || data.byteLength > 8 * 1024 * 1024)
      throw new Error('Invalid capture chunk.');
    await engine.writeChunk(data);
  });
  handleCapture('capture:stop', async (options = {}) => {
    const releaseWorker =
      (options?.releaseWorker === true && engine.getStatus().exportTiming === 'after-capture') ||
      quickCapture?.isActive() === true ||
      Boolean(gameplayCapture);
    // Deferred conversion remains owned by main; input release is already complete.
    await captureFinalizer.stop({ releaseWorker });
    return publicState();
  });
  handle('capture:trigger', manualHighlight);
  handle('clips:folder', async () => {
    const error = await shell.openPath(clipsDir);
    if (error) throw new Error(error);
  });
  handle('clips:open', async (id) => {
    const video = clips.find((item) => item.id === id) || recordings.find((item) => item.id === id);
    if (!video) throw new Error('Video not found.');
    const error = await shell.openPath(video.path);
    if (error) throw new Error(error);
  });
  handle('clips:reveal', async (id) => {
    const saved = clips.some((item) => item.id === id) || recordings.some((item) => item.id === id);
    if (!saved || quickCapture.getClip(id)) throw new Error('The saved video was not found.');
    shell.showItemInFolder(await clipPlayback.getLocalPath(id));
  });
  handle('clips:playback-url', (id) => clipPlayback.getUrl(id));
  handle('gsi:export', async () => {
    const game = settings.game;
    if (!isIntegratedGame(game)) throw new Error('This capture mode has no game integration.');
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: `${GAME_INFO[game].name} configuration`,
      defaultPath: path.join(app.getPath('documents'), 'gamestate_integration_clutch_capture.cfg'),
      filters: [{ name: 'Game configuration', extensions: ['cfg'] }],
    });
    if (canceled || !filePath) return { canceled: true };
    await writeFile(filePath, buildGsiConfig(game, authToken), 'utf8');
    return { canceled: false, path: filePath, ...GAME_INFO[game] };
  });
  handle('app:close-ready', async () => {
    if (!closing) return;
    await requestClose();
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
        title: 'Clutch Capture · capture',
        width: 640,
        height: 360,
        show: false,
        skipTaskbar: true,
        webPreferences,
      });
      secureWindow(win);
      return win;
    },
    url: `${indexURL}?capture-worker=1${workerSmoke || backgroundSmoke ? '&synthetic-capture=1' : ''}`,
    onUnexpectedClose: (error) => {
      if (quickCapture?.fail(error)) return;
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
  mainWindow.webContents.on('did-finish-load', () => {
    uiStatePublisher.resetDashboard();
    updateState();
  });
  for (const event of ['show', 'restore']) mainWindow.on(event, updateState);
  mainWindow.on('close', (event) => {
    if (!closing && tray && !tray.isDestroyed()) {
      event.preventDefault();
      mainWindow.hide();
      syncCapturePreview();
      return;
    }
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
    if (!closing) void requestClose().catch(reportError);
  });
  mainWindow.webContents.on('render-process-gone', async () => {
    try {
      await stopCurrentCapture();
    } catch (error) {
      reportError(error);
    }
    stopBlocker();
  });
  mainWindow.once('ready-to-show', () => {
    if (!smoke && foregroundRequested) mainWindow.show();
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
  const canUseMedia = (contents, permission, details) => {
    if (!contents || details?.isMainFrame === false) return false;
    const worker = contents === captureHost.getWindow()?.webContents;
    const dashboard = contents === mainWindow.webContents;
    if (permission === 'media') return worker || dashboard;
    return (
      permission === 'display-capture' &&
      (worker || (smoke && dashboard)) &&
      Boolean(selectedSource)
    );
  };
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    canUseMedia(contents, permission, details),
  );
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(canUseMedia(contents, permission, details)),
  );
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const allowedFrame =
        request.frame &&
        (request.frame === captureHost.getWindow()?.webContents.mainFrame ||
          (smoke && request.frame === mainWindow.webContents.mainFrame));
      if (!allowedFrame || !selectedSource) return callback({});
      const generation = captureGeneration;
      const sourceId = selectedSource.id;
      const source = (await gameSources(captureSourceType(sourceId))).find(
        (item) => item.id === sourceId,
      );
      if (!source || generation !== captureGeneration || selectedSource?.id !== sourceId)
        return callback({});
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
  if (!smoke || backgroundSmoke) await createTray();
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
          events = [event, ...events].slice(0, 50);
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
        autoCapture?.hint();
        const detected = detectors.get(game).ingest(payload);
        for (const event of detected) {
          events = [event, ...events].slice(0, 50);
          send('game:event', event);
          automaticState(game, {
            lastEventAt: event.timestamp,
            lastEventType: event.type,
            label: event.label,
          });
          if (settings.game === game && engine.getStatus().recording && !quickCapture?.isActive()) {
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
    startupStatus = loginStartup.getStatus();
    if (startupStatus.supported) settings.startWithWindows = startupStatus.enabled;
    const ffmpegPath = ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
    gameplayRecordings = createGameplayRecordings({
      ffmpegPath,
      recordingsDir: smoke
        ? path.join(app.getPath('userData'), 'recordings')
        : path.join(app.getPath('videos'), 'Clutch Capture Recordings'),
      onChange: (next) => {
        recordings = next;
        if (engine) updateState();
      },
      trashItem: (file) => shell.trashItem(file),
      confirmDelete: (selected, options) =>
        confirmLibraryTrash(selected, options, 'Gameplay recording'),
    });
    await gameplayRecordings
      .refresh()
      .catch((error) => console.warn('[Clutch recordings]', error.message));
    quickTestDir = path.join(app.getPath('temp'), `clutch-quick-test-${randomUUID()}`);
    quickCapture = createQuickCapture({
      startCapture: (sourceId, testSpec) => beginCapture({ sourceId }, null, { testSpec }),
      stopCapture: endCapture,
      cancelSample: () => engine?.cancelQuickTest(),
      discard: async (clip) => {
        if (
          path.dirname(clip.path) !== quickTestDir ||
          !/^highlight-[a-f0-9-]{36}\.mp4$/i.test(path.basename(clip.path))
        )
          return;
        await Promise.all([
          rm(clip.path, { force: true }),
          rm(clip.path.replace(/\.mp4$/i, '.json'), { force: true }),
        ]);
      },
      inspect: (clip) => inspectQuickCapture(ffmpegPath, clip.path),
      onChange: () => {
        if (!quickCapture.isActive()) autoCapture?.wake();
        updateState();
      },
    });
    clipPlayback = createClipPlayback({
      findClip: (id) => {
        const sample = quickCapture.getClip(id);
        if (sample) return { ...sample, root: quickTestDir };
        const clip = clips.find((item) => item.id === id);
        if (clip) return { ...clip, root: clipsDir };
        const recording = recordings.find((item) => item.id === id);
        return recording ? { ...recording, root: gameplayRecordings.folder } : null;
      },
    });
    session.defaultSession.protocol.handle('clutch-clip', (request) =>
      clipPlayback.handle(request),
    );
    engine = new CaptureEngine({
      ffmpegPath,
      clipsDir,
      testClipsDir: quickTestDir,
      tempDir: path.join(app.getPath('temp'), 'clutch-capture-buffer'),
      finishGameplay: async (spec, details) => {
        const recording = await gameplayRecordings.finish(spec, details);
        if (recording) {
          send(
            'app:notice',
            recording.interrupted
              ? 'An interrupted gameplay recording was recovered.'
              : 'Gameplay saved.',
          );
        } else if (!details.failed && details.durationSeconds > 0) {
          throw new Error(
            'Gameplay could not be opened. Check the recordings folder for a partial file.',
          );
        }
      },
      onStatus: updateState,
      onError: (error) => {
        if (quickCapture.fail(error)) return;
        if (isIntegratedGame(settings.game))
          automaticState(settings.game, { lastSaveErrorAt: Date.now() });
        reportError(error);
      },
      onClip: (clip) => {
        if (quickCapture.acceptClip(clip)) return;
        clipLibrary.add(clip);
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
    if (!smoke || backgroundSmoke) {
      autoCapture = createAutoCapture({
        listSources: () =>
          backgroundSmoke
            ? backgroundSmokeSources.filter((source) => !isScreenSourceId(source.id))
            : gameSourceCatalog.all(),
        getState: () => {
          const testing = quickCapture.isActive();
          const recording = !testing && !gameplayCapture && Boolean(engine.getStatus().recording);
          return {
            enabled: isAutomaticCaptureEnabled(settings),
            busy:
              captureStarting ||
              captureStopping ||
              (!recording && (engine.isBusy() || captureHost.getPhase() !== 'idle')),
            recording,
            game: settings.game,
            sourceId: selectedSource?.id || null,
            blocked:
              closing ||
              testing ||
              Boolean(gameplayCapture) ||
              settingsMutation ||
              cameraPreviewActive ||
              gameConfigurationMutation ||
              integrationOperations > 0 ||
              powerBlocks.size > 0,
          };
        },
        start: ({ game, sourceId }) => beginCapture({ sourceId }, game),
        stop: endCapture,
        onChange: (value) => {
          autoCaptureStatus = value;
          updateState();
        },
        onError: (error) => {
          const message = error.message || String(error);
          send('app:notice', `Automatic capture: ${message}`);
          console.warn('[Clutch automatic capture]', message);
        },
      });
      autoCapture.start();
      const blockCapture = (reason) => {
        powerBlocks.add(reason);
        autoCapture.wake();
        void stopCurrentCapture().catch(reportError);
      };
      const unblockCapture = (reason) => {
        powerBlocks.delete(reason);
        if (!powerBlocks.size && !autoCaptureStatus.paused) autoCapture.resume();
        else autoCapture.wake();
      };
      powerMonitor.on('suspend', () => blockCapture('suspend'));
      powerMonitor.on('resume', () => unblockCapture('suspend'));
      powerMonitor.on('lock-screen', () => blockCapture('lock'));
      powerMonitor.on('unlock-screen', () => unblockCapture('lock'));
    }
    if (backgroundSmoke) {
      const { runBackgroundSmoke } = await import('./background-smoke.js');
      try {
        const report = await runBackgroundSmoke({
          app,
          mainWindow,
          overlayWindow,
          getTray: () => tray,
          autoCapture,
          engine,
          captureHost,
          getState: publicState,
          setSources: (sources) => {
            backgroundSmokeSources = sources;
            autoCapture.wake();
          },
          getSources: () => backgroundSmokeSources,
          configure: async (patch) => {
            settings = normalizeSettings({ ...settings, ...patch });
            await persistSettings();
            autoCapture.wake();
            updateState();
          },
          beginManual: (options) => beginCapture(options),
          stopManual: async () => {
            autoCapture.pause();
            return endCapture();
          },
          pauseAutomation,
          resumeAutomation,
          ffmpegPath,
        });
        console.log('CLUTCH_BACKGROUND_SMOKE', JSON.stringify(report));
        await writeFile(
          path.join(app.getPath('userData'), 'background-smoke.json'),
          JSON.stringify(report, null, 2),
        );
        console.log(
          'CLUTCH_BACKGROUND_SMOKE_REPORT',
          path.join(app.getPath('userData'), 'background-smoke.json'),
        );
        await requestClose();
      } catch (error) {
        console.error('CLUTCH_BACKGROUND_SMOKE_FAILED', error);
        autoCapture.dispose();
        await endCapture().catch(() => {});
        app.exit(1);
      }
    } else if (!smoke) {
      for (const [key, callback] of [
        ['CommandOrControl+Shift+F8', triggerManualHighlightShortcut],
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
          reportError(new Error(`Shortcut unavailable: ${key}`));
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
app.on('window-all-closed', () => {
  if (!tray || closing) app.quit();
});
app.on('second-instance', (_event, argv) => {
  if (argv.includes(BACKGROUND_ARGUMENT)) return;
  showDashboard();
});
app.on('before-quit', (event) => {
  if (!shutdownComplete && engine && !smoke) {
    event.preventDefault();
    void requestClose().catch(reportError);
  }
});
app.on('will-quit', () => {
  autoCapture?.dispose();
  controllerShortcut?.setEnabled(false);
  tray?.destroy();
  clearInterval(statusTimer);
  globalShortcut.unregisterAll();
  stopBlocker();
  for (const server of gsiServers) void server.stop();
  void systemAudioCapture.stop().catch(() => {});
});
