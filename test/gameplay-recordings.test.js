import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  access,
  mkdtemp,
  readFile,
  readdir,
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

async function fixture(t) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'clutch-gameplay-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const recordingsDir = path.join(parent, 'recordings');
  const updates = [];
  const service = createGameplayRecordings({
    recordingsDir,
    ffmpegPath,
    onChange: (items) => updates.push(items),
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
  assert.deepEqual(await service.refresh(), []);
  await rm(sidecar);
  assert.equal((await service.finish(spec)).id, spec.id);
});
