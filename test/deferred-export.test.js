import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CaptureEngine } from '../src/main/capture-engine.js';
import { GameEventDetector } from '../src/core/game-events.js';
import { HIGHLIGHT_QUEUE_FULL } from '../src/main/highlight-errors.js';

const require = createRequire(import.meta.url);
const ffmpegPath = process.env.FFMPEG_PATH || require('ffmpeg-static');
const scratch = path.resolve('work/background-efficiency/test-temp');
const segment = (index) => ({
  name: `segment-${String(index).padStart(9, '0')}.mp4`,
  start: index * 2,
  end: index * 2 + 2,
  users: 0,
});
const csv = (records) =>
  records.map((value) => `${value.name},${value.start},${value.end}`).join('\n');

async function directory(t) {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, 'deferred-export-'));
  t.after(async () => {
    assert.equal(path.dirname(root), scratch, 'cleanup stays within this test workspace');
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function model(t, { exportTiming = 'after-capture', count = 100 } = {}) {
  const root = await directory(t);
  let clock = 0;
  let active = 0;
  let peak = 0;
  const exported = [];
  const errors = [];
  const engine = new CaptureEngine({
    ffmpegPath,
    clipsDir: path.join(root, 'clips'),
    tempDir: path.join(root, 'buffer'),
    now: () => clock,
    onError: (error) => errors.push(error),
  });
  const session = {
    runDir: root,
    game: 'cs2',
    startedAt: 0,
    preSeconds: 2,
    postSeconds: 1,
    recording: true,
    accepting: true,
    stopping: false,
    finalizing: false,
    prunedThrough: -1,
    segments: new Map(
      Array.from({ length: count }, (_, index) => {
        const record = segment(index);
        return [record.name, record];
      }),
    ),
    pending: new Map(),
    groups: new Map(),
    exports: new Set(),
    ...(exportTiming === undefined ? {} : { exportTiming }),
  };
  engine.session = session;
  engine.exportClip = async (_session, pending, selected, start, end) => {
    active++;
    peak = Math.max(peak, active);
    exported.push({ ...pending, selected: selected.map((value) => value.name), start, end });
    await delay(1);
    active--;
  };
  const flush = async () => {
    while (session.exports.size) await Promise.allSettled([...session.exports]);
  };
  t.after(flush);
  return {
    root,
    engine,
    session,
    exported,
    errors,
    flush,
    at: (time) => {
      clock = time;
    },
    peak: () => peak,
    trigger: (time, event = {}) => {
      clock = time;
      return engine.trigger({ game: 'cs2', timestamp: time, ...event });
    },
    finish: async () => {
      session.stopping = true;
      session.recording = false;
      session.finalizing = true;
      engine.processPending(session);
      await flush();
    },
  };
}

test('export timing is validated before filesystem or encoder work', async (t) => {
  const root = await directory(t);
  const engine = new CaptureEngine({
    ffmpegPath: 'must-not-launch.exe',
    clipsDir: root,
    tempDir: root,
  });
  for (const exportTiming of ['later', '', null, 1, true]) {
    await assert.rejects(engine.start({ exportTiming }), /Invalid export timing/);
    assert.equal(engine.isBusy(), false);
  }
});

test('deferred highlights stay queued during capture and drain one at a time after it ends', async (t) => {
  const m = await model(t);
  for (let index = 0; index < 12; index++) {
    m.trigger(10_000 + index * 1000, {
      id: `knife-${index}`,
      type: 'knife-kill-candidate',
      label: 'Possible knife kill',
    });
  }
  assert.equal(m.exported.length, 0);
  assert.equal(m.engine.getStatus().exportTiming, 'after-capture');
  assert.equal(m.engine.getStatus().deferredCount, 12);
  assert.equal(m.engine.getStatus().pendingCount, 12);
  assert.throws(
    () => m.trigger(30_000),
    (error) => error.code === HIGHLIGHT_QUEUE_FULL && /Stop capture/i.test(error.message),
  );
  m.session.stopping = true;
  m.engine.processPending(m.session);
  assert.equal(m.exported.length, 0, 'wait for the input muxer to finish, even after stop begins');
  await m.finish();
  assert.equal(m.exported.length, 12);
  assert.equal(m.peak(), 1);
  assert.equal(m.engine.getStatus().pendingCount, 0);
  assert.equal(m.engine.getStatus().deferredCount, 0);
  assert.deepEqual(m.errors, []);
});

test('live remains the default scheduling path with immediate closed highlights', async (t) => {
  const m = await model(t, { exportTiming: 'live' });
  delete m.session.exportTiming;
  m.trigger(20_000, { id: 'live', sequenceClosed: true });
  assert.equal(m.exported.length, 1);
  assert.equal(m.engine.getStatus().exportTiming, 'live');
  assert.equal(m.engine.getStatus().deferredCount, 0);
  await m.flush();
});

test('deferred CS2 tiers coalesce while knife candidates remain independent and snapshots deduplicate', async (t) => {
  const m = await model(t);
  const local = '76561198000000001';
  const detector = new GameEventDetector({
    game: 'cs2',
    now: () => m.engine.now(),
    onSequenceClosed: (event) => m.engine.closeSequence(event),
  });
  const snapshot = (kills, phase = 'live') => ({
    provider: { appid: 730, steamid: local, timestamp: m.engine.now() / 1000 },
    map: { name: 'de_dust2', round: 2, phase: 'live' },
    round: { phase },
    player: {
      steamid: local,
      activity: 'playing',
      state: { round_kills: kills },
      weapons: { weapon_0: { name: 'weapon_knife', type: 'Knife', state: 'active' } },
    },
  });
  const feed = (time, kills, phase) => {
    m.at(time);
    const events = detector.ingest(snapshot(kills, phase));
    for (const event of events) m.engine.trigger(event);
    return events;
  };
  feed(0, 0);
  feed(20_000, 2);
  const upgraded = feed(21_000, 3);
  assert.deepEqual(
    upgraded.map((event) => event.type),
    ['triple-kill', 'knife-kill-candidate'],
  );
  assert.deepEqual(feed(21_000, 3), []);
  feed(23_000, 5, 'over');
  await Promise.resolve();
  assert.equal(m.exported.length, 0);
  assert.equal(m.session.pending.size, 2);
  await m.finish();
  assert.deepEqual(
    m.exported.map((event) => event.label),
    ['Ace', 'Possible knife kill'],
  );
  assert.equal(m.exported[0].tier, 5);
  assert.equal(m.exported[1].groupKey, null);
  assert.equal(m.peak(), 1);
});

test('deferred pruning keeps only queued windows, the recent buffer and in-use export segments', async (t) => {
  const m = await model(t, { count: 400 });
  const records = [...m.session.segments.values()];
  for (const record of records)
    await writeFile(path.join(m.root, record.name), 'synthetic segment fixture');
  await writeFile(path.join(m.root, 'segments.csv'), csv(records));
  m.trigger(20_000, { id: 'old-knife' });
  m.trigger(220_000, { id: 'later-knife' });
  m.session.segments.get(segment(200).name).users = 1;
  await m.engine.refreshSegments(m.session);
  const retained = () => [...m.session.segments.keys()];
  for (const index of [9, 10, 109, 110, 200, 399])
    assert.ok(retained().includes(segment(index).name), `required segment ${index}`);
  for (const index of [0, 50, 100, 300])
    assert.equal(retained().includes(segment(index).name), false, `gap segment ${index}`);
  assert.ok(retained().length < 20, 'old queued plays must not retain the intervening match');
  assert.equal(
    m.session.prunedThrough,
    -1,
    'a scalar time boundary cannot describe selectively deleted gaps',
  );
  const first = [...retained()].sort();
  await m.engine.refreshSegments(m.session);
  assert.deepEqual([...retained()].sort(), first, 'an old CSV cannot resurrect deleted gap files');
  const fresh = [segment(400), segment(401)];
  for (const record of fresh)
    await writeFile(path.join(m.root, record.name), 'new synthetic segment fixture');
  await writeFile(path.join(m.root, 'segments.csv'), csv([...records, ...fresh].slice(-256)));
  await m.engine.refreshSegments(m.session);
  assert.ok(
    m.session.segments.has(segment(9).name),
    'a pinned old play survives the rolling 256-entry CSV',
  );
  assert.ok(m.session.segments.has(segment(401).name), 'new closed segments are still discovered');
  assert.equal(m.exported.length, 0);
});

test('deferred exports reject a missing internal timeline instead of concatenating deleted gaps', async (t) => {
  const m = await model(t, { count: 0 });
  m.session.preSeconds = 3;
  m.session.postSeconds = 3;
  for (const index of [0, 3]) m.session.segments.set(segment(index).name, segment(index));
  m.trigger(4000, { id: 'missing-middle' });
  await m.finish();
  assert.equal(m.exported.length, 0);
  assert.equal(m.errors.length, 1);
  assert.match(m.errors[0].message, /continuous buffered video/i);
  assert.equal(m.session.pending.size, 0);
});

test('deferred windows reject deleted boundary files but allow natural VFR gaps in adjacent segments', async (t) => {
  for (const timestamp of [2500, 5500]) {
    const m = await model(t, { count: 0 });
    m.session.preSeconds = 1;
    m.session.postSeconds = 1;
    for (const index of [0, 3]) m.session.segments.set(segment(index).name, segment(index));
    m.trigger(timestamp, { id: 'missing-boundary' });
    await m.finish();
    assert.equal(m.exported.length, 0);
    assert.match(m.errors[0]?.message || '', /continuous buffered video/i);
  }
  const m = await model(t, { count: 4 });
  m.session.preSeconds = 1;
  m.session.postSeconds = 1;
  for (const record of m.session.segments.values()) record.end -= 0.033333;
  m.trigger(3000, { id: 'valid-vfr' });
  await m.finish();
  assert.equal(m.exported.length, 1);
  assert.deepEqual(m.errors, []);
});

test('deferred pruning preserves real VFR boundary neighbors independently of another old pinned clip', async (t) => {
  for (const edge of ['start', 'end']) {
    for (const oldClip of [false, true]) {
      const m = await model(t);
      m.session.preSeconds = 1;
      m.session.postSeconds = edge === 'start' ? 0.52 : 0.48;
      for (const record of m.session.segments.values()) {
        record.end -= 1 / 30;
        await writeFile(path.join(m.root, record.name), 'synthetic VFR segment');
      }
      if (oldClip) m.trigger(1000, { id: 'unrelated-old-play' });
      m.trigger(edge === 'start' ? 20_980 : 19_500, { id: 'vfr-boundary-play' });
      const expected = edge === 'start' ? [9, 10, 11] : [8, 9, 10];
      await m.engine.pruneSegments(m.session);
      for (const index of expected) {
        assert.ok(
          m.session.segments.has(segment(index).name),
          `${edge} boundary neighbor ${index} must survive pruning`,
        );
        assert.equal(
          await readFile(path.join(m.root, segment(index).name), 'utf8'),
          'synthetic VFR segment',
        );
      }
      await m.engine.pruneSegments(m.session);
      await m.finish();
      assert.equal(m.exported.length, oldClip ? 2 : 1);
      assert.deepEqual(m.errors, []);
      const clip = m.exported.find((value) => value.id === 'vfr-boundary-play');
      assert.deepEqual(
        clip.selected,
        [segment(edge === 'start' ? 10 : 9).name],
        'retention-only neighbors are not added to the exported window',
      );
      assert.ok(Math.abs(clip.start - (edge === 'start' ? 19.98 : 18.5)) < 0.000001);
      assert.ok(Math.abs(clip.end - (edge === 'start' ? 21.5 : 19.98)) < 0.000001);
      await m.engine.pruneSegments(m.session);
      for (const index of expected)
        assert.equal(
          m.session.segments.has(segment(index).name),
          false,
          'finished jobs release their old boundary neighbors',
        );
    }
  }
});

test('upgrading a held round releases its old interval and retains the new recent window', async (t) => {
  const m = await model(t);
  for (const record of m.session.segments.values())
    await writeFile(path.join(m.root, record.name), 'synthetic segment');
  m.trigger(20_000, {
    id: 'double',
    type: 'double-kill',
    sequenceId: 'round',
    label: 'Double kill',
  });
  await m.engine.pruneSegments(m.session);
  assert.ok(m.session.segments.has(segment(9).name));
  m.trigger(198_000, {
    id: 'triple',
    type: 'triple-kill',
    sequenceId: 'round',
    label: 'Triple kill',
  });
  await m.engine.pruneSegments(m.session);
  assert.equal(m.session.segments.has(segment(9).name), false);
  assert.ok(m.session.segments.has(segment(98).name));
  await m.finish();
  assert.equal(m.exported.length, 1);
  assert.equal(m.exported[0].label, 'Triple kill');
  assert.equal(m.exported[0].start, 196);
  assert.equal(m.exported[0].end, 199);
});

test('input-close waiters settle after failed startup and cancelled encoder preparation', async (t) => {
  const root = await directory(t);
  for (const cancelled of [false, true]) {
    const engine = new CaptureEngine({
      ffmpegPath: path.join(root, 'must-not-exist.exe'),
      clipsDir: path.join(root, 'clips'),
      tempDir: path.join(root, 'buffer'),
    });
    let prepareStarted = false;
    let finishPrepare;
    if (cancelled)
      engine.prepareEncoder = () => {
        prepareStarted = true;
        return new Promise((resolve) => {
          finishPrepare = resolve;
        });
      };
    const starting = engine.start({ videoEncoder: 'software', exportTiming: 'after-capture' });
    const rejected = assert.rejects(starting, cancelled ? { name: 'AbortError' } : /ENOENT/);
    let inputClosed = false;
    const closed = engine.waitForInputClosed().then(() => {
      inputClosed = true;
    });
    if (cancelled) {
      await waitFor(() => prepareStarted, 'the cancelled encoder preparation');
      const stopping = engine.stop();
      assert.equal(inputClosed, false);
      finishPrepare({ name: 'libx264', reason: '' });
      await stopping;
    }
    await Promise.all([rejected, closed]);
    assert.equal(inputClosed, true);
    assert.equal(engine.isBusy(), false);
    await engine.waitForInputClosed();
  }
});

async function waitFor(predicate, description, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(25);
  }
  assert.fail(`Timed out waiting for ${description}.`);
}

function run(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      [
        '-nostdin',
        '-threads',
        '2',
        '-filter_threads',
        '2',
        '-filter_complex_threads',
        '2',
        ...args,
      ],
      { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '',
      stderr = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.stdout.on('data', (value) => {
      stdout += value;
    });
    child.stderr.on('data', (value) => {
      stderr += value;
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`Synthetic FFmpeg failed (${code}): ${stderr}`));
    });
  });
}

test(
  'software FFmpeg preserves video/audio frames, PTS and metadata in live and deferred exports, including input failure recovery',
  { timeout: 45_000 },
  async (t) => {
    const root = await directory(t);
    const sourcePath = path.join(root, 'synthetic.mp4');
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
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=880:sample_rate=48000',
        '-t',
        '28',
        '-vf',
        "select='not(mod(n,2))+not(mod(n,5))'",
        '-fps_mode',
        'vfr',
        '-c:v',
        'libx264',
        '-threads:v',
        '2',
        '-preset',
        'ultrafast',
        '-crf',
        '23',
        '-g',
        '20',
        '-keyint_min',
        '20',
        '-sc_threshold',
        '0',
        '-force_key_frames',
        'expr:gte(t,n_forced*2)',
        '-bf',
        '0',
        '-c:a',
        'aac',
        '-threads:a',
        '2',
        '-b:a',
        '96k',
        '-movflags',
        '+empty_moov+default_base_moof+frag_keyframe',
        sourcePath,
      ],
      root,
    );
    const source = await readFile(sourcePath);
    const outputs = new Map();
    for (const scenario of ['live-default', 'after-capture', 'failed-write']) {
      const deferred = scenario !== 'live-default';
      const location = path.join(root, scenario);
      const clips = [],
        errors = [];
      let clock = 1_700_000_000_000;
      const startedAt = clock;
      const engine = new CaptureEngine({
        ffmpegPath,
        clipsDir: path.join(location, 'clips'),
        tempDir: path.join(location, 'buffer'),
        now: () => clock,
        onClip: (clip) => clips.push(clip),
        onError: (error) => errors.push(error),
      });
      let releaseExport;
      let exportStarts = 0;
      const held = new Promise((resolve) => {
        releaseExport = resolve;
      });
      const originalExport = engine.exportClip.bind(engine);
      engine.exportClip = async (...args) => {
        exportStarts++;
        if (deferred && exportStarts === 1) await held;
        return originalExport(...args);
      };
      try {
        const started = await engine.start({
          game: 'cs2',
          preSeconds: 2,
          postSeconds: 1,
          fps: 30,
          recordingFormat: 'mp4-h264',
          videoEncoder: 'software',
          ...(deferred ? { exportTiming: 'after-capture' } : {}),
        });
        assert.equal(started.exportTiming, deferred ? 'after-capture' : 'live');
        assert.equal(started.encoding.exportEncoder, 'libx264');
        clock = startedAt + 3250;
        engine.trigger({
          id: 'knife',
          game: 'cs2',
          type: 'knife-kill-candidate',
          label: 'Possible knife kill',
          timestamp: clock,
          sequenceClosed: true,
        });
        clock = startedAt + 18_500;
        engine.trigger({
          id: 'double',
          game: 'cs2',
          type: 'double-kill',
          label: 'Double kill',
          sequenceId: 'round',
          timestamp: clock,
        });
        clock = startedAt + 19_500;
        engine.trigger({
          id: 'triple',
          game: 'cs2',
          type: 'triple-kill',
          label: 'Triple kill',
          sequenceId: 'round',
          timestamp: clock,
        });
        engine.closeSequence({ game: 'cs2', sequenceId: 'round', reason: 'round-ended' });
        await engine.writeChunk(source.subarray(0, 7));
        for (let offset = 7; offset < source.length; offset += 8191)
          await engine.writeChunk(source.subarray(offset, offset + 8191));
        await waitFor(
          () =>
            [...engine.session.segments.values()].some((value) => value.end >= 25.9) ||
            errors.length,
          'the closed synthetic media timeline',
        );
        assert.deepEqual(errors, []);
        if (deferred) {
          // The final segment is visible before its refresh finishes pruning.
          await engine.session.pollPromise;
          assert.equal(exportStarts, 0);
          assert.equal(clips.length, 0);
          assert.equal(engine.getStatus().deferredCount, 2);
          assert.equal(
            engine.session.segments.has(segment(4).name),
            false,
            'a real gap between the old play and rolling tail was pruned',
          );
        } else await waitFor(() => clips.length === 2 || errors.length, 'the default live exports');
        let stopDone = false;
        const closed = engine.waitForInputClosed();
        if (scenario === 'failed-write') {
          engine.session.writeTail = Promise.reject(
            new Error('Synthetic accepted input write failed.'),
          );
        }
        const stopping = engine.stop().then(() => {
          stopDone = true;
        });
        await closed;
        assert.equal(
          engine.getStatus().recording,
          false,
          'the input barrier settles only after recording ends',
        );
        if (deferred) {
          await waitFor(() => exportStarts === 1, 'the first held deferred export');
          assert.equal(stopDone, false, 'input release does not await or cancel conversion');
          assert.equal(
            engine.isBusy(),
            true,
            'a new capture stays blocked until the queued clips finish',
          );
        }
        releaseExport();
        await stopping;
        if (scenario === 'failed-write')
          assert.match(errors[0]?.message || '', /Synthetic accepted input write failed/);
        else assert.deepEqual(errors, []);
        assert.equal(
          clips.length,
          2,
          'both accepted windows survive input failure when their closed segments remain valid',
        );
        assert.equal(exportStarts, 2);
        assert.equal(engine.isBusy(), false);
        assert.equal(engine.getStatus().deferredCount, 0);
        assert.equal(
          'exportTiming' in engine.getStatus(),
          false,
          'idle status does not replace the saved preference',
        );
        const evidence = [];
        for (const clip of clips) {
          assert.equal(clip.durationSeconds, 3);
          const metadata = JSON.parse(await readFile(clip.path.replace(/\.mp4$/, '.json'), 'utf8'));
          assert.deepEqual(metadata, clip);
          const decoded = await run(
            [
              '-hide_banner',
              '-i',
              clip.path,
              '-map',
              '0:v:0',
              '-map',
              '0:a:0',
              '-c:v',
              'rawvideo',
              '-threads:v',
              '2',
              '-c:a',
              'pcm_s16le',
              '-threads:a',
              '2',
              '-f',
              'framehash',
              '-',
            ],
            root,
          );
          const input = decoded.stderr.split('Output #')[0];
          assert.match(input, /Video: h264[^\r\n]*160x90/);
          assert.match(input, /Audio: aac/);
          assert.match(input, /Duration: 00:00:03\.[0-2]\d/);
          const frames = decoded.stdout.split('\n').filter((line) => line && !line.startsWith('#'));
          const video = frames.filter((line) => line.startsWith('0,'));
          const audio = frames.filter((line) => line.startsWith('1,'));
          assert.ok(
            video.length >= 17 && video.length <= 19,
            'the VFR cadence is preserved without frame duplication',
          );
          assert.ok(audio.length > 100);
          assert.ok(
            new Set(video.map((line) => line.split(',').at(-1).trim())).size > 5,
            'decoded video contains movement',
          );
          assert.ok(
            new Set(audio.map((line) => line.split(',').at(-1).trim())).size > 5,
            'decoded audio contains the synthetic tone',
          );
          const { path: clipPath, ...comparable } = clip;
          evidence.push({ metadata: comparable, frames });
        }
        outputs.set(
          scenario,
          evidence.sort((a, b) => a.metadata.id.localeCompare(b.metadata.id)),
        );
        assert.deepEqual(await readdir(path.join(location, 'buffer')), []);
      } finally {
        releaseExport();
        await engine.stop();
      }
    }
    assert.deepEqual(
      outputs.get('after-capture'),
      outputs.get('live-default'),
      'deferred timing preserves the exact decoded video/audio hashes, PTS, durations and metadata',
    );
    assert.deepEqual(
      outputs.get('failed-write'),
      outputs.get('live-default'),
      'valid closed intervals survive a rejected final write with the same media',
    );
  },
);
