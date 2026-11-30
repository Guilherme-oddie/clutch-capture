import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('the preload exposes library refresh and batch deletion through their protected IPC channels', async () => {
  let bridge;
  const calls = [];
  const source = await readFile(new URL('../src/main/preload.cjs', import.meta.url), 'utf8');
  runInNewContext(source, {
    require: (name) => {
      assert.equal(name, 'electron');
      return {
        contextBridge: {
          exposeInMainWorld: (name, value) => {
            assert.equal(name, 'clutch');
            bridge = value;
          },
        },
        ipcRenderer: {
          invoke: async (...args) => calls.push(args),
        },
      };
    },
  });
  await bridge.refreshClips();
  await bridge.deleteClips(['one', 'two']);
  await bridge.deleteClip('one');
  assert.deepEqual(calls, [
    ['clips:refresh'],
    ['clips:delete-many', ['one', 'two']],
    ['clips:delete', 'one'],
  ]);
});
