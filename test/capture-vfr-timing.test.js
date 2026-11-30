import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CaptureEngine } from '../src/main/capture-engine.js';
import { selectVideoEncoder } from '../src/main/video-encoder.js';

const require = createRequire(import.meta.url);
const ffmpegPath = require('ffmpeg-static');

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let log = '';
    child.stderr.on('data', (bytes) => {
      log += bytes.toString();
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(log) : reject(new Error(log || `FFmpeg ${code}`)),
    );
  });
}

async function inspect(file) {
  const log = await run([
    '-hide_banner',
    '-nostats',
    '-threads',
    '1',
    '-i',
    file,
    '-vf',
    'showinfo',
    '-af',
    'ashowinfo',
    '-fps_mode',
    'passthrough',
    '-f',
    'null',
    '-',
  ]);
  return {
    log,
    video: Array.from(
      log.matchAll(/Parsed_showinfo_\d+[^\n]*\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\d.-]+)/g),
      (match) => Number(match[1]),
    ),
    audio: Array.from(
      log.matchAll(/Parsed_ashowinfo_\d+[^\n]*pts_time:([\d.-]+)[^\n]*nb_samples:(\d+)/g),
      (match) => ({ at: Number(match[1]), samples: Number(match[2]) }),
    ),
  };
}

for (const { preference, liveExport } of ['software', 'auto'].flatMap((preference) =>
  [false, true].map((liveExport) => ({ preference, liveExport })),
)) {
  test(
    `a trimmed VFR highlight preserves sub-frame timing and AAC with ${preference} ${liveExport ? 'during capture' : 'after stopping'}`,
    { timeout: 30_000 },
    async (t) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'clutch-vfr-timing-'));
      const clips = [];
      const errors = [];
      let now = 1_700_000_000_000;
      const engine = new CaptureEngine({
        ffmpegPath,
        clipsDir: path.join(root, 'clips'),
        tempDir: path.join(root, 'buffer'),
        now: () => now,
        onClip: (clip) => clips.push(clip),
        onError: (error) => errors.push(error.message),
      });
      try {
        const source = path.join(root, 'fine-clock.mp4');
        await run([
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=160x90:rate=30',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=880:sample_rate=48000',
          '-t',
          '8',
          '-vf',
          // Alternate 10 ms and roughly 56.67 ms gaps. A nominal 1/30 clock
          // quantizes these pairs and loses a real frame at this trim boundary.
          'settb=1/30000,setpts=PTS-350*(1-cos(N*PI))',
          '-fps_mode',
          'passthrough',
          '-enc_time_base:v',
          '1:30000',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-threads',
          '1',
          '-g',
          '60',
          '-bf',
          '0',
          '-force_key_frames',
          'expr:gte(t,n_forced*2)',
          '-video_track_timescale',
          '30000',
          '-c:a',
          'aac',
          '-movflags',
          '+empty_moov+default_base_moof+frag_keyframe',
          source,
        ]);
        const original = await inspect(source);
        const sourceGaps = original.video.slice(1).map((pts, index) => pts - original.video[index]);
        assert.ok(
          Math.min(...sourceGaps) > 0.008 && Math.min(...sourceGaps) < 0.012,
          'the fixture must keep the tightly spaced frames instead of resampling them',
        );
        assert.ok(
          Math.max(...sourceGaps) > 0.055 && Math.max(...sourceGaps) < 0.058,
          'the paired gaps keep the average close to the nominal 30 FPS',
        );
        await engine.start({
          game: 'cs2',
          // Keep the nonzero trim within one source GOP, so this regression
          // isolates the encoder clock from concat's audio-boundary durations.
          preSeconds: 0.5,
          postSeconds: 0.5,
          fps: 60,
          recordingFormat: 'mp4-h264',
          videoEncoder: preference,
          systemAudioEnabled: true,
          micEnabled: false,
        });
        // Keep this case on the shutdown path regardless of machine speed.
        if (!liveExport) clearInterval(engine.session.timer);
        now += 3000;
        engine.trigger({ game: 'cs2', timestamp: now, label: 'Synthetic VFR timing regression' });
        await engine.writeChunk(await readFile(source));
        if (liveExport) {
          const deadline = Date.now() + 20_000;
          while (!clips.length && !errors.length && Date.now() < deadline) await delay(25);
          assert.deepEqual(errors, []);
          assert.equal(clips.length, 1, 'the paced export completes while capture is still active');
          assert.equal(engine.getStatus().recording, true);
        }
        await engine.stop();
        assert.deepEqual(errors, []);
        assert.equal(clips.length, 1);
        const exported = await inspect(clips[0].path);
        const expected = original.video.filter((pts) => pts >= 2.5 && pts < 3.5);
        assert.equal(exported.video.length, expected.length, 'the trim keeps each original frame');
        assert.ok(expected.length >= 29 && expected.length <= 31);
        for (let index = 0; index < expected.length; index++) {
          const expectedOffset = expected[index] - expected[0];
          const actualOffset = exported.video[index] - exported.video[0];
          assert.ok(
            Math.abs(actualOffset - expectedOffset) < 0.001,
            `frame ${index} must retain its fine timestamp after the trim`,
          );
        }
        assert.match(exported.log, /Audio: aac/);
        assert.ok(exported.audio.length > 0);
        assert.ok(Math.abs(exported.audio[0].at) < 0.05);
        const audioEnd = exported.audio.at(-1).at + exported.audio.at(-1).samples / 48000;
        assert.ok(Math.abs(audioEnd - 1) < 0.08, 'AAC covers the requested one-second trim');
        assert.equal(clips[0].durationSeconds, 1);
        const encoder = await selectVideoEncoder(ffmpegPath, { videoEncoder: preference });
        assert.equal(clips[0].encoding.exportEncoder, encoder.name);
        t.diagnostic(`Fine VFR timestamps preserved through ${encoder.name}; AAC end ${audioEnd}.`);
      } finally {
        await engine.stop();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}
