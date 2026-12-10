import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGameSourceCatalog,
  isScreenSourceId,
  listGameSources,
  listAllGameSources,
} from '../src/main/game-sources.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test('one catalog shares concurrent UI and background enumeration across both games', async () => {
  const gate = deferred();
  let calls = 0;
  const dota = { id: 'window:1:0', name: 'Dota 2' };
  const cs = {
    id: 'window:2:0',
    name: 'Counter-Strike 2',
    get thumbnail() {
      throw new Error('No thumbnail access');
    },
  };
  const catalog = createGameSourceCatalog({
    getSources: async (options) => {
      calls++;
      assert.deepEqual(options, {
        types: ['window'],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });
      return gate.promise;
    },
  });
  const requests = [catalog.forGame('cs2'), catalog.all(), catalog.forGame('dota2')];
  await Promise.resolve();
  assert.equal(calls, 1);
  gate.resolve([dota, cs, { id: 'screen:1:0', name: 'Counter-Strike 2' }]);
  const [csSources, allSources, dotaSources] = await Promise.all(requests);
  assert.deepEqual(csSources, [cs]);
  assert.equal(csSources[0], cs, 'display capture retains the native source object');
  assert.deepEqual(dotaSources, [dota]);
  assert.deepEqual(allSources, [
    { ...dota, game: 'dota2' },
    { id: cs.id, name: cs.name, game: 'cs2' },
  ]);
});

test('manual refresh after a completed query sees new windows without a retained cache', async () => {
  let sources = [{ id: 'window:1:0', name: 'Dota 2' }];
  let calls = 0;
  const catalog = createGameSourceCatalog({
    getSources: async () => {
      calls++;
      return sources;
    },
  });
  assert.equal((await catalog.all()).length, 1);
  sources = [];
  assert.deepEqual(await catalog.forGame('dota2'), []);
  assert.deepEqual(await catalog.all(), []);
  assert.equal(calls, 3, 'each later presence observation requests current native data');
});

test('manual mode lists external named windows with their original source objects and never adds them to auto discovery', async () => {
  const arbitrary = { id: 'window:42:0', name: 'Example racing game' };
  const duplicateTitle = { id: 'window:43:0', name: arbitrary.name };
  const cs = { id: 'window:2:0', name: 'Counter-Strike 2' };
  const ownWindow = { id: 'window:50:0', name: 'Clutch Capture' };
  const gate = deferred();
  let calls = 0;
  const catalog = createGameSourceCatalog(
    {
      getSources: () => {
        calls++;
        return gate.promise;
      },
    },
    {
      getExcludedWindowIds: () => [ownWindow.id],
    },
  );
  const requests = [catalog.forGame('other'), catalog.all(), catalog.forGame('cs2')];
  await Promise.resolve();
  assert.equal(calls, 1);
  gate.resolve([
    arbitrary,
    { ...arbitrary },
    duplicateTitle,
    ownWindow,
    cs,
    { id: 'screen:42:0', name: arbitrary.name },
    { id: 'window:12', name: arbitrary.name },
    { id: 'window:8:0', name: '  ' },
    null,
  ]);
  const [manual, automatic, csSources] = await Promise.all(requests);
  assert.deepEqual(manual, [arbitrary, duplicateTitle, cs]);
  assert.equal(manual[0], arbitrary, 'preserve the native source for the capture request');
  assert.deepEqual(automatic, [{ ...cs, game: 'cs2' }]);
  assert.deepEqual(csSources, [cs]);
});

test('only explicit Other games requests enumerate monitors, with a separate shared query', async () => {
  const windowQuery = deferred();
  const screenQuery = deferred();
  const calls = [];
  const game = { id: 'window:2:0', name: 'CS2' };
  const monitors = [
    { id: 'screen:0:0', name: 'Entire Screen', display_id: '100' },
    {
      id: 'screen:72057594037927939:0',
      name: 'Screen 2',
      get thumbnail() {
        throw new Error('No thumbnail access');
      },
    },
  ];
  const catalog = createGameSourceCatalog({
    getSources({ types, thumbnailSize, fetchWindowIcons }) {
      assert.equal(types.length, 1);
      assert.deepEqual(thumbnailSize, { width: 0, height: 0 });
      assert.equal(fetchWindowIcons, false);
      calls.push(types[0]);
      return types[0] === 'window' ? windowQuery.promise : screenQuery.promise;
    },
  });

  const manualWindows = catalog.forGame('other');
  const automatic = catalog.all();
  await assert.rejects(catalog.forGame('cs2', 'screen'), /only for Other games/);
  await assert.rejects(catalog.forGame('dota2', 'screen'), /only for Other games/);
  await assert.rejects(catalog.forGame('other', 'display'), /Invalid capture source type/);
  assert.deepEqual(calls, ['window']);

  const screens = [catalog.forGame('other', 'screen'), catalog.forGame('other', 'screen')];
  await Promise.resolve();
  assert.deepEqual(calls, ['window', 'screen']);
  screenQuery.resolve([
    ...monitors,
    { ...monitors[0], name: 'Duplicate' },
    { id: 'screen:8:1', name: 'Malformed ID' },
    { id: 'screen:9:0', name: ' ' },
    game,
    null,
  ]);
  for (const result of await Promise.all(screens)) {
    assert.deepEqual(result, monitors);
    assert.equal(result[0], monitors[0], 'retain the Electron source object for display capture');
  }
  windowQuery.resolve([game, ...monitors]);
  assert.deepEqual(await manualWindows, [game]);
  assert.deepEqual(await automatic, [{ ...game, game: 'cs2' }]);
  assert.deepEqual(await catalog.forGame('other', 'screen'), monitors);
  assert.deepEqual(calls, ['window', 'screen', 'screen']);
});

test('screen IDs follow the Electron format used by explicitly selected displays', () => {
  for (const id of ['screen:0:0', 'screen:15:0', 'screen:-1:0'])
    assert.equal(isScreenSourceId(id), true);
  for (const id of [
    undefined,
    null,
    123,
    'window:1:0',
    'screen:1',
    'screen:1:1',
    'screen:not-a-number:0',
    'screen:+1:0',
    'screen:1:0\n',
  ]) {
    assert.equal(isScreenSourceId(id), false);
  }
});

test('shared failure reaches UI and automation and the next request can recover', async () => {
  const failure = new Error('Native enumeration unavailable');
  const gate = deferred();
  let calls = 0;
  const catalog = createGameSourceCatalog({
    getSources: () => {
      calls++;
      return calls === 1 ? gate.promise : [{ id: 'window:2:0', name: 'CS2' }];
    },
  });
  const requests = [catalog.all(), catalog.forGame('cs2')];
  const outcomes = Promise.allSettled(requests);
  await Promise.resolve();
  gate.reject(failure);
  const failed = await outcomes;
  assert.equal(calls, 1);
  for (const result of failed) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, failure);
  }
  assert.deepEqual(await catalog.all(), [{ game: 'cs2', id: 'window:2:0', name: 'CS2' }]);
  assert.equal(calls, 2);
});

test('synchronous native failures do not poison the shared query or appear as empty sources', async () => {
  let calls = 0;
  const catalog = createGameSourceCatalog({
    getSources: () => {
      if (++calls === 1) throw new Error('Synchronous native failure');
      return [];
    },
  });
  const outcomes = await Promise.allSettled([catalog.all(), catalog.forGame('cs2')]);
  assert.equal(calls, 1);
  assert.ok(outcomes.every((result) => result.status === 'rejected'));
  assert.deepEqual(await catalog.all(), []);
  assert.equal(calls, 2);
});

test('catalog rejects an invalid game without calling the native API', async () => {
  const catalog = createGameSourceCatalog({
    getSources() {
      throw new Error('Must not enumerate');
    },
  });
  await assert.rejects(catalog.forGame('screen'), RangeError);
});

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
