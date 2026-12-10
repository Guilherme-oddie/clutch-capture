import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  statfs,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createLibraryDeletion } from './library-deletion.js';

const run = promisify(execFile);
const minimumBytes = 512 * 1024 * 1024;
const maxMetadataBytes = 8 * 1024;
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const recordingName = new RegExp(`^recording-(${uuid})\\.(json|mp4|partial\\.mp4)$`);
const recordingId = new RegExp(`^${uuid}$`);
const gameNames = { cs2: 'Counter-Strike 2', dota2: 'Dota 2', other: 'Gameplay' };

function validRecordingId(id) {
  return typeof id === 'string' && recordingId.test(id);
}

async function inspectRecording(ffmpegPath, video) {
  const { stdout, stderr } = await run(
    ffmpegPath,
    [
      '-hide_banner',
      '-nostdin',
      '-nostats',
      '-loglevel',
      'info',
      '-protocol_whitelist',
      'file',
      '-probesize',
      '1000000',
      '-analyzeduration',
      '1000000',
      '-f',
      'mp4',
      '-i',
      video,
      '-map',
      '0:v:0',
      '-an',
      '-c:v',
      'copy',
      '-frames:v',
      '1',
      '-f',
      'framehash',
      '-hash',
      'crc32',
      '-',
    ],
    { windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024 },
  ).catch((error) => {
    if (typeof error.code === 'number' && !error.killed) return error;
    throw new Error(
      'The recording could not be inspected. The video was kept in the recordings folder.',
      {
        cause: error,
      },
    );
  });
  // Hash one packet to check that there is video beyond the fragmented MP4 header.
  if (!/^0,(?:[^,]*,){3}\s*[1-9]\d*,/m.test(stdout)) return null;
  const source = stderr.split('Stream mapping:')[0];
  const codec = source.match(/Stream #[^\n]+: Video: ([a-z0-9_]+)/i)?.[1];
  const timestamp = source.match(/Duration:\s+(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return {
    codec,
    durationSeconds: timestamp
      ? Number(timestamp[1]) * 3600 + Number(timestamp[2]) * 60 + Number(timestamp[3])
      : 0,
  };
}

async function ownedFile(filename, canonicalFolder, { rejectUnsafe = false } = {}) {
  const info = await lstat(filename).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return null;
  if (info.isFile() && path.dirname(await realpath(filename)) === canonicalFolder) return info;
  if (rejectUnsafe) throw new Error('The recording file changed. Refresh the library.');
  return null;
}

function sameFileVersion(info, current) {
  return (
    current &&
    current.dev === info.dev &&
    current.ino === info.ino &&
    current.size === info.size &&
    current.mtimeMs === info.mtimeMs &&
    current.ctimeMs === info.ctimeMs
  );
}

function recordingDetails({
  id,
  video,
  info,
  game,
  gameTitle,
  createdAt,
  durationSeconds,
  codec,
  interrupted,
}) {
  const selectedGame = Object.hasOwn(gameNames, game) ? game : 'other';
  const title =
    typeof gameTitle === 'string' ? gameTitle.trim().slice(0, 200).trimEnd().toWellFormed() : '';
  return {
    id,
    path: video,
    game: selectedGame,
    ...(title ? { gameTitle: title } : {}),
    label: `${title || gameNames[selectedGame]} recording`,
    createdAt,
    durationSeconds: Math.round(durationSeconds * 1000) / 1000,
    bytes: info.size,
    interrupted: interrupted === true,
    ...(typeof codec === 'string' && /^[a-z0-9_]{1,20}$/i.test(codec) ? { codec } : {}),
  };
}

async function readRecordingMetadata(metadata, canonicalFolder, id, video) {
  try {
    const info = await ownedFile(metadata, canonicalFolder);
    if (!info?.size || info.size > maxMetadataBytes) return null;
    const stored = JSON.parse(await readFile(metadata, 'utf8'));
    if (
      stored?.id !== id ||
      stored.path !== video ||
      typeof stored.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(stored.createdAt)) ||
      !Number.isFinite(stored.durationSeconds) ||
      stored.durationSeconds <= 0
    )
      return null;
    return { stored, info };
  } catch {
    return null;
  }
}

async function readRecording(folder, canonicalFolder, id) {
  try {
    const video = path.join(folder, `recording-${id}.mp4`);
    const metadata = path.join(folder, `recording-${id}.json`);
    const [info, sidecar] = await Promise.all([
      ownedFile(video, canonicalFolder),
      readRecordingMetadata(metadata, canonicalFolder, id, video),
    ]);
    if (!info?.size || !sidecar) return null;
    return { item: recordingDetails({ ...sidecar.stored, id, video, info }), info };
  } catch {
    // Files that are missing, unsupported or changed during a refresh stay untouched.
    return null;
  }
}

async function discoverRecording(ffmpegPath, video, canonicalFolder, id, interrupted) {
  try {
    const info = await ownedFile(video, canonicalFolder);
    if (!info?.size) return null;
    const stream = await inspectRecording(ffmpegPath, video);
    if (!stream) return null;
    const afterProbe = await ownedFile(video, canonicalFolder);
    // An interrupted app may still have a muxer flushing its final fragments.
    if (!sameFileVersion(info, afterProbe)) return null;
    const createdAt = new Date(
      info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs,
    ).toISOString();
    const item = recordingDetails({ ...stream, id, video, info, createdAt, interrupted });
    return { item: { ...item, recovered: true }, info };
  } catch {
    // The original file stays available even when a probe fails.
    return null;
  }
}

async function requireAbsent(filename) {
  try {
    await lstat(filename);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('A file already exists for this recording.');
}

async function publishRecording(partialPath, details, metadata) {
  // Sync the finished fragmented MP4 and its metadata before making the pair visible.
  const video = await open(partialPath, 'r+');
  try {
    await video.sync();
  } finally {
    await video.close();
  }
  const temporaryMetadata = `${metadata}.${randomUUID()}.tmp`;
  const sidecar = await open(temporaryMetadata, 'wx');
  try {
    try {
      await sidecar.writeFile(JSON.stringify(details, null, 2), 'utf8');
      await sidecar.sync();
    } finally {
      await sidecar.close();
    }
    await Promise.all([requireAbsent(details.path), requireAbsent(metadata)]);
    await rename(partialPath, details.path);
    try {
      await rename(temporaryMetadata, metadata);
    } catch (error) {
      // Keep the video under its partial name if publication of the sidecar fails.
      await rename(details.path, partialPath).catch(() => {});
      throw error;
    }
  } finally {
    await unlink(temporaryMetadata).catch(() => {});
  }
}

/** Own completed continuous recordings and preserve nonempty unpublished footage. */
export function createGameplayRecordings({
  recordingsDir,
  ffmpegPath,
  onChange = () => {},
  confirmDelete = async () => false,
  trashItem,
}) {
  const folder = path.resolve(recordingsDir);
  let recordings = [];
  let operationTail = Promise.resolve();
  const finishing = new Map();
  const reserved = new Set();
  const indexedFiles = new WeakMap();

  function enqueue(operation) {
    const result = operationTail.then(operation);
    operationTail = result.catch(() => {});
    return result;
  }

  function update(items) {
    recordings = items.sort(
      (first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt),
    );
    onChange(recordings);
    return recordings;
  }

  async function checkSpace() {
    const info = await statfs(folder, { bigint: true });
    const availableBytes = Number(info.bavail * info.bsize);
    return { availableBytes, minimumBytes, hasSpace: availableBytes >= minimumBytes };
  }

  async function trashRecording(item) {
    const { id, path: video } = item;
    const stem = path.join(folder, `recording-${id}`);
    const indexed = indexedFiles.get(item);
    if (
      !validRecordingId(id) ||
      reserved.has(id) ||
      !indexed ||
      (video !== `${stem}.mp4` && !(item.recovered && video === `${stem}.partial.mp4`))
    )
      throw new Error('The file does not belong to the gameplay recordings library.');
    const canonicalFolder = await realpath(folder);
    if (canonicalFolder !== indexed.canonicalFolder)
      throw new Error('The recordings folder changed. Refresh the library.');
    const metadata = `${stem}.json`;
    const sidecar = await readRecordingMetadata(metadata, canonicalFolder, id, video);
    const info = await ownedFile(video, canonicalFolder, { rejectUnsafe: true });
    if (info && !sameFileVersion(indexed.info, info))
      throw new Error('The recording file changed. Refresh the library.');
    if (info) await trashItem(video);

    let warning = '';
    if (sidecar) {
      try {
        const current = await ownedFile(metadata, canonicalFolder, { rejectUnsafe: true });
        if (current && !sameFileVersion(sidecar.info, current))
          throw new Error('The recording metadata changed.');
        if (current) await trashItem(metadata);
      } catch {
        warning = 'The video was moved to the Recycle Bin, but its metadata could not be moved.';
      }
    }
    return { deleted: true, warning };
  }

  async function complete({ id, partialPath }, options) {
    const existing = recordings.find((recording) => recording.id === id);
    if (existing && existing.path !== partialPath) return existing;
    const canonicalFolder = await realpath(folder);
    const info = await ownedFile(partialPath, canonicalFolder);
    if (!info) return null;
    if (!info.size) {
      await unlink(partialPath);
      return null;
    }

    const stream = await inspectRecording(ffmpegPath, partialPath);
    if (!stream) return null;
    const started = new Date(
      Number.isFinite(options.recordingStartedAt) ? options.recordingStartedAt : info.birthtimeMs,
    );
    const elapsed = Number.isFinite(options.durationSeconds) ? options.durationSeconds : 0;
    const details = recordingDetails({
      id,
      video: path.join(folder, `recording-${id}.mp4`),
      info,
      game: options.game,
      gameTitle: options.gameTitle,
      createdAt: (Number.isFinite(started.getTime())
        ? started
        : new Date(info.birthtimeMs)
      ).toISOString(),
      durationSeconds: Math.max(0.001, stream.durationSeconds || elapsed),
      codec: stream.codec,
      interrupted: options.failed,
    });
    await publishRecording(partialPath, details, path.join(folder, `recording-${id}.json`));
    const saved = await ownedFile(details.path, canonicalFolder).catch(() => null);
    if (saved?.dev === info.dev && saved.ino === info.ino)
      indexedFiles.set(details, { info: saved, canonicalFolder });
    update([details, ...recordings.filter((recording) => recording.id !== id)]);
    return details;
  }

  return {
    folder,
    getRecordings: () => recordings,
    checkSpace,
    async prepare() {
      await mkdir(folder, { recursive: true });
      if (!(await checkSpace()).hasSpace)
        throw new Error('At least 512 MiB of free storage is needed to start a recording.');
      const id = randomUUID();
      const partialPath = path.join(folder, `recording-${id}.partial.mp4`);
      reserved.add(id);
      try {
        const reservation = await open(partialPath, 'wx');
        await reservation.close();
        return { id, partialPath };
      } catch (error) {
        reserved.delete(id);
        throw error;
      }
    },
    finish(spec, options = {}) {
      const { id, partialPath } = spec ?? {};
      if (!validRecordingId(id) || partialPath !== path.join(folder, `recording-${id}.partial.mp4`))
        return Promise.reject(new Error('Invalid gameplay recording file.'));
      if (!finishing.has(id)) {
        const result = enqueue(() => complete({ id, partialPath }, options)).finally(() => {
          finishing.delete(id);
          reserved.delete(id);
        });
        finishing.set(id, result);
      }
      return finishing.get(id);
    },
    refresh() {
      return enqueue(async () => {
        await mkdir(folder, { recursive: true });
        const canonicalFolder = await realpath(folder);
        const candidates = new Map();
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          const match = entry.isFile() && recordingName.exec(entry.name);
          if (!match) continue;
          const [, id, extension] = match;
          if (!candidates.has(id)) candidates.set(id, new Map());
          candidates.get(id).set(extension, path.join(folder, entry.name));
        }
        const pairedIds = [...candidates.keys()].filter((id) => {
          const files = candidates.get(id);
          return files.has('json') && files.has('mp4') && !reserved.has(id);
        });
        const next = new Map();
        for (let offset = 0; offset < pairedIds.length; offset += 16) {
          const batch = await Promise.all(
            pairedIds
              .slice(offset, offset + 16)
              .map((id) => readRecording(folder, canonicalFolder, id)),
          );
          for (const result of batch) if (result) next.set(result.item.id, result);
        }
        for (const [id, files] of candidates) {
          if (next.has(id) || reserved.has(id)) continue;
          const finalPath = files.get('mp4');
          const partialPath = files.get('partial.mp4');
          const recovered =
            (finalPath &&
              (await discoverRecording(ffmpegPath, finalPath, canonicalFolder, id, false))) ||
            (partialPath &&
              (await discoverRecording(ffmpegPath, partialPath, canonicalFolder, id, true)));
          if (recovered && !reserved.has(id)) next.set(id, recovered);
        }
        const items = [];
        for (const { item, info } of next.values()) {
          indexedFiles.set(item, { info, canonicalFolder });
          items.push(item);
        }
        return update(items);
      });
    },
    ...createLibraryDeletion({
      collection: 'recordings',
      label: 'Gameplay recording',
      validId: validRecordingId,
      enqueue,
      getItems: () => recordings,
      setItems: (next) => {
        recordings = next;
      },
      notify: () => onChange(recordings),
      confirmDelete,
      trashEntry: trashRecording,
    }),
  };
}
