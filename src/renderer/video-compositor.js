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

function createFrameMeter(startedAt) {
  // Fixed storage: statistics never retain frames or grow with recording duration.
  const times = new Float64Array(128);
  const counts = new Float64Array(128);
  let cursor = 0;
  let length = 0;
  let frames = 0;
  let lastFrameAt = null;
  let maxGapMs = 0;
  let mediaTime = null;
  return {
    note(count, now, sourceTime) {
      if (!Number.isFinite(count) || count <= 0) return;
      times[cursor] = now;
      counts[cursor] = count;
      cursor = (cursor + 1) % times.length;
      length = Math.min(length + 1, times.length);
      frames += count;
      if (lastFrameAt !== null) maxGapMs = Math.max(maxGapMs, now - lastFrameAt);
      lastFrameAt = now;
      if (Number.isFinite(sourceTime)) mediaTime = sourceTime;
    },
    read(now) {
      const elapsed = Math.min(1000, now - startedAt);
      let recentFrames = 0;
      for (let index = 0; index < length; index++)
        if (times[index] > now - 1000) recentFrames += counts[index];
      return {
        fps: elapsed >= 250 ? Math.round((recentFrames * 10000) / elapsed) / 10 : 0,
        frames,
        mediaTime,
        maxGapMs: Math.round(Math.max(maxGapMs, lastFrameAt === null ? 0 : now - lastFrameAt)),
      };
    },
  };
}

function monitorVideoFrames(video, startedAt) {
  const meter = createFrameMeter(startedAt);
  let callbackId;
  let cancelled = false;
  let lastPresented = null;
  let qualityFrames = video.getVideoPlaybackQuality?.().totalVideoFrames || 0;
  let mode =
    typeof video.getVideoPlaybackQuality === 'function' ? 'playback-quality' : 'unavailable';
  const schedule = () => {
    if (cancelled) return;
    try {
      callbackId = video.requestVideoFrameCallback((now, metadata) => {
        if (cancelled) return;
        const presented = metadata.presentedFrames;
        const count =
          lastPresented === null || !Number.isFinite(presented)
            ? 1
            : Math.max(0, presented - lastPresented);
        meter.note(count, now, metadata.mediaTime);
        if (Number.isFinite(presented)) lastPresented = presented;
        schedule();
      });
      mode = 'video-frame-callback';
    } catch {
      mode =
        typeof video.getVideoPlaybackQuality === 'function' ? 'playback-quality' : 'unavailable';
    }
  };
  if (typeof video.requestVideoFrameCallback === 'function') schedule();
  return {
    sample(now) {
      if (mode !== 'playback-quality' || cancelled) return;
      const total = video.getVideoPlaybackQuality().totalVideoFrames;
      if (Number.isFinite(total) && total > qualityFrames)
        meter.note(total - qualityFrames, now, video.currentTime);
      if (Number.isFinite(total)) qualityFrames = total;
    },
    read: (now) => ({ ...meter.read(now), mode }),
    stop() {
      cancelled = true;
      if (callbackId !== undefined) video.cancelVideoFrameCallback?.(callbackId);
      callbackId = undefined;
    },
  };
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
  let outputTrack;
  let timer;
  let stopped = false;
  let stoppedAt;
  let gameMonitor;
  let cameraMonitor;
  let outputMeter;
  let draws = 0;
  let totalDrawMs = 0;
  let maxDrawMs = 0;

  const getStats = () => {
    const now = stoppedAt ?? performance.now();
    gameMonitor?.sample(now);
    cameraMonitor?.sample(now);
    const game = gameMonitor?.read(now);
    const camera = cameraMonitor?.read(now);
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
    };
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    stoppedAt = performance.now();
    preparing.abort();
    clearTimeout(timer);
    timer = undefined;
    gameMonitor?.stop();
    cameraMonitor?.stop();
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

    const startedAt = performance.now();
    gameMonitor = monitorVideoFrames(gameVideo, startedAt);
    cameraMonitor = monitorVideoFrames(cameraVideo, startedAt);
    outputMeter = createFrameMeter(startedAt);
    let gameWidth = 0;
    let gameHeight = 0;
    let cameraWidth = 0;
    let cameraHeight = 0;
    let box;
    let crop;
    let cameraPath;

    const updateGeometry = () => {
      const resized = gameWidth !== gameVideo.videoWidth || gameHeight !== gameVideo.videoHeight;
      if (resized) {
        gameWidth = gameVideo.videoWidth;
        gameHeight = gameVideo.videoHeight;
        const dimensions = getCaptureDimensions(gameWidth, gameHeight);
        canvas.width = dimensions.width;
        canvas.height = dimensions.height;
        box = getWebcamLayout(canvas.width, canvas.height, { position, size });
        cameraPath = typeof Path2D === 'function' ? new Path2D() : null;
        cameraPath?.roundRect(box.x, box.y, box.width, box.height, box.radius);
      }
      if (
        resized ||
        cameraWidth !== cameraVideo.videoWidth ||
        cameraHeight !== cameraVideo.videoHeight
      ) {
        cameraWidth = cameraVideo.videoWidth;
        cameraHeight = cameraVideo.videoHeight;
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
      if (stopped || gameVideo.readyState < 2 || !gameVideo.videoWidth || !gameVideo.videoHeight)
        return;
      const drawAt = performance.now();
      updateGeometry();
      context.drawImage(gameVideo, 0, 0, canvas.width, canvas.height);
      if (cameraVideo.readyState >= 2 && crop) {
        // A cached rounded path and simple outline avoid a fresh blur surface every frame.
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
        context.lineWidth = box.borderWidth;
        context.strokeStyle = '#ffffffb3';
        strokeCamera();
      }
      const finishedAt = performance.now();
      const elapsed = finishedAt - drawAt;
      draws++;
      totalDrawMs += elapsed;
      maxDrawMs = Math.max(maxDrawMs, elapsed);
      gameMonitor.sample(finishedAt);
      cameraMonitor.sample(finishedAt);
      if (outputTrack) {
        // Submission cadence, not a measurement of encoded or delivered output frames.
        outputMeter.note(1, finishedAt);
      }
    };

    drawFrame();
    outputStream = canvas.captureStream(fps);
    outputTrack = outputStream.getVideoTracks()[0];
    if (!outputTrack) throw new Error('Não foi possível iniciar o vídeo com a câmera.');
    outputMeter.note(1, performance.now());

    // Deadline compensation preserves the requested game cadence without catch-up bursts.
    // The timer keeps working minimized; frame callbacks above measure inputs only.
    const framePeriod = 1000 / fps;
    let nextFrameAt = performance.now() + framePeriod;
    const tick = () => {
      timer = undefined;
      if (stopped) return;
      drawFrame();
      nextFrameAt += framePeriod;
      const now = performance.now();
      if (nextFrameAt <= now)
        nextFrameAt += (Math.floor((now - nextFrameAt) / framePeriod) + 1) * framePeriod;
      schedule();
    };
    const schedule = () => {
      if (!stopped)
        timer = setTimeout(tick, Math.max(1, Math.ceil(nextFrameAt - performance.now())));
    };
    schedule();
    return { stream: outputStream, stop, getStats };
  } catch (error) {
    stop();
    throw error;
  }
}
