import test from 'node:test';
import assert from 'node:assert/strict';
import { createControllerShortcut } from '../src/main/controller-shortcut.js';

function fixture({ failFirst = false } = {}) {
  let time = 0;
  let nextId = 0;
  let starts = 0;
  let marks = 0;
  const tasks = new Map();
  const states = [null, null, null, null];
  const reads = [0, 0, 0, 0];
  const errors = [];
  const watcher = createControllerShortcut({
    createReader: () => {
      if (++starts === 1 && failFirst) throw new Error('Native reader unavailable');
      return (index) => {
        reads[index]++;
        return states[index];
      };
    },
    onTrigger: () => marks++,
    onError: (error) => errors.push(error.message),
    now: () => time,
    setTimer: (callback, delay) => {
      const id = ++nextId;
      tasks.set(id, { callback, at: time + delay });
      return id;
    },
    clearTimer: (id) => tasks.delete(id),
  });
  function advance(milliseconds) {
    const end = time + milliseconds;
    for (;;) {
      const first = [...tasks].sort((left, right) => left[1].at - right[1].at)[0];
      if (!first || first[1].at > end) break;
      time = first[1].at;
      tasks.delete(first[0]);
      first[1].callback();
    }
    time = end;
  }
  return {
    watcher,
    states,
    reads,
    errors,
    advance,
    get marks() {
      return marks;
    },
    get starts() {
      return starts;
    },
  };
}

const buttons = (backPressed = false, rightTrigger = 0) => ({ backPressed, rightTrigger });

test('the shortcut watches only during capture and probes absent controllers less often', () => {
  const f = fixture();
  f.advance(2500);
  assert.deepEqual(f.reads, [0, 0, 0, 0]);
  f.states[0] = buttons();
  f.watcher.setEnabled(true);
  f.advance(60);
  assert.deepEqual(f.reads, [3, 1, 1, 1]);
  f.advance(1940);
  assert.deepEqual(f.reads.slice(1), [2, 2, 2]);
  f.watcher.setEnabled(false);
  const before = [...f.reads];
  f.advance(4000);
  assert.deepEqual(f.reads, before);
  assert.equal(f.marks, 0);
});

test('View plus RT marks once per chord, with a separate trigger release threshold', () => {
  const f = fixture();
  f.states[0] = buttons(true);
  f.watcher.setEnabled(true);
  f.advance(0);
  f.states[0] = buttons(true, 95);
  f.advance(30);
  assert.equal(f.marks, 0);
  f.states[0] = buttons(true, 255);
  f.advance(90);
  f.states[0] = buttons(true, 80);
  f.advance(30);
  f.states[0] = buttons(true, 100);
  f.advance(30);
  assert.equal(f.marks, 1);
  f.states[0] = buttons(true, 40);
  f.advance(30);
  f.states[0] = buttons(true, 255);
  f.advance(30);
  assert.equal(f.marks, 2);
  f.states[0] = buttons(false, 255);
  f.advance(30);
  assert.equal(f.marks, 2);
});

test('the chord belongs to a single pad and a newly connected held chord needs a fresh press', () => {
  const f = fixture();
  f.states[0] = buttons(true);
  f.states[1] = buttons(false, 255);
  f.states[2] = buttons(true, 255);
  f.watcher.setEnabled(true);
  f.advance(60);
  assert.equal(f.marks, 0);
  f.states[2] = null;
  f.advance(30);
  f.states[2] = buttons(true, 255);
  f.advance(2000);
  assert.equal(f.marks, 0);
  f.states[2] = buttons(false, 255);
  f.advance(30);
  f.states[2] = buttons(true, 255);
  f.advance(30);
  assert.equal(f.marks, 1);
});

test('a failed native reader is reported once and retried when the next capture starts', () => {
  const f = fixture({ failFirst: true });
  f.watcher.setEnabled(true);
  f.advance(0);
  f.watcher.setEnabled(true);
  f.advance(5000);
  assert.deepEqual(f.errors, ['Native reader unavailable']);
  assert.equal(f.starts, 1);
  f.watcher.setEnabled(false);
  f.watcher.setEnabled(true);
  f.advance(0);
  assert.equal(f.starts, 2);
  assert.deepEqual(f.reads, [1, 1, 1, 1]);
});
