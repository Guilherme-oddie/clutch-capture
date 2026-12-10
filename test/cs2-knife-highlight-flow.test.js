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
const KNIFE_CANDIDATE = 'knife-kill-candidate';
const ZEUS_CANDIDATE = 'zeus-kill-candidate';
const KNIFE = { name: 'weapon_knife', type: 'Knife', state: 'active' };
const ZEUS = { name: 'weapon_taser', type: 'Taser', state: 'active' };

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
      log = (log + chunk).slice(-64_000);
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
  assert.ok(predicate(), 'The synthetic CS2 knife highlights did not finish within 15 seconds.');
}

async function inspectClip(clip, root) {
  assert.equal(clip.game, 'cs2');
  assert.ok(Math.abs(clip.durationSeconds - 3) < 0.15);
  const metadata = JSON.parse(await readFile(clip.path.replace(/\.mp4$/, '.json'), 'utf8'));
  assert.deepEqual(metadata, clip);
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
    'The decoded trim must contain movement.',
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
  'authenticated knife and Zeus candidates save independent MP4s alongside the round Double',
  { timeout: 45_000 },
  async (t) => {
    const temporaryRoot = path.resolve(os.tmpdir());
    const root = await mkdtemp(path.join(temporaryRoot, 'clutch-knife-cs2-'));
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
      onSequenceClosed: (sequence) => {
        closures.push(sequence);
        engine.closeSequence(sequence);
      },
      onSequenceActivity: (sequence) => engine.extendSequence(sequence),
    });
    const token = 'test-knife-gsi-only';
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
      assert.ok(path.basename(root).startsWith('clutch-knife-cs2-'));
      await rm(root, { recursive: true, force: true });
    });
    const address = await server.start();
    const source = path.join(root, 'synthetic.mp4');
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
      { phase = 'live', rawRound = 2, suppliedToken = token, weapon = KNIFE } = {},
    ) => {
      now = START + Math.round(seconds * 1000);
      const response = await fetch(`http://127.0.0.1:${address.port}/gsi`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          auth: { token: suppliedToken },
          provider: { appid: 730, steamid: '76561198000000001', timestamp: now / 1000 },
          map: { name: 'de_dust2', mode: 'competitive', phase: 'live', round: rawRound },
          round: { phase },
          player: {
            steamid: '76561198000000001',
            activity: 'playing',
            state: { round_kills: kills, health: 100 },
            weapons: { weapon_0: weapon },
          },
        }),
      });
      assert.equal(response.status, suppliedToken === token ? 200 : 401);
    };
    const saved = async (count) => {
      await until(
        () => (clips.length >= count && engine.getStatus().pendingCount === 0) || errors.length,
      );
      assert.deepEqual(errors, []);
      assert.equal(clips.length, count);
      assert.equal(engine.getStatus().recording, true);
    };

    await post(0, 0);
    assert.deepEqual(events, [], 'The initial knife snapshot is only a baseline.');
    await post(3, 1, { suppliedToken: 'wrong-test-key' });
    assert.equal(events.length, 0, 'Unauthenticated data cannot create a candidate.');
    await post(3, 1);
    assert.deepEqual(
      events.map((event) => event.type),
      [KNIFE_CANDIDATE],
    );
    assert.equal(events[0].label, 'Possible knife kill');
    assert.equal(events[0].kills, 1);
    assert.equal(events[0].sequenceId, undefined);
    assert.equal(events[0].sequenceKind, undefined);
    await post(3.1, 1);
    assert.equal(events.length, 1, 'A duplicate knife counter is not another candidate.');
    // Feed complete MP4 headers and all 12 seconds. Retention keeps this entire
    // source (12 - pre2 - post1 - safety10 < 0), including the later event window.
    await engine.writeChunk(await readFile(source));
    await saved(1);
    const original = clips[0];
    assert.equal(original.id, events[0].id);
    await inspectClip(original, root);
    const originalBytes = await readFile(original.path);
    const originalMetadataPath = original.path.replace(/\.mp4$/, '.json');
    const originalMetadata = await readFile(originalMetadataPath);

    await post(7.9, 1, { weapon: ZEUS });
    await post(8, 2, { weapon: ZEUS });
    assert.deepEqual(
      events.map((event) => event.type),
      [KNIFE_CANDIDATE, 'double-kill', ZEUS_CANDIDATE],
    );
    const doubleEvent = events[1];
    assert.equal(doubleEvent.sequenceKind, 'cs2-round');
    assert.ok(doubleEvent.sequenceId);
    await post(8.1, 2, { weapon: ZEUS });
    assert.equal(events.length, 3, 'A repeated Zeus snapshot is also deduplicated.');
    await post(8.2, 2, { phase: 'over', rawRound: 3 });
    assert.equal(closures.length, 1);
    assert.equal(closures[0].reason, 'round-ended');
    assert.equal(closures[0].sequenceId, doubleEvent.sequenceId);
    await saved(3);
    assert.equal(new Set(clips.map((clip) => clip.id)).size, 3);
    assert.equal(new Set(clips.map((clip) => clip.path)).size, 3);
    const candidates = clips.filter((clip) => !clip.sequenceKind);
    assert.deepEqual(
      new Set(candidates.map((clip) => clip.label)),
      new Set(['Possible knife kill', 'Possible Zeus kill']),
    );
    assert.deepEqual(
      new Set(candidates.map((clip) => clip.id)),
      new Set(
        events
          .filter((event) => [KNIFE_CANDIDATE, ZEUS_CANDIDATE].includes(event.type))
          .map((event) => event.id),
      ),
    );
    for (const candidate of candidates) {
      for (const field of ['sequenceId', 'sequenceKind', 'kills', 'closureReason'])
        assert.equal(
          Object.hasOwn(candidate, field),
          false,
          `A candidate must remain outside round grouping: ${field}`,
        );
      if (candidate.id !== original.id) await inspectClip(candidate, root);
    }
    const double = clips.find((clip) => clip.label === 'Double kill');
    assert.ok(double);
    assert.equal(double.id, doubleEvent.id);
    assert.equal(double.kills, 2);
    assert.equal(double.sequenceKind, 'cs2-round');
    assert.equal(double.sequenceId, doubleEvent.sequenceId);
    assert.equal(double.closureReason, 'round-ended');
    await inspectClip(double, root);
    assert.deepEqual(
      await readFile(original.path),
      originalBytes,
      'The saved candidate MP4 survives the later Double unchanged.',
    );
    assert.deepEqual(
      await readFile(originalMetadataPath),
      originalMetadata,
      'Its original JSON also survives unchanged.',
    );
    await engine.stop();
    assert.deepEqual(errors, []);
    assert.equal(clips.length, 3);
    const files = await readdir(path.join(root, 'clips'));
    assert.equal(files.filter((name) => name.endsWith('.mp4')).length, 3);
    assert.equal(files.filter((name) => name.endsWith('.json')).length, 3);
  },
);
