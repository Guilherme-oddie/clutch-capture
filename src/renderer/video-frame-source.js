function createFrameCounter(now) {
  const startedAt = now();
  const arrivals = new Float64Array(128);
  const counts = new Float64Array(128);
  let cursor = 0;
  let length = 0;
  let frames = 0;
  let mediaTime = null;
  let lastAt = null;
  let maxGapMs = 0;
  return {
    note(count = 1, timestamp) {
      if (count <= 0) return;
      const at = now();
      arrivals[cursor] = at;
      counts[cursor] = count;
      cursor = (cursor + 1) % arrivals.length;
      length = Math.min(arrivals.length, length + 1);
      frames += count;
      if (lastAt !== null) maxGapMs = Math.max(maxGapMs, at - lastAt);
      lastAt = at;
      if (Number.isFinite(timestamp)) mediaTime = timestamp;
    },
    read(at = now()) {
      let recent = 0;
      for (let index = 0; index < length; index++)
        if (arrivals[index] > at - 1000) recent += counts[index];
      const elapsed = Math.min(1000, at - startedAt);
      return {
        frames,
        fps: elapsed >= 250 ? Math.round((recent * 10000) / elapsed) / 10 : 0,
        mediaTime,
        maxGapMs: Math.round(Math.max(maxGapMs, lastAt === null ? 0 : at - lastAt)),
      };
    },
  };
}

/** Own one cloned track and at most one decoded frame; never stop the caller's track. */
export async function createVideoFrameSource({
  stream,
  label = 'vídeo',
  signal,
  timeoutMs = 10_000,
  onError,
  Processor = globalThis.MediaStreamTrackProcessor,
  now = () => performance.now(),
}) {
  const input = stream?.getVideoTracks?.().find((track) => track.readyState === 'live');
  if (!input) throw new Error(`A fonte de ${label} não possui uma imagem ativa.`);
  if (signal?.aborted) throw new DOMException('A captura foi cancelada.', 'AbortError');
  const track = input.clone();
  const counter = createFrameCounter(now);
  const mode = typeof Processor === 'function' ? 'track-processor' : 'video-element';
  let latest = null;
  let video;
  let reader;
  let stopped = false;
  let stoppedAt;
  let sourceError = '';
  let firstSettled = false;
  let resolveFirst;
  let rejectFirst;
  let timeout;
  let lastQualityFrames = 0;
  const first = new Promise((resolve, reject) => {
    resolveFirst = resolve;
    rejectFirst = reject;
  });
  const abortError = () => new DOMException('A captura foi cancelada.', 'AbortError');
  const settleFirst = (error) => {
    if (firstSettled) return;
    firstSettled = true;
    clearTimeout(timeout);
    if (error) rejectFirst(error);
    else resolveFirst();
  };
  const detachVideo = () => {
    if (!video) return;
    for (const name of ['loadedmetadata', 'loadeddata', 'canplay', 'resize'])
      video.removeEventListener(name, checkVideo);
    video.removeEventListener('error', videoFailed);
    video.pause();
    video.srcObject = null;
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stoppedAt = now();
    clearTimeout(timeout);
    signal?.removeEventListener('abort', aborted);
    track.removeEventListener('ended', ended);
    latest?.close();
    latest = null;
    detachVideo();
    try {
      Promise.resolve(reader?.cancel()).catch(() => {});
    } catch {}
    track.stop();
    settleFirst(abortError());
  };
  const failed = (error) => {
    if (stopped) return;
    const wasReady = firstSettled;
    sourceError = error?.message || String(error);
    settleFirst(error);
    stop();
    if (wasReady) {
      try {
        onError?.(error);
      } catch {}
    }
  };
  const ended = () => failed(new Error(`A fonte de ${label} foi desconectada ou interrompida.`));
  const aborted = () => {
    settleFirst(abortError());
    stop();
  };
  const videoFailed = () => failed(new Error(`Não foi possível decodificar a imagem de ${label}.`));
  const sampleVideo = () => {
    if (!video || stopped) return;
    const total = video.getVideoPlaybackQuality?.().totalVideoFrames;
    if (Number.isFinite(total)) {
      if (total > lastQualityFrames) counter.note(total - lastQualityFrames, video.currentTime);
      lastQualityFrames = total;
    }
  };
  const checkVideo = () => {
    if (!stopped && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0)
      settleFirst();
  };
  track.addEventListener('ended', ended, { once: true });
  signal?.addEventListener('abort', aborted, { once: true });
  timeout = setTimeout(
    () =>
      failed(new Error(`Não chegou uma imagem de ${label}. Confira a fonte e tente novamente.`)),
    timeoutMs,
  );
  try {
    if (mode === 'track-processor') {
      const processor = new Processor({ track, maxBufferSize: 1 });
      reader = processor.readable.getReader();
      void (async () => {
        try {
          for (;;) {
            const { value: frame, done } = await reader.read();
            if (stopped) {
              frame?.close();
              break;
            }
            if (done) {
              frame?.close();
              ended();
              break;
            }
            if (!frame || !frame.displayWidth || !frame.displayHeight) {
              frame?.close();
              continue;
            }
            const previous = latest;
            latest = frame;
            previous?.close();
            counter.note(
              1,
              Number.isFinite(frame.timestamp) ? frame.timestamp / 1_000_000 : undefined,
            );
            settleFirst();
          }
        } catch (error) {
          if (!stopped)
            failed(new Error(`A leitura da fonte de ${label} falhou: ${error?.message || error}`));
        } finally {
          try {
            reader.releaseLock();
          } catch {}
        }
      })();
    } else {
      video = document.createElement('video');
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      for (const name of ['loadedmetadata', 'loadeddata', 'canplay', 'resize'])
        video.addEventListener(name, checkVideo);
      video.addEventListener('error', videoFailed);
      video.srcObject = new MediaStream([track]);
      Promise.resolve(video.play()).then(checkVideo, videoFailed);
      checkVideo();
    }
    if (signal?.aborted) aborted();
    await first;
    if (stopped) throw abortError();
    return {
      mode,
      getFrame: () =>
        mode === 'track-processor' ? latest : !stopped && video.readyState >= 2 ? video : null,
      get width() {
        return mode === 'track-processor' ? latest?.displayWidth || 0 : video.videoWidth;
      },
      get height() {
        return mode === 'track-processor' ? latest?.displayHeight || 0 : video.videoHeight;
      },
      getStats() {
        sampleVideo();
        return { ...counter.read(stoppedAt ?? now()), mode, sourceError };
      },
      stop,
    };
  } catch (error) {
    settleFirst(error);
    stop();
    // Observe the first-frame promise even when setup failed before its await.
    await first.catch(() => {});
    throw error;
  }
}
