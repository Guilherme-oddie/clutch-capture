import {
  CAPTURE_PREVIEW_FPS,
  CAPTURE_PREVIEW_HEIGHT,
  CAPTURE_PREVIEW_JPEG_QUALITY,
  CAPTURE_PREVIEW_MAX_BYTES,
  CAPTURE_PREVIEW_WIDTH,
} from '../core/capture-preview.js';
import { createVideoFrameSource } from './video-frame-source.js';

/** Sample the recorded stream with one frame and one JPEG/IPC operation at a time. */
export function createCapturePreview({
  stream,
  onFrame,
  createSource = createVideoFrameSource,
  createCanvas = () => document.createElement('canvas'),
  now = () => performance.now(),
  schedule = setTimeout,
  cancel = clearTimeout,
}) {
  const abort = new AbortController();
  const canvas = createCanvas();
  canvas.width = CAPTURE_PREVIEW_WIDTH;
  canvas.height = CAPTURE_PREVIEW_HEIGHT;
  const context = canvas.getContext('2d', { alpha: false });
  if (context) {
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
  }
  const intervalMs = 1000 / CAPTURE_PREVIEW_FPS;
  let source;
  let closed = false;
  let timer;
  let previousFrame;
  let previousTime;

  function stop() {
    if (closed) return;
    closed = true;
    cancel(timer);
    abort.abort();
    source?.stop();
    canvas.width = canvas.height = 0;
  }

  async function paint() {
    if (closed) return;
    const started = now();
    try {
      const frame = source.getFrame();
      const mediaTime = frame?.timestamp ?? frame?.currentTime;
      // Avoid encoding a stalled source repeatedly, including the video-element fallback.
      if (!frame || (frame === previousFrame && mediaTime === previousTime)) return;
      const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
      const width = source.width * scale;
      const height = source.height * scale;
      if (!Number.isFinite(scale) || !width || !height) return;
      context.fillStyle = '#000';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(
        frame,
        (canvas.width - width) / 2,
        (canvas.height - height) / 2,
        width,
        height,
      );
      previousFrame = frame;
      previousTime = mediaTime;
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', CAPTURE_PREVIEW_JPEG_QUALITY),
      );
      if (closed || !blob || blob.size > CAPTURE_PREVIEW_MAX_BYTES) return;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!closed) await onFrame(bytes);
    } catch {
      // A missing/slow preview must never interrupt capture or create a queue of frames.
    } finally {
      if (!closed)
        timer = schedule(() => void paint(), Math.max(0, intervalMs - (now() - started)));
    }
  }

  const ready = (async () => {
    if (!context) {
      stop();
      return false;
    }
    try {
      source = await createSource({
        stream,
        label: 'preview',
        signal: abort.signal,
        onError: stop,
      });
      if (closed) {
        source.stop();
        return false;
      }
      void paint();
      return true;
    } catch {
      stop();
      return false;
    }
  })();
  return { stop, ready };
}
