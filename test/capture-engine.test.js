import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CaptureEngine, parseSegmentList } from '../src/main/capture-engine.js';
import { scanClips } from '../src/main/clip-library.js';
import { inspectQuickCapture } from '../src/main/quick-capture-metrics.js';
import { GameEventDetector } from '../src/core/game-events.js';
import { selectVideoEncoder } from '../src/main/video-encoder.js';
import {
  createHighlightErrorReporter,
  HIGHLIGHT_QUEUE_FULL,
} from '../src/main/highlight-errors.js';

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

function mp4BoxTypes(bytes) {
  const types = [];
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length, 'complete top-level MP4 box');
    types.push(bytes.toString('ascii', offset + 4, offset + 8));
    offset += size;
  }
  return types;
}

// Exercise grouping and scheduling with a closed media timeline, without any
// devices or encoder process. Real FFmpeg coverage below checks the saved file.
function schedulingEngine(game = 'dota2') {
  let clock = 0;
  let activeExports = 0;
  let peakExports = 0;
  const exported = [];
  const errors = [];
  const engine = new CaptureEngine({
    ffmpegPath,
    clipsDir: os.tmpdir(),
    tempDir: os.tmpdir(),
    now: () => clock,
    onError: (error) => errors.push(error.message),
  });
  const newSession = () => ({
    game,
    startedAt: 0,
    preSeconds: 20,
    postSeconds: 10,
    accepting: true,
    recording: true,
    pending: new Map(),
    groups: new Map(),
    exports: new Set(),
    finalizing: false,
    segments: new Map(
      Array.from({ length: 100 }, (_, index) => {
        const name = `segment-${String(index).padStart(9, '0')}.mp4`;
        return [name, { name, start: index * 2, end: index * 2 + 2, users: 0 }];
      }),
    ),
  });
  engine.session = newSession();
  engine.exportClip = async (_session, pending, _segments, start, end) => {
    activeExports++;
    peakExports = Math.max(peakExports, activeExports);
    exported.push({ ...pending, start, end });
    await delay(1);
    activeExports--;
  };
  return {
    engine,
    exported,
    errors,
    at: (time) => {
      clock = time;
    },
    trigger: (time, event) => {
      clock = time;
      return engine.trigger({ timestamp: time, game, ...event });
    },
    poll: () => engine.processPending(engine.session),
    resetSession: () => {
      engine.session = newSession();
    },
    peakExports: () => peakExports,
    flush: async () => {
      await Promise.resolve();
      while (engine.session.exports.size) await Promise.all([...engine.session.exports]);
    },
  };
}

function tier(sequenceId, type, label) {
  return { id: `${sequenceId}-${type}`, sequenceId, type, label };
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
  assert.deepEqual(engine.getStatus(), {
    recording: false,
    bufferSeconds: 0,
    pendingCount: 0,
    deferredCount: 0,
  });
  assert.throws(() => engine.trigger(), /Start recording/);
  await assert.rejects(engine.writeChunk(new Uint8Array([1])), /not accepting/);
  await assert.rejects(engine.start({ preSeconds: -1 }), /between 0 and 120/);
  await assert.rejects(engine.start({ preSeconds: 0, postSeconds: 0 }), /greater than zero/);
  await assert.rejects(engine.start({ fps: 45 }), /30 or 60 FPS/);
  await assert.rejects(engine.start({ recordingFormat: 'raw' }), /Invalid recording format/);
  await assert.rejects(engine.start({ videoEncoder: 'turbo' }), /Invalid video encoder preference/);
  await assert.rejects(
    engine.start({ recordingStartedAt: 'yesterday' }),
    /Invalid recorder start timestamp/,
  );
  await assert.rejects(
    engine.start({ recordingStartedAt: Date.now() - 31_000 }),
    /Invalid recorder start timestamp/,
  );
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

test('stop during an unresolved encoder probe cancels startup before any encoder can spawn', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-cancelled-probe-'));
  const executable = path.join(root, 'never-spawn-this-ffmpeg.exe');
  let resolveProbe;
  let probeStarted = false;
  const selection = selectVideoEncoder(executable, {
    probe: () => {
      probeStarted = true;
      return new Promise((resolve) => {
        resolveProbe = resolve;
      });
    },
  });
  const errors = [];
  const engine = new CaptureEngine({
    ffmpegPath: executable,
    clipsDir: path.join(root, 'clips'),
    tempDir: path.join(root, 'buffer'),
    onError: (error) => errors.push(error),
  });
  try {
    const starting = engine.start({ game: 'dota2' });
    const rejected = assert.rejects(starting, { name: 'AbortError' });
    await waitFor(() => probeStarted, 'the deferred encoder probe');
    const stopping = engine.stop();
    assert.equal(engine.isBusy(), true, 'restart stays blocked until the probe and cleanup settle');
    resolveProbe({ available: false, reason: 'Synthetic driver result' });
    await Promise.all([selection, stopping, rejected]);
    assert.equal(engine.isBusy(), false);
    assert.deepEqual(engine.getStatus(), {
      recording: false,
      bufferSeconds: 0,
      pendingCount: 0,
      deferredCount: 0,
    });
    assert.deepEqual(errors, [], 'an intentional cancellation is not an encoder error');
    assert.deepEqual(await readdir(path.join(root, 'buffer')), []);
    // A new attempt reaches spawn/ENOENT, rather than a stale startup lock.
    await assert.rejects(engine.start({ game: 'dota2', videoEncoder: 'software' }), /ENOENT/);
  } finally {
    resolveProbe?.({ available: false });
    await engine.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('Dota upgrades one pending group after its post window, then saves only the Rampage window', async () => {
  const model = schedulingEngine();
  model.trigger(20_000, tier('chain-a', 'double-kill', 'Double kill'));
  model.at(31_000); // The original post window ended at 30 s, but the chain is open.
  model.poll();
  assert.equal(model.exported.length, 0);
  model.trigger(34_000, tier('chain-a', 'triple-kill', 'Triple kill'));
  assert.equal(model.engine.getStatus().pendingCount, 1);
  model.trigger(35_000, tier('chain-a', 'ultra-kill', 'Ultra kill'));
  model.trigger(36_000, tier('chain-a', 'rampage', 'Rampage'));
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(model.exported[0].label, 'Rampage');
  assert.equal(model.exported[0].tier, 5);
  assert.equal(model.exported[0].start, 16);
  assert.equal(model.exported[0].end, 46);
  assert.equal(model.exported[0].closureReason, 'max-tier');
  assert.equal(model.engine.getStatus().pendingCount, 0);
  assert.equal(
    model.trigger(37_000, tier('chain-a', 'triple-kill', 'Triple kill')).status,
    'saved',
  );
  await model.flush();
  assert.equal(model.exported.length, 1);
});

test('an extended real detector chain schedules only one final Rampage window', async () => {
  const model = schedulingEngine();
  let time = 0;
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onSequenceClosed: (value) => model.engine.closeSequence(value),
    onSequenceActivity: (value) => model.engine.extendSequence(value),
  });
  const payload = (kills) => ({
    provider: { appid: 570 },
    player: { steamid: '76561198000000001', kills },
  });
  detector.ingest(payload(0));
  for (let kills = 1; kills <= 5; kills += 1) {
    time = kills * 17_000;
    model.at(time);
    for (const event of detector.ingest(payload(kills))) model.trigger(time, event);
    model.poll();
    if (kills < 5) assert.equal(model.exported.length, 0);
  }
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(model.exported[0].label, 'Rampage');
  assert.equal(model.exported[0].tier, 5);
  assert.equal(model.exported[0].start, 65);
  assert.equal(model.exported[0].end, 95);
  assert.equal(model.exported[0].closureReason, 'max-tier');
});

test('continuous demo kills save a Rampage for each new group without intermediate clips', async () => {
  const model = schedulingEngine();
  let time = 0;
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onSequenceClosed: (value) => model.engine.closeSequence(value),
    onSequenceActivity: (value) => model.engine.extendSequence(value),
  });
  const payload = (kills) => ({
    provider: { appid: 570 },
    map: { matchid: '0', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
    player: { steamid: '76561198000000001', kills, activity: 'playing' },
  });
  detector.ingest(payload(100));
  for (let added = 1; added <= 15; added += 1) {
    time = 20_000 + added * 1000;
    model.at(time);
    for (const event of detector.ingest(payload(100 + added))) model.trigger(time, event);
    model.poll();
    // Allow each completed export to settle before the next real kill. This
    // exercises group tombstones as well as a still-open next group.
    await model.flush();
    assert.equal(model.exported.length, Math.floor(added / 5));
    assert.ok(model.exported.every((pending) => pending.label === 'Rampage' && pending.tier === 5));
  }
  assert.equal(new Set(model.exported.map((pending) => pending.sequenceId)).size, 3);
  assert.deepEqual(
    model.exported.map(({ start, end }) => [start, end]),
    [
      [5, 35],
      [10, 40],
      [15, 45],
    ],
  );
  assert.equal(model.engine.getStatus().pendingCount, 0);
  assert.deepEqual(detector.ingest(payload(115)), []);
  model.poll();
  await model.flush();
  assert.equal(model.exported.length, 3, 'unchanged final snapshot cannot save a fourth clip');
});

test('a rapid continuous demo bounds pending groups and recovers without stopping the recording', async () => {
  const model = schedulingEngine();
  const bufferedSegments = model.engine.session.segments;
  model.engine.session.segments = new Map(); // No post-event video is available yet.
  let time = 0;
  const notices = [];
  const fatalErrors = [];
  const rejectedCodes = [];
  const report = createHighlightErrorReporter({
    now: () => time,
    onNotice: (message) => notices.push(message),
    onError: (error) => fatalErrors.push(error),
  });
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onSequenceClosed: (value) => model.engine.closeSequence(value),
    onSequenceActivity: (value) => model.engine.extendSequence(value),
  });
  const payload = (kills) => ({
    provider: { appid: 570 },
    map: { matchid: '0', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
    player: { steamid: '76561198000000001', kills, activity: 'playing' },
  });
  detector.ingest(payload(0));
  const kill = (kills) => {
    time = 20_000 + kills * 100;
    model.at(time);
    for (const event of detector.ingest(payload(kills))) {
      try {
        model.trigger(time, event);
      } catch (error) {
        rejectedCodes.push(error.code);
        report(error);
      }
    }
    assert.equal(model.engine.getStatus().recording, true);
    assert.ok(model.engine.getStatus().pendingCount <= 12);
  };
  for (let kills = 1; kills <= 70; kills++) kill(kills);
  assert.equal(model.engine.getStatus().pendingCount, 12);
  assert.equal(model.exported.length, 0);
  assert.equal(rejectedCodes.length, 8, 'only the four tiers of each excess group are rejected');
  assert.ok(rejectedCodes.every((code) => code === HIGHLIGHT_QUEUE_FULL));
  assert.equal(notices.length, 1, 'the burst must not flood the interface with notices');
  assert.deepEqual(
    fatalErrors,
    [],
    'queue backpressure must never reach the worker failure channel',
  );

  // Buffered video arriving later drains the bounded queue one export at a time.
  model.engine.session.segments = bufferedSegments;
  model.poll();
  await model.flush();
  assert.equal(model.engine.getStatus().pendingCount, 0);
  assert.equal(model.exported.length, 12);
  assert.ok(
    model.exported.every((pending) => pending.type !== 'double-kill' && pending.tier === 5),
  );
  assert.equal(model.peakExports(), 1);
  for (let kills = 71; kills <= 75; kills++) kill(kills);
  await model.flush();
  assert.equal(model.exported.length, 13, 'a later new Rampage is accepted after the queue drains');
  assert.equal(model.engine.getStatus().recording, true);
  assert.deepEqual(fatalErrors, []);
});

test('Dota settles a lower tier after 18 seconds and activity can extend that deadline', async () => {
  const model = schedulingEngine();
  model.trigger(20_000, tier('chain-a', 'double-kill', 'Double kill'));
  model.at(37_999);
  model.poll();
  assert.equal(model.exported.length, 0);
  assert.equal(
    model.engine.extendSequence({
      sequenceId: 'chain-a',
      game: 'dota2',
      sequenceExpiresAt: 50_000,
    }),
    true,
  );
  model.at(39_000);
  model.poll();
  assert.equal(model.exported.length, 0);
  model.at(50_000);
  model.poll();
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(model.exported[0].closureReason, 'window-expired');
  assert.equal(
    model.exported[0].end,
    30,
    'settling preserves the window around the last highest tier',
  );
});

test('CS2 waits for the round and applies its final snapshot upgrade before closing', async () => {
  const model = schedulingEngine('cs2');
  model.trigger(20_000, tier('round-a', 'double-kill', 'Double kill'));
  model.at(40_000);
  model.poll();
  assert.equal(model.exported.length, 0);
  assert.equal(model.engine.closeSequence({ sequenceId: 'round-a', game: 'dota2' }), false);
  // Detector closes synchronously while ingesting round-over, then the caller
  // sends its returned final tier. No intermediate Double kill may be exported.
  model.engine.closeSequence({ sequenceId: 'round-a', game: 'cs2', reason: 'round-ended' });
  model.trigger(40_000, { ...tier('round-a', 'triple-kill', 'Triple kill'), sequenceClosed: true });
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(model.exported[0].label, 'Triple kill');
  assert.equal(model.exported[0].closureReason, 'round-ended');
  assert.equal(model.exported[0].start, 20);
  assert.equal(model.exported[0].end, 50);
});

for (const phase of ['exporting', 'completed']) {
  test(`CS2 late higher tiers preserve a Double kill that is already ${phase}`, async () => {
    const model = schedulingEngine('cs2');
    const lower = model.trigger(20_000, {
      ...tier('late-round', 'double-kill', 'Double kill'),
      sequenceClosed: true,
    });
    const lowerToken = model.engine.session.groups.get('cs2:late-round').token;
    if (phase === 'completed') await model.flush();
    const higher = model.trigger(40_000, tier('late-round', 'triple-kill', 'Triple kill'));
    assert.notEqual(higher.id, lower.id, 'the later tier owns a distinct clip identity');
    assert.notEqual(model.engine.session.groups.get('cs2:late-round').token, lowerToken);
    assert.equal(model.engine.session.groups.get('cs2:late-round').acceptedTier, 3);
    model.trigger(41_000, tier('late-round', 'double-kill', 'Double kill'));
    model.trigger(42_000, tier('late-round', 'triple-kill', 'Triple kill'));
    await model.flush();
    assert.deepEqual(
      model.exported.map((item) => item.label),
      ['Double kill', 'Triple kill'],
    );
    assert.deepEqual(
      model.exported.map(({ start, end }) => [start, end]),
      [
        [0, 30],
        [20, 50],
      ],
    );
    assert.ok(
      model.exported.every((item) => item.closed),
      'late events inherit the closed round',
    );
    assert.equal(model.peakExports(), 1);
    assert.equal(
      model.trigger(43_000, tier('late-round', 'triple-kill', 'Triple kill')).status,
      'saved',
    );
    model.trigger(44_000, tier('late-round', 'double-kill', 'Double kill'));
    await model.flush();
    assert.equal(model.exported.length, 2, 'same/lower tiers cannot create another clip');
  });
}

test('CS2 late rapid upgrades coalesce the new pending clip without an older completion overwriting it', async () => {
  const model = schedulingEngine('cs2');
  model.trigger(20_000, {
    ...tier('rapid-round', 'double-kill', 'Double kill'),
    sequenceClosed: true,
  });
  const lowerToken = model.engine.session.groups.get('cs2:rapid-round').token;
  model.trigger(30_000, tier('rapid-round', 'triple-kill', 'Triple kill'));
  const higherToken = model.engine.session.groups.get('cs2:rapid-round').token;
  model.trigger(40_000, tier('rapid-round', 'ultra-kill', '4K'));
  assert.notEqual(higherToken, lowerToken);
  assert.equal(model.engine.session.groups.get('cs2:rapid-round').token, higherToken);
  assert.equal(model.engine.session.groups.get('cs2:rapid-round').acceptedTier, 4);
  assert.equal(model.engine.getStatus().pendingCount, 2);
  await model.flush();
  assert.deepEqual(
    model.exported.map((item) => item.label),
    ['Double kill', '4K'],
  );
  const finalGroup = model.engine.session.groups.get('cs2:rapid-round');
  assert.equal(finalGroup.token, higherToken);
  assert.equal(finalGroup.acceptedTier, 4);
  assert.equal(finalGroup.completed, true);
  model.trigger(41_000, tier('rapid-round', 'triple-kill', 'Triple kill'));
  model.trigger(42_000, tier('rapid-round', 'ultra-kill', '4K'));
  await model.flush();
  assert.equal(model.exported.length, 2);
  assert.equal(model.peakExports(), 1);
});

test('CS2 late upgrades rejected by a full queue remain retryable without consuming their tier', async () => {
  const model = schedulingEngine('cs2');
  model.trigger(20_000, {
    ...tier('queued-round', 'double-kill', 'Double kill'),
    sequenceClosed: true,
  });
  for (let index = 0; index < 11; index++)
    model.trigger(21_000, { id: `manual-${index}`, type: 'manual' });
  assert.equal(model.engine.getStatus().pendingCount, 12);
  const groupBefore = { ...model.engine.session.groups.get('cs2:queued-round') };
  assert.throws(
    () => model.trigger(40_000, tier('queued-round', 'triple-kill', 'Triple kill')),
    (error) => error.code === HIGHLIGHT_QUEUE_FULL,
  );
  assert.deepEqual(model.engine.session.groups.get('cs2:queued-round'), groupBefore);
  assert.equal(groupBefore.acceptedTier, 2);
  await model.flush();
  assert.equal(model.exported.length, 12);
  model.trigger(40_000, tier('queued-round', 'triple-kill', 'Triple kill'));
  await model.flush();
  assert.equal(model.exported.length, 13);
  assert.equal(model.exported.at(-1).label, 'Triple kill');
  model.trigger(41_000, tier('queued-round', 'triple-kill', 'Triple kill'));
  await model.flush();
  assert.equal(model.exported.length, 13);
});

test('CS2 late higher clips use the new event window and clamp it to the surviving buffer', async () => {
  const model = schedulingEngine('cs2');
  model.trigger(20_000, {
    ...tier('pruned-round', 'double-kill', 'Double kill'),
    sequenceClosed: true,
  });
  await model.flush();
  const lower = { ...model.exported[0] };
  model.engine.session.segments = new Map(
    [...model.engine.session.segments].filter(([, segment]) => segment.start >= 40),
  );
  model.trigger(50_000, tier('pruned-round', 'triple-kill', 'Triple kill'));
  await model.flush();
  assert.equal(model.exported.length, 2);
  assert.deepEqual(model.exported[0], lower, 'the saved lower clip is untouched');
  assert.equal(model.exported[1].timestamp, 50_000);
  assert.equal(model.exported[1].start, 40, 'pruned context must not be claimed as available');
  assert.equal(model.exported[1].end, 60);
});

test('CS2 late requests without buffered video release only their current group marker', async () => {
  const model = schedulingEngine('cs2');
  model.trigger(20_000, {
    ...tier('missing-round', 'double-kill', 'Double kill'),
    sequenceClosed: true,
  });
  model.engine.session.segments = new Map(
    [...model.engine.session.segments].filter(([, segment]) => segment.start >= 80),
  );
  model.trigger(40_000, tier('missing-round', 'triple-kill', 'Triple kill'));
  assert.equal(model.errors.length, 1);
  assert.match(model.errors[0], /no buffered video/);
  assert.equal(model.engine.session.groups.has('cs2:missing-round'), false);
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(
    model.engine.session.groups.has('cs2:missing-round'),
    false,
    'the old export cannot restore a stale saved marker',
  );
  const retry = model.trigger(100_000, tier('missing-round', 'triple-kill', 'Triple kill'));
  assert.equal(retry.status, 'pending', 'the failed attempt must not be reported as already saved');
  model.engine.closeSequence({ sequenceId: 'missing-round', game: 'cs2' });
  await model.flush();
  assert.equal(model.exported.length, 2);
  assert.equal(model.exported[1].start, 80);
  assert.equal(model.exported[1].end, 110);
});

test('Dota higher tiers after export begins still preserve the single consolidated clip', async () => {
  const model = schedulingEngine('dota2');
  const lower = model.trigger(20_000, {
    ...tier('closed-dota', 'double-kill', 'Double kill'),
    sequenceClosed: true,
  });
  assert.equal(
    model.trigger(30_000, tier('closed-dota', 'triple-kill', 'Triple kill')).id,
    lower.id,
  );
  await model.flush();
  assert.equal(model.trigger(40_000, tier('closed-dota', 'rampage', 'Rampage')).status, 'saved');
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(model.exported[0].label, 'Double kill');
});

test('CS2 keeps a connected long round open beyond 120 and 180 seconds for a later Ace', async () => {
  const model = schedulingEngine('cs2');
  model.trigger(1_000, {
    ...tier('round-a', 'double-kill', 'Double kill'),
    sequenceExpiresAt: null,
    settleAt: null,
  });
  for (const time of [121_000, 181_000]) {
    model.at(time);
    model.poll();
    assert.equal(model.exported.length, 0);
    assert.equal(model.engine.getStatus().pendingCount, 1);
  }
  model.trigger(190_000, tier('round-a', 'ace', 'Ace'));
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(model.exported[0].label, 'Ace');
  assert.equal(model.exported[0].closureReason, 'max-tier');
  assert.equal(model.exported[0].start, 170);
  assert.equal(model.exported[0].end, 200);
});

test('an unfinished CS2 group closes on connection loss or when recording is finalized', async () => {
  const model = schedulingEngine('cs2');
  model.trigger(20_000, tier('round-a', 'double-kill', 'Double kill'));
  model.at(51_001);
  model.engine.closeSequence({ game: 'cs2', sequenceId: 'round-a', reason: 'connection-lost' });
  await model.flush();
  assert.equal(model.exported.length, 1);
  assert.equal(model.exported[0].closureReason, 'connection-lost');
  model.trigger(60_000, tier('round-b', 'triple-kill', 'Triple kill'));
  model.engine.session.finalizing = true;
  model.poll();
  await model.flush();
  assert.equal(model.exported.length, 2);
  assert.equal(model.exported[1].closureReason, 'recording-stopped');
});

test('manual marks and separate groups stay independent, with one export at a time', async () => {
  const model = schedulingEngine();
  model.trigger(20_000, { ...tier('chain-a', 'triple-kill', 'Triple kill'), sequenceClosed: true });
  model.trigger(22_000, { ...tier('chain-b', 'double-kill', 'Double kill'), sequenceClosed: true });
  model.trigger(23_000, { id: 'manual', label: 'Manual', type: 'manual', sequenceId: 'chain-a' });
  await model.flush();
  assert.deepEqual(
    model.exported.map((event) => event.label),
    ['Triple kill', 'Double kill', 'Manual'],
  );
  assert.equal(model.peakExports(), 1);
  assert.equal(model.exported[2].groupKey, null);
  assert.throws(
    () => model.trigger(24_000, { ...tier('chain-a', 'ace', 'Ace'), game: 'cs2' }),
    /another game/,
  );
  model.resetSession();
  model.trigger(25_000, { ...tier('chain-a', 'double-kill', 'Double kill'), sequenceClosed: true });
  await model.flush();
  assert.equal(model.exported.length, 4, 'a new recording has its own independent grouping state');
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
          gameTitle: 'A title is only saved for Other games',
          preSeconds: 2,
          postSeconds: 2,
          fps: 30,
          videoEncoder: 'software',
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
          assert.equal(Object.hasOwn(clip, 'gameTitle'), false);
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
          deferredCount: 0,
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
  'quick capture exports a temporary playable sample and discards cancelled or incomplete samples',
  { skip: !ffmpegPath, timeout: 30_000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-capture-test-'));
    const clipsDir = path.join(root, 'library');
    const testClipsDir = path.join(root, 'samples');
    const clips = [];
    const errors = [];
    const now = 1_700_000_000_000;
    const recordingStartedAt = now - 3000;
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir,
      testClipsDir,
      tempDir: path.join(root, 'buffer'),
      now: () => now,
      onClip: (clip) => clips.push(clip),
      onError: (error) => errors.push(error.message),
    });
    const options = {
      game: 'cs2',
      videoEncoder: 'software',
      systemAudioEnabled: false,
      micEnabled: false,
      fps: 30,
      recordingStartedAt,
    };
    const id = randomUUID();
    const fileStem = `highlight-${id}`;

    try {
      const source = await makeVideo(root, 12);
      const status = await engine.start({ ...options, quickTest: { id, seconds: 10 } });
      assert.equal(status.exportTiming, 'live');
      assert.equal(status.pendingCount, 0);
      assert.equal(status.deferredCount, 0);
      await engine.writeChunk(source);
      assert.throws(() => engine.trigger({ type: 'manual' }), /quick capture test/);
      await waitFor(
        () => [...engine.session.segments.values()].some((segment) => segment.end >= 10),
        'a complete sample buffered during capture',
      );
      assert.deepEqual(await readdir(testClipsDir), []);
      await engine.stop();

      assert.deepEqual(errors, []);
      assert.equal(clips.length, 1);
      const [sample] = clips;
      assert.equal(sample.id, id);
      assert.equal(sample.quickTest, true);
      assert.equal(sample.createdAt, new Date(recordingStartedAt).toISOString());
      assert.equal(sample.durationSeconds, 10);
      assert.equal(sample.path, path.join(testClipsDir, `${fileStem}.mp4`));
      const decoded = await run(
        ['-hide_banner', '-xerror', '-i', sample.path, '-f', 'framemd5', '-'],
        root,
      );
      assert.match(decoded, /Video: h264/);
      const frames = decoded.split(/\r?\n/).filter((line) => /^0,/.test(line));
      assert.ok(frames.length >= 290 && frames.length <= 305, 'the MP4 decodes for ten seconds');
      const metrics = await inspectQuickCapture(ffmpegPath, sample.path);
      assert.ok(metrics.width > 0 && metrics.height > 0);
      assert.ok(Math.abs(metrics.fps - 30) < 0.5);
      assert.equal(metrics.hasAudio, false);

      await engine.start({ ...options, quickTest: { id: randomUUID(), seconds: 10 } });
      await engine.writeChunk(source);
      assert.equal(engine.cancelQuickTest(), true);
      await engine.stop();
      assert.deepEqual(errors, []);

      const shortSource = await makeVideo(root, 3);
      await engine.start({ ...options, quickTest: { id: randomUUID(), seconds: 10 } });
      await engine.writeChunk(shortSource);
      await engine.stop();
      assert.deepEqual(errors, ['The quick capture test did not record enough continuous video.']);
      assert.deepEqual((await readdir(testClipsDir)).sort(), [
        `${fileStem}.json`,
        `${fileStem}.mp4`,
      ]);
      assert.equal(clips.length, 1);
      await assert.rejects(readdir(clipsDir), { code: 'ENOENT' });
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  'gameplay records a full MP4 and preserves marked highlights from a rolling buffer',
  { skip: !ffmpegPath, timeout: 30_000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-gameplay-'));
    const clipsDir = path.join(root, 'highlights');
    const archivesDir = path.join(root, "player's full recordings");
    const finished = [];
    const clips = [];
    const errors = [];
    const startedAt = 1_700_000_000_000;
    let now = startedAt;
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir,
      tempDir: path.join(root, 'buffer'),
      now: () => now,
      onClip: (clip) => clips.push(clip),
      onError: (error) => errors.push(error.message),
      finishGameplay: async (spec, details) => {
        finished.push({ spec, details, recording: engine.getStatus().recording });
        assert.equal(clips.length, 0, 'archive finalizes before the marked highlight');
        assert.ok(mp4BoxTypes(await readFile(spec.partialPath)).includes('moof'));
      },
    });
    const id = randomUUID();
    const gameplay = { id, partialPath: path.join(archivesDir, `recording-${id}.partial.mp4`) };

    try {
      await mkdir(archivesDir);
      await writeFile(gameplay.partialPath, '');
      const source = await makeVideo(root, 24);
      const status = await engine.start({
        game: 'other',
        gameTitle: '  Synthetic game  ',
        fps: 30,
        preSeconds: 1,
        postSeconds: 1,
        videoEncoder: 'software',
        systemAudioEnabled: false,
        micEnabled: false,
        exportTiming: 'live',
        recordingStartedAt: startedAt,
        gameplay,
      });
      assert.equal(status.exportTiming, 'live');
      assert.equal(status.encoding.captureMode, 'transcode');
      now += 6000;
      engine.trigger({ type: 'manual', label: 'Marked in gameplay' });
      assert.equal(engine.getStatus().deferredCount, 1);
      await engine.writeChunk(source);
      await waitFor(
        () =>
          engine.session.observedSegmentIndex >= 9 &&
          !engine.session.segments.has('segment-000000000.mp4'),
        'the rolling buffer to prune an early segment',
      );
      assert.deepEqual(clips, []);
      assert.deepEqual(finished, []);
      await Promise.all([engine.stop(), engine.stop()]);

      assert.deepEqual(errors, []);
      assert.deepEqual(finished, [
        {
          spec: gameplay,
          details: {
            recordingStartedAt: startedAt,
            durationSeconds: 24,
            game: 'other',
            gameTitle: 'Synthetic game',
            failed: false,
          },
          recording: false,
        },
      ]);
      assert.equal(clips.length, 1);
      assert.equal(clips[0].durationSeconds, 2);
      assert.deepEqual(await scanClips(clipsDir), clips);
      const decoded = await run(
        ['-hide_banner', '-xerror', '-i', gameplay.partialPath, '-an', '-f', 'framemd5', '-'],
        root,
      );
      assert.match(decoded, /Video: h264/);
      const frames = decoded.split(/\r?\n/).filter((line) => /^0,/.test(line));
      assert.ok(Math.abs(frames.length - 24 * 30) <= 2, 'full 24s archive decodes');
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  'gameplay copies H.264 and AAC and offers the partial after an interrupted muxer',
  { skip: !ffmpegPath, timeout: 30_000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-gameplay-interrupted-'));
    const source = path.join(root, 'synthetic.mp4');
    const id = randomUUID();
    const gameplay = { id, partialPath: path.join(root, `recording-${id}.partial.mp4`) };
    const errors = [];
    const finished = [];
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir: path.join(root, 'highlights'),
      tempDir: path.join(root, 'buffer'),
      onError: (error) => errors.push(error.message),
      finishGameplay: (spec, details) => finished.push({ spec, details }),
    });

    try {
      await writeFile(gameplay.partialPath, '');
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
          'sine=frequency=440:sample_rate=48000',
          '-t',
          '12',
          '-c:v',
          'libx264',
          '-threads:v',
          '2',
          '-preset',
          'ultrafast',
          '-g',
          '20',
          '-sc_threshold',
          '0',
          '-c:a',
          'aac',
          '-movflags',
          '+empty_moov+frag_keyframe+default_base_moof',
          source,
        ],
        root,
      );
      const status = await engine.start({
        videoEncoder: 'software',
        recordingFormat: 'mp4-h264',
        gameplay,
      });
      assert.equal(status.encoding.captureMode, 'copy');
      await engine.writeChunk(await readFile(source));
      await waitFor(
        () => engine.session?.observedSegmentIndex >= 3,
        'closed segments before interrupting the muxer',
      );
      engine.session.process.child.kill('SIGKILL');
      await engine.stop();

      assert.equal(finished.length, 1);
      assert.equal(finished[0].spec, gameplay);
      assert.equal(finished[0].details.failed, true);
      assert.ok(finished[0].details.durationSeconds >= 6);
      assert.match(errors[0], /^Gameplay recording stopped. FFmpeg stopped/);
      const decoded = await run(
        ['-hide_banner', '-i', gameplay.partialPath, '-f', 'null', '-'],
        root,
      );
      assert.match(decoded, /Video: h264/);
      assert.match(decoded, /Audio: aac/);
      assert.match(decoded, /frame=\s*[1-9]/);
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  'gameplay offers the destination once after cancellation, empty input or output failure',
  { skip: !ffmpegPath, timeout: 10_000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-gameplay-empty-'));
    const testSpecs = Array.from({ length: 2 }, () => {
      const id = randomUUID();
      return { id, partialPath: path.join(root, `recording-${id}.partial.mp4`) };
    });
    const failedOutputId = randomUUID();
    const failedOutput = {
      id: failedOutputId,
      partialPath: path.join(root, 'missing folder', `recording-${failedOutputId}.partial.mp4`),
    };
    const finished = [];
    const errors = [];
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir: path.join(root, 'highlights'),
      tempDir: path.join(root, 'buffer'),
      finishGameplay: (spec, details) => finished.push({ spec, details }),
      onError: (error) => errors.push(error.message),
    });
    const selectEncoder = engine.prepareEncoder.bind(engine);
    let releaseProbe;
    let probeStarted;
    const preparing = new Promise((resolve) => {
      probeStarted = resolve;
    });
    engine.prepareEncoder = () =>
      new Promise((resolve) => {
        releaseProbe = resolve;
        probeStarted();
      });

    try {
      await Promise.all(testSpecs.map(({ partialPath }) => writeFile(partialPath, '')));
      const starting = engine.start({ gameplay: testSpecs[0] });
      const cancelled = assert.rejects(starting, { name: 'AbortError' });
      await preparing;
      const stopped = engine.stop();
      releaseProbe({ name: 'libx264' });
      await Promise.all([cancelled, stopped]);
      engine.prepareEncoder = selectEncoder;
      await engine.start({ gameplay: testSpecs[1], videoEncoder: 'software' });
      await engine.stop();
      const source = await makeVideo(root, 3);
      await engine.start({ gameplay: failedOutput, videoEncoder: 'software' });
      await engine.writeChunk(source).catch(() => {});
      await engine.stop();

      assert.deepEqual(
        finished.map(({ spec }) => spec),
        [...testSpecs, failedOutput],
      );
      assert.deepEqual(
        finished.map(({ details }) => details.failed),
        [true, true, true],
      );
      assert.deepEqual(
        finished.slice(0, 2).map(({ details }) => details.durationSeconds),
        [null, null],
      );
      assert.match(errors.at(-1), /Gameplay recording stopped.*missing folder/);
      for (const { partialPath } of testSpecs)
        assert.equal((await readFile(partialPath)).byteLength, 0, 'storage owns cleanup');
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  'Other games saves and reloads a decodable manual clip with the selected window title',
  { skip: !ffmpegPath, timeout: 30_000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-other-game-'));
    const clipsDir = path.join(root, 'saved clips');
    const clips = [];
    const errors = [];
    let now = 1_700_000_000_000;
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir,
      tempDir: path.join(root, 'capture buffer'),
      onClip: (clip) => clips.push(clip),
      onError: (error) => errors.push(error.message),
      now: () => now,
    });

    try {
      const gameTitle = `Jogo de teste — ${'x'.repeat(184)}`;
      const source = await makeVideo(root, 8);
      await engine.start({
        game: 'other',
        gameTitle: `  ${gameTitle}text beyond the limit  `,
        preSeconds: 2,
        postSeconds: 2,
        fps: 30,
        videoEncoder: 'software',
        systemAudioEnabled: false,
        micEnabled: false,
      });
      await engine.writeChunk(source);
      now += 4_000;
      engine.trigger({
        id: 'other-game-highlight',
        label: 'Manual highlight',
        game: 'other',
        type: 'manual',
        gameTitle: 'A mark cannot replace the selected window title',
      });
      await engine.stop();

      assert.deepEqual(errors, []);
      assert.equal(clips.length, 1);
      const [clip] = clips;
      assert.equal(clip.game, 'other');
      assert.equal(clip.gameTitle, gameTitle);
      assert.equal(clip.label, 'Manual highlight');
      assert.equal(clip.durationSeconds, 4);
      assert.equal(Object.hasOwn(clip, 'sequenceId'), false);
      assert.deepEqual(await scanClips(clipsDir), clips);

      const decoded = await run(
        ['-hide_banner', '-xerror', '-i', clip.path, '-f', 'framemd5', '-'],
        root,
      );
      assert.match(decoded, /Video: h264/);
      const frames = decoded.split(/\r?\n/).filter((line) => /^0,/.test(line));
      assert.ok(frames.length >= 40, 'the full highlight decodes');
      assert.ok(
        new Set(frames.map((frame) => frame.split(',').at(-1).trim())).size > 1,
        'the highlight contains moving video',
      );
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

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
      await engine.start({
        game: 'dota2',
        preSeconds: 2,
        postSeconds: 2,
        fps: 30,
        videoEncoder: 'software',
      });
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
      await engine.start({
        game: 'cs2',
        preSeconds: 2,
        postSeconds: 2,
        fps: 30,
        videoEncoder: 'software',
      });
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

test(
  'real detector upgrades produce exactly one Rampage MP4 and JSON while recording continues',
  {
    skip: !ffmpegPath,
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch single rampage '));
    const clips = [];
    const errors = [];
    let clock = 1700000000000;
    const clipsDir = path.join(root, 'clips');
    const engine = new CaptureEngine({
      ffmpegPath,
      clipsDir,
      tempDir: path.join(root, 'buffer'),
      now: () => clock,
      onClip: (clip) => clips.push(clip),
      onError: (error) => errors.push(error.message),
    });
    const detector = new GameEventDetector({
      game: 'dota2',
      now: () => clock,
      onSequenceClosed: (value) => engine.closeSequence(value),
      onSequenceActivity: (value) => engine.extendSequence(value),
    });
    const payload = (kills) => ({
      provider: { appid: 570 },
      map: { matchid: 'synthetic-fixture', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
      player: { steamid: '76561198000000001', kills, activity: 'playing' },
    });
    try {
      const source = await makeVideo(root, 32);
      await engine.start({
        game: 'dota2',
        preSeconds: 20,
        postSeconds: 10,
        fps: 30,
        videoEncoder: 'software',
      });
      detector.ingest(payload(0));
      let finalEvent;
      for (const [seconds, kills] of [
        [3, 1],
        [4, 2],
        [7, 3],
        [10, 4],
        [15, 5],
      ]) {
        clock = 1700000000000 + seconds * 1000;
        for (const event of detector.ingest(payload(kills))) {
          finalEvent = event;
          engine.trigger(event);
        }
      }
      assert.equal(engine.getStatus().pendingCount, 1);
      await engine.writeChunk(source);
      await waitFor(
        () => clips.length === 1 || errors.length,
        'the single final Rampage file with live export pacing',
        30000,
      );
      assert.deepEqual(errors, []);
      assert.equal(engine.getStatus().recording, true);
      assert.equal(clips.length, 1);
      assert.equal(clips[0].id, finalEvent.id);
      assert.equal(clips[0].label, 'Rampage');
      assert.equal(clips[0].kills, 5);
      assert.equal(clips[0].sequenceId, finalEvent.sequenceId);
      assert.equal(clips[0].closureReason, 'max-tier');
      assert.equal(
        clips[0].durationSeconds,
        25,
        'startup provides 15 seconds before the final kill and 10 after',
      );
      const names = await readdir(clipsDir);
      assert.equal(names.filter((name) => name.endsWith('.mp4')).length, 1);
      assert.equal(names.filter((name) => name.endsWith('.json')).length, 1);
      const metadata = JSON.parse(await readFile(clips[0].path.replace(/\.mp4$/, '.json'), 'utf8'));
      assert.deepEqual(metadata, clips[0]);
      const decoded = await run(['-hide_banner', '-i', clips[0].path, '-f', 'null', '-'], root);
      assert.match(decoded, /Video: h264/);
    } finally {
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

for (const preference of ['software', 'auto']) {
  test(
    `fragmented H.264/AAC is copied into the buffer and precisely exported with ${preference}`,
    {
      skip: !ffmpegPath,
      timeout: 30000,
    },
    async (context) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'clutch fragmented mp4 '));
      const clips = [];
      const errors = [];
      let clock = 1700000000000;
      const tempDir = path.join(root, 'buffer');
      const engine = new CaptureEngine({
        ffmpegPath,
        clipsDir: path.join(root, 'clips'),
        tempDir,
        now: () => clock,
        onClip: (clip) => clips.push(clip),
        onError: (error) => errors.push(error.message),
      });
      try {
        const sourcePath = path.join(root, 'fragmented.mp4');
        await run(
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            `testsrc2=size=160x90:rate=${preference === 'auto' ? 60 : 30}`,
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=880:sample_rate=48000',
            '-t',
            '12',
            ...(preference === 'auto'
              ? ['-vf', "select='not(mod(n,3))+not(mod(n,5))'", '-fps_mode', 'vfr']
              : []),
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-crf',
            '23',
            '-threads',
            '2',
            '-g',
            '60',
            '-keyint_min',
            '60',
            '-sc_threshold',
            '0',
            '-force_key_frames',
            'expr:gte(t,n_forced*2)',
            '-bf',
            '0',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+empty_moov+default_base_moof+frag_keyframe',
            sourcePath,
          ],
          root,
        );
        const expected = await selectVideoEncoder(ffmpegPath, { videoEncoder: preference });
        clock += 500; // Worker started before backend initialization/probing.
        const started = await engine.start({
          game: 'dota2',
          preSeconds: 2,
          postSeconds: 2,
          fps: 30,
          recordingFormat: 'mp4-h264',
          videoEncoder: preference,
          recordingStartedAt: 1700000000000,
        });
        assert.equal(engine.session.startedAt, 1700000000000);
        assert.deepEqual(started.encoding, {
          captureCodec: 'h264',
          captureMode: 'copy',
          exportEncoder: expected.name,
        });
        const bufferArgs = engine.session.process.child.spawnargs;
        assert.equal(bufferArgs[bufferArgs.indexOf('-c:v') + 1], 'copy');
        assert.equal(bufferArgs[bufferArgs.indexOf('-c:a') + 1], 'copy');
        assert.ok(!bufferArgs.includes('-r'));
        assert.ok(!bufferArgs.includes('-vf'));
        for (const [time, type, label] of [
          [4000, 'double-kill', 'Double kill'],
          [5000, 'triple-kill', 'Triple kill'],
          [5500, 'ultra-kill', 'Ultra kill'],
          [6500, 'rampage', 'Rampage'],
        ]) {
          clock = 1700000000000 + time;
          engine.trigger({ ...tier('fragmented-chain', type, label), timestamp: clock });
        }
        const source = await readFile(sourcePath);
        await engine.writeChunk(source.subarray(0, 3));
        for (let offset = 3; offset < source.length; offset += 8191) {
          await engine.writeChunk(source.subarray(offset, offset + 8191));
        }
        await waitFor(
          () => clips.length === 1 || errors.length,
          'one precisely trimmed fragmented MP4 highlight',
        );
        assert.deepEqual(errors, []);
        assert.equal(engine.getStatus().recording, true);
        assert.equal(clips.length, 1);
        assert.equal(clips[0].label, 'Rampage');
        assert.equal(clips[0].durationSeconds, 4);
        assert.deepEqual(clips[0].encoding, started.encoding);
        const [directory] = await readdir(tempDir);
        const list = parseSegmentList(
          await readFile(path.join(tempDir, directory, 'segments.csv'), 'utf8'),
        );
        assert.ok(list.length >= 5);
        assert.ok(
          list.slice(1).every((segment) => Math.abs(segment.end - segment.start - 2) < 0.1),
          'the source two-second keyframes define the copied segments',
        );
        const segmentBoxes = mp4BoxTypes(
          await readFile(path.join(tempDir, directory, list[1].name)),
        );
        assert.deepEqual(
          segmentBoxes.filter((type) => ['mdat', 'moov'].includes(type)),
          ['mdat', 'moov'],
          'temporary segments keep their metadata at the end without a faststart rewrite',
        );
        const clipBoxes = mp4BoxTypes(await readFile(clips[0].path));
        assert.deepEqual(
          clipBoxes.filter((type) => ['mdat', 'moov'].includes(type)),
          ['moov', 'mdat'],
          'the exported multi-segment trim retains faststart for playback and sharing',
        );
        const decoded = await run(['-hide_banner', '-i', clips[0].path, '-f', 'null', '-'], root);
        assert.match(decoded, /Video: h264/);
        assert.match(decoded, /Audio: aac/);
        if (preference === 'auto') {
          const actualRate = Number(/([\d.]+) fps/.exec(decoded)?.[1]);
          assert.ok(
            actualRate > 20 && actualRate < 35,
            'VFR export does not duplicate frames to the nominal 60 Hz rate',
          );
        } else assert.match(decoded, /30 fps/);
        const duration = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(decoded);
        assert.ok(duration);
        assert.ok(
          Math.abs(
            Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) - 4,
          ) < 0.15,
        );
        context.diagnostic(`Buffer copies H.264/AAC; precise export uses ${expected.name}.`);
      } finally {
        await engine.stop();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}
