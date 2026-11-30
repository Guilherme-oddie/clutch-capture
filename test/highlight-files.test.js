import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rename, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { trashHighlight } from '../src/main/highlight-files.js';

async function fixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-trash-test-'));
  const clipsDir = path.join(root, 'clips');
  const trashDir = path.join(root, 'fake-trash');
  await mkdir(clipsDir);
  await mkdir(trashDir);
  const clip = {
    id: 'clip-id',
    path: path.join(clipsDir, 'highlight-00000000-0000-4000-8000-000000000001.mp4'),
  };
  const metadata = clip.path.replace(/\.mp4$/, '.json');
  await writeFile(clip.path, 'synthetic clip');
  await writeFile(metadata, JSON.stringify(clip));
  const moved = [];
  const trashItem = async (file) => {
    moved.push(file);
    await rename(file, path.join(trashDir, path.basename(file)));
  };
  try {
    await run({ root, clipsDir, clip, metadata, moved, trashItem });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('deleting moves the selected video and its metadata through the trash adapter', async () => {
  await fixture(async ({ clipsDir, clip, metadata, moved, trashItem }) => {
    assert.deepEqual(await trashHighlight(clip, { clipsDir, trashItem }), {
      deleted: true,
      warning: '',
    });
    assert.deepEqual(moved, [clip.path, metadata]);
    await assert.rejects(access(clip.path));
  });
});
test('a trash failure preserves metadata and propagates to keep the library entry', async () => {
  await fixture(async ({ clipsDir, clip, metadata }) => {
    const failure = new Error('locked video');
    await assert.rejects(
      trashHighlight(clip, {
        clipsDir,
        trashItem: async () => {
          throw failure;
        },
      }),
      (error) => error === failure,
    );
    await access(clip.path);
    await access(metadata);
  });
});
test('paths outside the library and non-highlight files never reach the trash adapter', async () => {
  await fixture(async ({ root, clipsDir, clip, trashItem, moved }) => {
    for (const file of [path.join(root, 'outside.mp4'), path.join(clipsDir, 'important.mp4')]) {
      await assert.rejects(
        trashHighlight({ ...clip, path: file }, { clipsDir, trashItem }),
        /does not belong/,
      );
    }
    assert.equal(moved.length, 0);
    await access(clip.path);
  });
});
test('mismatched metadata cannot redirect deletion to another clip', async () => {
  await fixture(async ({ clipsDir, clip, metadata, trashItem, moved }) => {
    await writeFile(metadata, JSON.stringify({ ...clip, id: 'other-clip' }));
    await assert.rejects(trashHighlight(clip, { clipsDir, trashItem }), /does not match/);
    assert.equal(moved.length, 0);
  });
});
test('metadata failure after a trashed video returns a partial-success warning', async () => {
  await fixture(async ({ clipsDir, clip, trashItem }) => {
    const result = await trashHighlight(clip, {
      clipsDir,
      trashItem: async (file) => {
        if (file.endsWith('.json')) throw new Error('locked metadata');
        await trashItem(file);
      },
    });
    assert.equal(result.deleted, true);
    assert.match(result.warning, /metadata/);
    await assert.rejects(access(clip.path));
  });
});
