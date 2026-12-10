import { isGameWindow, isIntegratedGame } from '../core/settings.js';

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

function isWindowSourceId(id) {
  return typeof id === 'string' && /^window:[^:\s]+:[^:\s]+$/.test(id);
}

export function isScreenSourceId(id) {
  return typeof id === 'string' && /^screen:-?\d+:0$/.test(id);
}

function manualSources(sources, isSourceId, excludedIds = []) {
  const seen = new Set(excludedIds);
  return sources.filter((source) => {
    if (
      !isSourceId(source?.id) ||
      typeof source.name !== 'string' ||
      !source.name.trim() ||
      seen.has(source.id)
    )
      return false;
    seen.add(source.id);
    return true;
  });
}

function enumerate(desktopCapturer, sourceType = 'window') {
  return desktopCapturer.getSources({
    types: [sourceType],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
}

/** Share concurrent dashboard/automation requests, without retaining stale presence snapshots. */
export function createGameSourceCatalog(desktopCapturer, { getExcludedWindowIds = () => [] } = {}) {
  const pending = new Map();
  const read = (sourceType = 'window') => {
    if (!pending.has(sourceType)) {
      const request = Promise.resolve()
        .then(() => enumerate(desktopCapturer, sourceType))
        .finally(() => pending.delete(sourceType));
      pending.set(sourceType, request);
    }
    return pending.get(sourceType);
  };
  return {
    async forGame(game, sourceType = 'window') {
      if (game !== 'other' && !isIntegratedGame(game)) throw new RangeError('Invalid game.');
      if (sourceType !== 'window' && sourceType !== 'screen')
        throw new RangeError('Invalid capture source type.');
      if (sourceType === 'screen' && game !== 'other')
        throw new RangeError('Monitor capture is available only for Other games.');
      const sources = await read(sourceType);
      if (sourceType === 'screen') return manualSources(sources, isScreenSourceId);
      return game === 'other'
        ? manualSources(sources, isWindowSourceId, getExcludedWindowIds())
        : forGame(sources, game);
    },
    async all() {
      return allGames(await read());
    },
  };
}

/** Enumerate only game windows, without acquiring thumbnail frames. */
export async function listGameSources(desktopCapturer, game) {
  if (!isIntegratedGame(game)) throw new RangeError('Invalid game.');
  return forGame(await enumerate(desktopCapturer), game);
}

/** One low-cost enumeration for background discovery of either supported game. */
export async function listAllGameSources(desktopCapturer) {
  return allGames(await enumerate(desktopCapturer));
}
