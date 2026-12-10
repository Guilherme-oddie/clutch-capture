import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

const MEDIA_URL = 'clutch-clip://media';
const VIDEO_NAME = /^(?:highlight-[a-f0-9-]{36}|recording-[a-f0-9-]{36}(?:\.partial)?)\.mp4$/i;

function mediaId(url) {
  try {
    const address = new URL(url);
    const match = /^\/([^/]+)$/.exec(address.pathname);
    if (
      address.protocol !== 'clutch-clip:' ||
      address.host !== 'media' ||
      address.username ||
      address.password ||
      address.search ||
      address.hash ||
      !match
    )
      return null;
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

function readRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || size === 0) return null;
  const [, first, last] = match;
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return start <= end ? { start, end } : null;
}

function sameFile(entry, current) {
  return current.isFile() && current.dev === entry.dev && current.ino === entry.ino;
}

async function openMedia({ root, video }) {
  const [canonicalRoot, canonicalVideo, entry] = await Promise.all([
    realpath(root),
    realpath(video),
    lstat(video, { bigint: true }),
  ]);
  if (!entry.isFile() || path.dirname(canonicalVideo) !== canonicalRoot)
    throw new Error('The clip is outside the library or is not a regular file.');

  const file = await open(canonicalVideo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await file.stat({ bigint: true });
    if (!sameFile(entry, info)) throw new Error('The clip file changed.');
    return { file, info, canonicalVideo };
  } catch (error) {
    await file.close().catch(() => {});
    throw error;
  }
}

/** Serve only clip IDs approved by the main process, with byte ranges for seeking. */
export function createClipPlayback({ findClip }) {
  function findMedia(id) {
    if (typeof id !== 'string' || !id || id.length > 256 || id === '.' || id === '..') return null;
    const clip = findClip(id);
    if (
      clip?.id !== id ||
      typeof clip.path !== 'string' ||
      typeof clip.root !== 'string' ||
      !path.isAbsolute(clip.path) ||
      !path.isAbsolute(clip.root)
    )
      return null;
    const root = path.resolve(clip.root);
    const video = path.resolve(clip.path);
    if (path.dirname(video) !== root || !VIDEO_NAME.test(path.basename(video))) return null;
    return { root, video };
  }

  return {
    getUrl(id) {
      if (!findMedia(id)) throw new Error('The clip was not found.');
      return `${MEDIA_URL}/${encodeURIComponent(id)}`;
    },
    async getLocalPath(id) {
      const media = findMedia(id);
      if (!media) throw new Error('The clip was not found.');
      try {
        const { file, info, canonicalVideo } = await openMedia(media);
        try {
          // Explorer acts on the path, so confirm it still identifies the open file.
          const [currentPath, current] = await Promise.all([
            realpath(media.video),
            lstat(media.video, { bigint: true }),
          ]);
          const approved = findMedia(id);
          if (
            currentPath !== canonicalVideo ||
            !sameFile(info, current) ||
            approved?.root !== media.root ||
            approved.video !== media.video
          )
            throw new Error('The clip file changed.');
          return canonicalVideo;
        } finally {
          await file.close();
        }
      } catch {
        throw new Error('The clip file is unavailable. Refresh the library and try again.');
      }
    },
    async handle(request) {
      if (request.method !== 'GET' && request.method !== 'HEAD')
        return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });

      const media = findMedia(mediaId(request.url));
      if (!media) return new Response(null, { status: 404 });

      let file;
      try {
        request.signal.throwIfAborted();
        const opened = await openMedia(media);
        file = opened.file;
        request.signal.throwIfAborted();

        const size = Number(opened.info.size);
        if (!Number.isSafeInteger(size)) return new Response(null, { status: 404 });
        const headers = new Headers({
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'Content-Type': 'video/mp4',
        });
        const rangeHeader = request.method === 'GET' ? request.headers.get('Range') : null;
        const range = rangeHeader === null ? null : readRange(rangeHeader, size);
        if (rangeHeader !== null && !range) {
          headers.set('Content-Range', `bytes */${size}`);
          return new Response(null, { status: 416, headers });
        }

        const { start, end } = range ?? { start: 0, end: size - 1 };
        const status = range ? 206 : 200;
        if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
        headers.set('Content-Length', String(end - start + 1));
        if (request.method === 'HEAD' || size === 0) return new Response(null, { status, headers });

        const input = file.createReadStream({ start, end, signal: request.signal });
        const body = Readable.toWeb(input, {
          strategy: {
            highWaterMark: input.readableHighWaterMark,
            size: (chunk) => chunk.byteLength,
          },
        });
        const response = new Response(body, { status, headers });
        file = undefined; // The stream closes the file after EOF, cancellation, or abort.
        return response;
      } catch {
        return new Response(null, { status: 404 });
      } finally {
        if (file) await file.close().catch(() => {});
      }
    },
  };
}
