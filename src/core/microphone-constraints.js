/** Request one microphone without changing Windows routing or opening a device. */
export function getMicrophoneConstraints(settings = {}) {
  const deviceId = settings?.micDeviceId;
  const hasDeviceId =
    typeof deviceId === 'string' && deviceId.length <= 256 && deviceId.trim().length > 0;

  return {
    audio: {
      ...(hasDeviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: settings?.micEchoCancellation !== false,
      noiseSuppression: settings?.micNoiseSuppression !== false,
      autoGainControl: false,
    },
    video: false,
  };
}
