import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings, buildGsiConfig, isGameWindow } from '../src/core/settings.js';

test('bounds buffer durations and ignores arbitrary settings', () => {
  const settings = normalizeSettings({
    game: 'cs2',
    preSeconds: 9000,
    postSeconds: -50,
    micEnabled: false,
    authToken: 'private',
  });
  assert.deepEqual(settings, {
    game: 'cs2',
    fps: 60,
    videoResolution: '1080p',
    gameExecutablePaths: { dota2: '', cs2: '' },
    videoEncoder: 'auto',
    preSeconds: 60,
    postSeconds: 5,
    micEnabled: false,
    micDeviceId: '',
    micEchoCancellation: true,
    micNoiseSuppression: true,
    micVolume: 80,
    systemAudioEnabled: true,
    systemAudioVolume: 80,
    systemAudioDeviceKey: '',
    systemAudioDeviceName: '',
    overlayEnabled: true,
    webcamEnabled: false,
    webcamDeviceId: '',
    webcamQuality: 'smooth',
    webcamPosition: 'bottom-right',
    webcamSize: 22,
    webcamMirror: true,
  });
});

test('video resolution is explicit, bounded and preserves existing 1080p60 preferences', () => {
  assert.equal(normalizeSettings({ videoResolution: '720p' }).videoResolution, '720p');
  assert.equal(normalizeSettings({ videoResolution: '4k' }).videoResolution, '1080p');
  assert.equal(normalizeSettings({ fps: 60 }).videoResolution, '1080p');
  assert.equal(normalizeSettings({ videoResolution: '720p', fps: 60 }).fps, 60);
});

test('manual game executable paths are independent, bounded and limited to their game', () => {
  const paths = {
    dota2: 'D:\\Steam\\dota\\game\\bin\\win64\\dota2.exe',
    cs2: 'F:\\Games\\cs\\game\\bin\\win64\\cs2.exe',
  };
  assert.deepEqual(normalizeSettings({ gameExecutablePaths: paths }).gameExecutablePaths, paths);
  assert.deepEqual(
    normalizeSettings({ gameExecutablePaths: { dota2: paths.cs2, cs2: '../cs2.exe' } })
      .gameExecutablePaths,
    { dota2: '', cs2: '' },
  );
  assert.equal(
    normalizeSettings({ gameExecutablePaths: { cs2: 'X:\\' + 'x'.repeat(2048) + '\\cs2.exe' } })
      .gameExecutablePaths.cs2,
    '',
  );
});
test('audio devices and processing are explicit and mixer volumes stay bounded', () => {
  const settings = normalizeSettings({
    micDeviceId: 'hyperx-input',
    micEchoCancellation: false,
    micNoiseSuppression: false,
    micVolume: 200,
    systemAudioVolume: -20,
    webcamQuality: 'hd',
  });
  assert.equal(settings.micDeviceId, 'hyperx-input');
  assert.equal(settings.micEchoCancellation, false);
  assert.equal(settings.micNoiseSuppression, false);
  assert.equal(settings.micVolume, 100);
  assert.equal(settings.systemAudioVolume, 0);
  assert.equal(settings.webcamQuality, 'hd');
  assert.equal(normalizeSettings({ micDeviceId: 'x'.repeat(257) }).micDeviceId, '');
  assert.equal(normalizeSettings({ webcamQuality: 'unknown' }).webcamQuality, 'smooth');
});
test('webcam defaults stay off and invalid persisted layouts are normalized', () => {
  const settings = normalizeSettings({
    webcamEnabled: true,
    webcamSize: 100,
    webcamPosition: 'center',
    webcamDeviceId: 'x'.repeat(300),
    webcamMirror: false,
  });
  assert.equal(settings.webcamEnabled, true);
  assert.equal(settings.webcamSize, 35);
  assert.equal(settings.webcamPosition, 'bottom-right');
  assert.equal(settings.webcamDeviceId, '');
  assert.equal(settings.webcamMirror, false);
  const valid = normalizeSettings({
    webcamSize: 10,
    webcamDeviceId: 'camera-2',
    webcamPosition: 'top-left',
  });
  assert.equal(valid.webcamSize, 10);
  assert.equal(valid.webcamDeviceId, 'camera-2');
  assert.equal(valid.webcamPosition, 'top-left');
});
test('GSI configs point at loopback and request the game fields needed for own kills', () => {
  assert.match(buildGsiConfig('dota2', 'a'.repeat(64)), /127\.0\.0\.1:27654\/gsi/);
  assert.match(buildGsiConfig('cs2', 'b'.repeat(64)), /"player_state" "1"/);
  assert.throws(() => buildGsiConfig('cs2', 'a"\n'), /Invalid token/);
});
test('source selection excludes monitor, browser and other-game titles', () => {
  assert.equal(isGameWindow('dota2', 'Dota 2'), true);
  assert.equal(isGameWindow('cs2', 'Counter-Strike 2'), true);
  assert.equal(isGameWindow('dota2', 'Dota 2 - Google Chrome'), false);
  assert.equal(isGameWindow('dota2', 'Guide to Dota 2'), false);
  assert.equal(isGameWindow('cs2', 'Dota 2'), false);
  assert.equal(isGameWindow('dota2', 'Screen 1'), false);
});
