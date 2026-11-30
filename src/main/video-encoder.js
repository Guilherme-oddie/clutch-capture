import { spawn } from 'node:child_process';
import { constants, setPriority } from 'node:os';

const encoderCache = new Map();

/** Exporting a saved clip can yield CPU time without slowing the live capture. */
export function lowerExportPriority(pid, { applyPriority = setPriority } = {}) {
  // Never accept 0: os.setPriority(0, ...) would change the application's priority.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    applyPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
    return true;
  } catch {
    // Windows may deny the change, or the short export may already have exited.
    // Scheduling is best-effort and must not turn a valid clip into a failure.
    return false;
  }
}

export function videoEncoderArgs(encoder, { quality = 23, fps, segmentSeconds = 2 } = {}) {
  const args =
    encoder === 'h264_nvenc'
      ? [
          '-c:v',
          'h264_nvenc',
          '-preset',
          'p3',
          '-tune',
          'll',
          '-rc',
          'vbr',
          '-cq',
          String(quality),
          '-b:v',
          '0',
          '-bf',
          '0',
          '-forced-idr',
          '1',
          '-zerolatency',
          '1',
        ]
      : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(quality), '-threads', '2'];
  args.push('-pix_fmt', 'yuv420p');
  if (fps) {
    args.push(
      '-r',
      String(fps),
      '-g',
      String(fps * segmentSeconds),
      '-force_key_frames',
      `expr:gte(t,n_forced*${segmentSeconds})`,
    );
    if (encoder !== 'h264_nvenc') {
      args.push('-keyint_min', String(fps * segmentSeconds), '-sc_threshold', '0');
    }
  }
  return args;
}

/** No device is opened: a tiny synthetic encode tests the driver, not just its listing. */
export function probeNvenc(ffmpegPath, { spawnProcess = spawn, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    let child;
    let stderr = '';
    let timer;
    let settled = false;
    const finish = (available, reason = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ available, reason });
    };
    try {
      child = spawnProcess(
        ffmpegPath,
        [
          '-hide_banner',
          '-nostdin',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=c=black:s=1280x720:r=30',
          '-frames:v',
          '3',
          '-an',
          ...videoEncoderArgs('h264_nvenc'),
          '-f',
          'null',
          '-',
        ],
        { windowsHide: true, shell: false, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      child.stderr?.on('data', (data) => {
        stderr = (stderr + data.toString()).slice(-1600);
      });
      child.once('error', (error) => finish(false, error.message));
      child.once('close', (code) =>
        finish(code === 0, code === 0 ? '' : stderr.trim() || `NVENC probe exited ${code}.`),
      );
      timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(false, 'NVENC probe timed out.');
      }, timeoutMs);
    } catch (error) {
      finish(false, error.message);
    }
  });
}

export async function selectVideoEncoder(
  ffmpegPath,
  { videoEncoder = 'auto', probe = probeNvenc } = {},
) {
  if (!['auto', 'software'].includes(videoEncoder))
    throw new RangeError('Invalid video encoder preference.');
  if (videoEncoder === 'software')
    return { name: 'libx264', reason: 'Software encoding selected.' };
  if (!encoderCache.has(ffmpegPath)) {
    encoderCache.set(
      ffmpegPath,
      Promise.resolve()
        .then(() => probe(ffmpegPath))
        .then((result) =>
          result.available
            ? { name: 'h264_nvenc', reason: '' }
            : { name: 'libx264', reason: result.reason || 'NVENC is unavailable.' },
        )
        .catch((error) => ({ name: 'libx264', reason: error.message || String(error) })),
    );
  }
  return encoderCache.get(ffmpegPath);
}

export function markVideoEncoderUnavailable(ffmpegPath, reason) {
  encoderCache.set(
    ffmpegPath,
    Promise.resolve({ name: 'libx264', reason: String(reason || 'NVENC failed.') }),
  );
}

export function bufferInputArgs({
  recordingFormat = 'webm-vp8',
  encoder = 'libx264',
  fps = 60,
  audioEnabled = true,
} = {}) {
  if (!['webm-vp8', 'mp4-h264'].includes(recordingFormat))
    throw new RangeError('Invalid recording format.');
  const copy = recordingFormat === 'mp4-h264';
  return [
    '-probesize',
    '1000000',
    '-analyzeduration',
    '1000000',
    '-f',
    copy ? 'mp4' : 'webm',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
    ...(copy
      ? ['-c:v', 'copy']
      : ['-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', ...videoEncoderArgs(encoder, { fps })]),
    ...(audioEnabled
      ? ['-map', '0:a:0?', '-c:a', copy ? 'copy' : 'aac', ...(copy ? [] : ['-b:a', '160k'])]
      : ['-an']),
  ];
}
