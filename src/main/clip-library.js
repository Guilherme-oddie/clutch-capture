import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { trashHighlight } from './highlight-files.js';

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
  const deletingOne = new Set();
  function enqueue(operation) {
    const result = operationTail.then(operation);
    operationTail = result.catch(() => {});
    return result;
  }
  function notify() {
    onChange(clips);
  }
  async function remove(ids, multiple) {
    const selected = [];
    const failed = [];
    const deletedIds = [];
    const warnings = [];
    for (const id of ids) {
      const clip = clips.find((item) => item.id === id);
      if (clip) selected.push(clip);
      else failed.push({ id, message: 'O highlight não foi encontrado.' });
    }
    if (!multiple && failed.length) throw new Error(failed[0].message);
    const result = (cancelled) => ({ deletedIds, failed, warnings, cancelled, clips });
    if (!selected.length) return result(false);
    if (!(await confirmDelete(selected, { multiple }))) return result(true);
    for (const clip of selected) {
      try {
        if (clips.find((item) => item.id === clip.id) !== clip)
          throw new Error('O highlight mudou durante a confirmação. Atualize a biblioteca.');
        const outcome = await trashClip(clip);
        if (!outcome?.deleted) throw new Error('Não foi possível excluir o highlight.');
        clips = clips.filter((item) => item.id !== clip.id);
        deletedIds.push(clip.id);
        if (outcome.warning)
          warnings.push(
            multiple ? `“${clip.label || 'Highlight'}”: ${outcome.warning}` : outcome.warning,
          );
      } catch (error) {
        failed.push({
          id: clip.id,
          message: error.message || 'Não foi possível excluir o highlight.',
        });
      }
    }
    if (deletedIds.length) notify();
    if (!multiple && failed.length) throw new Error(failed[0].message);
    return result(false);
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
    async deleteMany(ids) {
      if (!Array.isArray(ids) || ids.some((id) => !validId(id)))
        throw new Error('Selecione IDs de highlights válidos para excluir.');
      const uniqueIds = [...new Set(ids)];
      return enqueue(() => remove(uniqueIds, true));
    },
    async deleteOne(id) {
      if (!validId(id) || deletingOne.has(id)) return { deleted: false };
      deletingOne.add(id);
      try {
        const result = await enqueue(() => remove([id], false));
        if (result.cancelled) return { deleted: false };
        return { deleted: result.deletedIds.length > 0, warning: result.warnings[0] || '' };
      } finally {
        deletingOne.delete(id);
      }
    },
  };
}
