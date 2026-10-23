import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SEGMENT_SECONDS = 2;
const MAX_PENDING = 12;
const MAX_EXPORTS = 2;
const SEGMENT_NAME = /^segment-\d{9}\.mp4$/;

function boundedNumber(value, fallback, minimum, maximum) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new RangeError(`Expected a number between ${minimum} and ${maximum}.`);
  }
  return number;
}

// Only engine-generated relative names are accepted, even if a list is damaged.
export function parseSegmentList(csv) {
  const segments = [];
  for (const line of csv.split(/\r?\n/)) {
    const match = /^(?:"([^"]+)"|([^,]+)),([^,]+),([^,]+)$/.exec(line.trim());
    if (!match) continue;
    const name = match[1] || match[2];
    const start = Number(match[3]);
    const end = Number(match[4]);
    if (
      SEGMENT_NAME.test(name) &&
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      start >= 0 &&
      end > start
    ) {
      segments.push({ name, start, end });
    }
  }
  return segments.sort((a, b) => a.start - b.start);
}

function processFailure(result, stderr) {
  const detail = stderr.trim().split(/\r?\n/).slice(-5).join(' ').slice(-1400);
  return new Error(
    `FFmpeg stopped (${result.error?.message || result.signal || result.code}).${detail ? ` ${detail}` : ''}`,
  );
}

function launch(ffmpegPath, args, cwd) {
  const child = spawn(ffmpegPath, args, {
    cwd,
    windowsHide: true,
    shell: false,
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  let spawnError;
  child.stderr.on('data', (data) => {
    stderr = (stderr + data.toString()).slice(-16000);
  });
  // EPIPE must not become an unhandled EventEmitter error during shutdown.
  child.stdin.on('error', () => {});
  const ready = new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.on('error', (error) => {
    spawnError = error;
  });
  const done = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal, error: spawnError }));
  });
  return { child, ready, done, stderr: () => stderr };
}

async function finishProcess(process, timeoutMs = 20000) {
  let timer;
  try {
    return await Promise.race([
      process.done,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          process.child.kill('SIGKILL');
          resolve({ code: null, signal: 'timeout' });
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Receives every chunk of ONE continuous MediaRecorder WebM stream, in order.
 * The renderer mixes desktop and microphone audio before sending that stream.
 * Never restart MediaRecorder per chunk: later chunks depend on its first header.
 */
export class CaptureEngine {
  constructor({ ffmpegPath, clipsDir, tempDir, onStatus, onClip, onError, now = Date.now }) {
    this.ffmpegPath = ffmpegPath;
    this.clipsDir = path.resolve(clipsDir);
    this.tempDir = path.resolve(tempDir);
    this.onStatus = onStatus;
    this.onClip = onClip;
    this.onError = onError;
    this.now = now;
    this.session = null;
    this.starting = false;
  }

  getStatus() {
    const session = this.session;
    if (!session) return { recording: false, bufferSeconds: 0, pendingCount: 0 };
    const segments = [...session.segments.values()].sort((a, b) => a.start - b.start);
    const available = segments.length ? segments.at(-1).end - segments[0].start : 0;
    return {
      recording: session.recording,
      bufferSeconds: Math.min(session.preSeconds, Math.max(0, available)),
      pendingCount: session.pending.size,
    };
  }

  isBusy() {
    return Boolean(this.session || this.starting);
  }

  async start({
    game,
    preSeconds = 20,
    postSeconds = 10,
    fps = 60,
    systemAudioEnabled = true,
    micEnabled = true,
  } = {}) {
    if (this.session || this.starting)
      throw new Error('A recording is already active or finishing.');
    const pre = boundedNumber(preSeconds, 20, 0, 120);
    const post = boundedNumber(postSeconds, 10, 0, 60);
    if (![30, 60].includes(fps))
      throw new RangeError('The recording frame rate must be 30 or 60 FPS.');
    if (pre + post <= 0) throw new RangeError('The highlight duration must be greater than zero.');
    if (!this.ffmpegPath) throw new Error('FFmpeg is unavailable. Reinstall the application.');
    this.starting = true;
    let runDir;
    let session;
    try {
      await Promise.all([
        mkdir(this.clipsDir, { recursive: true }),
        mkdir(this.tempDir, { recursive: true }),
      ]);
      runDir = await mkdtemp(path.join(this.tempDir, 'capture-'));
      session = {
        runDir,
        game: String(game || 'dota2'),
        preSeconds: pre,
        postSeconds: post,
        startedAt: this.now(),
        recording: true,
        accepting: true,
        stopping: false,
        segments: new Map(),
        pending: new Map(),
        exports: new Set(),
        writeTail: Promise.resolve(),
        pollPromise: null,
        stopPromise: null,
        finalizing: false,
        failed: false,
        prunedThrough: -1,
      };
      const audioArgs =
        systemAudioEnabled || micEnabled
          ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '160k']
          : ['-an'];
      session.process = launch(
        this.ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'warning',
          '-y',
          '-probesize',
          '1000000',
          '-analyzeduration',
          '1000000',
          '-f',
          'webm',
          '-i',
          'pipe:0',
          '-map',
          '0:v:0',
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          '-threads',
          '2',
          '-r',
          String(fps),
          '-g',
          String(fps * SEGMENT_SECONDS),
          '-keyint_min',
          String(fps * SEGMENT_SECONDS),
          '-force_key_frames',
          `expr:gte(t,n_forced*${SEGMENT_SECONDS})`,
          '-sc_threshold',
          '0',
          ...audioArgs,
          '-f',
          'segment',
          '-segment_time',
          String(SEGMENT_SECONDS),
          '-segment_format',
          'mp4',
          '-segment_format_options',
          'movflags=+faststart',
          '-segment_list',
          'segments.csv',
          '-segment_list_type',
          'csv',
          '-segment_list_size',
          '256',
          '-segment_list_flags',
          '+live',
          '-reset_timestamps',
          '1',
          'segment-%09d.mp4',
        ],
        runDir,
      );
      this.session = session;
      await session.process.ready;
      session.process.done.then((result) => {
        if (session.stopping) return;
        session.accepting = false;
        session.recording = false;
        session.failed = true;
        this.reportError(processFailure(result, session.process.stderr()));
        this.stop().catch((error) => this.reportError(error));
      });
      if (!session.stopping) {
        session.timer = setInterval(() => {
          this.refreshSegments(session).catch((error) => this.reportError(error));
        }, 500);
        session.timer.unref?.();
      }
      this.emitStatus();
      return this.getStatus();
    } catch (error) {
      if (session?.process) {
        session.stopping = true;
        session.process.child.kill('SIGKILL');
        await finishProcess(session.process);
      }
      if (runDir) await rm(runDir, { recursive: true, force: true });
      this.session = null;
      this.reportError(error);
      this.emitStatus();
      throw error;
    } finally {
      this.starting = false;
    }
  }

  async writeChunk(chunk) {
    const session = this.session;
    if (!session?.accepting) throw new Error('The recorder is not accepting video data.');
    if (!(chunk instanceof Uint8Array))
      throw new TypeError('Video chunks must be Uint8Array bytes.');
    if (!chunk.byteLength) return;
    const buffer = Buffer.from(chunk);
    const operation = session.writeTail.then(
      () =>
        new Promise((resolve, reject) => {
          if (session.process.child.stdin.destroyed) {
            reject(new Error('The video encoder stopped accepting data.'));
            return;
          }
          // The write callback waits until the entire chunk has passed through the
          // writable queue. Serializing writes preserves MediaRecorder byte order.
          session.process.child.stdin.write(buffer, (error) => (error ? reject(error) : resolve()));
        }),
    );
    session.writeTail = operation.catch(() => {});
    return operation;
  }

  trigger({ id = randomUUID(), label = 'Highlight', timestamp = this.now(), game } = {}) {
    const session = this.session;
    if (!session?.accepting) throw new Error('Start recording before saving a highlight.');
    if (session.pending.size >= MAX_PENDING)
      throw new Error('Twelve highlights are already being processed.');
    const eventTime = Number(timestamp);
    if (!Number.isFinite(eventTime)) throw new TypeError('Highlight timestamps must be finite.');
    const eventSeconds = Math.max(0, (Math.min(eventTime, this.now()) - session.startedAt) / 1000);
    const token = randomUUID();
    const pending = {
      token,
      id: String(id).slice(0, 200),
      label: String(label).slice(0, 200),
      game: String(game || session.game).slice(0, 80),
      timestamp: Math.min(eventTime, this.now()),
      start: Math.max(0, eventSeconds - session.preSeconds),
      end: eventSeconds + session.postSeconds,
      exporting: false,
    };
    session.pending.set(token, pending);
    this.processPending(session);
    this.emitStatus();
    return {
      id: pending.id,
      label: pending.label,
      game: pending.game,
      timestamp: pending.timestamp,
      status: 'pending',
    };
  }

  async stop() {
    const session = this.session;
    if (!session) return;
    if (session.stopPromise) return session.stopPromise;
    session.stopping = true;
    session.accepting = false;
    clearInterval(session.timer);
    session.stopPromise = (async () => {
      // A blocked input pipe must not prevent shutdown forever. Killing the
      // child also releases outstanding stdin write callbacks.
      const shutdownTimer = setTimeout(() => session.process.child.kill('SIGKILL'), 20000);
      shutdownTimer.unref?.();
      try {
        // Include all writes accepted before stop(), then let the muxer close its
        // last MP4 segment and flush the final CSV entry.
        await session.writeTail;
        session.process.child.stdin.end();
        const result = await finishProcess(session.process);
        clearTimeout(shutdownTimer);
        session.recording = false;
        if ((result.code !== 0 || result.error) && !session.failed) {
          session.failed = true;
          this.reportError(processFailure(result, session.process.stderr()));
        }
        await this.refreshSegments(session);
        session.finalizing = true;
        while (session.pending.size) {
          this.processPending(session);
          if (!session.exports.size) break;
          await Promise.race(session.exports);
        }
      } finally {
        clearTimeout(shutdownTimer);
        session.recording = false;
        // Exports have settled before removing their source files.
        await Promise.allSettled([...session.exports]);
        await rm(session.runDir, { recursive: true, force: true });
        if (this.session === session) this.session = null;
        this.emitStatus();
      }
    })();
    return session.stopPromise;
  }

  async refreshSegments(session) {
    if (session.pollPromise) return session.pollPromise;
    session.pollPromise = (async () => {
      let csv;
      try {
        csv = await readFile(path.join(session.runDir, 'segments.csv'), 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
      for (const record of parseSegmentList(csv)) {
        if (!session.segments.has(record.name) && record.end > session.prunedThrough) {
          session.segments.set(record.name, { ...record, users: 0 });
        }
      }
      this.processPending(session);
      await this.pruneSegments(session);
      this.emitStatus();
    })();
    try {
      await session.pollPromise;
    } finally {
      session.pollPromise = null;
    }
  }

  processPending(session) {
    const segments = [...session.segments.values()].sort((a, b) => a.start - b.start);
    const availableEnd = segments.at(-1)?.end || 0;
    for (const pending of session.pending.values()) {
      if (pending.exporting) continue;
      if (!session.finalizing && availableEnd + 0.001 < pending.end) continue;
      const start = Math.max(pending.start, segments[0]?.start || 0);
      const end = Math.min(pending.end, availableEnd);
      const selected = segments.filter((segment) => segment.end > start && segment.start < end);
      if (!selected.length || end - start < 0.05) {
        session.pending.delete(pending.token);
        this.reportError(new Error(`There is no buffered video for “${pending.label}”.`));
        continue;
      }
      if (session.exports.size >= MAX_EXPORTS) break;
      pending.exporting = true;
      for (const segment of selected) segment.users += 1;
      const job = this.exportClip(session, pending, selected, start, end)
        .catch((error) => this.reportError(error))
        .finally(() => {
          for (const segment of selected) segment.users -= 1;
          session.pending.delete(pending.token);
          session.exports.delete(job);
          this.processPending(session);
          this.emitStatus();
        });
      session.exports.add(job);
    }
  }

  async exportClip(session, pending, segments, start, end) {
    const stem = `highlight-${pending.token}`;
    const clipPath = path.join(this.clipsDir, `${stem}.mp4`);
    const partialPath = path.join(this.clipsDir, `${stem}.partial.mp4`);
    const metadataPath = path.join(this.clipsDir, `${stem}.json`);
    const listPath = path.join(session.runDir, `${stem}.ffconcat`);
    const duration = end - start;
    // Names are generated internally and validated by parseSegmentList. Using
    // relative paths avoids shell/concat quoting problems in Windows user paths.
    await writeFile(
      listPath,
      `ffconcat version 1.0\n${segments.map((segment) => `file '${segment.name}'`).join('\n')}\n`,
    );
    try {
      const encoder = launch(
        this.ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'warning',
          '-y',
          '-f',
          'concat',
          '-safe',
          '1',
          '-i',
          listPath,
          '-ss',
          String(Math.max(0, start - segments[0].start)),
          '-t',
          String(duration),
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '20',
          '-pix_fmt',
          'yuv420p',
          '-threads',
          '2',
          '-c:a',
          'aac',
          '-b:a',
          '160k',
          '-movflags',
          '+faststart',
          partialPath,
        ],
        session.runDir,
      );
      await encoder.ready;
      encoder.child.stdin.end();
      const result = await finishProcess(encoder, 120000);
      if (result.code !== 0 || result.error) throw processFailure(result, encoder.stderr());
      await rename(partialPath, clipPath);
      const clip = {
        id: pending.id,
        label: pending.label,
        game: pending.game,
        createdAt: new Date(pending.timestamp).toISOString(),
        durationSeconds: Math.round(duration * 1000) / 1000,
        path: clipPath,
      };
      await writeFile(`${metadataPath}.tmp`, JSON.stringify(clip, null, 2));
      await rename(`${metadataPath}.tmp`, metadataPath);
      try {
        await this.onClip?.(clip);
      } catch (error) {
        this.reportError(error);
      }
    } finally {
      await Promise.allSettled([
        rm(listPath, { force: true }),
        rm(partialPath, { force: true }),
        rm(`${metadataPath}.tmp`, { force: true }),
      ]);
    }
  }

  async pruneSegments(session) {
    const latestEnd = Math.max(0, ...[...session.segments.values()].map((segment) => segment.end));
    let keepAfter = latestEnd - session.preSeconds - session.postSeconds - 10;
    for (const pending of session.pending.values()) keepAfter = Math.min(keepAfter, pending.start);
    for (const segment of session.segments.values()) {
      if (segment.end < keepAfter && segment.users === 0) {
        await rm(path.join(session.runDir, segment.name), { force: true });
        session.segments.delete(segment.name);
        // FFmpeg's rolling CSV still mentions recently removed files. Remember
        // the boundary so the next poll cannot add those files back.
        session.prunedThrough = Math.max(session.prunedThrough, segment.end);
      }
    }
  }

  reportError(error) {
    try {
      this.onError?.(error instanceof Error ? error : new Error(String(error)));
    } catch {
      /* Consumer callbacks must not strand encoder processes. */
    }
  }

  emitStatus() {
    try {
      this.onStatus?.(this.getStatus());
    } catch (error) {
      this.reportError(error);
    }
  }
}
