import { isGameWindow } from '../core/settings.js';

const games = ['dota2', 'cs2'];

function forGame(sources, game) {
  return sources.filter(
    (source) =>
      typeof source?.id === 'string' &&
      source.id.startsWith('window:') &&
      isGameWindow(game, source.name),
  );
}

function allGames(sources) {
  return sources.flatMap((source) => {
    if (typeof source?.id !== 'string' || !source.id.startsWith('window:')) return [];
    const game = games.find((candidate) => isGameWindow(candidate, source.name));
    return game ? [{ game, id: source.id, name: source.name }] : [];
  });
}

function enumerate(desktopCapturer) {
  return desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
}

/** Share concurrent dashboard/automation requests, without retaining stale presence snapshots. */
export function createGameSourceCatalog(desktopCapturer) {
  let pending = null;
  const read = () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(() => enumerate(desktopCapturer))
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  };
  return {
    async forGame(game) {
      if (!games.includes(game)) throw new RangeError('Invalid game.');
      return forGame(await read(), game);
    },
    async all() {
      return allGames(await read());
    },
  };
}

/** Enumerate only game windows, without acquiring thumbnail frames. */
export async function listGameSources(desktopCapturer, game) {
  if (!games.includes(game)) throw new RangeError('Invalid game.');
  return forGame(await enumerate(desktopCapturer), game);
}

/** One low-cost enumeration for background discovery of either supported game. */
export async function listAllGameSources(desktopCapturer) {
  return allGames(await enumerate(desktopCapturer));
}
