import { getCaptureDimensions, getCoverCrop, getWebcamLayout } from '../core/webcam-layout.js';

function requireLiveVideo(stream, label) {
  const track = stream?.getVideoTracks?.().find((item) => item.readyState === 'live');
  if (!track) throw new Error(`${label} não possui uma imagem ativa. Inicie a captura novamente.`);
  return track;
}

function prepareVideo(video, stream, label, signal) {
  return new Promise((resolve, reject) => {
    const track = requireLiveVideo(stream, label);
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      video.removeEventListener('loadedmetadata', check);
      video.removeEventListener('loadeddata', check);
      video.removeEventListener('canplay', check);
      video.removeEventListener('resize', check);
      video.removeEventListener('error', failed);
      track.removeEventListener('ended', ended);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) finish();
    };
    const failed = () => finish(new Error(`Não foi possível preparar a imagem de ${label}.`));
    const ended = () => finish(new Error(`A imagem de ${label} foi desconectada.`));
    const aborted = () => finish(new Error('A preparação da captura foi cancelada.'));
    const timeout = setTimeout(
      () =>
        finish(
          new Error(`Não chegou uma imagem de ${label}. Confira o dispositivo e tente novamente.`),
        ),
      10_000,
    );
    video.addEventListener('loadedmetadata', check);
    video.addEventListener('loadeddata', check);
    video.addEventListener('canplay', check);
    video.addEventListener('resize', check);
    video.addEventListener('error', failed);
    track.addEventListener('ended', ended, { once: true });
    signal.addEventListener('abort', aborted, { once: true });
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = stream;
    try {
      Promise.resolve(video.play()).then(check, failed);
      check();
    } catch {
      failed();
    }
    if (signal.aborted) aborted();
  });
}

function roundedPath(context, box) {
  context.beginPath();
  context.roundRect(box.x, box.y, box.width, box.height, box.radius);
}

/** Compose only the selected game and webcam video. Input streams remain caller-owned. */
export async function createVideoCompositor({
  gameStream,
  cameraStream,
  fps = 60,
  position = 'bottom-right',
  size = 22,
  mirror = true,
}) {
  requireLiveVideo(gameStream, 'O jogo');
  requireLiveVideo(cameraStream, 'A câmera');
  if (!Number.isFinite(fps) || fps <= 0 || fps > 60)
    throw new RangeError('A composição deve usar entre 1 e 60 quadros por segundo.');
  const gameVideo = document.createElement('video');
  const cameraVideo = document.createElement('video');
  const canvas = document.createElement('canvas');
  const preparing = new AbortController();
  let outputStream;
  let timer;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    preparing.abort();
    clearInterval(timer);
    outputStream?.getTracks().forEach((track) => track.stop());
    for (const video of [gameVideo, cameraVideo]) {
      video.pause();
      video.srcObject = null;
    }
    // Release the backing surface without stopping any input track.
    canvas.width = 0;
    canvas.height = 0;
  };

  try {
    await Promise.all([
      prepareVideo(gameVideo, gameStream, 'jogo', preparing.signal),
      prepareVideo(cameraVideo, cameraStream, 'câmera', preparing.signal),
    ]);
    requireLiveVideo(gameStream, 'O jogo');
    requireLiveVideo(cameraStream, 'A câmera');
    const context = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!context) throw new Error('Não foi possível preparar o vídeo com a câmera.');

    const drawFrame = () => {
      if (stopped || gameVideo.readyState < 2 || !gameVideo.videoWidth || !gameVideo.videoHeight)
        return;
      const dimensions = getCaptureDimensions(gameVideo.videoWidth, gameVideo.videoHeight);
      if (canvas.width !== dimensions.width || canvas.height !== dimensions.height) {
        canvas.width = dimensions.width;
        canvas.height = dimensions.height;
      }
      context.drawImage(gameVideo, 0, 0, canvas.width, canvas.height);
      if (cameraVideo.readyState < 2 || !cameraVideo.videoWidth || !cameraVideo.videoHeight) return;
      const box = getWebcamLayout(canvas.width, canvas.height, { position, size });
      const crop = getCoverCrop(
        cameraVideo.videoWidth,
        cameraVideo.videoHeight,
        box.width,
        box.height,
      );

      context.save();
      roundedPath(context, box);
      context.shadowColor = '#00000099';
      context.shadowBlur = 12;
      context.fillStyle = '#10131a';
      context.fill();
      context.restore();

      context.save();
      roundedPath(context, box);
      context.clip();
      context.translate(box.x + (mirror ? box.width : 0), box.y);
      if (mirror) context.scale(-1, 1);
      context.drawImage(
        cameraVideo,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        0,
        0,
        box.width,
        box.height,
      );
      context.restore();

      context.save();
      roundedPath(context, box);
      context.lineWidth = box.borderWidth;
      context.strokeStyle = '#ffffffb3';
      context.stroke();
      context.restore();
    };

    drawFrame();
    outputStream = canvas.captureStream(fps);
    if (!outputStream.getVideoTracks().length)
      throw new Error('Não foi possível iniciar o vídeo com a câmera.');
    drawFrame();
    outputStream.getVideoTracks()[0].requestFrame?.();
    // A timer keeps the canvas updating while the capture window is minimized.
    // The main BrowserWindow must keep backgroundThrottling disabled.
    timer = setInterval(drawFrame, 1000 / fps);
    return { stream: outputStream, stop };
  } catch (error) {
    stop();
    throw error;
  }
}
