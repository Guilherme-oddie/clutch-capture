/** Prefer a modest camera mode: the facecam occupies only a corner of the game. */
export function getCameraConstraints(config = {}) {
  const hd = config?.webcamQuality === 'hd';
  const width = hd ? 1280 : 640;
  const height = hd ? 720 : 480;
  const deviceId = config?.webcamDeviceId;
  return {
    audio: false,
    video: {
      ...(typeof deviceId === 'string' && deviceId ? { deviceId: { exact: deviceId } } : {}),
      width: { ideal: width, max: width },
      height: { ideal: height, max: height },
      // Do not require a minimum: some cameras cannot sustain 30 FPS in every mode.
      frameRate: { ideal: 30, max: 30 },
    },
  };
}
