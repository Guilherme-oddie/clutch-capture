import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecordingStream } from '../src/renderer/capture-pipeline.js';

function fixture(t, dimensions, reportedDimensions = dimensions) {
  const previous = {
    MediaStream: globalThis.MediaStream,
    MediaStreamTrackProcessor: globalThis.MediaStreamTrackProcessor,
    document: globalThis.document,
  };
  t.after(() => Object.assign(globalThis, previous));
  const timers = new Set();
  t.mock.method(globalThis, 'setTimeout', () => {
    const timer = {};
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => timers.delete(timer));
  class Track extends EventTarget {
    readyState = 'live';
    constructor(size) {
      super();
      this.size = size;
    }
    getSettings() {
      return this.size;
    }
    clone() {
      return new Track(this.size);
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
    getTracks() {
      return this.tracks;
    }
  };
  globalThis.MediaStreamTrackProcessor = class {
    constructor() {
      let first = true;
      let waiting;
      this.readable = {
        getReader: () => ({
          read() {
            if (first) {
              first = false;
              return Promise.resolve({
                value: {
                  displayWidth: dimensions.width,
                  displayHeight: dimensions.height,
                  timestamp: 0,
                  close() {},
                },
                done: false,
              });
            }
            return new Promise((resolve) => (waiting = resolve));
          },
          cancel() {
            waiting?.({ done: true });
            return Promise.resolve();
          },
          releaseLock() {},
        }),
      };
    }
  };
  const gl = new Proxy(
    {
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      getError: () => 0,
      NO_ERROR: 0,
      getExtension: () => ({ loseContext() {} }),
    },
    {
      get(target, name) {
        if (name in target) return target[name];
        if (/^[A-Z_0-9]+$/.test(name)) return name;
        return name.startsWith('create') || name === 'fenceSync' ? () => ({}) : () => {};
      },
    },
  );
  const canvases = [];
  globalThis.document = {
    createElement(type) {
      assert.equal(type, 'canvas');
      const canvas = Object.assign(new EventTarget(), {
        width: 300,
        height: 150,
        getContext: () => gl,
        captureStream() {
          return new MediaStream([new Track({ width: canvas.width, height: canvas.height })]);
        },
      });
      canvases.push(canvas);
      return canvas;
    },
  };
  const input = new Track(reportedDimensions);
  return { displayStream: new MediaStream([input]), input, canvases, timers };
}

const settings = (videoResolution) => ({
  videoResolution,
  fps: 60,
  webcamEnabled: false,
  systemAudioEnabled: false,
  micEnabled: false,
});

test('oversized windows respect the selected resolution without opening a camera', async (t) => {
  for (const [videoResolution, dimensions, expected] of [
    ['1080p', { width: 3840, height: 2160 }, { width: 1920, height: 1080 }],
    ['1080p', { width: 2560, height: 1080 }, { width: 1920, height: 810 }],
    ['1080p', { width: 1080, height: 1920 }, { width: 606, height: 1080 }],
    ['720p', { width: 1920, height: 1080 }, { width: 1280, height: 720 }],
  ]) {
    await t.test(`${videoResolution} ${dimensions.width}x${dimensions.height}`, async (t) => {
      const state = fixture(t, dimensions);
      const pipeline = await createRecordingStream({
        displayStream: state.displayStream,
        settings: settings(videoResolution),
      });
      t.after(() => pipeline.stop());
      assert.equal(state.canvases.length, 1);
      assert.deepEqual(pipeline.stream.getVideoTracks()[0].getSettings(), expected);
      assert.notEqual(pipeline.stream.getVideoTracks()[0], state.input);
      assert.equal(pipeline.getStats().video.compositor, 'webgl');
      await pipeline.stop();
      assert.equal(pipeline.stream.getVideoTracks()[0].readyState, 'ended');
      assert.equal(state.input.readyState, 'live');
      assert.equal(state.timers.size, 0);
    });
  }
});

test('bounded windows pass straight through without composition or upscaling', async (t) => {
  for (const [videoResolution, dimensions] of [
    ['1080p', { width: 1920, height: 1080 }],
    ['1080p', { width: 640, height: 480 }],
    ['720p', { width: 1280, height: 720 }],
    ['720p', { width: 640, height: 480 }],
  ]) {
    await t.test(`${videoResolution} ${dimensions.width}x${dimensions.height}`, async (t) => {
      const state = fixture(t, dimensions);
      const pipeline = await createRecordingStream({
        displayStream: state.displayStream,
        settings: settings(videoResolution),
      });
      t.after(() => pipeline.stop());
      assert.equal(state.canvases.length, 0);
      assert.equal(pipeline.stream.getVideoTracks()[0], state.input);
      assert.equal(pipeline.getStats().video, null);
      await pipeline.stop();
      assert.equal(state.input.readyState, 'live');
    });
  }
});

test('a source without reported dimensions is bounded using its decoded frame', async (t) => {
  const state = fixture(t, { width: 3840, height: 2160 }, {});
  const pipeline = await createRecordingStream({
    displayStream: state.displayStream,
    settings: settings('1080p'),
  });
  t.after(() => pipeline.stop());
  assert.deepEqual(pipeline.stream.getVideoTracks()[0].getSettings(), {
    width: 1920,
    height: 1080,
  });
});
