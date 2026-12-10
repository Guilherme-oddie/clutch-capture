import test from 'node:test';
import assert from 'node:assert/strict';
import { createXInputReader } from '../src/main/xinput-controller.js';

test('XInput reads only Back and the right trigger, and ignores disconnected slots', () => {
  let buffer;
  const read = createXInputReader({
    getState(index, output) {
      buffer ??= output;
      assert.equal(output, buffer);
      assert.equal(output.byteLength, 16);
      if (index === 3) return 1167;
      output.writeUInt32LE(0x0020, 0);
      output.writeUInt16LE(index === 0 ? 0x1020 : 0x1000, 4);
      output[6] = 255;
      output[7] = [255, 128, 0][index];
      return 0;
    },
  });

  assert.deepEqual(read(0), { backPressed: true, rightTrigger: 255 });
  assert.deepEqual(read(1), { backPressed: false, rightTrigger: 128 });
  assert.deepEqual(read(2), { backPressed: false, rightTrigger: 0 });
  assert.equal(read(3), null);
});

test('XInput rejects invalid slots and distinguishes unexpected Windows errors', () => {
  const read = createXInputReader({ getState: () => 5 });
  for (const index of [-1, 4, 1.5, '1', undefined]) assert.throws(() => read(index), RangeError);
  assert.throws(() => read(1), /Could not read XInput controller 1 \(error 5\)/);
});

test(
  'Windows System32 XInput can query each slot without controller input',
  {
    skip: process.platform !== 'win32',
  },
  () => {
    const read = createXInputReader();
    for (let index = 0; index < 4; index++) {
      const state = read(index);
      if (!state) continue;
      assert.equal(typeof state.backPressed, 'boolean');
      assert.ok(
        Number.isInteger(state.rightTrigger) &&
          state.rightTrigger >= 0 &&
          state.rightTrigger <= 255,
      );
    }
  },
);
