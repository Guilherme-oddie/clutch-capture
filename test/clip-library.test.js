import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createClipLibrary, scanClips } from '../src/main/clip-library.js';

const clip = (id) => ({
  id,
  label: `Clip ${id}`,
  createdAt: `2026-11-${id.padStart(2, '0')}T12:00:00Z`,
});
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function withFiles(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-library-'));
  const clipsDir = path.join(root, 'clips');
  await mkdir(clipsDir);
  const save = async (id) => {
    const name = `highlight-00000000-0000-4000-8000-${id.padStart(12, '0')}`;
    const item = { ...clip(id), path: path.join(clipsDir, `${name}.mp4`) };
    await writeFile(item.path, 'synthetic video');
    await writeFile(item.path.replace(/\.mp4$/, '.json'), JSON.stringify(item));
    return item;
  };
  try {
    await run({ root, clipsDir, save });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test('scan accepts playable library pairs and leaves orphaned or invalid files untouched', async () => {
  await withFiles(async ({ root, clipsDir, save }) => {
    const valid = await save('1');
    const missingVideo = await save('2');
    await rm(missingVideo.path);
    const orphanVideo = await save('3');
    await rm(orphanVideo.path.replace(/\.mp4$/, '.json'));
    const invalid = await save('4');
    await writeFile(invalid.path.replace(/\.mp4$/, '.json'), '{broken');
    const redirected = await save('5');
    await writeFile(
      redirected.path.replace(/\.mp4$/, '.json'),
      JSON.stringify({ ...redirected, path: path.join(root, 'outside.mp4') }),
    );
    const directoryVideo = await save('6');
    await rm(directoryVideo.path);
    await mkdir(directoryVideo.path);
    await writeFile(path.join(clipsDir, 'unrelated.json'), JSON.stringify(valid));
    assert.deepEqual(await scanClips(clipsDir), [valid]);
    await access(missingVideo.path.replace(/\.mp4$/, '.json'));
    await access(orphanVideo.path);
    assert.equal(await readFile(invalid.path.replace(/\.mp4$/, '.json'), 'utf8'), '{broken');
    await access(path.join(clipsDir, 'unrelated.json'));
  });
});

test('refresh removes manually missing videos, discovers new pairs and keeps orphaned metadata', async () => {
  await withFiles(async ({ clipsDir, save }) => {
    const first = await save('1');
    const second = await save('2');
    const library = createClipLibrary({ clipsDir });
    assert.deepEqual(await library.refresh(), {
      clips: [second, first],
      removedCount: 0,
      addedCount: 2,
    });
    await rm(first.path);
    const third = await save('3');
    assert.deepEqual(await library.refresh(), {
      clips: [third, second],
      removedCount: 1,
      addedCount: 1,
    });
    await access(first.path.replace(/\.mp4$/, '.json'));
  });
});

test('batch deletion deduplicates IDs, confirms once and preserves partial failures', async () => {
  const items = ['1', '2', '3'].map(clip);
  const confirmations = [];
  const trashed = [];
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    confirmDelete: async (selected, options) => {
      confirmations.push({ ids: selected.map((item) => item.id), ...options });
      return true;
    },
    trashClip: async (item) => {
      trashed.push(item.id);
      if (item.id === '2') throw new Error('O vídeo está bloqueado.');
      return { deleted: true, warning: item.id === '3' ? 'Metadados bloqueados.' : '' };
    },
  });
  items.forEach((item) => library.add(item));
  const result = await library.deleteMany(['1', '1', 'missing', '2', '3']);
  assert.deepEqual(confirmations, [{ ids: ['1', '2', '3'], multiple: true }]);
  assert.deepEqual(trashed, ['1', '2', '3']);
  assert.deepEqual(result, {
    deletedIds: ['1', '3'],
    failed: [
      { id: 'missing', message: 'O highlight não foi encontrado.' },
      { id: '2', message: 'O vídeo está bloqueado.' },
    ],
    warnings: ['“Clip 3”: Metadados bloqueados.'],
    cancelled: false,
    clips: [items[1]],
  });
});

test('cancelled batches do not call the trash adapter or change the library', async () => {
  let confirmations = 0;
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    confirmDelete: async (selected) => {
      confirmations++;
      assert.equal(selected.length, 2);
      return false;
    },
    trashClip: async () => assert.fail('cancelled deletion must not touch files'),
  });
  library.add(clip('1'));
  library.add(clip('2'));
  const before = library.getClips();
  const result = await library.deleteMany(['1', '2', '1']);
  assert.equal(confirmations, 1);
  assert.deepEqual(result, {
    deletedIds: [],
    failed: [],
    warnings: [],
    cancelled: true,
    clips: before,
  });
  assert.equal(library.getClips(), before);
});

test('invalid IDs reject the entire batch and empty or unknown selections need no confirmation', async () => {
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    confirmDelete: async () => assert.fail('no valid known selection'),
    trashClip: async () => assert.fail('invalid selection must not touch files'),
  });
  library.add(clip('1'));
  for (const ids of [null, '1', {}, ['1', null], [''], [' 1'], ['x'.repeat(257)]]) {
    await assert.rejects(library.deleteMany(ids), /IDs de highlights válidos/);
  }
  assert.equal((await library.deleteMany([])).cancelled, false);
  const unknown = await library.deleteMany(['missing', 'missing']);
  assert.deepEqual(unknown.failed, [{ id: 'missing', message: 'O highlight não foi encontrado.' }]);
  assert.equal(library.getClips().length, 1);
});

test('single deletion preserves its contract and suppresses concurrent duplicate requests', async () => {
  const confirmation = deferred();
  let confirmCount = 0;
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    confirmDelete: async (_selected, options) => {
      assert.equal(options.multiple, false);
      confirmCount++;
      return confirmation.promise;
    },
    trashClip: async () => ({ deleted: true, warning: 'Metadata warning' }),
  });
  library.add(clip('1'));
  const first = library.deleteOne('1');
  assert.deepEqual(await library.deleteOne('1'), { deleted: false });
  confirmation.resolve(true);
  assert.deepEqual(await first, { deleted: true, warning: 'Metadata warning' });
  assert.equal(confirmCount, 1);
  await assert.rejects(library.deleteOne('missing'), /não foi encontrado/);
  assert.deepEqual(await library.deleteOne(null), { deleted: false });
});

test('refresh preserves exports received during its scan and a queued delete cannot be undone by stale data', async () => {
  const scanStarted = deferred();
  const scanResult = deferred();
  const first = clip('1');
  const exported = clip('2');
  let disk = [first];
  let scans = 0;
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    scan: async () => {
      scans++;
      if (scans > 1) return [...disk];
      scanStarted.resolve();
      return scanResult.promise;
    },
    confirmDelete: async () => true,
    trashClip: async (item) => {
      disk = disk.filter((entry) => entry.id !== item.id);
      return { deleted: true };
    },
  });
  library.add(first);
  const refreshing = library.refresh();
  await scanStarted.promise;
  const deleting = library.deleteMany(['1']);
  disk.push(exported);
  library.add(exported);
  scanResult.resolve([first]);
  assert.deepEqual((await refreshing).clips, [exported, first]);
  assert.deepEqual((await deleting).clips, [exported]);
  assert.deepEqual((await library.refresh()).clips, [exported]);
});

test('refresh waits for a pending confirmation and deletion while preserving a completed export', async () => {
  const confirmation = deferred();
  const confirming = deferred();
  const first = clip('1');
  const exported = clip('2');
  let disk = [first];
  let scans = 0;
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    scan: async () => {
      scans++;
      return [...disk];
    },
    confirmDelete: async () => {
      confirming.resolve();
      return confirmation.promise;
    },
    trashClip: async (item) => {
      disk = disk.filter((entry) => entry.id !== item.id);
      return { deleted: true };
    },
  });
  library.add(first);
  const deleting = library.deleteMany(['1']);
  await confirming.promise;
  const refreshing = library.refresh();
  disk.push(exported);
  library.add(exported);
  await Promise.resolve();
  assert.equal(scans, 0, 'scan must not race with the pending deletion');
  confirmation.resolve(true);
  assert.deepEqual((await deleting).clips, [exported]);
  assert.deepEqual(await refreshing, { clips: [exported], removedCount: 0, addedCount: 0 });
});

test('a failed scan preserves the list and does not block a later refresh or deletion', async () => {
  let scans = 0;
  const first = clip('1');
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    scan: async () => {
      if (++scans === 1) throw new Error('Library unavailable');
      return [first];
    },
    confirmDelete: async () => true,
    trashClip: async () => ({ deleted: true }),
  });
  library.add(first);
  const before = library.getClips();
  await assert.rejects(library.refresh(), /Library unavailable/);
  assert.equal(library.getClips(), before);
  assert.equal((await library.refresh()).clips.length, 1);
  assert.deepEqual((await library.deleteMany(['1'])).deletedIds, ['1']);
});

test('overlapping deletion batches never confirm or trash the same clip twice', async () => {
  let confirmations = 0;
  let moves = 0;
  const library = createClipLibrary({
    clipsDir: os.tmpdir(),
    confirmDelete: async () => {
      confirmations++;
      return true;
    },
    trashClip: async () => {
      moves++;
      return { deleted: true };
    },
  });
  library.add(clip('1'));
  const results = await Promise.all([library.deleteMany(['1']), library.deleteMany(['1'])]);
  assert.equal(confirmations, 1);
  assert.equal(moves, 1);
  assert.deepEqual(results[0].deletedIds, ['1']);
  assert.deepEqual(results[1].failed, [{ id: '1', message: 'O highlight não foi encontrado.' }]);
});
