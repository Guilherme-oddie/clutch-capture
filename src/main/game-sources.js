import { isGameWindow } from '../core/settings.js';

/** Enumerate only game windows, without acquiring thumbnail frames. */
export async function listGameSources(desktopCapturer, game) {
  if (game !== 'dota2' && game !== 'cs2') throw new RangeError('Invalid game.');
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
  return sources.filter(
    (source) =>
      typeof source?.id === 'string' &&
      source.id.startsWith('window:') &&
      isGameWindow(game, source.name),
  );
}

/** One low-cost enumeration for background discovery of either supported game. */
export async function listAllGameSources(desktopCapturer) {
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
  return sources.flatMap((source) => {
    if (typeof source?.id !== 'string' || !source.id.startsWith('window:')) return [];
    const game = ['dota2', 'cs2'].find((candidate) => isGameWindow(candidate, source.name));
    return game ? [{ game, id: source.id, name: source.name }] : [];
  });
}
