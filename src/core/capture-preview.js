// A small foreground-only view; these limits never change the recorded video.
export const CAPTURE_PREVIEW_FPS = 12;
export const CAPTURE_PREVIEW_WIDTH = 384;
export const CAPTURE_PREVIEW_HEIGHT = 216;
export const CAPTURE_PREVIEW_MAX_BYTES = 64 * 1024;
export const CAPTURE_PREVIEW_MIN_INTERVAL_MS = 1000 / (CAPTURE_PREVIEW_FPS * 1.5);
