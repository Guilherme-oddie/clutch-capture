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
      finish(new Error('A validação do vídeo sintético excedeu seu limite de tempo.'));
    }, timeoutMs);
    child.stdout.on('data', (data) => {
      bytes += data.length;
      if (bytes > 8 * 1024 * 1024) {
        child.kill('SIGKILL');
        finish(new Error('A saída da validação sintética excedeu seu limite.'));
      } else chunks.push(data);
    });
    child.stderr.on('data', (data) => {
      stderr = (stderr + data).slice(-128 * 1024);
    });
    child.once('error', (error) => finish(error));
    child.once('close', (code) =>
      finish(code === 0 ? null : new Error(stderr || `Processo de validação: ${code}.`), {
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
    'O MP4 não preservou a câmera sintética espelhada.',
  );
  const background = pixel(20, 35);
  assert(
    background[1] > background[0] && background[1] > background[2],
    'O MP4 não preservou o fundo do jogo sintético.',
  );
  let count = 0;
  let sumX = 0;
  for (let y = Math.ceil(box.y + box.height * 0.65); y < box.y + box.height * 0.85; y++)
    for (let x = Math.ceil(box.x + box.width * 0.04); x < box.x + box.width * 0.96; x++)
      if (pixel(x, y).every((value) => value > 175)) {
        count++;
        sumX += x;
      }
  assert(count >= 2, 'O marcador móvel da câmera não foi encontrado no MP4.');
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
    'O highlight sintético não contém 10 segundos.',
  );
  assert((await stat(clip.path)).size > 1000, 'O MP4 sintético está vazio.');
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
    'O worker não exportou um MP4 H.264 em 1920×1080.',
  );
  assert(/Audio: aac\b/.test(input), 'O MP4 do worker não contém áudio AAC.');
  const time = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(input);
  const duration = time && Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
  assert(duration >= 9.5 && duration <= 10.5, `Duração inesperada no arquivo MP4: ${duration}.`);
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
      'ffprobe não confirmou o vídeo H.264 1080p.',
    );
    assert(
      probe.streams.some((stream) => stream.codec_name === 'aac'),
      'ffprobe não confirmou o áudio AAC.',
    );
    assert(
      Number(probe.format.duration) >= 9.5 && Number(probe.format.duration) <= 10.5,
      'ffprobe não confirmou a duração do highlight.',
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
    assert(
      frame.stdout.length === 320 * 180 * 3,
      'Não foi possível decodificar o quadro sintético.',
    );
    markers.push(cameraPixels(frame.stdout));
  }
  assert(Math.abs(markers[0] - markers[1]) > 2, 'A câmera sintética congelou no vídeo exportado.');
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
    'O AAC exportado não preservou os dois tons independentes de PC e microfone.',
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
    `O processo antigo do worker (${pid}) permaneceu ativo após a parada.`,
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
        'O worker chamou a finalização do backend antes de liberar todas as fontes sintéticas solicitadas.',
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
      'A seleção manual de cs2.exe não foi localizada pela ponte real.',
    );
    await mainWindow.webContents.executeJavaScript('window.clutch.installIntegration()');
    const csConfigured = await mainWindow.webContents.executeJavaScript(
      'window.clutch.refreshIntegration()',
    );
    assert(
      csConfigured.gameInstallation?.configured && !csConfigured.integrationBusy,
      'A configuração CS2 de teste não foi instalada ou deixou a interface ocupada.',
    );
    await mainWindow.webContents.executeJavaScript("window.clutch.saveSettings({game:'dota2'})");
    const dotaConfigured = await mainWindow.webContents.executeJavaScript(
      'window.clutch.installIntegration()',
    );
    assert(
      dotaConfigured.gameInstallation?.configured && !dotaConfigured.integrationBusy,
      'A configuração Dota de teste não foi instalada ou deixou a interface ocupada.',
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
      'O smoke exige o caminho MediaRecorder MP4/H.264 + AAC.',
    );
    const worker = captureHost.getWindow();
    const workerPid = worker.webContents.getOSProcessId();
    assert(
      workerPid > 0 && workerPid !== uiPid && worker.webContents !== mainWindow.webContents,
      'A captura não está em um processo renderer separado da interface.',
    );
    const input = await worker.webContents.executeJavaScript(
      'window.clutchSyntheticCapture.getStatus()',
    );
    assert(
      input.synthetic && input.hardwareRequests === 0 && input.liveTracks === 4,
      'As quatro fontes sintéticas não estão ativas.',
    );
    assert(
      input.tracks.some(
        (track) => track.source === 'game' && track.width === 1920 && track.height === 1080,
      ),
      'A fonte do jogo sintético não está em 1080p.',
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
      'O smoke automático exige o receptor GSI real de teste.',
    );
    const payload = (kills) => ({
      provider: { appid: 570 },
      map: { matchid: '0', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
      player: {
        steamid: '76561198000000001',
        name: 'Jogador sintético',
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
        `O painel não mostrou o estado de integração esperado: ${await integrationCode()}.`,
      );
    };
    assert((await sendGamePayload(payload(0))) === 200, 'O GSI de teste não autenticou o jogo.');
    await waitIntegration(['buffering', 'automatic-ready']);
    assert(
      (await sendGamePayload(payload(99), false)) === 401,
      'O receptor aceitou uma credencial inválida.',
    );
    await waitIntegration(['request-rejected']);
    assert(
      (await sendGamePayload(payload(0))) === 200,
      'O receptor não recuperou após uma rejeição.',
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
      `A prévia não manteve uma taxa fluida e limitada: ${previewFPS} FPS.`,
    );
    assert(
      previewBytesPerSecond <= CAPTURE_PREVIEW_MAX_BYTES * CAPTURE_PREVIEW_FPS * 1.25,
      `O tráfego da prévia excedeu seu limite: ${previewBytesPerSecond} bytes/s.`,
    );
    const previewQuality = activePreview.previewQuality;
    assert(
      previewQuality?.width === 1280 && previewQuality.height === 720,
      `A prévia exibida não manteve resolução 720p: ${JSON.stringify(previewQuality)} ${activePreview.previewQualityError}`,
    );
    const legibleBars = previewQuality.samples.filter((luma, index) =>
      index % 2 ? luma >= 180 : luma <= 75,
    ).length;
    assert(
      legibleBars >= 30,
      `O JPEG exibido perdeu os detalhes finos do HUD: ${JSON.stringify(previewQuality.samples)}.`,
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
      'Pausar a prévia não suspendeu seus JPEGs ou interrompeu a gravação.',
    );
    await mainWindow.webContents.executeJavaScript('window.clutch.setCapturePreviewEnabled(true)');
    await wait(400);
    const resumedPreview = await mainWindow.webContents.executeJavaScript(
      'window.__clutchWorkerSmokeUi.read()',
    );
    assert(
      resumedPreview.previewFrames > stillPaused.previewFrames,
      'A prévia não retomou após ser reativada.',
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
      assert(mainWindow.isMinimized(), 'O dashboard não entrou no estado nativo minimizado.');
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
        'Minimizar o dashboard interrompeu ou substituiu o worker da captura.',
      );
      const beforeVideo = beforeMinimize.captureDiagnostics?.video;
      const duringVideo = duringMinimize.captureDiagnostics?.video;
      assert(
        duringVideo?.gameFrames > beforeVideo?.gameFrames &&
          duringVideo?.cameraFrames > beforeVideo?.cameraFrames,
        'Os quadros do jogo/câmera não avançaram pelo IPC enquanto o dashboard estava minimizado.',
      );
      assert(
        duringSegmentEnd > beforeSegmentEnd,
        'O FFmpeg não acrescentou um segmento ao buffer enquanto o dashboard estava minimizado.',
      );
      assert(
        minimizedUi.previewFrames === beforeMinimizeUi.previewFrames,
        'A prévia continuou enviando JPEGs durante a pausa do dashboard.',
      );
      assert(
        minimizedUi.stateUpdates === asleepUi.stateUpdates,
        'O dashboard minimizado continuou recebendo estados periódicos pelo IPC.',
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
      'A prévia, o JPEG decodificado ou o IPC não retomaram após restaurar o dashboard.',
    );
    dashboardMinimization.resumedPreviewFrames =
      restoredUi.previewFrames - beforeMinimizeUi.previewFrames;
    dashboardMinimization.excludedHeartbeatMs = restoredUi.pausedMs;
    checks.push('dashboard-restore-preview-resumes', 'dashboard-restore-state-catches-up');
    for (let kills = 1; kills <= 5; kills++) {
      assert(
        (await sendGamePayload(payload(kills))) === 200,
        'Um abate sintético não foi aceito pelo GSI.',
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
      'Os cinco abates não formaram um único pedido de Rampage.',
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
      'O Rampage automático não foi salvo enquanto a captura continuava ativa.',
    );
    assert(
      clips.filter((entry) => entry.sequenceKind === 'dota-multikill').length === 1,
      'Foram criados clipes intermediários para a mesma sequência.',
    );
    const savedState = await mainWindow.webContents.executeJavaScript(
      'window.clutch.getInitialState()',
    );
    assert(
      savedState.automaticHighlights?.lastSavedAt &&
        savedState.automaticHighlights?.lastEventType === 'rampage',
      'O salvamento automático não chegou aos diagnósticos da interface.',
    );
    checks.push('automatic-rampage-saved-while-recording', 'automatic-save-receipt-in-ui');
    stage = 'stop-export';
    const stopped = await captureHost.stop();
    assert(
      !stopped?.recording && !stopped?.error && !engine.isBusy(),
      `O worker não terminou sua captura: ${stopped?.error || ''}`,
    );
    assert(
      captureHost.getWindow() === null && captureHost.getPhase() === 'idle',
      'A janela do worker não foi descartada.',
    );
    await waitForProcessExit(workerPid);
    checks.push(
      'sources-ended-before-backend-stop',
      'worker-window-destroyed',
      'worker-process-exited',
    );
    const clip = clips.find((entry) => entry.id === event.id);
    assert(clip, 'O worker não produziu o highlight solicitado pelos eventos do GSI.');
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
      'O segundo início não criou um novo worker isolado.',
    );
    assert(
      restarted.videoInfo?.width === 1280 &&
        restarted.videoInfo?.height === 720 &&
        restarted.videoInfo?.frameRate <= 30,
      `O modo leve não produziu uma trilha 1280×720/30: ${JSON.stringify(restarted.videoInfo)}.`,
    );
    const lighterSources = await captureHost
      .getWindow()
      .webContents.executeJavaScript('window.clutchSyntheticCapture.getStatus()');
    const lighterDisplay = lighterSources.requests.find((entry) => entry.api === 'display');
    assert(
      lighterDisplay?.constraints?.video?.width?.max === 1280 &&
        lighterDisplay?.constraints?.video?.height?.max === 720 &&
        lighterDisplay?.constraints?.video?.frameRate?.max === 30,
      'O modo leve não limitou a solicitação de captura ao Windows.',
    );
    checks.push('720p30-output-track', '720p30-capture-constraints');
    await wait(3000);
    stage = 'restart-stop';
    const secondStop = await captureHost.stop();
    assert(
      !secondStop?.recording && !secondStop?.error && !engine.isBusy(),
      'A captura reiniciada não terminou corretamente.',
    );
    await waitForProcessExit(secondPid);
    assert(releases.length >= 2, 'Faltam auditorias de liberação das duas sessões.');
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
      'A captura 720p sem câmera não limitou a imagem ou abriu uma câmera indevidamente.',
    );
    await wait(1000);
    const resizedStop = await captureHost.stop();
    assert(!resizedStop?.error && !engine.isBusy(), 'A captura sem câmera não terminou.');
    await waitForProcessExit(resizedPid);
    assert(releases.length >= 3, 'Falta a auditoria de liberação da captura sem câmera.');
    checks.push('720p-output-without-camera', '720p-without-camera-process-exited');
    stage = 'library';
    const library = await runLibrarySmoke({ mainWindow, sourceClip: clip });
    checks.push(...library.checks);
    stage = 'complete';
    await sample();
    assert(!monitorError, monitorError?.message || 'A observação da interface falhou.');
    assert(
      heartbeat.ticks >= (heartbeat.elapsedMs / 50) * 0.35 && heartbeat.maxGapMs < 2000,
      `A interface não manteve seu heartbeat: ${JSON.stringify(heartbeat)}.`,
    );
    assert(
      heartbeat.previewFrames > 0 && heartbeat.diagnostics > 0,
      'Os IPCs reais de preview e diagnóstico não chegaram à interface.',
    );
    assert(
      heartbeat.previewDecoded > 0,
      'O JPEG da prévia não carregou na interface; confira a CSP e o Blob URL.',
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
