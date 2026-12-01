import test from 'node:test';
import assert from 'node:assert/strict';
import { listGameSources, listAllGameSources } from '../src/main/game-sources.js';

test('enumeration requests only windows without thumbnail frames or icons', async () => {
  const gameWindow = {
    id: 'window:123:0',
    name: 'Dota 2',
    thumbnail: {
      toDataURL() {
        throw new Error('Thumbnail conversion must never run.');
      },
    },
  };
  let calls = 0;
  const desktopCapturer = {
    async getSources(options) {
      calls++;
      assert.deepEqual(options, {
        types: ['window'],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });
      return [gameWindow];
    },
  };
  const result = await listGameSources(desktopCapturer, 'dota2');
  assert.equal(calls, 1);
  assert.deepEqual(result, [gameWindow]);
  assert.equal(result[0], gameWindow);
});

test('game filtering rejects monitors, browser titles and the other game', async () => {
  const dota = { id: 'window:1:0', name: 'Dota 2' };
  const cs = { id: 'window:2:0', name: 'Counter-Strike 2' };
  const csAlias = { id: 'window:3:0', name: 'CS2' };
  const sources = [
    dota,
    cs,
    csAlias,
    { id: 'screen:1:0', name: 'Dota 2' },
    { id: 'window:4:0', name: 'Dota 2 - Google Chrome' },
    { id: 'window:5:0', name: 'Guide to Dota 2' },
    { id: 'window:6:0', name: 'Counter-Strike 2 - Microsoft Edge' },
    { id: 'window:7:0', name: 'Screen 1' },
  ];
  const desktopCapturer = { getSources: async () => sources };
  assert.deepEqual(await listGameSources(desktopCapturer, 'dota2'), [dota]);
  assert.deepEqual(await listGameSources(desktopCapturer, 'cs2'), [cs, csAlias]);
});

test('enumeration never reads the thumbnail property', async () => {
  const gameWindow = {
    id: 'window:123:0',
    name: 'Dota 2',
    get thumbnail() {
      throw new Error('Thumbnail access must never run.');
    },
  };
  const result = await listGameSources({ getSources: async () => [gameWindow] }, 'dota2');
  assert.equal(result[0], gameWindow);
});

test('incomplete source records are ignored without inventing an identifier', async () => {
  const valid = { id: 'window:9:0', name: 'Dota 2' };
  const sources = [
    null,
    undefined,
    {},
    { name: 'Dota 2' },
    { id: 'window:1:0' },
    { id: 12, name: 'Dota 2' },
    { id: '', name: 'Dota 2' },
    { id: 'screen:1:0', name: 'Dota 2' },
    { id: 'window:2:0', name: null },
    valid,
  ];
  assert.deepEqual(await listGameSources({ getSources: async () => sources }, 'dota2'), [valid]);
});

test('an empty source enumeration stays empty', async () => {
  assert.deepEqual(await listGameSources({ getSources: async () => [] }, 'dota2'), []);
});

test('enumeration failures propagate instead of appearing as an empty game list', async () => {
  const failure = new Error('Enumeration unavailable.');
  await assert.rejects(
    listGameSources(
      {
        getSources: async () => {
          throw failure;
        },
      },
      'dota2',
    ),
    (error) => error === failure,
  );
});

test('invalid games are rejected before enumerating windows', async () => {
  const desktopCapturer = {
    getSources() {
      throw new Error('Invalid games must not enumerate windows.');
    },
  };
  for (const game of [undefined, null, '', 'Dota 2', 'csgo', 'browser'])
    await assert.rejects(listGameSources(desktopCapturer, game), RangeError);
});

test('background discovery classifies both games with one enumeration and excludes monitors', async () => {
  let calls = 0;
  const desktopCapturer = {
    async getSources(options) {
      calls++;
      assert.deepEqual(options, {
        types: ['window'],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });
      return [
        {
          id: 'window:1:0',
          name: 'Dota 2',
          get thumbnail() {
            throw new Error('No frames');
          },
        },
        { id: 'window:2:0', name: 'Counter-Strike 2' },
        { id: 'screen:1:0', name: 'Dota 2' },
        { id: 'window:3:0', name: 'CS2 - browser guide' },
        null,
      ];
    },
  };
  assert.deepEqual(await listAllGameSources(desktopCapturer), [
    { game: 'dota2', id: 'window:1:0', name: 'Dota 2' },
    { game: 'cs2', id: 'window:2:0', name: 'Counter-Strike 2' },
  ]);
  assert.equal(calls, 1);
});

test('background discovery propagates failures without reporting all game windows closed', async () => {
  const failure = new Error('Window discovery failed');
  await assert.rejects(
    listAllGameSources({
      getSources: async () => {
        throw failure;
      },
    }),
    (error) => error === failure,
  );
});
