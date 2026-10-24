// Foreground-only preview sized for the dashboard; never changes the recorded video.
export const CAPTURE_PREVIEW_FPS = 12;
export const CAPTURE_PREVIEW_WIDTH = 1280;
export const CAPTURE_PREVIEW_HEIGHT = 720;
export const CAPTURE_PREVIEW_JPEG_QUALITY = 0.85;
export const CAPTURE_PREVIEW_MAX_BYTES = 384 * 1024;
export const CAPTURE_PREVIEW_MIN_INTERVAL_MS = 1000 / (CAPTURE_PREVIEW_FPS * 1.5);
