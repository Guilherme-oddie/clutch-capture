import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createClipPlayback } from '../src/main/clip-playback.js';

const VIDEO_NAME = 'highlight-00000000-0000-4000-8000-000000000001.mp4';

async function fixture(t, content = '0123456789') {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'clutch-playback-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'clips');
  await mkdir(root);
  const clip = { id: 'clip / #1', path: path.join(root, VIDEO_NAME), root };
  await writeFile(clip.path, content);
  const entries = new Map([[clip.id, clip]]);
  const playback = createClipPlayback({ findClip: (id) => entries.get(id) });
  const url = playback.getUrl(clip.id);
  const handle = (init) => playback.handle(new Request(url, init));
  return { folder, clip, entries, playback, url, handle };
}

test('the playback URL identifies the clip and streams MP4 with byte range support', async (t) => {
  const { url, handle } = await fixture(t);
  assert.equal(url, 'clutch-clip://media/clip%20%2F%20%231');
  const full = await handle();
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('Content-Type'), 'video/mp4');
  assert.equal(full.headers.get('Content-Length'), '10');
  assert.equal(full.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(await full.text(), '0123456789');

  for (const [header, contents, range] of [
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=5-', '56789', 'bytes 5-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=-100', '0123456789', 'bytes 0-9/10'],
    ['bytes=8-100', '89', 'bytes 8-9/10'],
    ['bytes=9-9', '9', 'bytes 9-9/10'],
  ]) {
    const partial = await handle({ headers: { Range: header } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('Content-Range'), range);
    assert.equal(partial.headers.get('Content-Length'), String(contents.length));
    assert.equal(await partial.text(), contents);
  }
});

test('HEAD uses full file metadata and invalid or multiple ranges are rejected', async (t) => {
  const { handle } = await fixture(t);
  const head = await handle({ method: 'HEAD', headers: { Range: 'bytes=2-5' } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Length'), '10');
  assert.equal(head.body, null);

  for (const invalid of ['bytes=10-', 'bytes=7-2', 'bytes=-0', 'bytes=-', 'bytes=0-1,4-5']) {
    const response = await handle({ headers: { Range: invalid } });
    assert.equal(response.status, 416);
    assert.equal(response.headers.get('Content-Range'), 'bytes */10');
    assert.equal(response.body, null);
  }
  const post = await handle({ method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('Allow'), 'GET, HEAD');
});

test('only approved IDs and direct library files can be streamed', async (t) => {
  const { clip, folder, entries, playback, url, handle } = await fixture(t);
  assert.throws(() => playback.getUrl('unknown'), /clip was not found/);
  for (const unapproved of [
    'clutch-clip://media/unknown',
    'clutch-clip://media/%ZZ',
    'clutch-clip://other/clip%20%2F%20%231',
    `${url}?path=other.mp4`,
  ]) {
    assert.equal((await playback.handle(new Request(unapproved))).status, 404);
  }

  const outside = path.join(folder, VIDEO_NAME);
  await writeFile(outside, 'unapproved');
  entries.set(clip.id, { ...clip, path: outside });
  assert.throws(() => playback.getUrl(clip.id), /clip was not found/);
  assert.equal((await handle()).status, 404);

  entries.set(clip.id, clip);
  await rm(clip.path);
  assert.equal((await handle()).status, 404);
  await mkdir(clip.path);
  assert.equal((await handle()).status, 404);
});

test('local paths resolve for highlights, saved recordings and recovered partials', async (t) => {
  const { clip, entries, playback } = await fixture(t);
  assert.equal(await playback.getLocalPath(clip.id), await realpath(clip.path));
  const recordings = [
    ['00000000-0000-4000-8000-000000000002', '.mp4'],
    ['00000000-0000-4000-8000-000000000003', '.partial.mp4'],
  ];
  for (const [id, extension] of recordings) {
    const filename = path.join(clip.root, `recording-${id}${extension}`);
    await writeFile(filename, 'synthetic video');
    entries.set(id, { id, path: filename, root: clip.root });
    assert.equal(await playback.getLocalPath(id), await realpath(filename));
  }
});

test('local paths reject unknown, escaping, deleted and replaced entries', async (t) => {
  const { clip, folder, entries, playback } = await fixture(t);
  await assert.rejects(playback.getLocalPath('unknown'), /clip was not found/);
  await assert.rejects(playback.getLocalPath(clip.path), /clip was not found/);

  const outside = path.join(folder, VIDEO_NAME);
  await writeFile(outside, 'unapproved');
  const traversal = [clip.root, '..', VIDEO_NAME].join(path.sep);
  entries.set(clip.id, { ...clip, path: traversal });
  await assert.rejects(playback.getLocalPath(clip.id), /clip was not found/);

  entries.set(clip.id, clip);
  const resolving = playback.getLocalPath(clip.id);
  entries.delete(clip.id);
  await assert.rejects(resolving, /file is unavailable/);

  entries.set(clip.id, clip);
  await rm(clip.path);
  await assert.rejects(playback.getLocalPath(clip.id), /file is unavailable/);
  await mkdir(clip.path);
  await assert.rejects(playback.getLocalPath(clip.id), /file is unavailable/);
});

test('a symbolic link replacing an approved clip cannot be streamed or revealed', async (t) => {
  const { clip, folder, handle, playback } = await fixture(t);
  const outside = path.join(folder, VIDEO_NAME);
  await writeFile(outside, 'unapproved');
  await rm(clip.path);
  try {
    await symlink(outside, clip.path, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip('Windows did not permit creating a test symbolic link.');
    return;
  }
  assert.equal((await handle()).status, 404);
  await assert.rejects(playback.getLocalPath(clip.id), /file is unavailable/);
});

test('clients can cancel or abort streaming and then make a new range request', async (t) => {
  const { handle } = await fixture(t, Buffer.alloc(2 * 1024 * 1024, 7));
  const first = (await handle()).body.getReader();
  assert.equal((await first.read()).value[0], 7);
  await first.cancel();
  assert.equal((await first.read()).done, true);

  const controller = new AbortController();
  const second = (await handle({ signal: controller.signal })).body.getReader();
  assert.equal((await second.read()).value[0], 7);
  controller.abort();
  await assert.rejects(second.read(), { name: 'AbortError' });

  const partial = await handle({ headers: { Range: 'bytes=100-103' } });
  assert.equal(partial.status, 206);
  assert.deepEqual(await partial.bytes(), Uint8Array.of(7, 7, 7, 7));
});
