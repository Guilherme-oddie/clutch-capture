import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CaptureEngine, parseSegmentList } from '../src/main/capture-engine.js';

const require = createRequire(import.meta.url);
let ffmpegPath = process.env.FFMPEG_PATH;
try {
  ffmpegPath ||= require('ffmpeg-static');
} catch {
  /* Optional locally; required by the app. */
}

async function run(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { cwd, windowsHide: true, shell: false });
    let output = '';
    child.stdout.on('data', (data) => {
      output += data;
    });
    child.stderr.on('data', (data) => {
      output += data;
    });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve(output) : reject(new Error(output))));
  });
}

async function waitFor(predicate, description, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(50);
  }
  assert.fail(`Timed out waiting for ${description}.`);
}

async function makeVideo(root, seconds) {
  const sourcePath = path.join(root, 'source.webm');
  await run(
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=10',
      '-t',
      String(seconds),
      '-c:v',
      'libvpx',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-an',
      '-cluster_time_limit',
      '500',
      sourcePath,
    ],
    root,
  );
  return readFile(sourcePath);
}

test('segment lists accept closed timestamps and reject paths outside the recording', () => {
  assert.deepEqual(
    parseSegmentList(
      [
        'segment-000000001.mp4,2.021,4.021',
        '"segment-000000000.mp4",0,2.021',
        '../segment-000000002.mp4,4,6',
        'C:/other/segment-000000003.mp4,6,8',
        'segment-000000004.mp4,8,NaN',
        'segment-000000005.mp4,9,8',
        'segment-000000006.mp4,-1,0',
        'segment-000000007.mp4,10,',
      ].join('\n'),
    ),
    [
      { name: 'segment-000000000.mp4', start: 0, end: 2.021 },
      { name: 'segment-000000001.mp4', start: 2.021, end: 4.021 },
    ],
  );
});

test('inactive engines reject chunks and triggers and validate durations before starting', async () => {
  const engine = new CaptureEngine({ ffmpegPath, clipsDir: os.tmpdir(), tempDir: os.tmpdir() });
  assert.deepEqual(engine.getStatus(), { recording: false, bufferSeconds: 0, pendingCount: 0 });
  assert.throws(() => engine.trigger(), /Start recording/);
  await assert.rejects(engine.writeChunk(new Uint8Array([1])), /not accepting/);
  await assert.rejects(engine.start({ preSeconds: -1 }), /between 0 and 120/);
  await assert.rejects(engine.start({ preSeconds: 0, postSeconds: 0 }), /greater than zero/);
  await assert.rejects(engine.start({ fps: 45 }), /30 or 60 FPS/);
  await engine.stop();
});

test('failed encoder startup reports an error and removes only its own session directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-startup-'));
  const errors = [];
  try {
    const engine = new CaptureEngine({
      ffmpegPath: path.join(root, 'missing-ffmpeg.exe'),
      clipsDir: path.join(root, 'clips'),
      tempDir: path.join(root, 'buffer'),
      onError: (error) => errors.push(error),
    });
    await assert.rejects(engine.start({ game: 'dota2' }), /ENOENT/);
    assert.equal(errors.length, 1);
    assert.equal(engine.getStatus().recording, false);
    assert.deepEqual(await readdir(path.join(root, 'buffer')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const withAudio of [false, true]) {
  test(
    `real WebM chunks become a decodable, persisted MP4 ${withAudio ? 'with audio' : 'without audio'}`,
    {
      skip: !ffmpegPath,
      timeout: 90000,
    },
    async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'clutch capture test '));
      const clips = [];
      const errors = [];
      let clock = 1700000000000;
      const engine = new CaptureEngine({
        ffmpegPath,
        clipsDir: path.join(root, 'saved clips'),
        tempDir: path.join(root, 'temp buffer'),
        onClip: (clip) => clips.push(clip),
        onError: (error) => errors.push(error),
        now: () => clock,
      });
      try {
        const sourcePath = path.join(root, 'source.webm');
        await run(
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            'testsrc2=size=160x90:rate=10',
            ...(withAudio ? ['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000'] : []),
            '-t',
            '8',
            '-c:v',
            'libvpx',
            '-deadline',
            'realtime',
            '-cpu-used',
            '8',
            ...(withAudio ? ['-c:a', 'libopus'] : ['-an']),
            sourcePath,
          ],
          root,
        );
        await engine.start({
          game: 'dota2',
          preSeconds: 2,
          postSeconds: 2,
          fps: 30,
          systemAudioEnabled: true,
          micEnabled: true,
        });
        await assert.rejects(engine.start(), /already active/);
        const source = await readFile(sourcePath);
        // The first piece is deliberately smaller than the WebM header. Later
        // pieces are arbitrary byte boundaries, as MediaRecorder chunks can be.
        await engine.writeChunk(source.subarray(0, 7));
        const writes = [];
        for (let offset = 7; offset < source.length; offset += 8191) {
          writes.push(engine.writeChunk(source.subarray(offset, offset + 8191)));
        }
        await Promise.all(writes);
        clock += 7500;
        engine.trigger({
          id: '../../untrusted-event-id',
          label: 'Double kill',
          timestamp: clock - 2500,
        });
        engine.trigger({ id: 'end-of-session', label: 'Final play', timestamp: clock });
        await Promise.all([engine.stop(), engine.stop()]);
        assert.deepEqual(
          errors.map((error) => error.message),
          [],
        );
        assert.equal(clips.length, 2);
        assert.equal(clips[0].game, 'dota2');
        const fullClip = clips.find((clip) => clip.id === '../../untrusted-event-id');
        const partialClip = clips.find((clip) => clip.id === 'end-of-session');
        assert.ok(fullClip.durationSeconds >= 3.8 && fullClip.durationSeconds <= 4.1);
        assert.ok(partialClip.durationSeconds >= 2.4 && partialClip.durationSeconds <= 2.7);
        for (const clip of clips) {
          assert.equal(path.dirname(clip.path), path.join(root, 'saved clips'));
          const metadata = JSON.parse(await readFile(clip.path.replace(/\.mp4$/, '.json'), 'utf8'));
          assert.deepEqual(metadata, clip);
          const decoded = await run(['-hide_banner', '-i', clip.path, '-f', 'null', '-'], root);
          assert.match(decoded, /Video: h264/);
          assert.equal(/Audio: aac/.test(decoded), withAudio);
        }
        assert.deepEqual(await readdir(path.join(root, 'temp buffer')), []);
        assert.deepEqual(engine.getStatus(), {
          recording: false,
          bufferSeconds: 0,
          pendingCount: 0,
        });
        await assert.rejects(engine.writeChunk(new Uint8Array([1])), /not accepting/);
      } finally {
        await engine.stop();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}

test(
  'a closed live CSV segment releases a highlight before the recorder stops',
  {
    skip: !ffmpegPath,
    timeout: 30000,
  },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch live highlight '));
    const clips = [];
    const errors = [];
    let clock = 1700000000000;
    const tempDir = path.join(root, 'buffer');
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir: path.join(root, 'clips'),
      tempDir,
      now: () => clock,
      onClip: (clip) => clips.push({ clip, recording: engine.getStatus().recording }),
      onError: (error) => errors.push(error.message),
    });
    try {
      // Continue beyond the requested end (9 s) so the segment containing it can
      // close naturally at its next keyframe, without EOF finalizing that file.
      const source = await makeVideo(root, 12);
      await engine.start({ game: 'dota2', preSeconds: 2, postSeconds: 2, fps: 30 });
      clock += 7000;
      engine.trigger({ id: 'live-double-kill', label: 'Double kill', timestamp: clock });

      // Feed only the beginning first. Waiting for an actual segment confirms
      // FFmpeg has parsed the stream without receiving EOF on its input pipe.
      const split = Math.floor(source.length * 0.55);
      await engine.writeChunk(source.subarray(0, split));
      await waitFor(() => engine.getStatus().bufferSeconds > 0, 'the first closed live segment');
      const [runDirectory] = await readdir(tempDir);
      const listPath = path.join(tempDir, runDirectory, 'segments.csv');
      const earlyList = parseSegmentList(await readFile(listPath, 'utf8'));
      assert.ok(earlyList.length > 0);
      assert.ok(earlyList.at(-1).end < 9, 'the post-event window has not reached a closed segment');
      assert.equal(engine.getStatus().pendingCount, 1);
      assert.equal(clips.length, 0);

      await engine.writeChunk(source.subarray(split));
      await waitFor(() => clips.length === 1 || errors.length, 'a highlight while recording');
      assert.deepEqual(errors, []);
      assert.equal(clips[0].recording, true);
      assert.equal(engine.getStatus().recording, true);
      assert.equal(clips[0].clip.durationSeconds, 4);
      const closed = parseSegmentList(await readFile(listPath, 'utf8'));
      assert.ok(closed.at(-1).end >= 9, 'the full requested window is closed in the live CSV');
      const decoded = await run(
        ['-hide_banner', '-i', clips[0].clip.path, '-f', 'null', '-'],
        root,
      );
      assert.match(decoded, /Video: h264/);
      const metadata = JSON.parse(
        await readFile(clips[0].clip.path.replace(/\.mp4$/, '.json'), 'utf8'),
      );
      assert.deepEqual(metadata, clips[0].clip);
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  'a longer live session prunes old MP4 segments and still exports its recent window',
  {
    skip: !ffmpegPath,
    timeout: 30000,
  },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch live retention '));
    const clips = [];
    const errors = [];
    const tempDir = path.join(root, 'buffer');
    let clock = 1700000000000;
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir: path.join(root, 'clips'),
      tempDir,
      now: () => clock,
      onClip: (clip) => clips.push(clip),
      onError: (error) => errors.push(error.message),
    });
    try {
      const source = await makeVideo(root, 48);
      await engine.start({ game: 'cs2', preSeconds: 2, postSeconds: 2, fps: 30 });
      await engine.writeChunk(source);
      const [runDirectory] = await readdir(tempDir);
      const runPath = path.join(tempDir, runDirectory);
      let closed = [];
      let retained = [];
      await waitFor(async () => {
        let csv;
        try {
          csv = await readFile(path.join(runPath, 'segments.csv'), 'utf8');
        } catch (error) {
          if (error.code === 'ENOENT') return false;
          throw error;
        }
        closed = parseSegmentList(csv);
        retained = (await readdir(runPath)).filter((name) => /^segment-\d{9}\.mp4$/.test(name));
        return closed.length >= 22 && retained.length <= 9;
      }, 'old video segments to leave the rolling buffer');

      assert.equal(engine.getStatus().recording, true);
      assert.ok(
        closed.length > retained.length + 10,
        'the session has passed several complete buffer windows',
      );
      assert.ok(!retained.includes(closed[0].name), 'the oldest closed file has been removed');
      // Inspect multiple natural 500 ms polls while FFmpeg's CSV continues to
      // mention deleted files. This catches stale-list retention regressions.
      for (let tick = 0; tick < 3; tick += 1) {
        await delay(550);
        const names = (await readdir(runPath)).filter((name) => /^segment-\d{9}\.mp4$/.test(name));
        assert.ok(names.length <= 9, 'retention remains bounded on later polls');
        assert.ok(!names.includes(closed[0].name));
      }

      clock += 44000;
      engine.trigger({ id: 'late-clutch', label: 'Clutch', timestamp: clock });
      await waitFor(() => clips.length === 1 || errors.length, 'a recent highlight after pruning');
      assert.deepEqual(errors, []);
      assert.equal(engine.getStatus().recording, true);
      assert.equal(clips[0].durationSeconds, 4);
      const decoded = await run(['-hide_banner', '-i', clips[0].path, '-f', 'null', '-'], root);
      assert.match(decoded, /Video: h264/);
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);
