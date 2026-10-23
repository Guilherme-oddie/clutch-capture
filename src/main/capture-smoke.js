import { BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import { getWebcamLayout } from '../core/webcam-layout.js';

async function decodeFrame(ffmpegPath, clipPath, seconds, width, height) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      [
        '-v',
        'error',
        '-ss',
        String(seconds),
        '-i',
        clipPath,
        '-frames:v',
        '1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { windowsHide: true },
    );
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      const data = Buffer.concat(chunks);
      if (code !== 0 || data.length !== width * height * 3)
        reject(new Error(stderr || 'Unexpected decoded frame size.'));
      else resolve(data);
    });
  });
}

function verifyWebcamPixels(frame, width, height) {
  const box = getWebcamLayout(width, height, { position: 'bottom-right', size: 25 });
  const pixel = (x, y) => [
    ...frame.subarray(
      (Math.floor(y) * width + Math.floor(x)) * 3,
      (Math.floor(y) * width + Math.floor(x)) * 3 + 3,
    ),
  ];
  const left = pixel(box.x + box.width * 0.2, box.y + box.height * 0.5);
  const right = pixel(box.x + box.width * 0.8, box.y + box.height * 0.5);
  if (!(left[2] > left[0] * 2 && right[0] > right[2] * 2))
    throw new Error(`The exported MP4 is missing the mirrored camera: ${left}/${right}`);
  const background = pixel(50, 170);
  if (!(background[1] > background[0] && background[1] > background[2] && background[1] < 80))
    throw new Error('The game background was not preserved.');
  let whiteCount = 0,
    whiteX = 0;
  for (let y = Math.ceil(box.y + box.height * 0.7); y < box.y + box.height * 0.9; y++) {
    for (let x = Math.ceil(box.x + box.width * 0.05); x < box.x + box.width * 0.95; x++) {
      const color = pixel(x, y);
      if (color.every((value) => value > 180)) {
        whiteCount++;
        whiteX += x;
      }
    }
  }
  if (whiteCount < 4) throw new Error('The synthetic webcam marker is missing.');
  return whiteX / whiteCount;
}

async function verifySyntheticClip(ffmpegPath, clipPath) {
  await new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      ['-hide_banner', '-i', clipPath, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let output = '';
    child.stderr.on('data', (data) => {
      output += data;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(output || 'Could not decode the synthetic MP4.'));
      if (!/Input #0, mov,mp4/.test(output) || !/Video: h264[^\r\n]*\b640x360\b/.test(output))
        return reject(new Error('The webcam test did not export a 640x360 H.264 MP4.'));
      if (!/Stream #0:\d+[^\r\n]*Audio: aac\b/.test(output))
        return reject(new Error('The webcam test did not preserve the synthetic audio as AAC.'));
      resolve();
    });
  });
}

/** Canvas fixtures only: no desktop capture, physical camera or microphone. */
async function runSyntheticWebcamSmoke({
  mainWindow,
  ffmpegPath,
  indexURL,
  startSyntheticRecording,
}) {
  if (typeof startSyntheticRecording !== 'function')
    throw new Error('The synthetic webcam test requires its recording backend.');
  await mainWindow.loadURL(`${indexURL}?webcamSmoke=synthetic`);
  // Attach both rejection handlers immediately, before waiting for renderer readiness.
  let settled;
  const rendererResult = mainWindow.webContents
    .executeJavaScript(
      `(async () => {
        try {
          if (!window.clutchWebcamSmoke) throw new Error('The synthetic webcam renderer did not start.');
          return { ok: true, result: await window.clutchWebcamSmoke };
        } catch (error) {
          return { ok: false, error: error?.message || String(error) };
        }
      })()`,
      true,
    )
    .catch((error) => ({ ok: false, error: error?.message || String(error) }))
    .then((result) => {
      settled = result;
      return result;
    });
  const readyDeadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < readyDeadline) {
    if (settled && !settled.ok) throw new Error(settled.error);
    const stage = await mainWindow.webContents.executeJavaScript('window.clutchWebcamSmokeStage');
    if (stage === 'ready') {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('The synthetic webcam renderer was not ready within 10 seconds.');
  await startSyntheticRecording();
  await mainWindow.webContents.executeJavaScript('window.clutchWebcamBackendStarted = true');
  mainWindow.minimize();
  let timeout;
  let outcome;
  try {
    outcome = await Promise.race([
      rendererResult,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Webcam test timed out.')), 45_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
  if (!outcome.ok) throw new Error(outcome.error);
  const result = outcome.result;
  if (!result?.clip || result.recording)
    throw new Error('The synthetic webcam smoke test did not save a clip.');
  if (result.clip.durationSeconds < 9.5 || result.clip.durationSeconds > 10.5)
    throw new Error('Unexpected synthetic webcam capture duration.');
  const { width, height } = result.videoSettings;
  if (width !== 640 || height !== 360)
    throw new Error(`Unexpected synthetic webcam dimensions: ${width}x${height}.`);
  const checks = result.checks;
  for (const check of ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'webcam-off'])
    if (!checks?.includes(check)) throw new Error(`Missing synthetic webcam check: ${check}.`);
  await verifySyntheticClip(ffmpegPath, result.clip.path);
  const first = await decodeFrame(ffmpegPath, result.clip.path, 1, width, height);
  const last = await decodeFrame(ffmpegPath, result.clip.path, 8, width, height);
  const firstMarker = verifyWebcamPixels(first, width, height);
  const lastMarker = verifyWebcamPixels(last, width, height);
  if (Math.abs(lastMarker - firstMarker) < 2)
    throw new Error('The webcam froze while the app was minimized.');
  checks.push(
    'mp4-mirrored-camera',
    'game-background',
    'webcam-motion-minimized',
    'audio-preserved',
  );
  console.log('CLUTCH_CAPTURE_SMOKE', JSON.stringify(result));
  return result;
}

export async function runCaptureSmoke(options) {
  if (options.webcam) return runSyntheticWebcamSmoke(options);
  return runWindowCaptureSmoke(options);
}

/** Captures only our own visible test window; never requests microphone or PC audio. */
async function runWindowCaptureSmoke({ mainWindow, ffmpegPath }) {
  const fixture = new BrowserWindow({
    title: 'Dota 2',
    width: 640,
    height: 400,
    x: 40,
    y: 40,
    focusable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  try {
    await fixture.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(`<!doctype html>
      <html><head><title>Dota 2</title></head><body style="margin:0;background:#112018;overflow:hidden">
      <canvas id="c" width="640" height="360"></canvas><script>
      const c=document.getElementById('c'),ctx=c.getContext('2d');
      function paint(t){ctx.fillStyle='#112018';ctx.fillRect(0,0,640,360);ctx.fillStyle='#b4fa70';
      ctx.font='bold 25px sans-serif';ctx.fillText('CLUTCH CAPTURE / TESTE',30,65);
      ctx.font='17px sans-serif';ctx.fillText('Janela sintética. Sem captura de áudio.',30,100);
      ctx.fillText((t/1000).toFixed(1)+' segundos',30,135);ctx.fillRect((t/8)%590,220,45,45);requestAnimationFrame(paint)}
      requestAnimationFrame(paint);</script></body></html>`),
    );
    fixture.showInactive();
    const sourceId = fixture.getMediaSourceId();
    const result = await mainWindow.webContents.executeJavaScript(
      `(async () => {
      const api = window.clutch;
      await api.saveSettings({game:'dota2', preSeconds:5, postSeconds:5, fps:30, micEnabled:false, systemAudioEnabled:false, overlayEnabled:false});
      await api.prepareSource(${JSON.stringify(sourceId)});
      const stream = await navigator.mediaDevices.getDisplayMedia({video:{width:{max:640},height:{max:400},frameRate:{max:30}},audio:false});
      let recorder, queue = Promise.resolve(), failure;
      try {
        await api.startCapture();
        recorder = new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8',videoBitsPerSecond:1000000});
        recorder.ondataavailable = event => {
          if(event.data.size) queue = queue.then(async () => api.writeChunk(new Uint8Array(await event.data.arrayBuffer()))).catch(error => {failure = error.message;});
        };
        recorder.start(250);
        await new Promise(resolve=>setTimeout(resolve,6000));
        await api.triggerHighlight();
        await new Promise(resolve=>setTimeout(resolve,6500));
        await new Promise(resolve=>{recorder.onstop=resolve;recorder.stop();});
        await queue;
        if(failure) throw new Error(failure);
        await api.stopCapture();
        const state=await api.getInitialState();
        return {videoSettings:stream.getVideoTracks()[0].getSettings(),clip:state.clips[0],recording:state.recording};
      } finally {
        if(recorder && recorder.state!=='inactive') recorder.stop();
        stream.getTracks().forEach(track=>track.stop());
        await api.stopCapture();
      }
    })()`,
      true,
    );
    if (!result.clip || result.recording)
      throw new Error('The Windows capture smoke test did not save a clip.');
    if (result.clip.durationSeconds < 9.5 || result.clip.durationSeconds > 10.5)
      throw new Error('Unexpected Windows capture duration.');
    await new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath, ['-v', 'error', '-i', result.clip.path, '-f', 'null', '-'], {
        windowsHide: true,
      });
      let output = '';
      child.stderr.on('data', (data) => {
        output += data;
      });
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(output))));
    });
    console.log('CLUTCH_CAPTURE_SMOKE', JSON.stringify(result));
    return result;
  } finally {
    fixture.destroy();
  }
}
