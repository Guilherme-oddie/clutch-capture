import { isGameWindow } from '../core/settings.js';

/** Enumerate only game windows, without acquiring thumbnail frames. */
export async function listGameSources(desktopCapturer, game) {
  if (game !== 'dota2' && game !== 'cs2') throw new RangeError('Jogo inválido.');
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
