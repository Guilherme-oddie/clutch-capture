import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { constants, getPriority } from 'node:os';
import {
  bufferInputArgs,
  lowerExportPriority,
  markVideoEncoderUnavailable,
  probeNvenc,
  selectVideoEncoder,
  videoEncoderArgs,
} from '../src/main/video-encoder.js';

test('export scheduling ignores invalid PIDs and treats operating system failures as nonfatal', () => {
  let calls = 0;
  const applyPriority = () => {
    calls++;
    throw new Error('Access denied or process already exited');
  };
  for (const pid of [0, -1, undefined, NaN, 1.5, '123']) {
    assert.equal(lowerExportPriority(pid, { applyPriority }), false);
  }
  assert.equal(calls, 0, 'invalid PIDs must not change the current process priority');
  assert.equal(lowerExportPriority(123, { applyPriority }), false);
  assert.equal(calls, 1, 'an OS scheduling failure must remain best-effort');
});

test('export priority is lowered on a child process without changing its parent', async () => {
  const parentPriority = getPriority();
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
    windowsHide: true,
    shell: false,
    stdio: 'ignore',
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    assert.equal(lowerExportPriority(child.pid), true);
    assert.equal(getPriority(child.pid), constants.priority.PRIORITY_BELOW_NORMAL);
    assert.equal(getPriority(), parentPriority);
  } finally {
    child.kill();
    await closed;
  }
});

test('fragmented MP4 buffering only copies H.264 and AAC with no video encoding flags', () => {
  const args = bufferInputArgs({ recordingFormat: 'mp4-h264', encoder: 'h264_nvenc', fps: 60 });
  assert.equal(args[args.indexOf('-f') + 1], 'mp4');
  assert.equal(args[args.indexOf('-c:v') + 1], 'copy');
  assert.equal(args[args.indexOf('-c:a') + 1], 'copy');
  for (const option of [
    '-vf',
    '-r',
    '-g',
    '-force_key_frames',
    '-keyint_min',
    '-preset',
    '-crf',
    '-cq',
    '-b:a',
  ]) {
    assert.ok(!args.includes(option), `${option} must not alter the original compressed stream`);
  }
  assert.ok(bufferInputArgs({ recordingFormat: 'mp4-h264', audioEnabled: false }).includes('-an'));
  assert.throws(() => bufferInputArgs({ recordingFormat: 'screen' }), /Invalid recording format/);
});

test('legacy VP8 uses the selected encoder and independently decodable two second GOPs', () => {
  const software = bufferInputArgs({ encoder: 'libx264', fps: 30 });
  assert.equal(software[software.indexOf('-f') + 1], 'webm');
  assert.equal(software[software.indexOf('-c:v') + 1], 'libx264');
  assert.equal(software[software.indexOf('-g') + 1], '60');
  const hardware = bufferInputArgs({ encoder: 'h264_nvenc', fps: 60 });
  assert.equal(hardware[hardware.indexOf('-g') + 1], '120');
  assert.equal(hardware[hardware.indexOf('-forced-idr') + 1], '1');
  assert.equal(hardware[hardware.indexOf('-bf') + 1], '0');
  assert.equal(hardware[hardware.indexOf('-c:a') + 1], 'aac');
  const exportArgs = videoEncoderArgs('h264_nvenc', { quality: 20 });
  assert.equal(exportArgs[exportArgs.indexOf('-cq') + 1], '20');
  assert.ok(!exportArgs.includes('-r'), 'exports preserve the captured cadence');
});

test('NVENC probe performs an actual encode and rejects a driver initialization error', async () => {
  let invocation;
  const result = await probeNvenc('synthetic-ffmpeg', {
    spawnProcess: (executable, args, options) => {
      invocation = { executable, args, options };
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        child.stderr.emit(
          'data',
          Buffer.from('Driver does not support the required nvenc API version'),
        );
        child.emit('close', 1);
      });
      return child;
    },
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /Driver does not support/);
  assert.ok(invocation.args.includes('h264_nvenc'));
  assert.ok(invocation.args.includes('-frames:v'));
  assert.ok(!invocation.args.includes('-encoders'));
  assert.equal(invocation.options.shell, false);
  assert.equal(invocation.options.windowsHide, true);
});

test('NVENC spawn failure and a stuck driver resolve to software-safe probe results', async () => {
  const failed = await probeNvenc('missing-ffmpeg', {
    spawnProcess: () => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('error', new Error('ENOENT')));
      return child;
    },
  });
  assert.equal(failed.available, false);
  assert.match(failed.reason, /ENOENT/);
  let killed = false;
  const timeout = await probeNvenc('blocked-driver', {
    timeoutMs: 10,
    spawnProcess: () => {
      const child = new EventEmitter();
      child.kill = () => {
        killed = true;
      };
      return child;
    },
  });
  assert.equal(killed, true);
  assert.equal(timeout.available, false);
  assert.match(timeout.reason, /timed out/);
});

test('encoder selection caches the real probe per executable and allows explicit software', async () => {
  let probes = 0;
  const probe = async () => {
    probes++;
    return { available: true };
  };
  const choices = await Promise.all([
    selectVideoEncoder('available-encoder-test', { probe }),
    selectVideoEncoder('available-encoder-test', { probe }),
  ]);
  assert.equal(probes, 1);
  assert.ok(choices.every((choice) => choice.name === 'h264_nvenc'));
  assert.equal(
    (await selectVideoEncoder('available-encoder-test', { videoEncoder: 'software', probe })).name,
    'libx264',
  );
  assert.equal(probes, 1);
  markVideoEncoderUnavailable('available-encoder-test', 'Device disconnected');
  assert.deepEqual(await selectVideoEncoder('available-encoder-test', { probe }), {
    name: 'libx264',
    reason: 'Device disconnected',
  });
  assert.equal(probes, 1);
});

test('a failed or throwing driver probe falls back without requiring an NVIDIA GPU', async () => {
  assert.equal(
    (
      await selectVideoEncoder('no-gpu-test', {
        probe: async () => ({ available: false, reason: 'No capable devices' }),
      })
    ).name,
    'libx264',
  );
  assert.equal(
    (
      await selectVideoEncoder('probe-throws-test', {
        probe: async () => {
          throw new Error('Driver error');
        },
      })
    ).name,
    'libx264',
  );
  await assert.rejects(
    selectVideoEncoder('invalid-choice', { videoEncoder: 'turbo' }),
    /Invalid video encoder preference/,
  );
});
