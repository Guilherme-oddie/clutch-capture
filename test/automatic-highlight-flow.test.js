import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGsiServer } from '../src/main/gsi-server.js';
import { GameEventDetector } from '../src/core/game-events.js';
import { CaptureEngine } from '../src/main/capture-engine.js';
import { describeIntegrationStatus } from '../src/core/integration-status.js';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');

function run(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, {
      cwd,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-16_000);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(stderr) : reject(new Error(stderr || `FFmpeg ${code}`)),
    );
  });
}

async function waitFor(predicate) {
  const end = Date.now() + 15_000;
  while (!predicate() && Date.now() < end) await delay(25);
  assert.ok(predicate(), 'The synthetic automatic highlight was not exported in time.');
}

test(
  'authenticated hero-demo data produces one automatic Rampage MP4 through the real engine',
  { timeout: 30_000 },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-auto-gsi-'));
    const token = 'synthetic-gsi-flow-only';
    const start = 1_700_000_000_000;
    let now = start;
    let transport = {};
    const clips = [];
    const events = [];
    const errors = [];
    const automatic = {};
    const engine = new CaptureEngine({
      ffmpegPath: ffmpeg,
      clipsDir: path.join(root, 'clips'),
      tempDir: path.join(root, 'buffer'),
      now: () => now,
      onClip: (clip) => {
        clips.push(clip);
        automatic.lastSavedAt = now;
        automatic.lastTriggerStatus = 'saved';
      },
      onError: (error) => errors.push(error),
    });
    const detector = new GameEventDetector({
      game: 'dota2',
      now: () => now,
      onSequenceClosed: (sequence) => engine.closeSequence(sequence),
      onSequenceActivity: (sequence) => engine.extendSequence(sequence),
    });
    const server = createGsiServer({
      game: 'dota2',
      port: 0,
      token,
      now: () => now,
      onStatus: (value) => {
        transport = value;
      },
      onPayload: (value) => {
        assert.equal('auth' in value, false);
        for (const event of detector.ingest(value)) {
          events.push(event);
          automatic.lastEventAt = event.timestamp;
          automatic.label = event.label;
          if (engine.getStatus().recording) {
            engine.trigger(event);
            automatic.lastTriggerStatus = 'pending';
          }
        }
      },
    });
    t.after(async () => {
      await server.stop();
      await engine.stop();
      await rm(root, { recursive: true, force: true });
    });
    const listening = await server.start();
    const endpoint = `http://127.0.0.1:${listening.port}/gsi`;
    const post = (kills, supplied = token) =>
      fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          auth: { token: supplied },
          provider: { appid: 570, timestamp: Math.floor(now / 1000) },
          map: { matchid: '0', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
          player: { steamid: '76561198000000001', kills, activity: 'playing' },
        }),
      });
    const status = () =>
      describeIntegrationStatus(
        {
          game: 'dota2',
          ...engine.getStatus(),
          preSeconds: 2,
          gsi: { ...detector.getStatus(), ...transport },
          events,
          clips,
          automaticHighlights: automatic,
        },
        now,
      );

    assert.equal(status().code, 'waiting-handshake');
    assert.equal((await post(100)).status, 200);
    assert.equal(status().code, 'capture-stopped');

    const source = path.join(root, 'synthetic.mp4');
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
        '10',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-threads',
        '1',
        '-g',
        '20',
        '-bf',
        '0',
        '-movflags',
        '+empty_moov+default_base_moof+frag_keyframe',
        source,
      ],
      root,
    );
    await engine.start({
      game: 'dota2',
      preSeconds: 2,
      postSeconds: 2,
      fps: 30,
      recordingFormat: 'mp4-h264',
      videoEncoder: 'software',
      systemAudioEnabled: false,
      micEnabled: false,
    });
    automatic.captureStartedAt = now;
    detector.resetCaptureSequence();
    for (let kill = 1; kill <= 5; kill++) {
      now = start + 2500 + kill * 500;
      assert.equal((await post(100 + kill)).status, 200);
    }
    assert.equal(status().code, 'highlight-pending');
    assert.deepEqual(
      events.map((event) => event.type),
      ['double-kill', 'triple-kill', 'ultra-kill', 'rampage'],
    );
    assert.equal(engine.getStatus().pendingCount, 1);

    // A bad request cannot make old ready data remain green, and cannot inject a kill.
    now += 1;
    assert.equal((await post(500, 'wrong-synthetic-key')).status, 401);
    assert.equal(status().code, 'request-rejected');
    assert.equal(events.length, 4);
    assert.equal((await post(105)).status, 200);
    assert.equal(status().code, 'highlight-pending');

    await engine.writeChunk(await readFile(source));
    // onClip runs before export cleanup removes the pending request. Wait for
    // both milestones before checking the completed-save status below.
    await waitFor(
      () => (clips.length === 1 && engine.getStatus().pendingCount === 0) || errors.length > 0,
    );
    assert.deepEqual(errors, []);
    assert.equal(clips[0].label, 'Rampage');
    assert.equal(clips[0].sequenceKind, 'dota-multikill');
    assert.ok(Math.abs(clips[0].durationSeconds - 4) < 0.15);
    assert.equal(engine.getStatus().recording, true);
    assert.equal(status().steps.find((step) => step.id === 'highlights').state, 'ok');
    assert.ok(status().lastClip);
    assert.equal(
      (await readdir(path.join(root, 'clips'))).filter((name) => name.endsWith('.mp4')).length,
      1,
    );
    const decoded = await run(['-hide_banner', '-i', clips[0].path, '-f', 'null', '-'], root);
    assert.match(decoded, /Video: h264/);
    assert.equal(JSON.stringify(status()).includes(token), false);
  },
);
