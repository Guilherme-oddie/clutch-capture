import { createHash } from 'node:crypto';

/** RtAudio numeric IDs are per enumeration; only names/channels form persisted keys. */
export function outputDeviceKey(device) {
  return `wasapi:${createHash('sha256')
    .update(`${device.name.normalize('NFKC').trim()}\0${device.outputChannels}`)
    .digest('hex')}`;
}

export function outputDevices(devices) {
  const outputs = devices.filter(
    (device) =>
      Number.isSafeInteger(device.id) &&
      typeof device.name === 'string' &&
      device.name.length > 0 &&
      device.name.length <= 512 &&
      Number.isInteger(device.outputChannels) &&
      device.outputChannels > 0,
  );
  const counts = new Map();
  for (const device of outputs) {
    const key = outputDeviceKey(device);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return outputs.map((device) => ({
    key: outputDeviceKey(device),
    name: device.name,
    isDefault: Boolean(device.isDefaultOutput),
    channels: device.outputChannels,
    sampleRate: Number.isInteger(device.preferredSampleRate) ? device.preferredSampleRate : 48000,
    available: counts.get(outputDeviceKey(device)) === 1,
  }));
}

export function resolveOutputDevice(devices, key) {
  const matches = devices.filter(
    (device) => device.outputChannels > 0 && outputDeviceKey(device) === key,
  );
  if (matches.length > 1)
    throw new Error('Some audio outputs have the same name. Rename one before selecting it.');
  if (!matches.length)
    throw new Error('The selected audio output is unavailable. Select another output.');
  return matches[0];
}
