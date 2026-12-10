import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DOTA_SEQUENCE_WINDOW_MS } from '../core/game-events.js';
import { HIGHLIGHT_QUEUE_FULL } from './highlight-errors.js';
import {
  bufferInputArgs,
  lowerExportPriority,
  markVideoEncoderUnavailable,
  selectVideoEncoder,
  videoEncoderArgs,
} from './video-encoder.js';

const SEGMENT_SECONDS = 2;
const MAX_PENDING = 12;
const MAX_EXPORTS = 1;
const SEGMENT_NAME = /^segment-\d{9}\.mp4$/;
const RECORDING_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CAPTURE_TEST_DURATION_TOLERANCE = 2;
const MULTIKILL_TIERS = new Map([
  ['double-kill', 2],
  ['triple-kill', 3],
  ['ultra-kill', 4],
  ['rampage', 5],
  ['ace', 5],
]);

function boundedNumber(value, fallback, minimum, maximum) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new RangeError(`Expected a number between ${minimum} and ${maximum}.`);
  }
  return number;
}

function groupRecord(pending, completed = false) {
  return {
    token: pending.token,
    id: pending.id,
    acceptedTier: pending.tier,
    closed: pending.closed,
    closureReason: pending.closureReason,
    completed,
  };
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

function captureOutputArgs(gameplay) {
  const segmentOptions = [
    ['segment_time', String(SEGMENT_SECONDS)],
    ['segment_format', 'mp4'],
    ['segment_list', 'segments.csv'],
    ['segment_list_type', 'csv'],
    ['segment_list_size', '256'],
    ['segment_list_flags', '+live'],
    ['reset_timestamps', '1'],
  ];
  const segmentFile = 'segment-%09d.mp4';
  if (!gameplay) {
    return [
      '-f',
      'segment',
      ...segmentOptions.flatMap(([option, value]) => [`-${option}`, value]),
      segmentFile,
    ];
  }

  // The tee muxer shares the encoded packets with both outputs. FFmpeg parses
  // its separator and quoting characters even though spawn does not use a shell.
  const segmentMuxer = segmentOptions.map(([option, value]) => `${option}=${value}`).join(':');
  const archiveFile = gameplay.partialPath.replace(/[\\'|]/g, '\\$&');
  // Flush completed fragments even when their bytes do not fill the I/O buffer.
  const archiveMuxer =
    'f=mp4:onfail=abort:flush_packets=1:movflags=+frag_keyframe+empty_moov+default_base_moof';
  return [
    '-flags',
    '+global_header',
    '-f',
    'tee',
    `[f=segment:onfail=abort:${segmentMuxer}]${segmentFile}|[${archiveMuxer}]${archiveFile}`,
  ];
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
 * Receives every chunk of ONE continuous MediaRecorder MP4 or WebM stream, in order.
 * The renderer mixes desktop and microphone audio before sending that stream.
 * Never restart MediaRecorder per chunk: later chunks depend on its first header.
 * H.264/AAC fragmented MP4 is remuxed directly; the legacy VP8 path is transcoded.
 */
export class CaptureEngine {
  constructor({
    ffmpegPath,
    clipsDir,
    testClipsDir,
    tempDir,
    onStatus,
    onClip,
    finishGameplay,
    onError,
    now = Date.now,
  }) {
    this.ffmpegPath = ffmpegPath;
    this.clipsDir = path.resolve(clipsDir);
    this.testClipsDir = testClipsDir ? path.resolve(testClipsDir) : null;
    this.tempDir = path.resolve(tempDir);
    this.onStatus = onStatus;
    this.onClip = onClip;
    this.finishGameplay = finishGameplay;
    this.onError = onError;
    this.now = now;
    this.session = null;
    this.starting = false;
    this.startup = null;
  }

  getStatus() {
    const session = this.session;
    if (!session) return { recording: false, bufferSeconds: 0, pendingCount: 0, deferredCount: 0 };
    const segments = [...session.segments.values()].sort((a, b) => a.start - b.start);
    const available = segments.length ? segments.at(-1).end - segments[0].start : 0;
    const exportTiming = session.configuredExportTiming || session.exportTiming || 'live';
    return {
      recording: session.recording,
      bufferSeconds: Math.min(session.preSeconds, Math.max(0, available)),
      pendingCount: session.quickTest ? 0 : session.pending.size,
      exportTiming,
      deferredCount:
        !session.quickTest && session.exportTiming === 'after-capture'
          ? [...session.pending.values()].filter((pending) => !pending.exporting).length
          : 0,
      ...(session.encoding ? { encoding: { ...session.encoding } } : {}),
    };
  }

  isBusy() {
    return Boolean(this.session || this.starting);
  }

  waitForInputClosed() {
    if (this.session) return this.session.inputClosed || Promise.resolve();
    if (this.startup) return this.startup.settled.then(() => this.waitForInputClosed());
    return Promise.resolve();
  }

  completeInput(session) {
    session.recording = false;
    session.resolveInputClosed?.();
  }

  prepareEncoder({ videoEncoder = 'auto' } = {}) {
    return selectVideoEncoder(this.ffmpegPath, { videoEncoder });
  }

  async start({
    game,
    gameTitle,
    preSeconds = 20,
    postSeconds = 10,
    fps = 60,
    systemAudioEnabled = true,
    micEnabled = true,
    recordingFormat = 'webm-vp8',
    videoEncoder = 'auto',
    exportTiming = 'live',
    recordingStartedAt,
    quickTest,
    gameplay,
  } = {}) {
    if (this.session || this.starting)
      throw new Error('A recording is already active or finishing.');
    const pre = boundedNumber(preSeconds, 20, 0, 120);
    const post = boundedNumber(postSeconds, 10, 0, 60);
    if (![30, 60].includes(fps))
      throw new RangeError('The recording frame rate must be 30 or 60 FPS.');
    if (pre + post <= 0) throw new RangeError('The highlight duration must be greater than zero.');
    if (!this.ffmpegPath) throw new Error('FFmpeg is unavailable. Reinstall the application.');
    if (!['mp4-h264', 'webm-vp8'].includes(recordingFormat))
      throw new RangeError('Invalid recording format.');
    if (!['auto', 'software'].includes(videoEncoder))
      throw new RangeError('Invalid video encoder preference.');
    if (!['live', 'after-capture'].includes(exportTiming))
      throw new RangeError('Invalid export timing.');
    if (
      recordingStartedAt !== undefined &&
      (typeof recordingStartedAt !== 'number' ||
        !Number.isFinite(recordingStartedAt) ||
        recordingStartedAt < this.now() - 30_000 ||
        recordingStartedAt > this.now() + 1000)
    )
      throw new RangeError('Invalid recorder start timestamp.');
    if (quickTest && gameplay) throw new Error('A quick capture test cannot record gameplay.');
    if (
      gameplay &&
      (typeof this.finishGameplay !== 'function' ||
        typeof gameplay.id !== 'string' ||
        !RECORDING_ID.test(gameplay.id) ||
        typeof gameplay.partialPath !== 'string' ||
        !path.isAbsolute(gameplay.partialPath) ||
        !/\.mp4$/i.test(gameplay.partialPath) ||
        gameplay.partialPath.includes('\0'))
    )
      throw new TypeError('Invalid gameplay recording destination.');
    const captureGame = String(game || 'dota2');
    const captureGameTitle =
      game === 'other' && typeof gameTitle === 'string'
        ? gameTitle.trim().slice(0, 200).trimEnd().toWellFormed()
        : '';
    const captureTimestamp = () =>
      recordingStartedAt === undefined ? this.now() : Math.min(recordingStartedAt, this.now());
    const archive = gameplay
      ? {
          spec: gameplay,
          recordingStartedAt: captureTimestamp(),
          game: captureGame,
          gameTitle: captureGameTitle,
          offered: false,
        }
      : null;
    let sample = null;
    if (quickTest) {
      if (!this.testClipsDir || path.relative(this.clipsDir, this.testClipsDir) === '')
        throw new Error('A separate temporary directory is required for the capture test.');
      if (typeof quickTest.id !== 'string' || !RECORDING_ID.test(quickTest.id))
        throw new TypeError('Invalid capture test ID.');
      sample = {
        id: quickTest.id,
        seconds: boundedNumber(quickTest.seconds, 10, 3, 60),
        cancelled: false,
      };
    }
    this.starting = true;
    let finishStartup;
    const startup = {
      cancelled: false,
      quickTest: sample,
      settled: new Promise((resolve) => {
        finishStartup = resolve;
      }),
    };
    this.startup = startup;
    let runDir;
    let session;
    try {
      await Promise.all([
        mkdir(sample ? this.testClipsDir : this.clipsDir, { recursive: true }),
        mkdir(this.tempDir, { recursive: true }),
      ]);
      runDir = await mkdtemp(path.join(this.tempDir, 'capture-'));
      const encoder = await this.prepareEncoder({ videoEncoder });
      if (startup.cancelled || sample?.cancelled) {
        const error = new Error('Capture startup was cancelled.');
        error.name = 'AbortError';
        throw error;
      }
      let resolveInputClosed;
      const inputClosed = new Promise((resolve) => {
        resolveInputClosed = resolve;
      });
      session = {
        runDir,
        game: captureGame,
        gameTitle: captureGameTitle,
        preSeconds: sample ? 0 : pre,
        postSeconds: sample?.seconds ?? post,
        configuredExportTiming: exportTiming,
        exportTiming: sample || archive ? 'after-capture' : exportTiming,
        quickTest: sample,
        gameplay: archive,
        // The worker may already be recording while the one-time NVENC probe
        // runs. Keep event windows anchored to MediaRecorder, not probe completion.
        startedAt: archive?.recordingStartedAt ?? captureTimestamp(),
        recording: true,
        accepting: true,
        stopping: false,
        segments: new Map(),
        pending: new Map(),
        groups: new Map(),
        exports: new Set(),
        writeTail: Promise.resolve(),
        pollPromise: null,
        stopPromise: null,
        inputClosed,
        resolveInputClosed,
        finalizing: false,
        failed: false,
        prunedThrough: -1,
        observedSegmentIndex: -1,
        bufferEncoder: recordingFormat === 'mp4-h264' ? 'copy' : encoder.name,
        encoding: {
          captureCodec: recordingFormat === 'mp4-h264' ? 'h264' : 'vp8',
          captureMode: recordingFormat === 'mp4-h264' ? 'copy' : 'transcode',
          exportEncoder: encoder.name,
        },
      };
      if (sample) {
        session.pending.set(sample.id, {
          id: sample.id,
          token: sample.id,
          game: session.game,
          label: 'Quick capture test',
          timestamp: session.startedAt,
          start: 0,
          end: sample.seconds,
          exporting: false,
        });
      }
      session.process = launch(
        this.ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'warning',
          '-y',
          ...bufferInputArgs({
            recordingFormat,
            encoder: encoder.name,
            fps,
            audioEnabled: systemAudioEnabled || micEnabled,
          }),
          ...captureOutputArgs(gameplay),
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
        const stderr = session.process.stderr();
        if (
          session.bufferEncoder === 'h264_nvenc' &&
          (!archive || /\bnvenc\b|h264_nvenc/i.test(stderr))
        ) {
          // A continuous WebM stream cannot be restarted without its header.
          // Preserve the available clips, and use software on the next session.
          markVideoEncoderUnavailable(this.ffmpegPath, stderr);
        }
        if (!session.quickTest?.cancelled)
          this.reportCaptureFailure(session, processFailure(result, stderr));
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
        if (archive) await session.process.done;
      }
      if (session) this.completeInput(session);
      await this.completeGameplay(archive, null, true);
      if (runDir) await rm(runDir, { recursive: true, force: true });
      this.session = null;
      if (error.name !== 'AbortError') this.reportCaptureFailure(session, error);
      this.emitStatus();
      throw error;
    } finally {
      this.starting = false;
      if (this.startup === startup) this.startup = null;
      finishStartup();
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

  trigger({
    id = randomUUID(),
    label = 'Highlight',
    timestamp = this.now(),
    game,
    type,
    sequenceId,
    sequenceKind,
    sequenceExpiresAt,
    settleAt,
    sequenceClosed = false,
  } = {}) {
    const session = this.session;
    if (!session?.accepting) throw new Error('Start recording before saving a highlight.');
    if (session.quickTest)
      throw new Error('Highlights are unavailable during a quick capture test.');
    const eventGame = String(game || session.game);
    if (eventGame !== session.game) throw new Error('The highlight belongs to another game.');
    const eventTime = Number(timestamp);
    if (!Number.isFinite(eventTime)) throw new TypeError('Highlight timestamps must be finite.');
    const actualTime = Math.min(eventTime, this.now());
    const eventSeconds = Math.max(0, (actualTime - session.startedAt) / 1000);
    const tier = MULTIKILL_TIERS.get(type) || 0;
    // Manual marks never join a group, even when supplied with a sequence ID.
    const groupKey =
      tier && typeof sequenceId === 'string' && sequenceId.length > 0
        ? `${eventGame}:${sequenceId.slice(0, 200)}`
        : null;
    let group = groupKey ? session.groups.get(groupKey) : null;
    const previous = group ? session.pending.get(group.token) : null;
    if (group && !group.completed && !previous) {
      session.groups.delete(groupKey);
      group = null;
    }
    // An export cannot be rewritten. Keep it and queue only a strictly higher
    // late CS2 tier; Dota retains its existing single-clip consolidation.
    const lateCS2Upgrade = Boolean(
      eventGame === 'cs2' &&
      group &&
      (group.completed || previous?.exporting) &&
      tier > group.acceptedTier,
    );
    if (group?.completed && !lateCS2Upgrade) return { id: group.id, status: 'saved' };
    const existing = lateCS2Upgrade ? null : previous;
    if (existing?.exporting || (existing && tier <= existing.tier)) {
      return this.pendingResult(existing);
    }
    if (!existing && session.pending.size >= MAX_PENDING) {
      const error = new Error(
        session.exportTiming === 'after-capture'
          ? 'The queue contains 12 highlights. Stop capture to process them before adding more.'
          : 'The queue is already processing 12 highlights. Wait for space to become available.',
      );
      error.code = HIGHLIGHT_QUEUE_FULL;
      throw error;
    }
    const waitForClose = Boolean(groupKey && eventGame === 'cs2');
    const requestedExpiry = sequenceExpiresAt ?? settleAt;
    // null means that CS2 waits for a round/context/connection closure. Never
    // coerce it with Number(null), which would turn it into an expired deadline.
    const expiry = waitForClose
      ? Infinity
      : Number.isFinite(requestedExpiry)
        ? Math.max(actualTime, requestedExpiry)
        : actualTime + DOTA_SEQUENCE_WINDOW_MS;
    const previousWindow = existing || (lateCS2Upgrade ? previous || group : null);
    const values = {
      id: String(id).slice(0, 200),
      label: String(label).slice(0, 200),
      game: eventGame.slice(0, 80),
      timestamp: actualTime,
      start: Math.max(0, eventSeconds - session.preSeconds),
      end: eventSeconds + session.postSeconds,
      tier,
      groupKey,
      sequenceId: groupKey ? sequenceId.slice(0, 200) : null,
      sequenceKind: groupKey
        ? String(sequenceKind || (eventGame === 'cs2' ? 'cs2-round' : 'dota-multikill'))
        : null,
      settleAt: expiry,
      waitForClose,
      closed: Boolean(
        previousWindow?.closed ||
        (lateCS2Upgrade && group.completed) ||
        sequenceClosed ||
        tier === 5,
      ),
      closureReason:
        tier === 5
          ? 'max-tier'
          : previousWindow?.closureReason || (sequenceClosed ? 'sequence-ended' : null),
    };
    if (existing) {
      Object.assign(existing, values);
      if (groupKey) session.groups.set(groupKey, groupRecord(existing));
      this.processPending(session);
      this.emitStatus();
      return this.pendingResult(existing);
    }
    const token = randomUUID();
    const pending = {
      token,
      ...values,
      exporting: false,
    };
    session.pending.set(token, pending);
    if (groupKey) session.groups.set(groupKey, groupRecord(pending));
    this.processPending(session);
    this.emitStatus();
    return this.pendingResult(pending);
  }

  pendingResult(pending) {
    return {
      id: pending.id,
      label: pending.label,
      game: pending.game,
      timestamp: pending.timestamp,
      status: 'pending',
    };
  }

  extendSequence({ sequenceId, game, sequenceExpiresAt } = {}) {
    const session = this.session;
    if (!session || session.game !== game) return false;
    const group = session.groups.get(`${game}:${sequenceId}`);
    const pending = group && session.pending.get(group.token);
    const expiresAt = Number(sequenceExpiresAt);
    if (
      !pending ||
      pending.waitForClose ||
      pending.closed ||
      pending.exporting ||
      !Number.isFinite(expiresAt)
    )
      return false;
    pending.settleAt = Math.max(pending.settleAt, expiresAt);
    return true;
  }

  closeSequence({ sequenceId, game, reason = 'sequence-ended' } = {}) {
    const session = this.session;
    if (!session || session.game !== game) return false;
    const group = session.groups.get(`${game}:${sequenceId}`);
    const pending = group && session.pending.get(group.token);
    if (!pending || pending.exporting) return false;
    pending.closed = true;
    pending.closureReason = String(reason).slice(0, 80);
    // A round-over snapshot may also contain its final kill. Its new tier is
    // returned by detector.ingest() and applied before this microtask runs.
    queueMicrotask(() => {
      if (this.session === session) this.processPending(session);
    });
    return true;
  }

  cancelQuickTest() {
    const sample = this.session?.quickTest || this.startup?.quickTest;
    if (!sample || sample.cancelled) return false;
    sample.cancelled = true;
    sample.encoder?.kill('SIGKILL');
    this.session?.pending.delete(sample.id);
    return true;
  }

  async completeGameplay(archive, durationSeconds, failed) {
    if (!archive || archive.offered) return;
    archive.offered = true;
    try {
      await this.finishGameplay(archive.spec, {
        recordingStartedAt: archive.recordingStartedAt,
        durationSeconds,
        game: archive.game,
        gameTitle: archive.gameTitle,
        failed,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.reportError(new Error(`Could not finalize the gameplay recording. ${detail}`));
    }
  }

  async stop() {
    const session = this.session;
    if (!session) {
      // A renderer can crash while the one-time driver probe is still pending.
      // Do not let that probe later spawn an encoder with no producer left.
      const startup = this.startup;
      if (startup) {
        startup.cancelled = true;
        await startup.settled;
      }
      return;
    }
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
        let result;
        let inputError;
        try {
          await session.writeTail;
          session.process.child.stdin.end();
          result = await finishProcess(session.process);
        } catch (error) {
          inputError = error;
          // Preserve already closed segments even when the final input write
          // fails. The incomplete final segment cannot be assumed usable.
          session.process.child.stdin.destroy();
          session.process.child.kill('SIGKILL');
          result = await finishProcess(session.process);
        } finally {
          clearTimeout(shutdownTimer);
          // If the timeout killed FFmpeg, Windows can still be closing its
          // handle. Give the storage callback the partial only after close.
          if (session.gameplay) await session.process.done;
          this.completeInput(session);
          this.emitStatus();
        }
        if (
          !session.failed &&
          !session.quickTest?.cancelled &&
          (inputError || result.code !== 0 || result.error)
        ) {
          session.failed = true;
          this.reportCaptureFailure(
            session,
            inputError || processFailure(result, session.process.stderr()),
          );
        }
        try {
          // A poll started before stdin closed may have read an older CSV.
          await session.pollPromise?.catch(() => {});
          await this.refreshSegments(session);
        } catch (error) {
          // A final CSV/retention error must not discard other known, closed
          // intervals that are still available for deferred export.
          this.reportError(error);
        }
        if (session.gameplay) {
          const duration = Math.max(
            0,
            ...[...session.segments.values()].map((segment) => segment.end),
          );
          await this.completeGameplay(
            session.gameplay,
            duration || null,
            session.failed || !duration,
          );
        }
        session.finalizing = true;
        while (session.pending.size) {
          this.processPending(session);
          if (!session.exports.size) break;
          await Promise.race(session.exports);
        }
      } finally {
        clearTimeout(shutdownTimer);
        this.completeInput(session);
        await this.completeGameplay(session.gameplay, null, true);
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
      const records = parseSegmentList(csv);
      const deferred = session.exportTiming === 'after-capture';
      const observed = session.observedSegmentIndex ?? -1;
      for (const record of records) {
        const index = Number(record.name.slice(8, -4));
        if (
          !session.segments.has(record.name) &&
          (deferred ? index > observed : record.end > session.prunedThrough)
        ) {
          session.segments.set(record.name, { ...record, users: 0 });
        }
      }
      if (deferred) {
        // The muxer generates monotonically increasing names and never reuses
        // them. A watermark covers deleted holes without an unbounded tombstone
        // set or mistaking an old pinned segment for the recent buffer edge.
        session.observedSegmentIndex = Math.max(
          observed,
          ...records.map((record) => Number(record.name.slice(8, -4))),
        );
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
    const deferred = session.exportTiming === 'after-capture';
    for (const pending of session.pending.values()) {
      if (pending.exporting) continue;
      if (pending.groupKey && !pending.closed) {
        if (!session.finalizing && (pending.waitForClose || this.now() < pending.settleAt))
          continue;
        pending.closed = true;
        pending.closureReason = session.finalizing ? 'recording-stopped' : 'window-expired';
      }
      // Continue settling groups above while capture is active, but do not
      // start conversion until the input muxer has closed its final segment.
      const waitingForOutput = (session.quickTest || session.gameplay) && !session.finalizing;
      if (deferred && (session.recording || waitingForOutput)) continue;
      if (!session.finalizing && availableEnd + 0.001 < pending.end) continue;
      const start = Math.max(pending.start, segments[0]?.start || 0);
      const end = Math.min(pending.end, availableEnd);
      const selected = segments.filter((segment) => segment.end > start && segment.start < end);
      const adjacent = (left, right) =>
        Number(right.name.slice(8, -4)) === Number(left.name.slice(8, -4)) + 1;
      const before = segments[segments.indexOf(selected[0]) - 1];
      const after = segments[segments.indexOf(selected.at(-1)) + 1];
      const continuous =
        selected.length &&
        (selected[0].start <= start + 0.001 || !before || adjacent(before, selected[0])) &&
        (selected.at(-1).end + 0.001 >= end || !after || adjacent(selected.at(-1), after)) &&
        selected.every((segment, index) => !index || adjacent(selected[index - 1], segment));
      if (
        session.quickTest &&
        (!continuous || end - start < session.quickTest.seconds - CAPTURE_TEST_DURATION_TOLERANCE)
      ) {
        session.pending.delete(pending.token);
        this.reportError(
          new Error('The quick capture test did not record enough continuous video.'),
        );
        continue;
      }
      // Adjacent files can have natural timestamp gaps with VFR capture. Only
      // missing generated segment numbers prove that retention deleted media.
      if (!selected.length || end - start < 0.05 || (deferred && !continuous)) {
        session.pending.delete(pending.token);
        if (pending.groupKey && session.groups.get(pending.groupKey)?.token === pending.token)
          session.groups.delete(pending.groupKey);
        this.reportError(
          new Error(
            deferred && selected.length && !continuous
              ? `There is no continuous buffered video for “${pending.label}”.`
              : `There is no buffered video for “${pending.label}”.`,
          ),
        );
        continue;
      }
      if (session.exports.size >= MAX_EXPORTS) break;
      pending.exporting = true;
      for (const segment of selected) segment.users += 1;
      const job = this.exportClip(session, pending, selected, start, end)
        .catch((error) => {
          if (!session.quickTest?.cancelled) this.reportError(error);
        })
        .finally(() => {
          for (const segment of selected) segment.users -= 1;
          session.pending.delete(pending.token);
          if (pending.groupKey && session.groups.get(pending.groupKey)?.token === pending.token) {
            session.groups.set(pending.groupKey, groupRecord(pending, true));
            // Keep recent tombstones to reject late duplicate snapshots without
            // retaining an unbounded map over many hours of play.
            if (session.groups.size > 512) {
              for (const [key, group] of session.groups) {
                if (group.completed && key !== pending.groupKey) session.groups.delete(key);
                if (session.groups.size <= 512) break;
              }
            }
          }
          session.exports.delete(job);
          this.processPending(session);
          this.emitStatus();
        });
      session.exports.add(job);
    }
  }

  async exportClip(session, pending, segments, start, end) {
    const sample = session.quickTest;
    const clipsDir = sample ? this.testClipsDir : this.clipsDir;
    const stem = `highlight-${pending.token}`;
    const clipPath = path.join(clipsDir, `${stem}.mp4`);
    const partialPath = path.join(clipsDir, `${stem}.partial.mp4`);
    const metadataPath = path.join(clipsDir, `${stem}.json`);
    const listPath = path.join(session.runDir, `${stem}.ffconcat`);
    const duration = end - start;
    // Names are generated internally and validated by parseSegmentList. Using
    // relative paths avoids shell/concat quoting problems in Windows user paths.
    await writeFile(
      listPath,
      `ffconcat version 1.0\n${segments.map((segment) => `file '${segment.name}'`).join('\n')}\n`,
    );
    const encode = async (encoderName) => {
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
          // Limit the input decoder too; the encoder's thread option is an
          // output setting and does not bound CPU work while reading H.264.
          '-threads:v',
          '2',
          // Pace input against wall time during live capture without changing media clocks.
          ...(session.recording && !session.stopping ? ['-readrate', '2'] : []),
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
          ...videoEncoderArgs(encoderName, { quality: 20 }),
          // MediaRecorder MP4 can have a 120 Hz time base with fewer actual
          // frames. Preserve its cadence rather than duplicating frames to 120.
          '-fps_mode',
          'vfr',
          // VFR alone still defaults to an encoder clock of 1/frame_rate.
          // Keep the demuxer's finer timestamps instead of rounding real
          // capture intervals to a nominal 30/60 Hz grid.
          '-enc_time_base:v',
          '-1',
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
      if (sample) sample.encoder = encoder.child;
      try {
        await encoder.ready;
        lowerExportPriority(encoder.child.pid);
        encoder.child.stdin.end();
        const result = await finishProcess(encoder, 120000);
        if (result.code !== 0 || result.error) throw processFailure(result, encoder.stderr());
      } finally {
        if (sample) sample.encoder = null;
      }
    };
    let saved = false;
    try {
      if (sample?.cancelled) return;
      try {
        await encode(session.encoding.exportEncoder);
      } catch (error) {
        if (sample?.cancelled) return;
        if (session.encoding.exportEncoder !== 'h264_nvenc') throw error;
        // Exports have seekable source segments, so retrying with software is
        // safe and keeps the requested trim and AAC settings unchanged.
        markVideoEncoderUnavailable(this.ffmpegPath, error.message);
        session.encoding.exportEncoder = 'libx264';
        this.emitStatus();
        await encode('libx264');
      }
      if (sample?.cancelled) return;
      await rename(partialPath, clipPath);
      const clip = {
        id: pending.id,
        label: pending.label,
        game: pending.game,
        ...(session.gameTitle ? { gameTitle: session.gameTitle } : {}),
        createdAt: new Date(pending.timestamp).toISOString(),
        durationSeconds: Math.round(duration * 1000) / 1000,
        path: clipPath,
        encoding: { ...session.encoding },
        ...(sample ? { quickTest: true } : {}),
        ...(pending.groupKey
          ? {
              sequenceId: pending.sequenceId,
              sequenceKind: pending.sequenceKind,
              kills: pending.tier,
              closureReason: pending.closureReason,
            }
          : {}),
      };
      await writeFile(`${metadataPath}.tmp`, JSON.stringify(clip, null, 2));
      await rename(`${metadataPath}.tmp`, metadataPath);
      if (sample?.cancelled) return;
      try {
        await this.onClip?.(clip);
        saved = true;
      } catch (error) {
        this.reportError(error);
      }
    } finally {
      await Promise.allSettled([
        rm(listPath, { force: true }),
        rm(partialPath, { force: true }),
        rm(`${metadataPath}.tmp`, { force: true }),
        ...(sample && (!saved || sample.cancelled)
          ? [rm(clipPath, { force: true }), rm(metadataPath, { force: true })]
          : []),
      ]);
    }
  }

  async pruneSegments(session) {
    const segments = [...session.segments.values()].sort((a, b) => a.start - b.start);
    const latestEnd = Math.max(0, ...segments.map((segment) => segment.end));
    let keepAfter = latestEnd - session.preSeconds - session.postSeconds - 10;
    const deferred = session.exportTiming === 'after-capture';
    const queued = [...session.pending.values()];
    const pinnedNames = new Set();
    if (!deferred) {
      for (const pending of queued) keepAfter = Math.min(keepAfter, pending.start);
    } else {
      const byIndex = new Map(
        segments.map((segment) => [Number(segment.name.slice(8, -4)), segment]),
      );
      for (const pending of queued) {
        const selected = segments.filter(
          (segment) => segment.end > pending.start && segment.start < pending.end,
        );
        for (const segment of selected) pinnedNames.add(segment.name);
        if (!selected.length) continue;
        // VFR can leave a natural gap between neighboring files. Preserve the
        // real generated boundary neighbors as evidence until this job drains;
        // a different, distant pinned play cannot substitute for those files.
        const before = byIndex.get(Number(selected[0].name.slice(8, -4)) - 1);
        const after = byIndex.get(Number(selected.at(-1).name.slice(8, -4)) + 1);
        if (before) pinnedNames.add(before.name);
        if (after) pinnedNames.add(after.name);
      }
    }
    for (const segment of segments) {
      if (segment.end < keepAfter && segment.users === 0 && !pinnedNames.has(segment.name)) {
        await rm(path.join(session.runDir, segment.name), { force: true });
        session.segments.delete(segment.name);
        // Live retention removes a prefix; deferred retention removes holes,
        // which refreshSegments handles with its observed-name watermark.
        if (!deferred) session.prunedThrough = Math.max(session.prunedThrough, segment.end);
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

  reportCaptureFailure(session, error) {
    this.reportError(
      session?.gameplay ? new Error(`Gameplay recording stopped. ${error.message}`) : error,
    );
  }

  emitStatus() {
    try {
      this.onStatus?.(this.getStatus());
    } catch (error) {
      this.reportError(error);
    }
  }
}
