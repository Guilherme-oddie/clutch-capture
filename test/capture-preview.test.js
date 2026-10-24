import test from 'node:test';
import assert from 'node:assert/strict';
import { createCapturePreview } from '../src/renderer/capture-preview.js';
import { CAPTURE_PREVIEW_MAX_BYTES } from '../src/core/capture-preview.js';

const flush = async () => {
  for (let index = 0; index < 8; index++) await Promise.resolve();
};
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
};

function fixture({ send, waitForBlob = false, waitForSource = false, size = 1024 } = {}) {
  const draws = [];
  const sent = [];
  const schedules = [];
  const sourceReady = deferred();
  let blobCallback;
  let frame = { timestamp: 1000 };
  let stops = 0;
  let abortSignal;
  let encodes = 0;
  let time = 0;
  const context = {
    fillRect() {},
    drawImage(...args) {
      draws.push(args);
    },
  };
  const canvas = {
    getContext: () => context,
    toBlob(callback, format, quality) {
      encodes++;
      assert.equal(format, 'image/jpeg');
      assert.equal(quality, 0.85);
      if (waitForBlob) blobCallback = callback;
      else callback(new Blob([new Uint8Array(size)]));
    },
  };
  const source = {
    width: 640,
    height: 480,
    getFrame: () => frame,
    stop: () => stops++,
  };
  const preview = createCapturePreview({
    stream: {},
    onFrame: async (bytes) => {
      sent.push(bytes);
      await send?.(bytes);
    },
    createSource: ({ signal }) => {
      abortSignal = signal;
      return waitForSource ? sourceReady.promise : Promise.resolve(source);
    },
    createCanvas: () => canvas,
    now: () => time,
    schedule: (callback, delay) => {
      const entry = { callback, delay, cancelled: false };
      schedules.push(entry);
      return entry;
    },
    cancel: (timer) => {
      if (timer) timer.cancelled = true;
    },
  });
  return {
    preview,
    canvas,
    draws,
    sent,
    schedules,
    get stops() {
      return stops;
    },
    get signal() {
      return abortSignal;
    },
    get encodes() {
      return encodes;
    },
    nextFrame() {
      frame = { timestamp: frame.timestamp + 83_333 };
    },
    tick() {
      const timer = schedules.at(-1);
      assert.ok(timer && !timer.cancelled);
      time += timer.delay;
      timer.callback();
    },
    finishSource: () => sourceReady.resolve(source),
    finishBlob: () => blobCallback(new Blob([new Uint8Array(size)])),
  };
}

test('preview fits a 4:3 source into a sharp 720p JPEG while retaining its 12 FPS budget', async () => {
  const state = fixture();
  assert.equal(await state.preview.ready, true);
  await flush();
  assert.equal(state.canvas.width, 1280);
  assert.equal(state.canvas.height, 720);
  assert.deepEqual(state.draws[0].slice(1), [160, 0, 960, 720]);
  assert.equal(state.sent.length, 1);
  assert.ok(state.schedules[0].delay >= 83 && state.schedules[0].delay < 84);
  state.nextFrame();
  state.tick();
  await flush();
  assert.equal(state.sent.length, 2);
  state.preview.stop();
  state.preview.stop();
  assert.equal(state.stops, 1);
  assert.ok(state.schedules.at(-1).cancelled);
  assert.equal(state.canvas.width, 0);
  assert.equal(state.canvas.height, 0);
});

test('slow preview IPC keeps one operation in flight and schedules no frame queue', async () => {
  const sending = deferred();
  const state = fixture({ send: () => sending.promise });
  await state.preview.ready;
  await flush();
  assert.equal(state.sent.length, 1);
  assert.equal(state.schedules.length, 0);
  for (let index = 0; index < 100; index++) state.nextFrame();
  await flush();
  assert.equal(state.encodes, 1);
  sending.resolve();
  await flush();
  assert.equal(state.schedules.length, 1);
  state.tick();
  await flush();
  assert.equal(state.sent.length, 2);
  state.preview.stop();
});

test('pause while a JPEG is encoding prevents late IPC and releases preview resources', async () => {
  const state = fixture({ waitForBlob: true });
  await state.preview.ready;
  state.preview.stop();
  state.finishBlob();
  await flush();
  assert.equal(state.stops, 1);
  assert.equal(state.signal.aborted, true);
  assert.equal(state.sent.length, 0);
  assert.equal(state.schedules.length, 0);
});

test('pause while the first frame is pending aborts setup and closes a late source', async () => {
  const state = fixture({ waitForSource: true });
  state.preview.stop();
  assert.equal(state.signal.aborted, true);
  state.finishSource();
  assert.equal(await state.preview.ready, false);
  assert.equal(state.stops, 1);
  assert.equal(state.sent.length, 0);
  assert.equal(state.schedules.length, 0);
});

test('preview drops oversized JPEGs and does not repeatedly encode a stalled frame', async () => {
  const state = fixture({ size: CAPTURE_PREVIEW_MAX_BYTES + 1 });
  await state.preview.ready;
  await flush();
  assert.equal(state.sent.length, 0);
  assert.equal(state.encodes, 1);
  state.tick();
  await flush();
  assert.equal(state.encodes, 1);
  state.nextFrame();
  state.tick();
  await flush();
  assert.equal(state.encodes, 2);
  state.preview.stop();
});

test('a rejected preview IPC can recover without stopping recording sources', async () => {
  const state = fixture({ send: () => Promise.reject(new Error('UI closed')) });
  await state.preview.ready;
  await flush();
  assert.equal(state.sent.length, 1);
  assert.equal(state.stops, 0);
  state.nextFrame();
  state.tick();
  await flush();
  assert.equal(state.sent.length, 2);
  state.preview.stop();
});
