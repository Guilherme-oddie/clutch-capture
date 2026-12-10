import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { trashHighlight } from './highlight-files.js';
import { createLibraryDeletion } from './library-deletion.js';

const METADATA_NAME = /^highlight-[a-f0-9-]{36}\.json$/i;

function validId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id;
}

function sortClips(clips) {
  return clips.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

/** Inspect existing pairs only. Orphaned videos/metadata are never changed. */
export async function scanClips(clipsDir) {
  const root = path.resolve(clipsDir);
  const canonicalRoot = await realpath(root);
  const entries = (await readdir(root, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && !entry.isSymbolicLink() && METADATA_NAME.test(entry.name),
  );
  const found = new Map();
  // Bound metadata reads instead of opening the entire library at once.
  for (let offset = 0; offset < entries.length; offset += 16) {
    const batch = await Promise.all(
      entries.slice(offset, offset + 16).map(async (entry) => {
        try {
          const metadata = path.join(root, entry.name);
          if (path.dirname(await realpath(metadata)) !== canonicalRoot) return null;
          const clip = JSON.parse(await readFile(metadata, 'utf8'));
          const video = metadata.replace(/\.json$/i, '.mp4');
          if (!validId(clip?.id) || typeof clip.path !== 'string') return null;
          if (path.resolve(clip.path) !== video) return null;
          const info = await lstat(video);
          if (
            !info.isFile() ||
            info.isSymbolicLink() ||
            path.dirname(await realpath(video)) !== canonicalRoot
          )
            return null;
          return clip;
        } catch {
          // Missing, invalid or unreadable pairs are not playable library entries.
          return null;
        }
      }),
    );
    for (const clip of batch) if (clip && !found.has(clip.id)) found.set(clip.id, clip);
  }
  return sortClips([...found.values()]);
}

/** Serialize disk reconciliation/deletion while allowing completed exports to arrive. */
export function createClipLibrary({
  clipsDir,
  onChange = () => {},
  confirmDelete = async () => false,
  scan = () => scanClips(clipsDir),
  trashItem,
  trashClip = (clip) => trashHighlight(clip, { clipsDir, trashItem }),
}) {
  let clips = [];
  let operationTail = Promise.resolve();
  function enqueue(operation) {
    const result = operationTail.then(operation);
    operationTail = result.catch(() => {});
    return result;
  }
  function notify() {
    onChange(clips);
  }
  return {
    getClips: () => clips,
    add(clip) {
      clips = [clip, ...clips.filter((item) => item.id !== clip.id)];
      notify();
    },
    refresh() {
      return enqueue(async () => {
        const before = new Map(clips.map((clip) => [clip.id, clip]));
        const scanned = await scan();
        const next = new Map(scanned.map((clip) => [clip.id, clip]));
        // Only add() can change the list while this serialized scan awaits I/O.
        for (const clip of clips) if (before.get(clip.id) !== clip) next.set(clip.id, clip);
        clips = sortClips([...next.values()]);
        const removedCount = [...before.keys()].filter((id) => !next.has(id)).length;
        const addedCount = [...next.keys()].filter((id) => !before.has(id)).length;
        notify();
        return { clips, removedCount, addedCount };
      });
    },
    ...createLibraryDeletion({
      collection: 'clips',
      label: 'Highlight',
      validId,
      enqueue,
      getItems: () => clips,
      setItems: (next) => {
        clips = next;
      },
      notify,
      confirmDelete,
      trashEntry: trashClip,
    }),
  };
}
