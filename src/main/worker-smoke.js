import { app } from 'electron';
import { spawn } from 'node:child_process';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getWebcamLayout } from '../core/webcam-layout.js';
import { CAPTURE_PREVIEW_FPS, CAPTURE_PREVIEW_MAX_BYTES } from '../core/capture-preview.js';
import { runLibrarySmoke } from './library-smoke.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function run(executable, args, timeoutMs = 45_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let bytes = 0;
    let stderr = '';
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('Synthetic video validation timed out.'));
    }, timeoutMs);
    child.stdout.on('data', (data) => {
      bytes += data.length;
      if (bytes > 8 * 1024 * 1024) {
        child.kill('SIGKILL');
        finish(new Error('Synthetic validation output exceeded its limit.'));
      } else chunks.push(data);
    });
    child.stderr.on('data', (data) => {
      stderr = (stderr + data).slice(-128 * 1024);
    });
    child.once('error', (error) => finish(error));
    child.once('close', (code) =>
      finish(code === 0 ? null : new Error(stderr || `Validation process: ${code}.`), {
        stdout: Buffer.concat(chunks),
        stderr,
      }),
    );
  });
}

function cameraPixels(frame) {
  const width = 320;
  const scale = width / 1920;
  const box = getWebcamLayout(1920, 1080, { position: 'bottom-right', size: 25 });
  for (const key of ['x', 'y', 'width', 'height']) box[key] *= scale;
  const pixel = (x, y) => [
    ...frame.subarray(
      (Math.floor(y) * width + Math.floor(x)) * 3,
      (Math.floor(y) * width + Math.floor(x)) * 3 + 3,
    ),
  ];
  const left = pixel(box.x + box.width * 0.2, box.y + box.height * 0.5);
  const right = pixel(box.x + box.width * 0.8, box.y + box.height * 0.5);
  assert(
    left[2] > 120 && left[2] > left[0] * 2 && right[0] > 120 && right[0] > right[2] * 2,
    'The MP4 did not preserve the mirrored synthetic camera.',
  );
  const background = pixel(20, 35);
  assert(
    background[1] > background[0] && background[1] > background[2],
    'The MP4 did not preserve the synthetic game background.',
  );
  let count = 0;
  let sumX = 0;
  for (let y = Math.ceil(box.y + box.height * 0.65); y < box.y + box.height * 0.85; y++)
    for (let x = Math.ceil(box.x + box.width * 0.04); x < box.x + box.width * 0.96; x++)
      if (pixel(x, y).every((value) => value > 175)) {
        count++;
        sumX += x;
      }
  assert(count >= 2, 'The moving camera marker was not found in the MP4.');
  return sumX / count;
}

function toneAmplitude(pcm, frequency) {
  const count = pcm.length / 4;
  let real = 0;
  let imaginary = 0;
  for (let index = 0; index < count; index++) {
    const angle = (2 * Math.PI * frequency * index) / 48000;
    const value = pcm.readFloatLE(index * 4);
    real += value * Math.cos(angle);
    imaginary -= value * Math.sin(angle);
  }
  return (2 * Math.hypot(real, imaginary)) / count;
}

async function validateClip(ffmpegPath, clip) {
  assert(
    clip.durationSeconds >= 9.5 && clip.durationSeconds <= 10.5,
    'The synthetic highlight is not 10 seconds long.',
  );
  assert((await stat(clip.path)).size > 1000, 'The synthetic MP4 is empty.');
  const decoded = await run(ffmpegPath, [
    '-hide_banner',
    '-nostats',
    '-i',
    clip.path,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
    '-f',
    'null',
    '-',
  ]);
  const input = decoded.stderr.split('Output #')[0];
  assert(
    /Input #0, mov,mp4/.test(input) && /Video: h264[^\r\n]*\b1920x1080\b/.test(input),
    'The worker did not export a 1920×1080 H.264 MP4.',
  );
  assert(/Audio: aac\b/.test(input), 'The worker MP4 does not contain AAC audio.');
  const time = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(input);
  const duration = time && Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
  assert(duration >= 9.5 && duration <= 10.5, `Unexpected MP4 duration: ${duration}.`);
  let probeTool = 'ffmpeg-decode-and-metadata';
  let probe;
  const sibling = path.join(
    path.dirname(ffmpegPath),
    process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe',
  );
  for (const executable of [sibling, 'ffprobe']) {
    try {
      const output = await run(executable, [
        '-v',
        'error',
        '-show_streams',
        '-show_format',
        '-of',
        'json',
        clip.path,
      ]);
      probe = JSON.parse(output.stdout.toString('utf8'));
      probeTool = 'ffprobe-and-ffmpeg-decode';
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (probe) {
    assert(
      probe.streams.some(
        (stream) => stream.codec_name === 'h264' && stream.width === 1920 && stream.height === 1080,
      ),
      'ffprobe did not confirm 1080p H.264 video.',
    );
    assert(
      probe.streams.some((stream) => stream.codec_name === 'aac'),
      'ffprobe did not confirm AAC audio.',
    );
    assert(
      Number(probe.format.duration) >= 9.5 && Number(probe.format.duration) <= 10.5,
      'ffprobe did not confirm the highlight duration.',
    );
  }
  const markers = [];
  for (const second of [1, 8]) {
    const frame = await run(ffmpegPath, [
      '-v',
      'error',
      '-ss',
      String(second),
      '-i',
      clip.path,
      '-frames:v',
      '1',
      '-vf',
      'scale=320:180',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    assert(frame.stdout.length === 320 * 180 * 3, 'The synthetic frame could not be decoded.');
    markers.push(cameraPixels(frame.stdout));
  }
  assert(
    Math.abs(markers[0] - markers[1]) > 2,
    'The synthetic camera froze in the exported video.',
  );
  const audio = await run(ffmpegPath, [
    '-v',
    'error',
    '-ss',
    '2',
    '-i',
    clip.path,
    '-t',
    '0.25',
    '-map',
    '0:a:0',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-f',
    'f32le',
    'pipe:1',
  ]);
  const system440 = toneAmplitude(audio.stdout, 440);
  const microphone880 = toneAmplitude(audio.stdout, 880);
  assert(
    system440 > 0.01 && microphone880 > 0.01,
    'The exported AAC did not preserve both independent system and microphone tones.',
  );
  return {
    probeTool,
    duration,
    videoCodec: 'h264',
    audioCodec: 'aac',
    width: 1920,
    height: 1080,
    cameraMarkers: markers,
    tones: { system440, microphone880 },
  };
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function waitForProcessExit(pid) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && processExists(pid)) await wait(50);
  assert(
    !processExists(pid),
    `The previous worker process (${pid}) remained active after stopping.`,
  );
}

/** Exercise the production worker/session IPC with synthetic media, never real devices. */
export async function runWorkerSmoke({
  mainWindow,
  captureHost,
  engine,
  ffmpegPath,
  settings = {},
  sendGamePayload,
}) {
  // Periodic UI states intentionally pause for hidden windows. Exercise a
  // visible dashboard before the explicit native minimization stage below.
  mainWindow.showInactive();
  const checks = [];
  const clips = [];
  const releases = [];
  const metrics = [];
  const uiPid = mainWindow.webContents.getOSProcessId();
  const originalStop = engine.stop;
  const originalOnClip = engine.onClip;
  let stage = 'initial';
  let monitoring;
  let sampleBusy = false;
  let monitorError;
  let heartbeat;
  let previewPerformance;
  let dashboardMinimization;
  const gameExecutablePaths = {};
  for (const game of ['dota2', 'cs2']) {
    const executable = path.join(
      app.getPath('userData'),
      'synthetic-installations',
      game,
      'game',
      'bin',
      'win64',
      `${game}.exe`,
    );
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, 'Synthetic file fixture. Never execute.');
    gameExecutablePaths[game] = executable;
  }
  const config = {
    ...settings,
    game: 'dota2',
    gameExecutablePaths,
    sourceId: 'synthetic-dota',
    preSeconds: 5,
    postSeconds: 5,
    fps: 60,
    webcamEnabled: true,
    webcamQuality: 'smooth',
    webcamDeviceId: '',
    webcamPosition: 'bottom-right',
    webcamSize: 25,
    webcamMirror: true,
    micEnabled: true,
    micDeviceId: '',
    micVolume: 80,
    systemAudioEnabled: true,
    systemAudioVolume: 80,
    overlayEnabled: false,
  };
  const sample = async () => {
    if (sampleBusy) return;
    sampleBusy = true;
    try {
      const started = Date.now();
      heartbeat = await mainWindow.webContents.executeJavaScript(
        'window.__clutchWorkerSmokeUi.read()',
      );
      const workerPid = captureHost.getWindow()?.webContents.getOSProcessId();
      metrics.push({
        stage,
        at: Date.now(),
        uiRoundTripMs: Date.now() - started,
        heartbeat,
        processes: app.getAppMetrics().map((entry) => ({
          pid: entry.pid,
          role:
            entry.pid === uiPid ? 'ui' : entry.pid === workerPid ? 'capture-worker' : entry.type,
          cpuPercent: entry.cpu.percentCPUUsage,
          privateCommitMiB: entry.memory.privateBytes / 1024,
          workingSetMiB: entry.memory.workingSetSize / 1024,
        })),
      });
    } catch (error) {
      monitorError ||= error;
    } finally {
      sampleBusy = false;
    }
  };
  engine.onClip = async (clip) => {
    clips.push(clip);
    await originalOnClip?.call(engine, clip);
  };
  engine.stop = async function (...args) {
    const window = captureHost.getWindow();
    if (window && !window.isDestroyed()) {
      const sourceState = await window.webContents.executeJavaScript(
        'window.clutchSyntheticCapture.getStatus()',
      );
      releases.push(sourceState);
      const expectedSources = stage === '720p-without-camera' ? 3 : 4;
      assert(
        sourceState.sourceCount === expectedSources &&
          sourceState.liveTracks === 0 &&
          sourceState.releasedSources === expectedSources,
        'The worker finalized the backend before releasing all requested synthetic sources.',
      );
    }
    return originalStop.apply(engine, args);
  };
  try {
    await mainWindow.webContents.executeJavaScript(`(() => {
      window.__clutchWorkerSmokeUi?.stop();
      const state = {ticks:0,maxGapMs:0,previewFrames:0,previewBytes:0,previewDecoded:0,diagnostics:0,stateUpdates:0,collectionUpdates:0,latestGameFrames:0,firstPreviewAt:null,lastPreviewAt:null,previewQuality:null,previewQualityError:''};
      const start = performance.now(); let last = start, pausedAt = null, pausedMs = 0;
      const timer = setInterval(() => { if(pausedAt!==null) return; const now=performance.now(); state.ticks++; state.maxGapMs=Math.max(state.maxGapMs,now-last); last=now; },50);
      const offPreview = window.clutch.onCapturePreview(bytes => { const at=performance.now(); state.firstPreviewAt??=at; state.lastPreviewAt=at; state.previewFrames++; state.previewBytes+=bytes.byteLength; });
      const offState = window.clutch.onState(value => { state.stateUpdates++; if('clips' in value || 'events' in value) state.collectionUpdates++; if(value.captureDiagnostics?.recordingFormat) state.diagnostics++; state.latestGameFrames=value.captureDiagnostics?.video?.gameFrames||0; });
      const imageLoaded = event => {
        const image = event.target;
        if(!image.matches?.('img.capture-preview') || !image.naturalWidth) return;
        state.previewDecoded++;
        if(state.previewQuality || state.previewQualityError) return;
        try {
          const width=image.naturalWidth,height=image.naturalHeight;
          const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
          const context=canvas.getContext('2d',{willReadFrequently:true});context.drawImage(image,0,0);
          // The source fixture has alternating 3 px bars at (90,270). Sample
          // their centers after the actual composed stream, JPEG and UI decode.
          const left=Math.floor(90*width/1920),right=Math.ceil(186*width/1920),y=Math.floor(282*height/1080);
          const line=context.getImageData(left,y,right-left,1).data;
          const samples=Array.from({length:32},(_,index)=>{
            const offset=(Math.floor((90+index*3+1.5)*width/1920)-left)*4;
            return Math.round(line[offset]*0.2126+line[offset+1]*0.7152+line[offset+2]*0.0722);
          });
          state.previewQuality={width,height,samples};canvas.width=canvas.height=0;
        } catch(error) { state.previewQualityError=String(error.message).slice(0,300); }
      };
      document.addEventListener('load',imageLoaded,true);
      window.__clutchWorkerSmokeUi = {
        read(){const now=performance.now(),excluded=pausedMs+(pausedAt===null?0:now-pausedAt);return {...state,elapsedMs:now-start-excluded,pausedMs:excluded};},
        pauseHeartbeat(){if(pausedAt===null) pausedAt=performance.now();},
        resumeHeartbeat(){const now=performance.now();if(pausedAt!==null) pausedMs+=now-pausedAt;pausedAt=null;last=now;},
        stop(){clearInterval(timer);offPreview();offState();document.removeEventListener('load',imageLoaded,true);}
      };
    })()`);
    const { sourceId: _source, ...savedSettings } = config;
    await mainWindow.webContents.executeJavaScript(
      `window.clutch.saveSettings(${JSON.stringify(savedSettings)})`,
    );
    await mainWindow.webContents.executeJavaScript("window.clutch.saveSettings({game:'cs2'})");
    const csInstalled = await mainWindow.webContents.executeJavaScript(
      'window.clutch.refreshIntegration()',
    );
    assert(
      csInstalled.gameInstallation?.found &&
        csInstalled.gameInstallation.executablePath.endsWith('cs2.exe'),
      'The manually selected cs2.exe was not found through the real bridge.',
    );
    await mainWindow.webContents.executeJavaScript('window.clutch.installIntegration()');
    const csConfigured = await mainWindow.webContents.executeJavaScript(
      'window.clutch.refreshIntegration()',
    );
    assert(
      csConfigured.gameInstallation?.configured && !csConfigured.integrationBusy,
      'The test CS2 configuration was not installed or left the interface busy.',
    );
    await mainWindow.webContents.executeJavaScript("window.clutch.saveSettings({game:'dota2'})");
    const dotaConfigured = await mainWindow.webContents.executeJavaScript(
      'window.clutch.installIntegration()',
    );
    assert(
      dotaConfigured.gameInstallation?.configured && !dotaConfigured.integrationBusy,
      'The test Dota configuration was not installed or left the interface busy.',
    );
    checks.push(
      'cs2-executable-found-via-ipc',
      'both-game-configs-installed-only-in-test-fixtures',
    );
    await mainWindow.webContents.executeJavaScript('window.clutch.setCapturePreviewEnabled(true)');
    await sample();
    monitoring = setInterval(() => void sample(), 500);
    stage = 'start';
    const result = await captureHost.start(config);
    assert(
      result.recording && result.recordingFormat === 'mp4-h264',
      'The smoke test requires the MediaRecorder MP4/H.264 + AAC path.',
    );
    const worker = captureHost.getWindow();
    const workerPid = worker.webContents.getOSProcessId();
    assert(
      workerPid > 0 && workerPid !== uiPid && worker.webContents !== mainWindow.webContents,
      'Capture is not running in a separate renderer process.',
    );
    const input = await worker.webContents.executeJavaScript(
      'window.clutchSyntheticCapture.getStatus()',
    );
    assert(
      input.synthetic && input.hardwareRequests === 0 && input.liveTracks === 4,
      'The four synthetic sources are not active.',
    );
    assert(
      input.tracks.some(
        (track) => track.source === 'game' && track.width === 1920 && track.height === 1080,
      ),
      'The synthetic game source is not 1080p.',
    );
    checks.push(
      'separate-renderer-pid',
      'real-session-ipc',
      'synthetic-four-inputs',
      'h264-aac-capture',
    );
    stage = 'recording';
    assert(
      typeof sendGamePayload === 'function',
      'The automatic smoke test requires the actual test GSI receiver.',
    );
    const payload = (kills) => ({
      provider: { appid: 570 },
      map: { matchid: '0', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
      player: {
        steamid: '76561198000000001',
        name: 'Synthetic player',
        activity: 'playing',
        kills,
      },
    });
    const integrationCode = () =>
      mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-integration-status]')?.dataset.integrationStatus`,
      );
    const waitIntegration = async (expected) => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const code = await integrationCode();
        if (expected.includes(code)) return code;
        await wait(100);
      }
      throw new Error(
        `The panel did not show the expected integration state: ${await integrationCode()}.`,
      );
    };
    assert(
      (await sendGamePayload(payload(0))) === 200,
      'The test GSI receiver did not authenticate the game.',
    );
    await waitIntegration(['buffering', 'automatic-ready']);
    assert(
      (await sendGamePayload(payload(99), false)) === 401,
      'The receiver accepted an invalid credential.',
    );
    await waitIntegration(['request-rejected']);
    assert(
      (await sendGamePayload(payload(0))) === 200,
      'The receiver did not recover after a rejection.',
    );
    await waitIntegration(['buffering', 'automatic-ready']);
    checks.push(
      'authenticated-gsi-handshake-in-ui',
      'authentication-failure-clears-ready-ui',
      'authenticated-recovery-in-ui',
    );
    await wait(6000);
    const activePreview = await mainWindow.webContents.executeJavaScript(
      'window.__clutchWorkerSmokeUi.read()',
    );
    const previewSeconds = (activePreview.lastPreviewAt - activePreview.firstPreviewAt) / 1000;
    const previewFPS = (activePreview.previewFrames - 1) / previewSeconds;
    const previewBytesPerSecond = activePreview.previewBytes / previewSeconds;
    assert(
      previewSeconds > 3 && previewFPS >= 6 && previewFPS <= CAPTURE_PREVIEW_FPS * 1.25,
      `The preview did not maintain a smooth, bounded frame rate: ${previewFPS} FPS.`,
    );
    assert(
      previewBytesPerSecond <= CAPTURE_PREVIEW_MAX_BYTES * CAPTURE_PREVIEW_FPS * 1.25,
      `Preview traffic exceeded its limit: ${previewBytesPerSecond} bytes/s.`,
    );
    const previewQuality = activePreview.previewQuality;
    assert(
      previewQuality?.width === 1280 && previewQuality.height === 720,
      `The displayed preview did not preserve 720p resolution: ${JSON.stringify(previewQuality)} ${activePreview.previewQualityError}`,
    );
    const legibleBars = previewQuality.samples.filter((luma, index) =>
      index % 2 ? luma >= 180 : luma <= 75,
    ).length;
    assert(
      legibleBars >= 30,
      `The displayed JPEG lost fine HUD detail: ${JSON.stringify(previewQuality.samples)}.`,
    );
    await mainWindow.webContents.executeJavaScript('window.clutch.setCapturePreviewEnabled(false)');
    await wait(200);
    const pausedPreview = await mainWindow.webContents.executeJavaScript(
      'window.__clutchWorkerSmokeUi.read()',
    );
    await wait(500);
    const stillPaused = await mainWindow.webContents.executeJavaScript(
      'window.__clutchWorkerSmokeUi.read()',
    );
    assert(
      pausedPreview.previewFrames === stillPaused.previewFrames && engine.getStatus().recording,
      'Pausing the preview did not stop its JPEGs or interrupted recording.',
    );
    await mainWindow.webContents.executeJavaScript('window.clutch.setCapturePreviewEnabled(true)');
    await wait(400);
    const resumedPreview = await mainWindow.webContents.executeJavaScript(
      'window.__clutchWorkerSmokeUi.read()',
    );
    assert(
      resumedPreview.previewFrames > stillPaused.previewFrames,
      'The preview did not resume after being re-enabled.',
    );
    previewPerformance = {
      fps: previewFPS,
      bytesPerSecond: previewBytesPerSecond,
      pausedFrames: stillPaused.previewFrames - pausedPreview.previewFrames,
      resumedFrames: resumedPreview.previewFrames - stillPaused.previewFrames,
      quality: { ...previewQuality, legibleBars },
    };
    checks.push(
      'foreground-preview-rate',
      'preview-bandwidth-bounded',
      'preview-pause-resume',
      'preview-720p-decoded',
      'preview-fine-detail-contrast',
    );

    // Exercise native minimization so throttling the dashboard cannot hide a
    // dependency in the separate capture renderer or the main-process buffer.
    stage = 'dashboard-minimized';
    await mainWindow.webContents.executeJavaScript('window.clutch.setCapturePreviewEnabled(false)');
    await wait(200);
    const readState = () =>
      mainWindow.webContents.executeJavaScript('window.clutch.getInitialState()');
    const segmentEnd = () =>
      Math.max(0, ...[...(engine.session?.segments.values() || [])].map((entry) => entry.end));
    const beforeMinimize = await readState();
    const beforeSegmentEnd = segmentEnd();
    const beforeMinimizeUi = await mainWindow.webContents.executeJavaScript(
      'window.__clutchWorkerSmokeUi.read()',
    );
    await mainWindow.webContents.executeJavaScript('window.__clutchWorkerSmokeUi.pauseHeartbeat()');
    try {
      mainWindow.showInactive();
      mainWindow.minimize();
      for (let attempt = 0; attempt < 20 && !mainWindow.isMinimized(); attempt++) await wait(50);
      assert(mainWindow.isMinimized(), 'The dashboard did not enter its native minimized state.');
      await wait(200);
      const asleepUi = await mainWindow.webContents.executeJavaScript(
        'window.__clutchWorkerSmokeUi.read()',
      );
      const minimizedAt = Date.now();
      await wait(2800);
      const duringMinimize = await readState();
      const workerDuringMinimize = await worker.webContents.executeJavaScript(
        'window.clutchCaptureHost.getStatus()',
      );
      const minimizedUi = await mainWindow.webContents.executeJavaScript(
        'window.__clutchWorkerSmokeUi.read()',
      );
      const duringSegmentEnd = segmentEnd();
      assert(
        mainWindow.isMinimized() &&
          engine.getStatus().recording &&
          workerDuringMinimize.recording &&
          captureHost.getPhase() === 'running' &&
          captureHost.getWindow() === worker &&
          worker.webContents.getOSProcessId() === workerPid,
        'Minimizing the dashboard stopped or replaced the capture worker.',
      );
      const beforeVideo = beforeMinimize.captureDiagnostics?.video;
      const duringVideo = duringMinimize.captureDiagnostics?.video;
      assert(
        duringVideo?.gameFrames > beforeVideo?.gameFrames &&
          duringVideo?.cameraFrames > beforeVideo?.cameraFrames,
        'Game/camera frames did not advance through IPC while the dashboard was minimized.',
      );
      assert(
        duringSegmentEnd > beforeSegmentEnd,
        'FFmpeg did not append a buffer segment while the dashboard was minimized.',
      );
      assert(
        minimizedUi.previewFrames === beforeMinimizeUi.previewFrames,
        'The preview continued sending JPEGs while the dashboard was paused.',
      );
      assert(
        minimizedUi.stateUpdates === asleepUi.stateUpdates,
        'The minimized dashboard continued receiving periodic IPC state updates.',
      );
      dashboardMinimization = {
        minimizedMs: Date.now() - minimizedAt,
        gameFramesAdvanced: duringVideo.gameFrames - beforeVideo.gameFrames,
        cameraFramesAdvanced: duringVideo.cameraFrames - beforeVideo.cameraFrames,
        segmentEndBefore: beforeSegmentEnd,
        segmentEndAfter: duringSegmentEnd,
        pausedPreviewFrames: minimizedUi.previewFrames - beforeMinimizeUi.previewFrames,
        pausedStateUpdates: minimizedUi.stateUpdates - asleepUi.stateUpdates,
      };
      checks.push(
        'dashboard-minimized-capture-continues',
        'dashboard-minimized-frames-progress',
        'dashboard-minimized-segments-progress',
        'dashboard-minimized-state-sleeps',
      );
    } finally {
      if (!mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.showInactive();
        await mainWindow.webContents
          .executeJavaScript('window.__clutchWorkerSmokeUi.resumeHeartbeat()')
          .catch(() => {});
        await mainWindow.webContents
          .executeJavaScript('window.clutch.setCapturePreviewEnabled(true)')
          .catch(() => {});
      }
    }
    stage = 'dashboard-restored';
    await wait(500);
    const restoredUi = await mainWindow.webContents.executeJavaScript(
      'window.__clutchWorkerSmokeUi.read()',
    );
    assert(
      !mainWindow.isMinimized() &&
        restoredUi.previewFrames > beforeMinimizeUi.previewFrames &&
        restoredUi.previewDecoded > beforeMinimizeUi.previewDecoded &&
        restoredUi.diagnostics > beforeMinimizeUi.diagnostics &&
        restoredUi.latestGameFrames > beforeMinimize.captureDiagnostics.video.gameFrames,
      'Preview, decoded JPEGs, or IPC did not resume after restoring the dashboard.',
    );
    dashboardMinimization.resumedPreviewFrames =
      restoredUi.previewFrames - beforeMinimizeUi.previewFrames;
    dashboardMinimization.excludedHeartbeatMs = restoredUi.pausedMs;
    checks.push('dashboard-restore-preview-resumes', 'dashboard-restore-state-catches-up');
    for (let kills = 1; kills <= 5; kills++) {
      assert(
        (await sendGamePayload(payload(kills))) === 200,
        'A synthetic kill was not accepted by GSI.',
      );
      await wait(50);
    }
    const detected = await mainWindow.webContents.executeJavaScript(
      'window.clutch.getInitialState()',
    );
    const event = detected.events.find(
      (entry) => entry.game === 'dota2' && entry.type === 'rampage',
    );
    assert(
      event && detected.pendingCount === 1,
      'The five kills did not form one Rampage request.',
    );
    await waitIntegration(['highlight-pending']);
    await writeFile(
      path.join(app.getPath('userData'), 'integration-pending.png'),
      (await mainWindow.webContents.capturePage()).toPNG(),
    );
    checks.push('gsi-multikill-to-single-pending-clip', 'automatic-pending-in-ui');
    stage = 'post-highlight';
    await wait(7000);
    for (let attempt = 0; attempt < 100 && !clips.some((entry) => entry.id === event.id); attempt++)
      await wait(100);
    assert(
      engine.getStatus().recording && clips.some((entry) => entry.id === event.id),
      'The automatic Rampage was not saved while capture remained active.',
    );
    assert(
      clips.filter((entry) => entry.sequenceKind === 'dota-multikill').length === 1,
      'Intermediate clips were created for the same sequence.',
    );
    const savedState = await mainWindow.webContents.executeJavaScript(
      'window.clutch.getInitialState()',
    );
    assert(
      savedState.automaticHighlights?.lastSavedAt &&
        savedState.automaticHighlights?.lastEventType === 'rampage',
      'The automatic save did not reach the interface diagnostics.',
    );
    checks.push('automatic-rampage-saved-while-recording', 'automatic-save-receipt-in-ui');
    stage = 'stop-export';
    const stopped = await captureHost.stop();
    assert(
      !stopped?.recording && !stopped?.error && !engine.isBusy(),
      `The worker did not finish its capture: ${stopped?.error || ''}`,
    );
    assert(
      captureHost.getWindow() === null && captureHost.getPhase() === 'idle',
      'The worker window was not destroyed.',
    );
    await waitForProcessExit(workerPid);
    checks.push(
      'sources-ended-before-backend-stop',
      'worker-window-destroyed',
      'worker-process-exited',
    );
    const clip = clips.find((entry) => entry.id === event.id);
    assert(clip, 'The worker did not produce the highlight requested by GSI events.');
    stage = 'validate-clip';
    const media = await validateClip(ffmpegPath, clip);
    checks.push(
      'ten-second-highlight',
      'mp4-h264-aac-decode',
      'mirrored-camera-in-mp4',
      'camera-motion-in-mp4',
      'both-audio-tones-in-aac',
    );
    stage = 'restart';
    const lighterConfig = { ...config, videoResolution: '720p', fps: 30 };
    await mainWindow.webContents.executeJavaScript(
      `window.clutch.saveSettings(${JSON.stringify({ videoResolution: '720p', fps: 30 })})`,
    );
    const restarted = await captureHost.start(lighterConfig);
    const secondPid = captureHost.getWindow().webContents.getOSProcessId();
    assert(
      restarted.recording && secondPid !== uiPid && secondPid !== workerPid,
      'The second start did not create a new isolated worker.',
    );
    assert(
      restarted.videoInfo?.width === 1280 &&
        restarted.videoInfo?.height === 720 &&
        restarted.videoInfo?.frameRate <= 30,
      `The lower-load mode did not produce a 1280×720/30 track: ${JSON.stringify(restarted.videoInfo)}.`,
    );
    const lighterSources = await captureHost
      .getWindow()
      .webContents.executeJavaScript('window.clutchSyntheticCapture.getStatus()');
    const lighterDisplay = lighterSources.requests.find((entry) => entry.api === 'display');
    assert(
      lighterDisplay?.constraints?.video?.width?.max === 1280 &&
        lighterDisplay?.constraints?.video?.height?.max === 720 &&
        lighterDisplay?.constraints?.video?.frameRate?.max === 30,
      'The lower-load mode did not bound the Windows capture request.',
    );
    checks.push('720p30-output-track', '720p30-capture-constraints');
    await wait(3000);
    stage = 'restart-stop';
    const secondStop = await captureHost.stop();
    assert(
      !secondStop?.recording && !secondStop?.error && !engine.isBusy(),
      'The restarted capture did not finish correctly.',
    );
    await waitForProcessExit(secondPid);
    assert(releases.length >= 2, 'Release audits are missing for the two sessions.');
    checks.push('restart-new-worker-pid', 'restart-inputs-released', 'restart-process-exited');
    stage = '720p-without-camera';
    await mainWindow.webContents.executeJavaScript(
      'window.clutch.saveSettings({ webcamEnabled: false })',
    );
    const resizedOnly = await captureHost.start({ ...lighterConfig, webcamEnabled: false });
    const resizedPid = captureHost.getWindow().webContents.getOSProcessId();
    const resizedSources = await captureHost
      .getWindow()
      .webContents.executeJavaScript('window.clutchSyntheticCapture.getStatus()');
    assert(
      resizedOnly.recording &&
        resizedOnly.videoInfo?.width === 1280 &&
        resizedOnly.videoInfo?.height === 720 &&
        !resizedSources.requests.some((entry) => entry.api === 'camera'),
      '720p capture without a camera did not bound the image or opened a camera unexpectedly.',
    );
    await wait(1000);
    const resizedStop = await captureHost.stop();
    assert(!resizedStop?.error && !engine.isBusy(), 'Capture without a camera did not finish.');
    await waitForProcessExit(resizedPid);
    assert(releases.length >= 3, 'The release audit for capture without a camera is missing.');
    checks.push('720p-output-without-camera', '720p-without-camera-process-exited');
    stage = 'library';
    const library = await runLibrarySmoke({ mainWindow, sourceClip: clip });
    checks.push(...library.checks);
    stage = 'complete';
    await sample();
    assert(!monitorError, monitorError?.message || 'Interface monitoring failed.');
    assert(
      heartbeat.ticks >= (heartbeat.elapsedMs / 50) * 0.35 && heartbeat.maxGapMs < 2000,
      `The interface did not maintain its heartbeat: ${JSON.stringify(heartbeat)}.`,
    );
    assert(
      heartbeat.previewFrames > 0 && heartbeat.diagnostics > 0,
      'The actual preview and diagnostics IPC messages did not reach the interface.',
    );
    assert(
      heartbeat.previewDecoded > 0,
      'The preview JPEG did not load in the interface; check the CSP and Blob URL.',
    );
    checks.push(
      'ui-heartbeat-during-capture-and-export',
      'preview-and-diagnostics-ipc',
      'preview-image-loaded-under-csp',
    );
    const report = {
      synthetic: true,
      uiPid,
      workerPids: [workerPid, secondPid, resizedPid],
      checks,
      clip,
      media,
      releases,
      heartbeat,
      previewPerformance,
      dashboardMinimization,
      library,
      lighterCapture: { videoInfo: restarted.videoInfo, constraints: lighterDisplay.constraints },
      resizedOnlyCapture: { videoInfo: resizedOnly.videoInfo, requests: resizedSources.requests },
      metrics,
      notes: [
        'All camera, microphone, system audio and game sources were synthetic; no hardware API fallback.',
        'CPU percentages refer to process CPU usage, including the GPU process; they are not GPU utilization or game FPS.',
        'Private commit and working sets are separate metrics; summed working sets are not unique physical RAM.',
      ],
    };
    const reportPath = path.join(app.getPath('userData'), 'worker-smoke.json');
    await writeFile(reportPath, JSON.stringify(report, null, 2));
    console.log(
      'CLUTCH_WORKER_SMOKE',
      JSON.stringify({
        checks,
        reportPath,
        clipPath: clip.path,
        heartbeat,
        previewPerformance,
        dashboardMinimization,
        media,
        workerPids: report.workerPids,
      }),
    );
    return report;
  } finally {
    clearInterval(monitoring);
    await captureHost.stop().catch(() => {});
    await originalStop.call(engine).catch(() => {});
    engine.stop = originalStop;
    engine.onClip = originalOnClip;
    await mainWindow.webContents
      .executeJavaScript('window.__clutchWorkerSmokeUi?.stop()')
      .catch(() => {});
  }
}
