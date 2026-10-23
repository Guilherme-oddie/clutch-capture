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

function installVideoEnvironment(t, { failCamera = false, processor = true } = {}) {
  const previousDocument = globalThis.document;
  const previousMediaStream = globalThis.MediaStream;
  const previousProcessor = globalThis.MediaStreamTrackProcessor;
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
    globalThis.MediaStream = previousMediaStream;
    globalThis.MediaStreamTrackProcessor = previousProcessor;
    globalThis.setTimeout = previousSetTimeout;
    globalThis.clearTimeout = previousClearTimeout;
  });
  const clones = [];
  class Track extends EventTarget {
    readyState = 'live';
    frameRequests = 0;
    requestFrame() {
      this.frameRequests++;
    }
    clone() {
      const clone = new Track();
      clones.push(clone);
      return clone;
    }
    stop() {
      this.readyState = 'ended';
    }
  }
  globalThis.MediaStream = class {
    constructor(tracks) {
      this.tracks = tracks;
    }
    getVideoTracks() {
      return this.tracks;
    }
  };
  const processors = [];
  class Processor {
    constructor(options) {
      assert.equal(options.maxBufferSize, 1);
      let first = true;
      let pending;
      const frames = [];
      const entry = {
        frames,
        cancelled: false,
        pushFrame(timestamp) {
          const frame = {
            displayWidth: 1920,
            displayHeight: 1080,
            timestamp,
            closed: 0,
            close() {
              this.closed++;
            },
          };
          frames.push(frame);
          const waiting = pending;
          pending = null;
          waiting.resolve({ value: frame, done: false });
        },
        fail(error) {
          pending.reject(error);
        },
      };
      const reader = {
        read() {
          if (first) {
            first = false;
            if (failCamera && processors.indexOf(entry) === 1)
              return Promise.reject(new Error('câmera indisponível'));
            const frame = {
              displayWidth: 1920,
              displayHeight: 1080,
              timestamp: 0,
              closed: 0,
              close() {
                this.closed++;
              },
            };
            frames.push(frame);
            return Promise.resolve({ value: frame, done: false });
          }
          return new Promise((resolve, reject) => {
            pending = { resolve, reject };
          });
        },
        cancel() {
          entry.cancelled = true;
          pending?.resolve({ done: true });
          return Promise.resolve();
        },
        releaseLock() {},
      };
      processors.push(entry);
      this.readable = { getReader: () => reader };
    }
  }
  globalThis.MediaStreamTrackProcessor = processor ? Processor : undefined;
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
      videos.push(video);
      return video;
    },
  };
  return { makeStream, videos, canvas, output, timers, clones, processors };
}

test('compositor draws processor frames without video elements and releases clones and timers', async (t) => {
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
  assert.equal(fixture.videos.length, 0);
  fixture.processors[0].pushFrame(100_000);
  fixture.processors[1].pushFrame(133_300);
  await Promise.resolve();
  await Promise.resolve();
  fixture.processors[0].pushFrame(133_300);
  await Promise.resolve();
  await Promise.resolve();
  const stats = compositor.getStats();
  assert.equal(stats.gameFrames, 3);
  assert.equal(stats.cameraFrames, 2);
  assert.equal(stats.cameraMediaTime, 0.1333);
  assert.equal(stats.frameTracking.camera, 'track-processor');
  assert.ok(fixture.timers.size > 0);
  compositor.stop();
  compositor.stop();
  assert.equal(fixture.timers.size, 0);
  assert.ok(fixture.clones.every((track) => track.readyState === 'ended'));
  assert.ok(fixture.processors.every((source) => source.cancelled));
  assert.ok(
    fixture.processors.every((source) => source.frames.every((frame) => frame.closed === 1)),
  );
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
  await assert.rejects(createVideoCompositor({ gameStream: game, cameraStream: camera }), /câmera/);
  assert.equal(fixture.timers.size, 0);
  assert.ok(fixture.clones.every((track) => track.readyState === 'ended'));
  assert.equal(game.track.readyState, 'live');
  assert.equal(camera.track.readyState, 'live');
});

test('compositor marks the explicit video-element fallback only when the processor is unavailable', async (t) => {
  const fixture = installVideoEnvironment(t, { processor: false });
  const compositor = await createVideoCompositor({
    gameStream: fixture.makeStream(),
    cameraStream: fixture.makeStream(),
  });
  fixture.videos[0].qualityFrames = 5;
  fixture.videos[1].qualityFrames = 2;
  const stats = compositor.getStats();
  assert.equal(stats.frameTracking.camera, 'video-element');
  assert.equal(stats.gameFrames, 5);
  assert.equal(stats.cameraFrames, 2);
  compositor.stop();
  assert.equal(fixture.timers.size, 0);
  assert.ok(fixture.videos.every((video) => video.paused && video.srcObject === null));
});

test('compositor surfaces a source failure and stops output without stopping caller tracks', async (t) => {
  const fixture = installVideoEnvironment(t);
  const game = fixture.makeStream(),
    camera = fixture.makeStream();
  const compositor = await createVideoCompositor({ gameStream: game, cameraStream: camera });
  fixture.processors[1].fail(new Error('camera decoder failed'));
  await Promise.resolve();
  await Promise.resolve();
  assert.match(compositor.getStats().sourceError, /camera decoder failed/);
  assert.equal(fixture.output.track.readyState, 'ended');
  assert.equal(fixture.timers.size, 0);
  assert.equal(game.track.readyState, 'live');
  assert.equal(camera.track.readyState, 'live');
});
