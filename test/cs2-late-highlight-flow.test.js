import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GameEventDetector } from '../src/core/game-events.js';
import { createGsiServer } from '../src/main/gsi-server.js';
import { CaptureEngine } from '../src/main/capture-engine.js';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
const START = 1_700_000_000_000;

function run(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, {
      cwd,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let log = '';
    child.stderr.on('data', (chunk) => {
      log += chunk.toString();
    });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve(log) : reject(new Error(log || `FFmpeg ${code}`)),
    );
  });
}

async function until(predicate) {
  const deadline = Date.now() + 15_000;
  while (!predicate() && Date.now() < deadline) await delay(25);
  assert.ok(predicate(), 'The synthetic late CS2 highlight did not finish within 15 seconds.');
}

async function fixture(t) {
  const temporaryRoot = path.resolve(os.tmpdir());
  const root = await mkdtemp(path.join(temporaryRoot, 'clutch-late-cs2-'));
  let now = START;
  const clips = [],
    events = [],
    errors = [],
    closures = [];
  const engine = new CaptureEngine({
    ffmpegPath: ffmpeg,
    clipsDir: path.join(root, 'clips'),
    tempDir: path.join(root, 'buffer'),
    now: () => now,
    onClip: (clip) => clips.push(clip),
    onError: (error) => errors.push(error),
  });
  const detector = new GameEventDetector({
    game: 'cs2',
    now: () => now,
    onSequenceClosed: (value) => {
      closures.push(value);
      engine.closeSequence(value);
    },
    onSequenceActivity: (value) => engine.extendSequence(value),
  });
  const token = 'synthetic-late-cs2-only';
  const server = createGsiServer({
    game: 'cs2',
    port: 0,
    token,
    now: () => now,
    onPayload: (payload) => {
      assert.equal('auth' in payload, false);
      for (const event of detector.ingest(payload)) {
        events.push(event);
        engine.trigger(event);
      }
    },
  });
  t.after(async () => {
    await server.stop();
    await engine.stop();
    assert.equal(path.dirname(root), temporaryRoot);
    assert.ok(path.basename(root).startsWith('clutch-late-cs2-'));
    await rm(root, { recursive: true, force: true });
  });
  const address = await server.start();
  const source = path.join(root, 'source.mp4');
  // Split fixed tokens only; preserve the temporary path as a separate argument.
  const sourceArgs = [
    '-hide_banner -loglevel error -y',
    '-f lavfi -i testsrc2=size=160x90:rate=10',
    '-f lavfi -i sine=frequency=440:sample_rate=48000 -t 12',
    '-c:v libx264 -preset ultrafast -threads 1',
    '-g 20 -keyint_min 20 -sc_threshold 0 -bf 0 -pix_fmt yuv420p',
    '-c:a aac -b:a 96k -ac 2 -ar 48000',
    '-movflags +empty_moov+default_base_moof+frag_keyframe',
  ].flatMap((part) => part.split(' '));
  await run([...sourceArgs, source], root);
  await engine.start({
    game: 'cs2',
    preSeconds: 2,
    postSeconds: 1,
    fps: 30,
    recordingFormat: 'mp4-h264',
    videoEncoder: 'software',
    systemAudioEnabled: true,
    micEnabled: false,
  });
  const post = async (
    seconds,
    kills,
    { missingPlayer = false, rawRound = 2, phase = 'live' } = {},
  ) => {
    now = START + Math.round(seconds * 1000);
    const payload = {
      provider: { appid: 730, steamid: '76561198000000001', timestamp: Math.floor(now / 1000) },
      map: { name: 'de_dust2', mode: 'competitive', phase: 'live', round: rawRound },
      round: { phase },
      ...(!missingPlayer && {
        player: {
          steamid: '76561198000000001',
          activity: 'playing',
          state: { round_kills: kills },
        },
      }),
    };
    const response = await fetch(`http://127.0.0.1:${address.port}/gsi`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, auth: { token } }),
    });
    assert.equal(response.status, 200);
  };
  const saved = async (count) => {
    await until(
      () => (clips.length >= count && engine.getStatus().pendingCount === 0) || errors.length,
    );
    assert.deepEqual(errors, []);
    assert.equal(clips.length, count);
    assert.equal(engine.getStatus().recording, true);
  };
  return {
    root,
    clips,
    events,
    errors,
    closures,
    engine,
    post,
    saved,
    feed: async () => engine.writeChunk(await readFile(source)),
  };
}

async function inspectClip(clip, root, expectedKills) {
  assert.equal(clip.game, 'cs2');
  assert.equal(clip.sequenceKind, 'cs2-round');
  assert.equal(clip.kills, expectedKills);
  assert.equal(clip.label, expectedKills === 2 ? 'Double kill' : 'Triple kill');
  assert.ok(Math.abs(clip.durationSeconds - 3) < 0.15);
  const metadata = JSON.parse(await readFile(clip.path.replace(/\.mp4$/, '.json'), 'utf8'));
  assert.equal(metadata.id, clip.id);
  assert.equal(metadata.sequenceId, clip.sequenceId);
  assert.equal(metadata.kills, expectedKills);
  assert.equal(metadata.path, clip.path);
  const log = await run(
    [
      '-hide_banner',
      '-threads',
      '1',
      '-i',
      clip.path,
      '-vf',
      'showinfo',
      '-af',
      'ashowinfo',
      '-fps_mode',
      'passthrough',
      '-f',
      'null',
      '-',
    ],
    root,
  );
  assert.match(log, /Video: h264/);
  assert.match(log, /Audio: aac/);
  const frames = log
    .split(/\r?\n/)
    .filter((line) => /Parsed_showinfo_/.test(line) && /pts_time:/.test(line));
  const times = frames.map((line) => Number(/pts_time:([\d.e+-]+)/.exec(line)?.[1]));
  assert.ok(
    times.length >= 28 && times.length <= 32,
    `A three-second trim has ${times.length} frames.`,
  );
  assert.ok(times[0] >= 0 && times[0] < 0.15);
  assert.ok(times.at(-1) >= 2.7 && times.at(-1) <= 3.15);
  assert.ok(times.slice(1).every((time, index) => time > times[index]));
  assert.ok(
    new Set(frames.map((line) => /checksum:([A-F0-9]+)/.exec(line)?.[1])).size >= 8,
    'The decoded trim must contain movement, not a still frame.',
  );
  const audio = log
    .split(/\r?\n/)
    .filter((line) => /Parsed_ashowinfo_/.test(line) && /pts_time:/.test(line));
  assert.ok(audio.length > 100);
  const audioEnd = Math.max(
    ...audio.map((line) => {
      const time = Number(/pts_time:([\d.e+-]+)/.exec(line)?.[1]);
      const rate = Number(/rate:(\d+)/.exec(line)?.[1]);
      assert.equal(rate, 48000);
      return time + Number(/nb_samples:(\d+)/.exec(line)?.[1]) / rate;
    }),
  );
  assert.ok(audioEnd >= 2.8 && audioEnd <= 3.25, `AAC duration was ${audioEnd} seconds.`);
}

test(
  'a late CS2 Triple after a saved Double survives player loss without replacing either clip',
  { timeout: 45_000 },
  async (t) => {
    const f = await fixture(t);
    await f.post(0, 0);
    await f.post(3, 2);
    assert.deepEqual(
      f.events.map((event) => event.type),
      ['double-kill'],
    );
    const sequenceId = f.events[0].sequenceId;
    await f.feed();
    await f.post(3.1, 2, { missingPlayer: true });
    await f.saved(1);
    assert.equal(f.closures[0].reason, 'temporary-source-unavailable');
    await inspectClip(f.clips[0], f.root, 2);
    const doubleBytes = await readFile(f.clips[0].path);
    const doubleMetadataPath = f.clips[0].path.replace(/\.mp4$/, '.json');
    const doubleMetadata = await readFile(doubleMetadataPath);
    await f.post(8, 3);
    assert.deepEqual(
      f.events.map((event) => event.type),
      ['double-kill', 'triple-kill'],
    );
    assert.equal(f.events[1].sequenceId, sequenceId);
    await f.saved(2);
    assert.notEqual(f.clips[0].id, f.clips[1].id);
    assert.notEqual(f.clips[0].path, f.clips[1].path);
    assert.equal(f.clips[1].sequenceId, sequenceId);
    await inspectClip(f.clips[1], f.root, 3);
    assert.deepEqual(
      await readFile(f.clips[0].path),
      doubleBytes,
      'The saved Double is preserved.',
    );
    assert.deepEqual(await readFile(doubleMetadataPath), doubleMetadata);
    await f.post(8.1, 3);
    assert.equal(f.events.length, 2, 'A duplicate counter is not another highlight.');
    await f.engine.stop();
    assert.deepEqual(f.errors, []);
    assert.equal(f.clips.length, 2);
    const files = await readdir(path.join(f.root, 'clips'));
    assert.equal(files.filter((name) => name.endsWith('.mp4')).length, 2);
    assert.equal(files.filter((name) => name.endsWith('.json')).length, 2);
  },
);

test(
  'a late final CS2 kill with the raw round advanced coalesces the pending Double into one Triple',
  { timeout: 45_000 },
  async (t) => {
    const f = await fixture(t);
    await f.post(0, 0);
    await f.post(3, 2);
    const sequenceId = f.events[0].sequenceId;
    await f.feed();
    assert.equal(f.engine.getStatus().pendingCount, 1);
    assert.equal(f.clips.length, 0);
    await f.post(8, 3, { rawRound: 3, phase: 'over' });
    assert.deepEqual(
      f.events.map((event) => event.type),
      ['double-kill', 'triple-kill'],
    );
    assert.equal(f.events[1].sequenceId, sequenceId);
    await f.saved(1);
    assert.equal(f.clips[0].sequenceId, sequenceId);
    await inspectClip(f.clips[0], f.root, 3);
    await f.post(8.1, 3, { rawRound: 3, phase: 'over' });
    assert.equal(f.events.length, 2);
    await f.engine.stop();
    assert.deepEqual(f.errors, []);
    assert.equal(f.clips.length, 1);
    const files = await readdir(path.join(f.root, 'clips'));
    assert.equal(files.filter((name) => name.endsWith('.mp4')).length, 1);
    assert.equal(files.filter((name) => name.endsWith('.json')).length, 1);
  },
);
