import test from 'node:test';
import assert from 'node:assert/strict';
import { getCameraConstraints } from '../src/renderer/camera-source.js';
import { createVideoCompositor } from '../src/renderer/video-compositor.js';

test('camera defaults to VGA at up to 30 FPS without opening audio', () => {
  assert.deepEqual(getCameraConstraints(), {
    audio: false,
    video: {
      width: { ideal: 640, max: 640 },
      height: { ideal: 480, max: 480 },
      frameRate: { ideal: 30, max: 30 },
    },
  });
});

test('HD camera dimensions are requested only when explicitly selected', () => {
  const constraints = getCameraConstraints({ webcamQuality: 'hd', webcamDeviceId: 'camera-2' });
  assert.deepEqual(constraints.video, {
    deviceId: { exact: 'camera-2' },
    width: { ideal: 1280, max: 1280 },
    height: { ideal: 720, max: 720 },
    frameRate: { ideal: 30, max: 30 },
  });
  assert.equal(constraints.audio, false);
  for (const webcamQuality of ['smooth', 'unknown', '', null])
    assert.deepEqual(getCameraConstraints({ webcamQuality }), getCameraConstraints());
});

test('camera constraints do not require a minimum frame rate or an empty device id', () => {
  for (const webcamDeviceId of [undefined, null, '', 123]) {
    const { video } = getCameraConstraints({ webcamDeviceId });
    assert.equal('deviceId' in video, false);
    assert.equal('min' in video.frameRate, false);
  }
});

test('camera constraints are fresh and leave saved settings unchanged', () => {
  const config = Object.freeze({ webcamQuality: 'smooth', webcamDeviceId: 'usb-camera' });
  const first = getCameraConstraints(config);
  first.video.width.max = 100;
  assert.equal(getCameraConstraints(config).video.width.max, 640);
  assert.deepEqual(config, { webcamQuality: 'smooth', webcamDeviceId: 'usb-camera' });
});

function installVideoEnvironment(t, { failCamera = false, frameCallbacks = true } = {}) {
  const previousDocument = globalThis.document;
  const previousSetTimeout = globalThis.setTimeout;
  const previousClearTimeout = globalThis.clearTimeout;
  const timers = new Map();
  let timerId = 0;
  globalThis.setTimeout = (callback, delay) => {
    timers.set(++timerId, { callback, delay });
    return timerId;
  };
  globalThis.clearTimeout = (id) => timers.delete(id);
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.setTimeout = previousSetTimeout;
    globalThis.clearTimeout = previousClearTimeout;
  });
  class Track extends EventTarget {
    readyState = 'live';
    frameRequests = 0;
    requestFrame() {
      this.frameRequests++;
    }
    stop() {
      this.readyState = 'ended';
    }
  }
  const makeStream = () => {
    const track = new Track();
    return { track, getVideoTracks: () => [track], getTracks: () => [track] };
  };
  const videos = [];
  const output = makeStream();
  const context = Object.fromEntries(
    [
      'beginPath',
      'roundRect',
      'save',
      'restore',
      'fill',
      'clip',
      'translate',
      'scale',
      'stroke',
      'drawImage',
    ].map((key) => [key, () => {}]),
  );
  const canvas = {
    width: 300,
    height: 150,
    contextOptions: null,
    captureRate: null,
    getContext(_type, options) {
      this.contextOptions = options;
      return context;
    },
    captureStream(rate) {
      this.captureRate = rate;
      return output;
    },
  };
  class Video extends EventTarget {
    readyState = 2;
    videoWidth = 1920;
    videoHeight = 1080;
    callbacks = new Map();
    nextCallback = 0;
    paused = false;
    qualityFrames = 0;
    getVideoPlaybackQuality() {
      return { totalVideoFrames: this.qualityFrames };
    }
    requestVideoFrameCallback(callback) {
      this.callbacks.set(++this.nextCallback, callback);
      return this.nextCallback;
    }
    cancelVideoFrameCallback(id) {
      this.callbacks.delete(id);
    }
    pause() {
      this.paused = true;
    }
    play() {
      return failCamera && videos.indexOf(this) === 1
        ? Promise.reject(new Error('Camera decoder failed.'))
        : Promise.resolve();
    }
    presentFrame(presentedFrames, mediaTime) {
      const callbacks = [...this.callbacks.values()];
      this.callbacks.clear();
      callbacks.forEach((callback) => callback(performance.now(), { presentedFrames, mediaTime }));
    }
  }
  globalThis.document = {
    createElement(type) {
      if (type === 'canvas') return canvas;
      const video = new Video();
      if (!frameCallbacks) video.requestVideoFrameCallback = undefined;
      videos.push(video);
      return video;
    },
  };
  return { makeStream, videos, canvas, output, timers };
}

test('compositor owns only its output and cancels timers and frame callbacks on stop', async (t) => {
  const fixture = installVideoEnvironment(t);
  const game = fixture.makeStream();
  const camera = fixture.makeStream();
  const compositor = await createVideoCompositor({ gameStream: game, cameraStream: camera });
  assert.equal(fixture.canvas.contextOptions.desynchronized, true);
  assert.equal(fixture.canvas.captureRate, 60);
  assert.ok(
    compositor.getStats().outputFrames > 0,
    'initial composed frame is submitted immediately',
  );
  fixture.videos[0].presentFrame(1, 0.1);
  fixture.videos[1].presentFrame(1, 0.1);
  fixture.videos[0].presentFrame(3, 0.1333);
  fixture.videos[1].presentFrame(2, 0.1333);
  const stats = compositor.getStats();
  assert.equal(stats.gameFrames, 3);
  assert.equal(stats.cameraFrames, 2);
  assert.equal(stats.cameraMediaTime, 0.1333);
  assert.equal(stats.frameTracking.camera, 'video-frame-callback');
  assert.ok(fixture.timers.size > 0);
  compositor.stop();
  compositor.stop();
  assert.equal(fixture.timers.size, 0);
  assert.ok(fixture.videos.every((video) => video.paused && video.srcObject === null));
  assert.ok(fixture.videos.every((video) => video.callbacks.size === 0));
  assert.equal(fixture.output.track.readyState, 'ended');
  assert.equal(game.track.readyState, 'live');
  assert.equal(camera.track.readyState, 'live');
  assert.equal(fixture.canvas.width, 0);
  assert.equal(fixture.canvas.height, 0);
});

test('compositor cleans preparation failures without stopping the caller streams', async (t) => {
  const fixture = installVideoEnvironment(t, { failCamera: true });
  const game = fixture.makeStream();
  const camera = fixture.makeStream();
  // No frame has arrived: play rejection must abort both metadata waits.
  const createElement = globalThis.document.createElement;
  globalThis.document.createElement = (type) => {
    const element = createElement(type);
    if (type === 'video') element.readyState = 0;
    return element;
  };
  await assert.rejects(createVideoCompositor({ gameStream: game, cameraStream: camera }), /câmera/);
  assert.equal(fixture.timers.size, 0);
  assert.ok(fixture.videos.every((video) => video.paused && video.srcObject === null));
  assert.equal(game.track.readyState, 'live');
  assert.equal(camera.track.readyState, 'live');
});

test('compositor falls back to bounded playback-quality counters for frame statistics', async (t) => {
  const fixture = installVideoEnvironment(t, { frameCallbacks: false });
  const compositor = await createVideoCompositor({
    gameStream: fixture.makeStream(),
    cameraStream: fixture.makeStream(),
  });
  fixture.videos[0].qualityFrames = 5;
  fixture.videos[1].qualityFrames = 2;
  const stats = compositor.getStats();
  assert.equal(stats.frameTracking.camera, 'playback-quality');
  assert.equal(stats.gameFrames, 5);
  assert.equal(stats.cameraFrames, 2);
  compositor.stop();
  assert.equal(fixture.timers.size, 0);
});
