export const WEBCAM_POSITIONS = Object.freeze([
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]);

function positiveDimension(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw new RangeError('As dimensões do vídeo devem ser números positivos.');
  return value;
}

export function getCaptureDimensions(sourceWidth, sourceHeight, videoResolution = '1080p') {
  positiveDimension(sourceWidth);
  positiveDimension(sourceHeight);
  const maxWidth = videoResolution === '720p' ? 1280 : 1920;
  const maxHeight = videoResolution === '720p' ? 720 : 1080;
  const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight);
  // Even dimensions keep the composed recording compatible with H.264 export.
  const even = (value) => Math.max(2, Math.floor(value / 2) * 2);
  return { width: even(sourceWidth * scale), height: even(sourceHeight * scale) };
}

export function getWebcamLayout(width, height, { position = 'bottom-right', size = 22 } = {}) {
  positiveDimension(width);
  positiveDimension(height);
  const corner = WEBCAM_POSITIONS.includes(position) ? position : 'bottom-right';
  const percentage =
    typeof size === 'number' && Number.isFinite(size) ? Math.max(10, Math.min(35, size)) : 22;
  const margin = Math.min(24, Math.min(width, height) * 0.025);
  const cameraWidth = Math.min(
    (width * percentage) / 100,
    width - margin * 2,
    ((height - margin * 2) * 16) / 9,
  );
  const cameraHeight = (cameraWidth * 9) / 16;
  return {
    x: corner.endsWith('right') ? width - margin - cameraWidth : margin,
    y: corner.startsWith('bottom') ? height - margin - cameraHeight : margin,
    width: cameraWidth,
    height: cameraHeight,
    radius: Math.min(12, cameraHeight * 0.06),
    borderWidth: Math.min(2, cameraWidth * 0.01),
  };
}

export function getCoverCrop(sourceWidth, sourceHeight, targetWidth, targetHeight) {
  [sourceWidth, sourceHeight, targetWidth, targetHeight].forEach(positiveDimension);
  const targetAspect = targetWidth / targetHeight;
  const sourceAspect = sourceWidth / sourceHeight;
  const sw = sourceAspect > targetAspect ? sourceHeight * targetAspect : sourceWidth;
  const sh = sourceAspect > targetAspect ? sourceHeight : sourceWidth / targetAspect;
  return { sx: (sourceWidth - sw) / 2, sy: (sourceHeight - sh) / 2, sw, sh };
}
