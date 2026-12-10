import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaptureFinalizer } from '../src/main/capture-finalizer.js';

function gate() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('worker release does not wait for exports; main still owns one finalization barrier', async () => {
  const exports = gate();
  const calls = [];
  const finalizer = createCaptureFinalizer({
    stopAudio: async () => calls.push('audio'),
    stopEngine: async () => {
      calls.push('engine');
      await exports.promise;
    },
    onSettled: () => calls.push('settled'),
  });
  await finalizer.stop({ releaseWorker: true });
  assert.deepEqual(calls, ['audio', 'engine']);
  const mainStop = finalizer.stop();
  assert.equal(finalizer.stop(), mainStop, 'overlapping stops share the same export barrier');
  let finished = false;
  void mainStop.then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.equal(finished, false);
  exports.resolve();
  await mainStop;
  assert.deepEqual(calls, ['audio', 'engine', 'settled']);
});

test('worker release waits for accepted input to close, independently of slow exports', async () => {
  const input = gate();
  const exports = gate();
  const finalizer = createCaptureFinalizer({
    stopAudio: async () => {},
    stopEngine: () => exports.promise,
    waitForInputClosed: () => input.promise,
    onSettled: () => {},
  });
  let released = false;
  const acknowledgement = finalizer.stop({ releaseWorker: true });
  void acknowledgement.then(() => {
    released = true;
  });
  await Promise.resolve();
  assert.equal(released, false);
  input.resolve();
  await acknowledgement;
  assert.equal(released, true);
  const finishing = finalizer.stop();
  let complete = false;
  void finishing.then(() => {
    complete = true;
  });
  await Promise.resolve();
  assert.equal(complete, false);
  exports.resolve();
  await finishing;
});

test('ordinary capture stop waits for encoding and is reusable for the next capture', async () => {
  const exports = gate();
  let encodes = 0,
    settled = 0;
  const finalizer = createCaptureFinalizer({
    stopAudio: async () => {},
    stopEngine: async () => {
      encodes++;
      await exports.promise;
    },
    onSettled: () => {
      settled++;
    },
  });
  const stopping = finalizer.stop();
  await Promise.resolve();
  assert.equal(encodes, 1);
  assert.equal(settled, 0);
  exports.resolve();
  await stopping;
  await finalizer.stop();
  assert.equal(encodes, 2);
  assert.equal(settled, 2);
});

test('detached export failures are reported once and still clean up', async () => {
  const exports = gate();
  const errors = [];
  let settled = 0;
  const failure = new Error('Disk full');
  const finalizer = createCaptureFinalizer({
    stopAudio: async () => {},
    stopEngine: () => exports.promise,
    onSettled: () => {
      settled++;
    },
    onError: (error) => errors.push(error),
  });
  await finalizer.stop({ releaseWorker: true });
  await finalizer.stop({ releaseWorker: true });
  const barrier = finalizer.stop();
  const rejected = assert.rejects(barrier, (error) => error === failure);
  exports.reject(failure);
  await rejected;
  assert.deepEqual(errors, [failure]);
  assert.equal(settled, 1);
});

test('audio shutdown errors cannot bypass export finalization or source cleanup', async () => {
  const failure = new Error('Audio disconnected');
  const calls = [];
  const finalizer = createCaptureFinalizer({
    stopAudio: async () => {
      calls.push('audio');
      throw failure;
    },
    stopEngine: async () => calls.push('engine'),
    onSettled: () => calls.push('settled'),
  });
  await assert.rejects(finalizer.stop(), (error) => error === failure);
  assert.deepEqual(calls, ['audio', 'engine', 'settled']);
});
