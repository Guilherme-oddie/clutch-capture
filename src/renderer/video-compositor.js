import { getCaptureDimensions, getCoverCrop, getWebcamLayout } from '../core/webcam-layout.js';
import { createVideoFrameSource } from './video-frame-source.js';

function createOutputMeter(startedAt) {
  const times = new Float64Array(128);
  let cursor = 0,
    length = 0,
    frames = 0;
  return {
    note(now) {
      times[cursor] = now;
      cursor = (cursor + 1) % times.length;
      length = Math.min(length + 1, times.length);
      frames++;
    },
    read(now) {
      let recent = 0;
      for (let index = 0; index < length; index++) if (times[index] > now - 1000) recent++;
      const elapsed = Math.min(1000, now - startedAt);
      return { frames, fps: elapsed >= 250 ? Math.round((recent * 10000) / elapsed) / 10 : 0 };
    },
  };
}

function roundedPath(context, box) {
  context.beginPath();
  context.roundRect(box.x, box.y, box.width, box.height, box.radius);
}

/** Compose the latest captured frames directly; input streams remain caller-owned. */
export async function createVideoCompositor({
  gameStream,
  cameraStream,
  fps = 60,
  videoResolution = '1080p',
  position = 'bottom-right',
  size = 22,
  mirror = true,
  onError,
}) {
  if (!Number.isFinite(fps) || fps <= 0 || fps > 60)
    throw new RangeError('A composição deve usar entre 1 e 60 quadros por segundo.');
  const canvas = document.createElement('canvas');
  const preparing = new AbortController();
  let gameSource, cameraSource, outputStream, outputTrack, timer, outputMeter;
  let stopped = false,
    stoppedAt,
    sourceError = '';
  let draws = 0,
    totalDrawMs = 0,
    maxDrawMs = 0;

  const getStats = () => {
    const now = stoppedAt ?? performance.now();
    const game = gameSource?.getStats();
    const camera = cameraSource?.getStats();
    const output = outputMeter?.read(now);
    return {
      cameraFPS: camera?.fps || 0,
      gameFPS: game?.fps || 0,
      outputFPS: output?.fps || 0,
      cameraFrames: camera?.frames || 0,
      gameFrames: game?.frames || 0,
      outputFrames: output?.frames || 0,
      cameraMediaTime: camera?.mediaTime ?? null,
      gameMediaTime: game?.mediaTime ?? null,
      cameraMaxGapMs: camera?.maxGapMs || 0,
      gameMaxGapMs: game?.maxGapMs || 0,
      drawAverageMs: draws ? totalDrawMs / draws : 0,
      drawMaxMs: maxDrawMs,
      frameTracking: { camera: camera?.mode || 'unavailable', game: game?.mode || 'unavailable' },
      sourceError: sourceError || game?.sourceError || camera?.sourceError || '',
    };
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stoppedAt = performance.now();
    preparing.abort();
    clearTimeout(timer);
    timer = undefined;
    gameSource?.stop();
    cameraSource?.stop();
    outputStream?.getTracks().forEach((track) => track.stop());
    canvas.width = canvas.height = 0;
  };
  const failed = (error) => {
    if (stopped) return;
    sourceError = error?.message || String(error);
    stop();
    try {
      onError?.(error);
    } catch {}
  };

  try {
    const [game, camera] = await Promise.all([
      createVideoFrameSource({
        stream: gameStream,
        label: 'jogo',
        signal: preparing.signal,
        onError: failed,
      }),
      createVideoFrameSource({
        stream: cameraStream,
        label: 'câmera',
        signal: preparing.signal,
        onError: failed,
      }),
    ]);
    gameSource = game;
    cameraSource = camera;
    if (stopped) throw new Error(sourceError || 'A composição foi cancelada.');
    const context = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!context) throw new Error('Não foi possível preparar o vídeo com a câmera.');
    outputMeter = createOutputMeter(performance.now());
    let gameWidth = 0,
      gameHeight = 0,
      cameraWidth = 0,
      cameraHeight = 0;
    let box, crop, cameraPath;
    const updateGeometry = () => {
      const resized = gameWidth !== gameSource.width || gameHeight !== gameSource.height;
      if (resized) {
        gameWidth = gameSource.width;
        gameHeight = gameSource.height;
        const dimensions = getCaptureDimensions(gameWidth, gameHeight, videoResolution);
        canvas.width = dimensions.width;
        canvas.height = dimensions.height;
        box = getWebcamLayout(canvas.width, canvas.height, { position, size });
        cameraPath = typeof Path2D === 'function' ? new Path2D() : null;
        cameraPath?.roundRect(box.x, box.y, box.width, box.height, box.radius);
      }
      if (resized || cameraWidth !== cameraSource.width || cameraHeight !== cameraSource.height) {
        cameraWidth = cameraSource.width;
        cameraHeight = cameraSource.height;
        crop =
          cameraWidth && cameraHeight
            ? getCoverCrop(cameraWidth, cameraHeight, box.width, box.height)
            : null;
      }
    };
    const strokeCamera = () => {
      if (cameraPath) context.stroke(cameraPath);
      else {
        roundedPath(context, box);
        context.stroke();
      }
    };
    const drawFrame = () => {
      if (stopped) return;
      const gameFrame = gameSource.getFrame();
      const cameraFrame = cameraSource.getFrame();
      if (!gameFrame || !gameSource.width || !gameSource.height) return;
      const started = performance.now();
      updateGeometry();
      context.drawImage(gameFrame, 0, 0, canvas.width, canvas.height);
      if (cameraFrame && crop) {
        context.lineWidth = box.borderWidth * 3;
        context.strokeStyle = '#00000099';
        strokeCamera();
        context.save();
        if (cameraPath) context.clip(cameraPath);
        else {
          roundedPath(context, box);
          context.clip();
        }
        context.translate(box.x + (mirror ? box.width : 0), box.y);
        if (mirror) context.scale(-1, 1);
        context.drawImage(
          cameraFrame,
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
        context.lineWidth = box.borderWidth;
        context.strokeStyle = '#ffffffb3';
        strokeCamera();
      }
      const finished = performance.now();
      const elapsed = finished - started;
      draws++;
      totalDrawMs += elapsed;
      maxDrawMs = Math.max(maxDrawMs, elapsed);
      // Output FPS measures canvas submissions, not encoded-file frames.
      if (outputTrack) outputMeter.note(finished);
    };
    drawFrame();
    outputStream = canvas.captureStream(fps);
    outputTrack = outputStream.getVideoTracks()[0];
    if (!outputTrack) throw new Error('Não foi possível iniciar o vídeo com a câmera.');
    outputMeter.note(performance.now());
    const period = 1000 / fps;
    let nextFrameAt = performance.now() + period;
    const schedule = () => {
      if (!stopped)
        timer = setTimeout(tick, Math.max(1, Math.ceil(nextFrameAt - performance.now())));
    };
    const tick = () => {
      timer = undefined;
      if (stopped) return;
      try {
        drawFrame();
      } catch (error) {
        failed(error);
        return;
      }
      nextFrameAt += period;
      const now = performance.now();
      if (nextFrameAt <= now)
        nextFrameAt += (Math.floor((now - nextFrameAt) / period) + 1) * period;
      schedule();
    };
    schedule();
    return { stream: outputStream, stop, getStats };
  } catch (error) {
    stop();
    throw error;
  }
}
