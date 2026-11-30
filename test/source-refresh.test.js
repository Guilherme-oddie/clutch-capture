import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createSourceRefresh, observeSourceActivation } from '../src/renderer/source-refresh.js';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('focus and visibility bursts share one pending enumeration, and hidden windows do not enumerate', async () => {
  const windowTarget = new EventTarget();
  const documentTarget = new EventTarget();
  documentTarget.visibilityState = 'hidden';
  const pending = deferred();
  let calls = 0;
  const coordinator = createSourceRefresh({
    getGame: () => 'cs2',
    canRefresh: () => true,
    refresh: async () => {
      calls++;
      await pending.promise;
    },
  });
  const stop = observeSourceActivation({
    windowTarget,
    documentTarget,
    refresh: coordinator.request,
  });
  windowTarget.dispatchEvent(new Event('focus'));
  documentTarget.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls, 0);
  documentTarget.visibilityState = 'visible';
  for (let index = 0; index < 20; index++) {
    windowTarget.dispatchEvent(new Event('focus'));
    documentTarget.dispatchEvent(new Event('visibilitychange'));
  }
  assert.equal(calls, 1, 'forty activation signals share the same in-flight request');
  pending.resolve();
  await setImmediate();
  windowTarget.dispatchEvent(new Event('focus'));
  await setImmediate();
  assert.equal(calls, 2, 'a later return can discover a restored game window');
  stop();
  windowTarget.dispatchEvent(new Event('focus'));
  documentTarget.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls, 2, 'cleanup removes both activation listeners');
});

test('switching games during enumeration waits for the old request and refreshes only the latest game', async () => {
  let game = 'dota2';
  const dota = deferred();
  const cs = deferred();
  const calls = [];
  let active = 0;
  let maximum = 0;
  const coordinator = createSourceRefresh({
    getGame: () => game,
    canRefresh: () => true,
    refresh: async (requestedGame) => {
      calls.push(requestedGame);
      maximum = Math.max(maximum, ++active);
      await (requestedGame === 'dota2' ? dota : cs).promise;
      active--;
    },
  });
  const first = coordinator.request();
  game = 'cs2';
  const latest = coordinator.request();
  coordinator.request();
  assert.deepEqual(calls, ['dota2']);
  assert.equal(first, latest);
  dota.resolve();
  await setImmediate();
  assert.deepEqual(calls, ['dota2', 'cs2']);
  cs.resolve();
  await first;
  assert.equal(maximum, 1);
});

test('starting capture blocks a queued game refresh until a later activation, and disposal cancels future work', async () => {
  let game = 'dota2';
  let allowed = true;
  const pending = deferred();
  const calls = [];
  const coordinator = createSourceRefresh({
    getGame: () => game,
    canRefresh: () => allowed,
    refresh: async (requestedGame) => {
      calls.push(requestedGame);
      await pending.promise;
    },
  });
  const first = coordinator.request();
  game = 'cs2';
  coordinator.request();
  allowed = false;
  pending.resolve();
  await first;
  assert.deepEqual(calls, ['dota2'], 'capturing prevents the queued enumeration');
  await coordinator.request();
  assert.deepEqual(calls, ['dota2']);
  allowed = true;
  await coordinator.request();
  assert.deepEqual(calls, ['dota2', 'cs2']);
  coordinator.dispose();
  await coordinator.request();
  assert.deepEqual(calls, ['dota2', 'cs2']);
});

test('a failed enumeration releases the pending slot for the next activation', async () => {
  let calls = 0;
  const coordinator = createSourceRefresh({
    getGame: () => 'cs2',
    canRefresh: () => true,
    refresh: async () => {
      if (++calls === 1) throw new Error('Enumeration failed');
    },
  });
  await assert.rejects(coordinator.request(), /Enumeration failed/);
  await coordinator.request();
  assert.equal(calls, 2);
});
