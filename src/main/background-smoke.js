import { execFile } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { BACKGROUND_ARGUMENT, createLoginStartup } from './login-startup.js';

const execFileAsync = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Run the real tray/controller/worker lifecycle with isolated synthetic game windows. */
export async function runBackgroundSmoke({
  app,
  mainWindow,
  overlayWindow,
  getTray,
  autoCapture,
  engine,
  captureHost,
  getState,
  setSources,
  getSources,
  configure,
  beginManual,
  stopManual,
  pauseAutomation,
  resumeAutomation,
  ffmpegPath,
}) {
  const startedAt = Date.now();
  const deadline = startedAt + 175_000;
  const checks = [];
  const releases = [];
  const workers = new Set();
  const visibilityEvents = [];
  const listeners = [];
  let stage = 'initial';
  const cs2 = { id: 'synthetic-background-cs2', game: 'cs2', name: 'Counter-Strike 2' };
  const dota = { id: 'synthetic-background-dota', game: 'dota2', name: 'Dota 2' };
  const userData = app.getPath('userData');
  assert(
    process.argv.includes('--background-smoke-test') &&
      path.basename(userData).startsWith('clutch-smoke-'),
    'Background validation requires the explicit smoke flag and isolated user data.',
  );

  const observeWindow = (window, label) => {
    for (const event of ['show', 'focus']) {
      const listener = () => visibilityEvents.push(`${label}:${event}`);
      window.on(event, listener);
      listeners.push(() => window.removeListener(event, listener));
    }
  };
  observeWindow(mainWindow, 'dashboard');
  observeWindow(overlayWindow, 'overlay');
  const hidden = () => {
    const worker = captureHost.getWindow();
    if (worker && !workers.has(worker)) {
      workers.add(worker);
      observeWindow(worker, `worker-${workers.size}`);
    }
    for (const window of [mainWindow, overlayWindow, worker].filter(Boolean)) {
      assert(!window.isDestroyed(), `A required window was destroyed during ${stage}.`);
      assert(
        !window.isVisible() && !window.isFocused(),
        `A window became visible or focused during ${stage}.`,
      );
    }
    assert(
      !visibilityEvents.length,
      `Background validation showed a window: ${visibilityEvents.join(', ')}.`,
    );
    assert(getTray() && !getTray().isDestroyed(), 'The background tray was not available.');
  };
  const bounded = async (operation, message, timeoutMs = 20_000) => {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve(operation),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(message)),
            Math.max(1, Math.min(timeoutMs, deadline - Date.now())),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const until = async (predicate, message, timeoutMs = 20_000) => {
    const stopAt = Math.min(deadline, Date.now() + timeoutMs);
    do {
      hidden();
      if (predicate()) return;
      await wait(100);
    } while (Date.now() < stopAt);
    throw new Error(`${message} (${stage}; ${JSON.stringify(getState().autoCapture)})`);
  };
  const hold = async (ms, predicate, message) => {
    const stopAt = Date.now() + ms;
    while (Date.now() < stopAt) {
      hidden();
      assert(Date.now() < deadline && predicate(), message);
      await wait(100);
    }
  };
  const idle = () =>
    !getState().recording &&
    !getState().busy &&
    !engine.isBusy() &&
    captureHost.getPhase() === 'idle';
  const recording = (game) =>
    getState().recording &&
    !getState().busy &&
    getState().game === game &&
    captureHost.getPhase() === 'running';
  const inputs = async () => {
    const worker = captureHost.getWindow();
    assert(worker && !worker.isVisible(), 'The hidden capture worker is missing.');
    const input = await bounded(
      worker.webContents.executeJavaScript('window.clutchSyntheticCapture.getStatus()'),
      'Synthetic inputs did not respond.',
    );
    assert(
      input.synthetic &&
        input.hardwareRequests === 0 &&
        input.sourceCount === 1 &&
        input.liveTracks === 1,
      'Capture opened inputs beyond the synthetic game video.',
    );
    assert(
      input.requests.length === 1 &&
        input.requests[0].api === 'display' &&
        !input.requests[0].constraints.audio,
      'Capture requested camera, microphone or system audio.',
    );
    assert(
      input.tracks.every((track) => track.source === 'game' && track.kind === 'video'),
      'Unexpected synthetic capture tracks were active.',
    );
    return worker;
  };
  const originalStop = engine.stop;
  engine.stop = async function (...args) {
    const worker = captureHost.getWindow();
    if (worker && !worker.isDestroyed()) {
      const input = await bounded(
        worker.webContents.executeJavaScript('window.clutchSyntheticCapture.getStatus()'),
        'Synthetic release check did not respond.',
      );
      assert(
        input.sourceCount === 1 && input.liveTracks === 0 && input.releasedSources === 1,
        'Backend finalization began before releasing the synthetic source.',
      );
      releases.push({
        stage,
        sourceCount: input.sourceCount,
        liveTracks: input.liveTracks,
        releasedSources: input.releasedSources,
      });
    }
    return originalStop.apply(this, args);
  };
  try {
    hidden();
    assert(
      idle() && !getState().startWithWindows && !getState().autoCaptureEnabled,
      'Background options did not start as independent opt-ins.',
    );
    checks.push('isolated-opt-in-defaults', 'real-tray-all-windows-hidden');
    if (process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_OS === 'Windows') {
      stage = 'windows-login-registration';
      const executable = path.join(userData, 'Startup path with spaces', 'ClutchCapture.exe');
      const startup = createLoginStartup({
        app: {
          isPackaged: true,
          getLoginItemSettings: (options) => app.getLoginItemSettings(options),
          setLoginItemSettings: (options) => app.setLoginItemSettings(options),
        },
        platform: 'win32',
        execPath: executable,
        portableExecutable: '',
        disabled: false,
      });
      try {
        // Never launch this empty fixture. Only exercise the native per-user
        // registration API on the disposable Windows CI runner.
        await mkdir(path.dirname(executable), { recursive: true });
        await writeFile(executable, '', { flag: 'wx' });
        const initial = startup.getStatus();
        assert(
          initial.supported && !initial.enabled && !initial.error,
          'The isolated Windows startup entry was not initially disabled.',
        );
        assert(startup.setEnabled(true).enabled, 'Windows startup registration was not enabled.');
        assert(startup.getStatus().enabled, 'Windows did not report the registered startup entry.');
        assert(!startup.setEnabled(false).enabled, 'Windows startup registration was not removed.');
        assert(!startup.getStatus().enabled, 'Windows still reported the removed startup entry.');
      } finally {
        // setEnabled(true) can write successfully and then fail verification.
        // Always remove the native entry directly, including that failure path.
        app.setLoginItemSettings({
          path: executable,
          args: [BACKGROUND_ARGUMENT],
          openAtLogin: false,
        });
      }
      checks.push('windows-login-registration-roundtrip-with-spaces');
    }
    await bounded(
      configure({
        autoCaptureEnabled: false,
        startWithWindows: false,
        game: 'dota2',
        videoResolution: '720p',
        fps: 30,
        videoEncoder: 'software',
        preSeconds: 5,
        postSeconds: 5,
        micEnabled: false,
        webcamEnabled: false,
        systemAudioEnabled: false,
        overlayEnabled: false,
      }),
      'Synthetic settings were not saved.',
    );
    setSources([cs2]);
    assert(getSources()[0]?.id === cs2.id, 'The isolated game window fixture was not installed.');
    await hold(400, idle, 'Capture started before automatic capture was enabled.');

    stage = 'preview-blocks-start';
    await bounded(
      mainWindow.webContents.executeJavaScript('window.clutch.reportCameraPreviewActive(true)'),
      'The synthetic preview lease was not accepted.',
    );
    await bounded(configure({ autoCaptureEnabled: true }), 'Automatic capture was not enabled.');
    await hold(3500, idle, 'Automatic capture started while the preview lease was active.');
    let manualBlocked = false;
    try {
      await bounded(beginManual({ sourceId: cs2.id }), 'The blocked manual start did not respond.');
    } catch (error) {
      manualBlocked = /camera preview/i.test(error.message);
    }
    assert(manualBlocked && idle(), 'A preview lease did not block manual capture preparation.');
    await bounded(
      mainWindow.webContents.executeJavaScript('window.clutch.reportCameraPreviewActive(false)'),
      'The synthetic preview lease was not released.',
    );
    checks.push('preview-lease-blocks-automatic-start', 'preview-lease-blocks-manual-start');

    stage = 'already-open-cs2';
    await until(() => recording('cs2'), 'The already-open CS2 window did not start capture.');
    const firstWorker = await inputs();
    checks.push(
      'already-open-game-auto-starts',
      'cross-game-selection-uses-cs2',
      'synthetic-game-only-no-hardware',
    );
    mainWindow.close();
    await hold(
      300,
      () => recording('cs2') && captureHost.getWindow() === firstWorker,
      'Closing the dashboard interrupted capture.',
    );
    app.emit('second-instance', {}, ['Clutch Capture.exe', '--background']);
    await hold(300, () => recording('cs2'), 'A background second instance interrupted capture.');
    checks.push('x-hides-to-tray-without-stopping', 'background-second-instance-stays-hidden');

    stage = 'hidden-export';
    await until(
      () => engine.getStatus().bufferSeconds >= 5,
      'The hidden worker did not build its video buffer.',
      15_000,
    );
    const mark = engine.trigger({
      game: 'cs2',
      label: 'Synthetic background lifecycle',
      timestamp: Date.now(),
    });
    await until(
      () =>
        getState().clips.some((clip) => clip.id === mark.id) &&
        engine.getStatus().pendingCount === 0,
      'The hidden worker did not save its synthetic highlight.',
      30_000,
    );
    const clip = getState().clips.find((entry) => entry.id === mark.id);
    assert(
      path.dirname(clip.path) === path.join(userData, 'clips') &&
        (await stat(clip.path)).size > 1000,
      'The synthetic highlight is missing or outside the isolated library.',
    );
    const metadata = JSON.parse(await readFile(clip.path.replace(/\.mp4$/, '.json'), 'utf8'));
    assert(
      metadata.id === clip.id && clip.durationSeconds >= 9.5 && clip.durationSeconds <= 10.5,
      'The hidden highlight metadata or duration is incorrect.',
    );
    const decoded = await bounded(
      execFileAsync(
        ffmpegPath,
        ['-hide_banner', '-nostats', '-i', clip.path, '-map', '0:v:0', '-an', '-f', 'null', '-'],
        { windowsHide: true, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      ),
      'The synthetic MP4 did not decode.',
      16_000,
    );
    const inputMetadata = decoded.stderr.split('Output #')[0];
    assert(
      /Video: h264[^\r\n]*\b1280x720\b/.test(inputMetadata) && !/Audio:/.test(inputMetadata),
      'The hidden export did not preserve 720p video with audio disabled.',
    );
    checks.push(
      'hidden-worker-produces-buffer',
      'hidden-highlight-h264-720p-decodes',
      'disabled-audio-absent-from-mp4',
    );

    stage = 'manual-stop';
    await bounded(stopManual(), 'Manual Stop did not finish capture.');
    await until(idle, 'Manual Stop did not release the worker.');
    assert(getState().autoCapture.paused, 'Manual Stop did not pause automation.');
    await hold(
      3500,
      () => idle() && getState().autoCapture.paused,
      'Manual Stop immediately restarted automatic capture.',
    );
    checks.push('manual-stop-pauses-automation', 'no-immediate-automatic-restart');

    stage = 'manual-start-while-paused';
    await bounded(
      beginManual({ sourceId: cs2.id }),
      'Manual capture was blocked while automation was paused.',
    );
    await until(() => recording('cs2'), 'Manual capture did not start.');
    await inputs();
    await bounded(pauseAutomation(), 'Pause did not stop the manual capture.');
    await until(idle, 'Pause did not release the manual worker.');
    checks.push('manual-start-remains-available', 'pause-action-stops-active-capture');

    stage = 'explicit-resume';
    await bounded(configure({ exportTiming: 'after-capture' }), 'Deferred export was not enabled.');
    await bounded(resumeAutomation(), 'Resume did not arm automatic capture.');
    await until(() => recording('cs2'), 'Explicit Resume did not restart automatic capture.');
    assert((await inputs()) !== firstWorker, 'Resume reused the disposed capture worker.');
    checks.push('explicit-resume-restarts-capture');

    stage = 'deferred-highlight';
    await until(
      () => engine.getStatus().bufferSeconds >= 5,
      'The deferred buffer did not fill.',
      15_000,
    );
    const deferredMark = engine.trigger({
      game: 'cs2',
      label: 'Synthetic deferred lifecycle',
      timestamp: Date.now(),
    });
    await until(
      () => {
        const session = engine.session;
        const end = Math.max(
          0,
          ...[...(session?.segments.values() || [])].map((segment) => segment.end),
        );
        return (
          session &&
          end >= (deferredMark.timestamp - session.startedAt) / 1000 + session.postSeconds
        );
      },
      'The complete deferred highlight window did not arrive.',
      15_000,
    );
    await hold(
      600,
      () =>
        recording('cs2') &&
        engine.getStatus().pendingCount === 1 &&
        engine.getStatus().deferredCount === 1 &&
        engine.session.exports.size === 0 &&
        !getState().clips.some((entry) => entry.id === deferredMark.id),
      'A deferred highlight was converted while capture was active.',
    );
    checks.push('deferred-highlight-does-not-export-during-capture');

    stage = 'switch-to-dota';
    setSources([]);
    await until(idle, 'Closing CS2 did not stop and release its capture.');
    const deferredClip = getState().clips.find((entry) => entry.id === deferredMark.id);
    assert(
      deferredClip && getState().exportTiming === 'after-capture',
      'Deferred finalization lost the saved clip or export preference.',
    );
    const deferredMetadata = JSON.parse(
      await readFile(deferredClip.path.replace(/\.mp4$/, '.json'), 'utf8'),
    );
    assert(
      deferredMetadata.id === deferredClip.id &&
        deferredClip.durationSeconds >= 9.5 &&
        deferredClip.durationSeconds <= 10.5,
      'Deferred finalization changed the replay duration or metadata.',
    );
    const deferredDecoded = await bounded(
      execFileAsync(
        ffmpegPath,
        [
          '-hide_banner',
          '-nostats',
          '-i',
          deferredClip.path,
          '-map',
          '0:v:0',
          '-an',
          '-f',
          'null',
          '-',
        ],
        { windowsHide: true, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      ),
      'The deferred MP4 did not decode.',
      16_000,
    );
    assert(
      /Video: h264[^\r\n]*\b1280x720\b/.test(deferredDecoded.stderr.split('Output #')[0]),
      'Deferred export changed the selected video quality.',
    );
    checks.push(
      'deferred-highlight-saves-after-source-close',
      'deferred-highlight-h264-720p-decodes',
      'idle-state-preserves-export-preference',
    );
    await bounded(configure({ exportTiming: 'live' }), 'Live export was not restored.');
    setSources([dota]);
    await until(() => recording('dota2'), 'Opening Dota 2 did not select and capture its window.');
    await inputs();
    checks.push('source-disappearance-stops-and-releases', 'reopened-other-game-auto-starts');

    stage = 'reopen-after-disappearance';
    setSources([]);
    await until(idle, 'Closing Dota 2 did not release its worker.');
    await hold(1200, idle, 'Capture restarted with no game windows.');
    setSources([cs2]);
    await until(() => recording('cs2'), 'Reopening CS2 did not restart automatic capture.');
    await inputs();
    await bounded(pauseAutomation(), 'The final Pause did not finish capture.');
    await until(idle, 'The final worker was not released.');

    stage = 'other-games-manual-highlight';
    const other = { id: 'window:77015:0', game: 'other', name: 'Synthetic Racing Game' };
    const display = { id: 'screen:1:0', game: 'other', name: 'Synthetic Screen 1' };
    const dashboard = (script) => mainWindow.webContents.executeJavaScript(script);
    setSources([cs2, other, display]);
    for (const script of [
      "window.clutch.getSources('screen')",
      `window.clutch.beginCapture({ sourceId: ${JSON.stringify(display.id)} })`,
    ]) {
      let rejected = false;
      try {
        await bounded(dashboard(script), 'Integrated screen request did not respond.');
      } catch (error) {
        rejected = /screen capture is available only in other games/i.test(error.message);
      }
      assert(rejected && idle(), 'An integrated game accepted a screen capture request.');
    }
    const manualState = await bounded(
      dashboard("window.clutch.saveSettings({ game: 'other' })"),
      'The dashboard could not switch to manual capture.',
    );
    assert(
      manualState.game === 'other' && manualState.autoCaptureEnabled && !manualState.setupInfo,
      'Manual mode did not retain the integrated preference or remove its setup.',
    );
    await until(
      () => idle() && getState().autoCapture.phase === 'disabled',
      'Manual mode did not suspend automatic starts.',
    );
    const windows = await bounded(dashboard('window.clutch.getSources()'), 'Manual list failed.');
    assert(
      windows.some((source) => source.id === other.id) &&
        windows.every((source) => !source.id.startsWith('screen:')),
      'Window enumeration did not keep screens separate.',
    );
    const screens = await bounded(
      dashboard("window.clutch.getSources('screen')"),
      'Screen list failed.',
    );
    assert(
      screens.length === 1 && screens[0].id === display.id && idle(),
      'Screen enumeration did not list the explicit display or started capture.',
    );
    let missingSourceRejected = false;
    try {
      await bounded(
        dashboard('window.clutch.beginCapture({})'),
        'Empty selection did not respond.',
      );
    } catch (error) {
      missingSourceRejected = /select the game window/i.test(error.message);
    }
    assert(missingSourceRejected && idle(), 'Manual capture started without a window selection.');
    await bounded(
      dashboard(`window.clutch.beginCapture({ sourceId: ${JSON.stringify(other.id)} })`),
      'Manual capture of the chosen window failed.',
    );
    await until(
      () => recording('other') && getState().sourceId === other.id,
      'Wrong window opened.',
    );
    const manualWorker = await inputs();
    await until(() => engine.getStatus().bufferSeconds >= 5, 'Manual replay buffer did not fill.');
    const manualMark = await bounded(
      dashboard('window.clutch.triggerHighlight()'),
      'Manual mark failed.',
    );
    await until(
      () => getState().clips.some((clip) => clip.id === manualMark.id),
      'Manual clip was not saved.',
      30_000,
    );
    const manualClip = getState().clips.find((clip) => clip.id === manualMark.id);
    assert(
      manualClip.game === 'other' &&
        manualClip.gameTitle === other.name &&
        (await stat(manualClip.path)).size > 1000,
      'The saved highlight did not belong to the selected manual window.',
    );
    await bounded(dashboard('window.clutch.endCapture()'), 'Manual Stop did not finish.');
    await until(
      () => idle() && manualWorker.isDestroyed(),
      'Manual capture worker was not released.',
    );
    checks.push(
      'other-games-no-automatic-start',
      'other-games-explicit-window',
      'other-games-manual-highlight',
    );

    stage = 'quick-capture-and-clip-playback';
    const libraryBeforeTest = getState().clips.map(({ id }) => id);
    await bounded(
      dashboard(`window.clutch.startQuickCapture({ sourceId: ${JSON.stringify(other.id)} })`),
      'The dashboard could not start the test capture.',
    );
    await until(
      () => ['ready', 'error'].includes(getState().quickCapture.phase),
      'The quick capture test did not finish.',
      35_000,
    );
    const quickTest = getState().quickCapture;
    assert(
      quickTest.phase === 'ready' && idle(),
      quickTest.error || 'The test did not finish and release its worker.',
    );
    assert(
      quickTest.metrics?.width === 1280 &&
        quickTest.metrics?.height === 720 &&
        quickTest.metrics.fps > 0 &&
        !quickTest.metrics.hasAudio &&
        JSON.stringify(getState().clips.map(({ id }) => id)) === JSON.stringify(libraryBeforeTest),
      'The test did not report its output format or changed the library.',
    );
    const seekInPlayer = async (id) => {
      const played = await bounded(
        dashboard(`(async () => {
          const video = document.createElement('video');
          video.muted = true;
          video.preload = 'auto';
          video.src = await window.clutch.getClipPlaybackUrl(${JSON.stringify(id)});
          try {
            return await new Promise((resolve, reject) => {
              video.addEventListener('error', () => reject(new Error(video.error?.message)), {
                once: true,
              });
              video.addEventListener('loadedmetadata', () => {
                video.currentTime = video.duration / 2;
              }, { once: true });
              video.addEventListener('seeked', () => {
                resolve(video.videoWidth === 1280 && video.videoHeight === 720 &&
                  video.currentTime > 0 && video.readyState >= video.HAVE_CURRENT_DATA);
              }, { once: true });
            });
          } finally {
            video.removeAttribute('src');
            video.load();
          }
        })()`),
        'The in-app player could not load or seek the MP4.',
        8000,
      );
      assert(played, 'The in-app player did not decode the selected point in the MP4.');
    };
    await seekInPlayer(manualClip.id);
    await seekInPlayer(quickTest.clipId);
    hidden();
    checks.push('quick-capture-sample-outside-library', 'app-player-decodes-and-seeks');

    stage = 'screen-gameplay-with-highlight';
    const priorRecordings = new Set(getState().recordings.map(({ id }) => id));
    await bounded(
      dashboard(`window.clutch.beginGameplayCapture({ sourceId: ${JSON.stringify(display.id)} })`),
      'The dashboard could not start gameplay capture.',
    );
    await until(
      () =>
        recording('other') &&
        getState().sourceId === display.id &&
        getState().gameplayRecording &&
        getState().gameplayStartedAt > 0,
      'Gameplay capture did not start with the selected source.',
    );
    const gameplayWorker = await inputs();
    await until(
      () => engine.getStatus().bufferSeconds >= 5,
      'Gameplay replay buffer did not fill.',
    );
    const gameplayMark = await bounded(
      dashboard('window.clutch.triggerHighlight()'),
      'Could not mark a highlight during gameplay capture.',
    );
    await hold(
      1500,
      () =>
        getState().recording &&
        getState().exportTiming === 'live' &&
        getState().deferredCount === 1 &&
        !getState().clips.some((clip) => clip.id === gameplayMark.id),
      'Gameplay interrupted capture or exported the marked highlight while recording.',
    );
    await bounded(dashboard('window.clutch.endCapture()'), 'Gameplay Stop did not finish.');
    await until(
      () => idle() && !getState().gameplayRecording && gameplayWorker.isDestroyed(),
      'Gameplay capture worker was not released.',
    );
    const gameplayRecording = getState().recordings.find(({ id }) => !priorRecordings.has(id));
    assert(
      gameplayRecording?.gameTitle === display.name &&
        gameplayRecording.durationSeconds >= 5 &&
        getState().clips.some((clip) => clip.id === gameplayMark.id),
      'Stopping gameplay did not save both the recording and the marked highlight.',
    );
    await seekInPlayer(gameplayRecording.id);
    const libraryUi = await bounded(
      dashboard(`(() => {
        const nav = Array.from(document.querySelectorAll('[aria-label="Main navigation"] button'));
        return nav[0]?.textContent.includes('Overview') && nav[1]?.textContent.includes('Gameplays') &&
          typeof window.clutch.deleteRecording === 'function' &&
          typeof window.clutch.deleteRecordings === 'function';
      })()`),
      'The updated Gameplays navigation did not respond.',
    );
    assert(libraryUi, 'The Gameplays navigation or delete bridge is missing.');
    hidden();
    checks.push(
      'explicit-screen-other-games-only',
      'gameplay-recording-decodes-and-seeks',
      'gameplay-highlights-export-on-stop',
      'gameplays-second-and-delete-bridge',
    );

    await bounded(configure({ autoCaptureEnabled: false }), 'Automatic capture was not disabled.');
    setSources([]);
    assert(
      releases.length >= 5 && workers.size >= 5,
      'The lifecycle did not create and release each independent worker.',
    );
    hidden();
    checks.push(
      'game-reopen-resumes-automation',
      'all-sources-released-before-finalization',
      'all-workers-disposed',
      'no-window-show-or-focus-events',
    );
    return {
      checks,
      elapsedMs: Date.now() - startedAt,
      workerCount: workers.size,
      releases,
      visibilityEvents,
      highlight: {
        game: clip.game,
        width: 1280,
        height: 720,
        durationSeconds: clip.durationSeconds,
        audio: false,
      },
    };
  } finally {
    engine.stop = originalStop;
    for (const remove of listeners) remove();
  }
}
