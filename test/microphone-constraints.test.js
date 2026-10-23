import test from 'node:test';
import assert from 'node:assert/strict';
import { getMicrophoneConstraints } from '../src/core/microphone-constraints.js';

test('microphone defaults enable echo and noise processing without camera or automatic gain', () => {
  const expected = {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    video: false,
  };
  assert.deepEqual(getMicrophoneConstraints(), expected);
  assert.deepEqual(getMicrophoneConstraints(null), expected);
});

test('an explicitly selected microphone is required exactly with no fallback list', () => {
  const settings = Object.freeze({ micDeviceId: 'opaque-HyperX-device-id' });
  const constraints = getMicrophoneConstraints(settings);
  assert.deepEqual(constraints.audio.deviceId, { exact: settings.micDeviceId });
  assert.equal(constraints.video, false);
  assert.equal(constraints.audio.echoCancellation, true);
  assert.equal(constraints.audio.noiseSuppression, true);
});

test('echo cancellation and noise suppression can be disabled independently', () => {
  assert.deepEqual(getMicrophoneConstraints({ micEchoCancellation: false }).audio, {
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: false,
  });
  assert.deepEqual(getMicrophoneConstraints({ micNoiseSuppression: false }).audio, {
    echoCancellation: true,
    noiseSuppression: false,
    autoGainControl: false,
  });
  assert.deepEqual(
    getMicrophoneConstraints({ micEchoCancellation: false, micNoiseSuppression: false }).audio,
    { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  );
});

test('invalid device IDs are ignored while the maximum supported ID stays exact', () => {
  for (const micDeviceId of ['', '   ', null, 42, {}, ['another-device'], 'x'.repeat(257)]) {
    assert.equal(Object.hasOwn(getMicrophoneConstraints({ micDeviceId }).audio, 'deviceId'), false);
  }
  const micDeviceId = 'x'.repeat(256);
  assert.deepEqual(getMicrophoneConstraints({ micDeviceId }).audio.deviceId, {
    exact: micDeviceId,
  });
});

test('only explicit false disables processing and settings cannot enable automatic gain', () => {
  const constraints = getMicrophoneConstraints({
    micEchoCancellation: 'false',
    micNoiseSuppression: null,
    autoGainControl: true,
  });
  assert.deepEqual(constraints.audio, {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: false,
  });
});
