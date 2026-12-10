import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Decode only the short test sample to verify video and report its average frame rate. */
export async function inspectQuickCapture(ffmpegPath, clipPath) {
  const { stdout, stderr } = await run(
    ffmpegPath,
    [
      '-hide_banner',
      '-nostdin',
      '-nostats',
      '-loglevel',
      'info',
      '-xerror',
      '-threads',
      '2',
      '-i',
      clipPath,
      '-map',
      '0:v:0',
      '-an',
      '-fps_mode',
      'passthrough',
      '-progress',
      'pipe:1',
      '-f',
      'null',
      '-',
    ],
    { windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024 },
  ).catch((cause) => {
    throw new Error('The capture test did not produce playable video.', { cause });
  });
  const source = stderr.split('Stream mapping:')[0];
  const video = source.split(/\r?\n/).find((line) => /Stream #[^\n]+: Video:/.test(line));
  const dimensions = video?.match(/\b(\d{2,5})x(\d{2,5})\b/);
  const timestamp = source.match(/Duration:\s+(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const seconds =
    timestamp && Number(timestamp[1]) * 3600 + Number(timestamp[2]) * 60 + Number(timestamp[3]);
  const frames = Number([...stdout.matchAll(/^frame=(\d+)\s*$/gm)].at(-1)?.[1]);
  if (!dimensions || !(seconds > 0) || !(frames > 0)) {
    throw new Error('The capture test did not produce playable video.');
  }
  return {
    width: Number(dimensions[1]),
    height: Number(dimensions[2]),
    fps: Math.round((10 * frames) / seconds) / 10,
    hasAudio: /Stream #[^\n]+: Audio:/.test(source),
  };
}
