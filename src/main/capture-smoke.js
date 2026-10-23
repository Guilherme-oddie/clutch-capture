import { BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';

/** Captures only our own visible test window; never requests microphone or PC audio. */
export async function runCaptureSmoke({ mainWindow, ffmpegPath }) {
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
