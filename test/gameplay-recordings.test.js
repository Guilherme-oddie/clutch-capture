import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  access,
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  truncate,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import { createClipPlayback } from '../src/main/clip-playback.js';
import { createGameplayRecordings } from '../src/main/gameplay-recordings.js';

const run = promisify(execFile);
const recordingStartedAt = Date.UTC(2026, 0, 2, 3, 4, 5);

async function fixture(t, options = {}) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'clutch-gameplay-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const recordingsDir = path.join(parent, 'recordings');
  const updates = [];
  const service = createGameplayRecordings({
    recordingsDir,
    ffmpegPath,
    onChange: (items) => updates.push(items),
    ...options,
  });
  return { parent, recordingsDir, service, updates };
}

async function writeSyntheticVideo(spec) {
  await run(
    ffmpegPath,
    [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=blue:size=64x64:rate=30',
      '-t',
      '1.5',
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-g',
      '15',
      '-movflags',
      '+empty_moov+frag_keyframe+default_base_moof',
      spec.partialPath,
    ],
    { windowsHide: true, timeout: 10_000 },
  );
}

test('gameplay publishes a playable MP4 and metadata, then restores it on refresh', async (t) => {
  const { recordingsDir, service, updates } = await fixture(t);
  const spec = await service.prepare();
  assert.equal(service.folder, recordingsDir);
  assert.equal(path.basename(spec.partialPath), `recording-${spec.id}.partial.mp4`);
  assert.equal((await stat(spec.partialPath)).size, 0);
  const space = await service.checkSpace();
  assert.equal(space.hasSpace, true);
  assert.ok(space.availableBytes >= space.minimumBytes);
  await writeSyntheticVideo(spec);

  const finalizing = service.finish(spec, { game: 'cs2', recordingStartedAt, durationSeconds: 10 });
  assert.equal(service.finish(spec, { game: 'dota2' }), finalizing);
  const saved = await finalizing;
  assert.equal(saved.id, spec.id);
  assert.equal(saved.game, 'cs2');
  assert.equal(saved.label, 'Counter-Strike 2 recording');
  assert.equal(saved.createdAt, '2026-01-02T03:04:05.000Z');
  assert.ok(saved.durationSeconds > 1 && saved.durationSeconds < 2);
  assert.equal(saved.interrupted, false);
  assert.equal(saved.codec, 'h264');
  assert.equal(saved.bytes, (await stat(saved.path)).size);
  assert.equal(await service.finish(spec), saved);
  assert.deepEqual(updates, [[saved]]);

  const sidecar = saved.path.replace(/\.mp4$/, '.json');
  assert.deepEqual(JSON.parse(await readFile(sidecar, 'utf8')), saved);
  assert.deepEqual((await readdir(recordingsDir)).sort(), [
    `recording-${spec.id}.json`,
    `recording-${spec.id}.mp4`,
  ]);

  const reopened = createGameplayRecordings({ recordingsDir, ffmpegPath });
  assert.deepEqual(await reopened.refresh(), [saved]);
  const player = createClipPlayback({
    findClip: (id) => (id === saved.id ? { ...saved, root: recordingsDir } : null),
  });
  const response = await player.handle(
    new Request(player.getUrl(saved.id), { headers: { Range: 'bytes=4-7' } }),
  );
  assert.equal(response.status, 206);
  assert.equal(await response.text(), 'ftyp');

  await rm(saved.path);
  assert.deepEqual(await reopened.refresh(), []);
  await access(sidecar);
});

test('failed recordings keep usable fragments and preserve unrecoverable partial data', async (t) => {
  const { service } = await fixture(t);
  const interrupted = await service.prepare();
  await writeSyntheticVideo(interrupted);
  const file = await readFile(interrupted.partialPath);
  const lastFragment = file.lastIndexOf('moof');
  assert.ok(lastFragment > file.indexOf('moof'));
  await truncate(interrupted.partialPath, lastFragment - 4);

  const saved = await service.finish(interrupted, {
    game: 'other',
    gameTitle: '  Test Game  ',
    recordingStartedAt,
    failed: true,
  });
  assert.equal(saved.interrupted, true);
  assert.equal(saved.label, 'Test Game recording');
  assert.ok(saved.bytes < file.length);
  assert.ok(saved.durationSeconds > 0);

  const partial = await service.prepare();
  await writeFile(partial.partialPath, 'incomplete cannot be played');
  assert.equal(await service.finish(partial, { failed: true }), null);
  assert.equal(await readFile(partial.partialPath, 'utf8'), 'incomplete cannot be played');

  const empty = await service.prepare();
  assert.equal(await service.finish(empty, { failed: true }), null);
  await assert.rejects(access(empty.partialPath), { code: 'ENOENT' });
  assert.deepEqual(await service.refresh(), [saved]);
});

test('publication errors leave the original video available for retry', async (t) => {
  const { service, recordingsDir } = await fixture(t);
  const spec = await service.prepare();
  await writeSyntheticVideo(spec);
  const sidecar = path.join(recordingsDir, `recording-${spec.id}.json`);
  await writeFile(sidecar, 'existing file');
  await assert.rejects(service.finish(spec), /already exists/);
  assert.ok((await stat(spec.partialPath)).size > 0);
  assert.equal(await readFile(sidecar, 'utf8'), 'existing file');
  const [recovered] = await service.refresh();
  assert.equal(recovered.path, spec.partialPath);
  assert.equal(recovered.recovered, true);
  await rm(sidecar);
  const saved = await service.finish(spec);
  assert.equal(saved.id, spec.id);
  assert.equal(saved.recovered, undefined);
  assert.deepEqual(service.getRecordings(), [saved]);
});

test('refresh discovers playable orphaned recordings without modifying files or exposing live capture', async (t) => {
  const { service: previous, recordingsDir } = await fixture(t);
  const orphan = await previous.prepare();
  const partial = await previous.prepare();
  const invalid = await previous.prepare();
  await writeSyntheticVideo(orphan);
  await writeSyntheticVideo(partial);
  await writeFile(invalid.partialPath, 'not a video');
  const finalPath = orphan.partialPath.replace('.partial.mp4', '.mp4');
  await rename(orphan.partialPath, finalPath);
  await copyFile(finalPath, orphan.partialPath);

  const service = createGameplayRecordings({ recordingsDir, ffmpegPath });
  const live = await service.prepare();
  await writeSyntheticVideo(live);
  const originalFiles = (await readdir(recordingsDir)).sort();
  const items = await service.refresh();
  assert.equal(items.length, 2);
  const recoveredFinal = items.find((item) => item.id === orphan.id);
  const recoveredPartial = items.find((item) => item.id === partial.id);
  assert.equal(recoveredFinal.path, finalPath);
  assert.equal(recoveredFinal.interrupted, false);
  assert.equal(recoveredFinal.recovered, true);
  assert.equal(recoveredFinal.game, 'other');
  assert.equal(recoveredPartial.path, partial.partialPath);
  assert.equal(recoveredPartial.interrupted, true);
  assert.equal(recoveredPartial.recovered, true);
  assert.deepEqual((await readdir(recordingsDir)).sort(), originalFiles);

  const player = createClipPlayback({
    findClip: (id) => {
      const item = service.getRecordings().find((recording) => recording.id === id);
      return item ? { ...item, root: recordingsDir } : null;
    },
  });
  const response = await player.handle(
    new Request(player.getUrl(partial.id), { headers: { Range: 'bytes=4-7' } }),
  );
  assert.equal(response.status, 206);
  assert.equal(await response.text(), 'ftyp');
  assert.throws(() => player.getUrl(live.id), /clip was not found/);

  await writeFile(partial.partialPath, 'no longer playable');
  await writeFile(finalPath.replace(/\.mp4$/, '.json'), '{ malformed sidecar');
  assert.deepEqual(await service.refresh(), [recoveredFinal]);
});

test('gameplay batch deletion confirms once, deduplicates, and reports partial failures', async (t) => {
  const confirmations = [];
  const moves = [];
  const denied = new Set();
  const { service, updates } = await fixture(t, {
    confirmDelete: async (items, options) => {
      confirmations.push({ ids: items.map(({ id }) => id), ...options });
      return true;
    },
    trashItem: async (filename) => {
      moves.push(filename);
      if (denied.has(filename)) throw new Error('File is in use.');
      await rm(filename);
    },
  });
  const first = await service.prepare();
  const second = await service.prepare();
  const absent = await service.prepare();
  await writeSyntheticVideo(first);
  await writeSyntheticVideo(second);
  const savedFirst = await service.finish(first);
  const savedSecond = await service.finish(second);
  const firstMetadata = savedFirst.path.replace(/\.mp4$/, '.json');
  const secondMetadata = savedSecond.path.replace(/\.mp4$/, '.json');
  denied.add(firstMetadata);
  denied.add(savedSecond.path);

  await assert.rejects(service.deleteMany([null]), /Select valid gameplay recording IDs to delete/);
  const result = await service.deleteMany([first.id, first.id, second.id, absent.id]);
  assert.deepEqual(result.deletedIds, [first.id]);
  assert.deepEqual(result.failed, [
    { id: absent.id, message: 'The gameplay recording was not found.' },
    { id: second.id, message: 'File is in use.' },
  ]);
  assert.deepEqual(result.recordings, [savedSecond]);
  assert.equal(result.cancelled, false);
  assert.match(result.warnings[0], /metadata could not be moved/);
  assert.deepEqual(confirmations, [{ ids: [first.id, second.id], multiple: true }]);
  assert.deepEqual(moves, [savedFirst.path, firstMetadata, savedSecond.path]);
  assert.deepEqual(updates.at(-1), [savedSecond]);
  await assert.rejects(access(savedFirst.path), { code: 'ENOENT' });
  await access(firstMetadata);
  await access(savedSecond.path);
  await access(secondMetadata);

  denied.delete(savedSecond.path);
  assert.deepEqual(await service.deleteOne(second.id), { deleted: true, warning: '' });
  assert.deepEqual(service.getRecordings(), []);
  await assert.rejects(access(secondMetadata), { code: 'ENOENT' });
});

test('deletion moves indexed recovered videos and preserves unrelated or malformed metadata', async (t) => {
  const { service: previous, recordingsDir } = await fixture(t);
  const orphan = await previous.prepare();
  const partial = await previous.prepare();
  await writeSyntheticVideo(orphan);
  await writeSyntheticVideo(partial);
  const finalPath = orphan.partialPath.replace(/\.partial\.mp4$/, '.mp4');
  await rename(orphan.partialPath, finalPath);
  const brokenMetadata = finalPath.replace(/\.mp4$/, '.json');
  const unrelatedMetadata = partial.partialPath.replace(/\.partial\.mp4$/, '.json');
  await writeFile(brokenMetadata, '{ malformed JSON');
  await writeFile(
    unrelatedMetadata,
    JSON.stringify({
      id: partial.id,
      path: partial.partialPath.replace(/\.partial\.mp4$/, '.mp4'),
      createdAt: new Date(recordingStartedAt).toISOString(),
      durationSeconds: 1,
    }),
  );
  const confirmations = [];
  const moves = [];
  const service = createGameplayRecordings({
    recordingsDir,
    ffmpegPath,
    confirmDelete: async (items, options) => {
      confirmations.push({ ids: items.map(({ id }) => id), ...options });
      return true;
    },
    trashItem: async (filename) => {
      moves.push(filename);
      await rm(filename);
    },
  });
  const live = await service.prepare();
  await writeSyntheticVideo(live);
  assert.equal((await service.refresh()).length, 2);

  await assert.rejects(service.deleteOne(live.id), /not found/);
  assert.deepEqual(await service.deleteOne(orphan.id), { deleted: true, warning: '' });
  assert.deepEqual(await service.deleteOne(partial.id), { deleted: true, warning: '' });
  assert.deepEqual(confirmations, [
    { ids: [orphan.id], multiple: false },
    { ids: [partial.id], multiple: false },
  ]);
  assert.deepEqual(moves, [finalPath, partial.partialPath]);
  assert.deepEqual(await service.refresh(), []);
  await access(live.partialPath);
  assert.equal(await readFile(brokenMetadata, 'utf8'), '{ malformed JSON');
  await access(unrelatedMetadata);
});

test('recording deletion waits for confirmation and rejects a replaced video', async (t) => {
  const dialog = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const moves = [];
  const { service } = await fixture(t, {
    confirmDelete: () => {
      dialog.resolve();
      return answer.promise;
    },
    trashItem: async (filename) => moves.push(filename),
  });
  const selected = await service.prepare();
  const next = await service.prepare();
  await writeSyntheticVideo(selected);
  await writeSyntheticVideo(next);
  const saved = await service.finish(selected);
  const failed = assert.rejects(service.deleteOne(selected.id), /recording file changed/);
  await dialog.promise;
  assert.deepEqual(await service.deleteOne(selected.id), { deleted: false });

  const finishing = service.finish(next);
  const refreshed = service.refresh();
  assert.deepEqual(service.getRecordings(), [saved]);
  await writeFile(saved.path, 'replacement file');
  answer.resolve(true);
  await failed;
  assert.deepEqual(moves, []);
  const completed = await finishing;
  assert.ok((await refreshed).some(({ id }) => id === completed.id));
  assert.equal(await readFile(saved.path, 'utf8'), 'replacement file');
});

test('a cancelled gameplay deletion leaves the library and files untouched', async (t) => {
  const { service } = await fixture(t, {
    confirmDelete: async () => false,
    trashItem: async () => assert.fail('Should not move files after cancellation.'),
  });
  const spec = await service.prepare();
  await writeSyntheticVideo(spec);
  const saved = await service.finish(spec);
  assert.deepEqual(await service.deleteOne(spec.id), { deleted: false });
  const result = await service.deleteMany([spec.id]);
  assert.equal(result.cancelled, true);
  assert.deepEqual(result.recordings, [saved]);
  await access(saved.path);
});
