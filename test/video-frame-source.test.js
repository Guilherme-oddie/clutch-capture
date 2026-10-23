import test from 'node:test';
import assert from 'node:assert/strict';
import { createVideoFrameSource } from '../src/renderer/video-frame-source.js';

class Track extends EventTarget {
  readyState = 'live';
  stopped = 0;
  clones = [];
  clone() {
    const clone = new Track();
    this.clones.push(clone);
    return clone;
  }
  stop() {
    this.stopped++;
    this.readyState = 'ended';
  }
}

function fixture() {
  const input = new Track();
  let pending;
  let lateFrame;
  let cancelled = 0;
  let released = 0;
  const queued = [];
  const reader = {
    read() {
      return queued.length
        ? Promise.resolve(queued.shift())
        : new Promise((resolve, reject) => {
            pending = { resolve, reject };
          });
    },
    cancel() {
      cancelled++;
      pending?.resolve(lateFrame ? { value: lateFrame, done: false } : { done: true });
      return Promise.resolve();
    },
    releaseLock() {
      released++;
    },
  };
  const push = (value, done = false) => {
    if (pending) {
      const waiting = pending;
      pending = null;
      waiting.resolve({ value, done });
    } else queued.push({ value, done });
  };
  class Processor {
    constructor(options) {
      assert.equal(options.track, input.clones[0]);
      assert.equal(options.maxBufferSize, 1);
      this.readable = { getReader: () => reader };
    }
  }
  return {
    input,
    stream: { getVideoTracks: () => [input] },
    Processor,
    push,
    late: (frame) => {
      lateFrame = frame;
    },
    reject: (error) => pending.reject(error),
    get cancelled() {
      return cancelled;
    },
    get released() {
      return released;
    },
  };
}

const frame = (timestamp = 100_000) => ({
  displayWidth: 640,
  displayHeight: 480,
  timestamp,
  closed: 0,
  close() {
    this.closed++;
  },
});
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

test('processor source owns one clone and replaces only its latest decoded frame', async () => {
  const fixtureState = fixture();
  const start = createVideoFrameSource({
    stream: fixtureState.stream,
    Processor: fixtureState.Processor,
  });
  const first = frame();
  fixtureState.push(first);
  const source = await start;
  assert.equal(source.mode, 'track-processor');
  assert.equal(source.getFrame(), first);
  assert.equal(source.width, 640);
  assert.equal(source.height, 480);
  const next = frame(133_333);
  fixtureState.push(next);
  await flush();
  assert.equal(first.closed, 1);
  assert.equal(next.closed, 0);
  assert.equal(source.getFrame(), next);
  assert.equal(source.getStats().frames, 2);
  assert.equal(source.getStats().mediaTime, 0.133333);
  source.stop();
  source.stop();
  await flush();
  assert.equal(next.closed, 1);
  assert.equal(source.getFrame(), null);
  assert.equal(fixtureState.input.stopped, 0);
  assert.equal(fixtureState.input.clones[0].stopped, 1);
  assert.equal(fixtureState.cancelled, 1);
  assert.equal(fixtureState.released, 1);
});

test('many incoming frames close all discarded frames and retain one slot', async () => {
  const fixtureState = fixture();
  const start = createVideoFrameSource({
    stream: fixtureState.stream,
    Processor: fixtureState.Processor,
  });
  const frames = [frame()];
  fixtureState.push(frames[0]);
  const source = await start;
  for (let index = 1; index <= 300; index++) {
    const next = frame(index * 33_333);
    frames.push(next);
    fixtureState.push(next);
    await flush();
  }
  assert.ok(frames.slice(0, -1).every((item) => item.closed === 1));
  assert.equal(frames.at(-1).closed, 0);
  assert.equal(source.getStats().frames, 301);
  source.stop();
  await flush();
  assert.ok(frames.every((item) => item.closed === 1));
});

test('stop also closes a frame delivered after cancellation of a pending read', async () => {
  const fixtureState = fixture();
  const start = createVideoFrameSource({
    stream: fixtureState.stream,
    Processor: fixtureState.Processor,
  });
  const first = frame();
  fixtureState.push(first);
  const source = await start;
  const late = frame(166_666);
  fixtureState.late(late);
  source.stop();
  await flush();
  assert.equal(first.closed, 1);
  assert.equal(late.closed, 1);
  assert.equal(fixtureState.input.stopped, 0);
});

test('abort while waiting for the first frame cancels the reader and cloned track', async () => {
  const fixtureState = fixture();
  const controller = new AbortController();
  const start = createVideoFrameSource({
    stream: fixtureState.stream,
    Processor: fixtureState.Processor,
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(start, (error) => error.name === 'AbortError');
  await flush();
  assert.equal(fixtureState.input.stopped, 0);
  assert.equal(fixtureState.input.clones[0].stopped, 1);
  assert.equal(fixtureState.cancelled, 1);
});

test('end-of-source after startup closes frames and reports an explicit error', async () => {
  const fixtureState = fixture();
  let reported;
  const start = createVideoFrameSource({
    stream: fixtureState.stream,
    Processor: fixtureState.Processor,
    label: 'câmera',
    onError: (error) => {
      reported = error;
    },
  });
  const first = frame();
  fixtureState.push(first);
  const source = await start;
  fixtureState.push(undefined, true);
  await flush();
  assert.match(reported.message, /câmera.*interrompida/);
  assert.match(source.getStats().sourceError, /câmera/);
  assert.equal(first.closed, 1);
  assert.equal(fixtureState.input.stopped, 0);
});

test('decoder read failure after startup is visible and releases the latest frame', async () => {
  const fixtureState = fixture();
  let reported;
  const start = createVideoFrameSource({
    stream: fixtureState.stream,
    Processor: fixtureState.Processor,
    onError: (error) => {
      reported = error;
    },
  });
  const first = frame();
  fixtureState.push(first);
  const source = await start;
  fixtureState.reject(new Error('decoder failed'));
  await flush();
  assert.match(reported.message, /decoder failed/);
  assert.match(source.getStats().sourceError, /decoder failed/);
  assert.equal(first.closed, 1);
});

test('a cloned track ending reports disconnection and cancels its pending read', async () => {
  const fixtureState = fixture();
  let reported;
  const start = createVideoFrameSource({
    stream: fixtureState.stream,
    Processor: fixtureState.Processor,
    label: 'câmera',
    onError: (error) => {
      reported = error;
    },
  });
  const first = frame();
  fixtureState.push(first);
  const source = await start;
  fixtureState.input.clones[0].dispatchEvent(new Event('ended'));
  await flush();
  assert.match(reported.message, /desconectada/);
  assert.match(source.getStats().sourceError, /câmera/);
  assert.equal(first.closed, 1);
  assert.equal(fixtureState.cancelled, 1);
  assert.equal(fixtureState.input.stopped, 0);
});

test('timeout and constructor failures stop the clone without silently using video elements', async () => {
  const fixtureState = fixture();
  await assert.rejects(
    createVideoFrameSource({
      stream: fixtureState.stream,
      Processor: fixtureState.Processor,
      timeoutMs: 5,
    }),
    /Não chegou/,
  );
  assert.equal(fixtureState.input.clones[0].stopped, 1);
  class BadProcessor {
    constructor() {
      throw new Error('processor failed');
    }
  }
  const input = new Track();
  await assert.rejects(
    createVideoFrameSource({ stream: { getVideoTracks: () => [input] }, Processor: BadProcessor }),
    /processor failed/,
  );
  assert.equal(input.clones[0].stopped, 1);
  assert.equal(input.stopped, 0);
});
