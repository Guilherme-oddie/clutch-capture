import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const VIDEO_NAME = /^highlight-[a-f0-9-]{36}\.mp4$/i;

/** Move only a library-owned clip and its metadata to the OS trash. */
export async function trashHighlight(clip, { clipsDir, trashItem }) {
  const root = path.resolve(clipsDir);
  const video = path.resolve(clip?.path || '');
  if (path.dirname(video) !== root || !VIDEO_NAME.test(path.basename(video))) {
    throw new Error('The file does not belong to the highlight library.');
  }
  const metadata = video.replace(/\.mp4$/i, '.json');
  const canonicalRoot = await realpath(root);
  const inspect = async (file) => {
    try {
      const info = await lstat(file);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        path.dirname(await realpath(file)) !== canonicalRoot
      ) {
        throw new Error('Invalid highlight file.');
      }
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  };
  const videoExists = await inspect(video);
  const metadataExists = await inspect(metadata);
  if (metadataExists) {
    const stored = JSON.parse(await readFile(metadata, 'utf8'));
    if (stored.id !== clip.id || path.resolve(stored.path || '') !== video) {
      throw new Error('The highlight metadata does not match the selected file.');
    }
  }
  if (videoExists) await trashItem(video);
  let warning = '';
  if (metadataExists) {
    try {
      await trashItem(metadata);
    } catch {
      // The video has already been trashed. Do not offer to delete it again.
      warning = 'The video was moved to the Recycle Bin, but its metadata could not be moved.';
    }
  }
  return { deleted: true, warning };
}
