import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).map((argument) => {
    const [key, ...value] = argument.replace(/^--/, '').split('=');
    return [key, value.join('=') || true];
  }),
);
const seconds = Number(args.seconds || 60);
const sampleSeconds = Number(args.sample || 5);
const selected = args.variant || 'current';
const compositorMode = args['compositor-mode'] || 'default';
const camera = args.camera || 'smooth';
const cameraWidth = camera === 'hd' ? 1280 : 640;
const cameraHeight = camera === 'hd' ? 720 : 480;
if (args.help) {
  console.log(
    'Synthetic capture only; never opens input devices or captures the desktop.\nnode scripts/profile-capture.mjs --variant=current --camera=smooth --seconds=60 --sample=10\nnode scripts/profile-capture.mjs --snapshot  # preserve sources before editing\nnode scripts/profile-capture.mjs --variant=both --camera=hd --seconds=60 --sample=10\n--camera=smooth uses 640x480@30; --camera=hd uses 1280x720@30.\nOptional --compositor-mode=auto-sync|auto-desync mutates only a supported legacy source snapshot in work/perf-*.',
  );
  process.exit(0);
}
if (!Number.isFinite(seconds) || seconds < 5 || seconds > 600)
  throw new Error('--seconds must be between 5 and 600.');
if (!Number.isFinite(sampleSeconds) || sampleSeconds < 1 || sampleSeconds > seconds)
  throw new Error('--sample must be between 1 and the capture duration.');
if (!['baseline', 'current', 'both'].includes(selected))
  throw new Error('--variant must be baseline, current, or both.');
if (!['default', 'auto-sync', 'auto-desync'].includes(compositorMode))
  throw new Error('--compositor-mode must be default, auto-sync, or auto-desync.');
if (!['smooth', 'hd'].includes(camera)) throw new Error('--camera must be smooth or hd.');
const run = path.join(project, 'work', 'perf-' + new Date().toISOString().replace(/[:.]/g, '-'));
const baseline = path.join(project, 'work', 'perf-baseline');
await mkdir(run, { recursive: true });

async function snapshot(destination) {
  const seen = new Set();
  const files = [];
  async function copy(relative) {
    const normalized = relative.split(path.sep).join('/');
    if (seen.has(normalized)) return;
    if (!normalized.startsWith('src/')) throw new Error('Module left the source directory.');
    seen.add(normalized);
    const source = await readFile(path.join(project, relative), 'utf8');
    const target = path.join(destination, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, source);
    files.push({ path: normalized, sha256: createHash('sha256').update(source).digest('hex') });
    for (const match of source.matchAll(/(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g)) {
      await copy(path.normalize(path.join(path.dirname(relative), match[1])));
    }
  }
  await copy(path.join('src', 'renderer', 'capture-pipeline.js'));
  await writeFile(path.join(destination, 'manifest.json'), JSON.stringify(files, null, 2));
  return files;
}

if (args.snapshot) {
  if ((await stat(baseline).catch(() => null)) && !args['replace-baseline'])
    throw new Error(
      'Baseline already exists; use --replace-baseline only to replace it deliberately.',
    );
  await snapshot(baseline);
  console.log('PERF_BASELINE_SAVED ' + baseline);
  process.exit(0);
}
if (
  selected !== 'current' &&
  !(await stat(path.join(baseline, 'src', 'renderer', 'capture-pipeline.js')).catch(() => null))
)
  throw new Error('Create a baseline first: node scripts/profile-capture.mjs --snapshot');

const rendererSource = String.raw`
import { createRecordingStream } from '/modules/src/renderer/capture-pipeline.js';
let active = null;
let gamePaints = 0;
let cameraPaints = 0;
let chunks = 0;
let encodedBytes = 0;
let previewFrames = 0;
let recorderError = '';
let startedAt = 0;
let initialGamePaints = 0;
let initialCameraPaints = 0;
const preview = document.querySelector('video');
const config = await (await fetch('/config.json')).json();
// This fixture never opens real input devices or captures a real window.
navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('Hardware access forbidden in synthetic profile.'));
navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new Error('Desktop capture forbidden in synthetic profile.'));
function createSource(width, height, fps, camera) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  const paint = () => {
    const frame = camera ? ++cameraPaints : ++gamePaints;
    context.fillStyle = camera ? '#b02581' : '#143d29';
    context.fillRect(0, 0, width, height);
    context.fillStyle = camera ? '#195cdd' : '#17604b';
    for (let row = 0; row < 6; row++) {
      for (let column = 0; column < 10; column++) {
        if ((row + column) % 2) context.fillRect(column * width / 10, row * height / 6, width / 10, height / 6);
      }
    }
    context.fillStyle = '#fce66a';
    context.fillRect((frame * 9) % (width - 80), height * .4, 80, 100);
    context.fillStyle = '#ffffff';
    context.font = 'bold 34px sans-serif';
    context.fillText((camera ? 'SYNTHETIC CAMERA ' : 'SYNTHETIC GAME ') + frame, 30, 65);
  };
  paint();
  const stream = canvas.captureStream(fps);
  paint();
  const timer = setInterval(paint, 1000 / fps);
  return { stream, stop() { clearInterval(timer); stream.getTracks().forEach(track => track.stop()); canvas.width = 0; canvas.height = 0; } };
}
window.__profile = {
  async start() {
    const game = createSource(1920, 1080, 60, false);
    const camera = createSource(config.cameraWidth, config.cameraHeight, 30, true);
    active = { game, camera, pipeline: null, recorder: null };
    const settings = { game: 'dota2', fps: 60, webcamEnabled: true, webcamPosition: 'bottom-right', webcamSize: 22, webcamMirror: true, systemAudioEnabled: false, micEnabled: false };
    active.pipeline = await createRecordingStream({ displayStream: game.stream, cameraStream: camera.stream, settings });
    const stream = active.pipeline.stream;
    preview.srcObject = stream;
    preview.muted = true;
    await preview.play();
    const countFrame = () => { if (active) { previewFrames++; preview.requestVideoFrameCallback?.(countFrame); } };
    preview.requestVideoFrameCallback?.(countFrame);
    active.recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 12000000 });
    active.recorder.ondataavailable = event => { chunks++; encodedBytes += event.data.size; };
    active.recorder.onerror = event => { recorderError = event.error?.message || 'Recorder error'; };
    initialGamePaints = gamePaints;
    initialCameraPaints = cameraPaints;
    startedAt = performance.now();
    active.recorder.start(250);
    return { ...stream.getVideoTracks()[0].getSettings(), configuration: settings, outputVideoTracks: stream.getVideoTracks().length, outputAudioTracks: stream.getAudioTracks().length };
  },
  async stats() {
    return { elapsedSeconds: startedAt ? (performance.now() - startedAt) / 1000 : 0, gamePaints:gamePaints-initialGamePaints, cameraPaints:cameraPaints-initialCameraPaints, chunks, encodedBytes, previewFrames, recorderError, recorderState: active?.recorder?.state || 'inactive', pipeline: active?.pipeline?.getStats?.() || null, rendererMemory: await window.profileMemory.read(), performanceMemory: performance.memory ? {usedJSHeapSize:performance.memory.usedJSHeapSize,totalJSHeapSize:performance.memory.totalJSHeapSize} : null };
  },
  async stop() {
    const session = active;
    if (!session) return;
    if (session.recorder && session.recorder.state !== 'inactive') {
      await new Promise(resolve => { session.recorder.addEventListener('stop', resolve, { once:true }); session.recorder.stop(); });
    }
    await session.pipeline?.stop();
    session.game.stop();
    session.camera.stop();
    preview.pause();
    preview.srcObject = null;
    active = null;
  }
};
document.title = 'Clutch synthetic profile: ' + config.variant;
`;

const preloadSource = String.raw`
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('profileMemory', {
  read: async () => ({ heapKiB: process.getHeapStatistics(), blinkKiB: process.getBlinkMemoryInfo(), processKiB: await process.getProcessMemoryInfo() })
});
`;

const mainSource = String.raw`
const { app, BrowserWindow } = require('electron');
const { createServer } = require('node:http');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const config = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
app.setName('Clutch Synthetic Profiler');
app.setPath('userData', path.join(config.output, 'user-data'));
app.commandLine.appendSwitch('enable-precise-memory-info');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let win, server;
const samples = [];
let captureStarted = 0;
async function sample(phase) {
  const metrics = app.getAppMetrics().map(metric => ({pid:metric.pid, role:metric.type, name:metric.name || '', cpuPercent:metric.cpu.percentCPUUsage, workingSetMiB:metric.memory.workingSetSize/1024, peakWorkingSetMiB:metric.memory.peakWorkingSetSize/1024, privateCommitMiB:metric.memory.privateBytes == null ? null : metric.memory.privateBytes/1024}));
  const renderer = await win.webContents.executeJavaScript('window.__profile.stats()');
  const entry = { phase, elapsedSeconds:captureStarted ? (Date.now()-captureStarted)/1000 : 0, processes:metrics, summedPrivateCommitMiB:metrics.reduce((sum,m)=>sum+(m.privateCommitMiB||0),0), summedWorkingSetMiB:metrics.reduce((sum,m)=>sum+m.workingSetMiB,0), renderer };
  samples.push(entry);
  console.log('PERF_SAMPLE ' + JSON.stringify({variant:config.variant, phase, elapsedSeconds:entry.elapsedSeconds, privateCommitMiB:entry.summedPrivateCommitMiB, workingSetSumMiB:entry.summedWorkingSetMiB, rendererHeapMiB:renderer.rendererMemory.heapKiB.usedHeapSize/1024, processes:metrics.map(m=>({role:m.role,privateMiB:m.privateCommitMiB,workingSetMiB:m.workingSetMiB})), sourceFPS:phase === 'capture' && renderer.elapsedSeconds >= .5 ? {game:renderer.gamePaints/renderer.elapsedSeconds,camera:renderer.cameraPaints/renderer.elapsedSeconds} : null, compositor:renderer.pipeline?.video || null}));
}
app.whenReady().then(async () => {
  server = createServer(async (request,response) => {
    try {
      const route = new URL(request.url, 'http://127.0.0.1').pathname;
      response.setHeader('Cache-Control','no-store');
      response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self'; img-src 'self' data:; object-src 'none'");
      if (route === '/') {
        response.setHeader('Content-Type','text/html');
        response.end('<!doctype html><meta charset="utf-8"><title>Synthetic capture profile</title><body style="margin:0;background:#121818"><video muted autoplay playsinline style="width:640px;height:360px;object-fit:contain"></video><script type="module" src="/profile-renderer.js"></script></body>');
        return;
      }
      if (route === '/config.json') { response.setHeader('Content-Type','application/json'); response.end(JSON.stringify({variant:config.variant,cameraWidth:config.cameraWidth,cameraHeight:config.cameraHeight})); return; }
      if (route === '/profile-renderer.js') { response.setHeader('Content-Type','text/javascript'); response.end(await readFile(path.join(config.output,'profile-renderer.js'))); return; }
      if (route.startsWith('/modules/src/')) {
        const relative = decodeURIComponent(route.slice('/modules/'.length));
        const target = path.resolve(config.modules, relative);
        if (!target.startsWith(path.resolve(config.modules) + path.sep)) throw new Error('Path outside module snapshot.');
        response.setHeader('Content-Type','text/javascript'); response.end(await readFile(target)); return;
      }
      response.writeHead(404); response.end();
    } catch(error) { response.writeHead(500); response.end(String(error.message)); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  win = new BrowserWindow({show:false,width:800,height:600,webPreferences:{preload:path.join(config.output,'profile-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:false,backgroundThrottling:false}});
  win.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  win.webContents.session.setPermissionCheckHandler(()=>false);
  win.webContents.on('console-message', event=> {if(['error','warning'].includes(event.level)) console.error('PROFILE_RENDERER ' + event.message);});
  await win.loadURL('http://127.0.0.1:' + server.address().port + '/');
  for(let attempt=0;attempt<100;attempt++) {if(await win.webContents.executeJavaScript('Boolean(window.__profile)')) break; await sleep(100);}
  await sleep(2000);
  await sample('idle');
  const video = await win.webContents.executeJavaScript('window.__profile.start()');
  captureStarted = Date.now();
  await sample('capture');
  const start = Date.now();
  while(Date.now()-start < config.seconds*1000) {
    await sleep(Math.min(config.sampleSeconds*1000, config.seconds*1000-(Date.now()-start)));
    await sample('capture');
  }
  await win.webContents.executeJavaScript('window.__profile.stop()');
  await sample('stopped');
  await sleep(5000);
  await sample('settled');
  const report={variant:config.variant,compositorMode:config.compositorMode,camera:{mode:config.camera,width:config.cameraWidth,height:config.cameraHeight,fps:30},seconds:config.seconds,video,versions:process.versions,samples,notes:['Synthetic 1920x1080@60 game canvas + '+config.cameraWidth+'x'+config.cameraHeight+'@30 camera canvas; VP8 12Mbps; blobs discarded.','No real camera, microphone, game, capture IPC or FFmpeg. One hidden renderer, preview attached, backgroundThrottling=false.','privateCommitMiB is private committed bytes; workingSetMiB includes shared resident pages. Summed working sets are NOT unique physical RAM.','Source paint rates and compositor outputFPS are not encoded-file FPS. The profiler discards blobs without parsing or retaining video.']};
  await writeFile(path.join(config.output,'results.json'),JSON.stringify(report,null,2));
  console.log('PERF_RESULT ' + path.join(config.output,'results.json'));
  win.destroy();
  server.close();
  app.exit(0);
}).catch(async error => {
  console.error(error.stack || error);
  if(win && !win.isDestroyed()) {await win.webContents.executeJavaScript('window.__profile?.stop()').catch(()=>{}); win.destroy();}
  server?.close();
  app.exit(1);
});
`;

const variants = selected === 'both' ? ['baseline', 'current'] : [selected];
for (const variant of variants) {
  const label =
    variant === 'current' && compositorMode !== 'default'
      ? variant + '-' + compositorMode
      : variant;
  const output = path.join(run, label);
  await mkdir(output, { recursive: true });
  const modules = variant === 'baseline' ? baseline : path.join(output, 'modules');
  if (variant === 'current') {
    const manifest = await snapshot(modules);
    if (compositorMode !== 'default') {
      const compositorPath = path.join(modules, 'src', 'renderer', 'video-compositor.js');
      const source = await readFile(compositorPath, 'utf8');
      if (!source.includes('canvas.captureStream(0)') || !source.includes('desynchronized: false'))
        throw new Error(
          'Current compositor shape changed; review the profiling-only source transform.',
        );
      const changed = source
        .replace('canvas.captureStream(0)', 'canvas.captureStream(fps)')
        .replaceAll('outputTrack.requestFrame?.();', '')
        .replace('desynchronized: false', 'desynchronized: ' + (compositorMode === 'auto-desync'));
      await writeFile(compositorPath, changed);
      manifest.find((file) => file.path === 'src/renderer/video-compositor.js').sha256 = createHash(
        'sha256',
      )
        .update(changed)
        .digest('hex');
      await writeFile(path.join(modules, 'manifest.json'), JSON.stringify(manifest, null, 2));
    }
  }
  await writeFile(path.join(output, 'profile-renderer.js'), rendererSource);
  await writeFile(path.join(output, 'profile-preload.cjs'), preloadSource);
  const main = path.join(output, 'profile-main.cjs');
  const configuration = path.join(output, 'profile-config.json');
  await writeFile(main, mainSource);
  await writeFile(
    configuration,
    JSON.stringify({
      variant: label,
      compositorMode,
      camera,
      cameraWidth,
      cameraHeight,
      output,
      modules,
      seconds,
      sampleSeconds,
    }),
  );
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  console.log('PERF_START ' + JSON.stringify({ variant: label, camera, seconds, output }));
  await new Promise((resolve, reject) => {
    const child = spawn(electron, [main, configuration], {
      cwd: project,
      env: environment,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error('Profiler exited with code ' + code)),
    );
  });
}
console.log('PERF_COMPLETE ' + run);
