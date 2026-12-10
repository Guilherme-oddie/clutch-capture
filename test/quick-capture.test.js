import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuickCapture } from '../src/main/quick-capture.js';

test('the capture test times its sample from the recorder clock and only exposes the final clip', async () => {
  const done = Promise.withResolvers();
  const discarded = [];
  const metrics = { width: 1280, height: 720, fps: 60, hasAudio: true };
  let now = 5000;
  let stop;
  let sample;
  const capture = createQuickCapture({
    startCapture: async (sourceId, spec) => {
      assert.equal(sourceId, 'selected-window');
      assert.equal(spec.seconds, 10);
      assert.equal(capture.testSpec(), spec);
      sample = { id: spec.id, quickTest: true };
      capture.noteRecordingStart(spec.id, now - 1500);
    },
    stopCapture: async () => {
      assert.equal(capture.getState().phase, 'finishing');
      assert.equal(capture.getClip(sample.id), null);
      assert.equal(capture.acceptClip(sample), true);
    },
    cancelSample: () => assert.fail('a successful test should keep its sample'),
    discard: async (clip) => discarded.push(clip),
    inspect: async (clip) => {
      assert.equal(clip, sample);
      return metrics;
    },
    onChange: () => {
      if (capture.getState().phase === 'ready') done.resolve();
    },
    now: () => now,
    setTimer: (callback, delay) => {
      assert.equal(delay, 8500);
      stop = callback;
    },
    clearTimer: () => {},
  });

  await capture.start('selected-window');
  assert.equal(capture.isActive(), true);
  assert.equal(capture.getState().elapsedSeconds, 1);
  await assert.rejects(capture.start('different-window'), /already running/);
  assert.equal(capture.getClip(sample.id), null);
  assert.equal(capture.acceptClip({ id: 'normal-highlight' }), false);
  now += 8500;
  stop();
  await done.promise;
  assert.equal(capture.getState().clipId, sample.id);
  assert.deepEqual(capture.getState().metrics, metrics);
  assert.equal(capture.getClip(sample.id), sample);
  await capture.dispose();
  assert.deepEqual(discarded, [sample]);
  assert.equal(capture.getClip(sample.id), null);
});

test('cancel during startup discards a late sample and never starts another timer', async () => {
  const worker = Promise.withResolvers();
  const discarded = [];
  const effects = [];
  let sample;
  const capture = createQuickCapture({
    startCapture: async (_sourceId, spec) => {
      sample = { id: spec.id, quickTest: true };
      await worker.promise;
    },
    stopCapture: async () => {
      effects.push('stop');
      assert.equal(capture.acceptClip(sample), true);
      worker.resolve();
    },
    cancelSample: () => effects.push('cancel'),
    discard: async (clip) => discarded.push(clip),
    inspect: () => assert.fail('a cancelled test should skip inspection'),
    setTimer: () => assert.fail('a cancelled test should skip the recording timer'),
    clearTimer: () => {},
  });
  const starting = capture.start('selected-window');
  assert.equal(capture.getState().phase, 'starting');
  await capture.cancel();
  await starting;
  assert.deepEqual(effects, ['cancel', 'stop']);
  assert.deepEqual(discarded, [sample]);
  assert.equal(capture.getState().phase, 'idle');
});
