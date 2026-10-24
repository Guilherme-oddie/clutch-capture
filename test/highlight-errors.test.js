import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHighlightErrorReporter,
  HIGHLIGHT_QUEUE_FULL,
} from '../src/main/highlight-errors.js';

test('highlight queue backpressure is a bounded notice, while real errors keep their failure path', () => {
  let time = 0;
  const notices = [];
  const errors = [];
  const report = createHighlightErrorReporter({
    onNotice: (message) => notices.push(message),
    onError: (error) => errors.push(error),
    now: () => time,
  });
  const full = Object.assign(new Error('full'), { code: HIGHLIGHT_QUEUE_FULL });
  for (let index = 0; index < 100; index++) assert.equal(report(full), true);
  assert.equal(notices.length, 1);
  assert.deepEqual(errors, []);
  time = 4999;
  report(full);
  assert.equal(notices.length, 1);
  time = 5000;
  report(full);
  assert.equal(notices.length, 2);
  const encoderFailure = new Error('encoder failed');
  assert.equal(report(encoderFailure), false);
  assert.deepEqual(errors, [encoderFailure]);
});
