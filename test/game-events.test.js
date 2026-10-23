import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEventDetector } from '../src/core/game-events.js';

const LOCAL = '76561198000000001';
const OTHER = '76561198000000002';

function dota(kills, overrides = {}) {
  return {
    provider: { appid: 570, timestamp: 10 },
    map: { matchid: '123', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
    player: { steamid: LOCAL, name: 'Jogador', kills, activity: 'playing' },
    ...overrides,
  };
}

function cs(kills, overrides = {}) {
  return {
    provider: { appid: 730, steamid: LOCAL, timestamp: 10 },
    map: { name: 'de_dust2', round: 2, phase: 'live' },
    round: { phase: 'live' },
    player: { steamid: LOCAL, name: 'Jogador', activity: 'playing', state: { round_kills: kills } },
    ...overrides,
  };
}

test('Dota establishes a baseline, emits increasing tiers and deduplicates snapshots', () => {
  let time = 1000;
  const detector = new GameEventDetector({ game: 'dota2', now: () => time });
  assert.deepEqual(detector.ingest(dota(8)), []);
  assert.deepEqual(detector.ingest(dota(9)), []);
  time += 1000;
  const [double] = detector.ingest(dota(10));
  assert.equal(double.type, 'double-kill');
  assert.equal(double.timestamp, time);
  assert.equal(double.kills, 2);
  assert.ok(double.id);
  assert.deepEqual(detector.ingest(dota(10)), []);
  assert.equal(detector.ingest(dota(11))[0].type, 'triple-kill');
  assert.equal(detector.ingest(dota(12))[0].type, 'ultra-kill');
  assert.equal(detector.ingest(dota(13))[0].type, 'rampage');
  assert.deepEqual(detector.ingest(dota(14)), []);
});

test('Dota expires its kill window and handles batched kills', () => {
  let time = 0;
  const detector = new GameEventDetector({ game: 'dota2', now: () => time, windowMs: 1000 });
  detector.ingest(dota(0));
  detector.ingest(dota(1));
  time = 1001;
  assert.deepEqual(detector.ingest(dota(2)), []);
  assert.equal(detector.ingest(dota(4))[0].type, 'triple-kill');
});

test('Dota rejects provider identity mismatches and ambiguous spectator snapshots', () => {
  const detector = new GameEventDetector({ game: 'dota2' });
  detector.ingest(dota(0));
  assert.deepEqual(detector.ingest(dota(5, { provider: { appid: 570, steamid: OTHER } })), []);
  const nested = (kills) => dota(0, { player: { team2: { player0: { steamid: LOCAL, kills } } } });
  assert.deepEqual(detector.ingest(nested(5)), []);
  const configured = new GameEventDetector({ game: 'dota2', steamId: LOCAL });
  configured.ingest(nested(0));
  assert.equal(configured.ingest(nested(2))[0].type, 'double-kill');
});

test('identity, match and counter changes reset the Dota baseline', () => {
  const detector = new GameEventDetector({ game: 'dota2' });
  detector.ingest(dota(10));
  assert.deepEqual(detector.ingest(dota(1)), []);
  assert.deepEqual(detector.ingest(dota(2)), []);
  assert.deepEqual(detector.ingest(dota(5, { map: { matchid: '456' } })), []);
  assert.deepEqual(detector.ingest(dota(8, { player: { steamid: OTHER, kills: 8 } })), []);
});

test('CS2 uses round kills even when kills are far apart and emits an ace', () => {
  let time = 0;
  const detector = new GameEventDetector({ game: 'cs2', now: () => time, windowMs: 1000 });
  detector.ingest(cs(0));
  detector.ingest(cs(1));
  for (time = 20_000; time <= 80_000; time += 20_000) detector.ingest(cs(1));
  time = 90_000;
  assert.equal(detector.ingest(cs(2))[0].type, 'double-kill');
  assert.equal(detector.ingest(cs(3))[0].type, 'triple-kill');
  assert.equal(detector.ingest(cs(4))[0].type, 'ultra-kill');
  assert.equal(detector.ingest(cs(5))[0].type, 'ace');
  assert.deepEqual(detector.ingest(cs(5)), []);
});

test('CS2 ignores spectated players, stale packets and wrong game payloads', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  assert.deepEqual(
    detector.ingest(cs(4, { player: { steamid: OTHER, state: { round_kills: 4 } } })),
    [],
  );
  assert.deepEqual(detector.ingest(cs(4)), []);
  assert.deepEqual(
    detector.ingest(cs(5, { provider: { appid: 730, steamid: LOCAL, timestamp: 9 } })),
    [],
  );
  assert.deepEqual(detector.ingest(dota(5)), []);
  assert.equal(detector.ingest(cs(5))[0].type, 'ace');
});

test('CS2 resets at round changes and freezetime, without replaying existing kills', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  assert.deepEqual(detector.ingest(cs(3)), []);
  assert.equal(detector.ingest(cs(4))[0].type, 'ultra-kill');
  assert.deepEqual(
    detector.ingest(cs(4, { map: { name: 'de_dust2', round: 3, phase: 'live' } })),
    [],
  );
  assert.deepEqual(detector.ingest(cs(0, { round: { phase: 'freezetime' } })), []);
  assert.deepEqual(detector.ingest(cs(1)), []);
  assert.equal(detector.ingest(cs(2))[0].type, 'double-kill');
});

test('status reports local identity, goes stale and reset clears connection state', () => {
  let time = 1000;
  const detector = new GameEventDetector({ game: 'dota2', now: () => time, steamId: LOCAL });
  assert.equal(detector.getStatus().connected, false);
  detector.ingest(dota(0));
  assert.deepEqual(detector.getStatus(), {
    connected: true,
    lastSeen: time,
    playerName: 'Jogador',
    steamId: LOCAL,
    game: 'dota2',
  });
  time += 30_001;
  assert.equal(detector.getStatus().connected, false);
  assert.deepEqual(detector.ingest(dota(8)), []);
  detector.reset();
  assert.equal(detector.getStatus().lastSeen, null);
  assert.equal(detector.getStatus().playerName, '');
});

test('malformed counters, unsafe numeric SteamIDs and invalid configuration are rejected', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  for (const kills of [-1, null, '2', 1.5]) assert.deepEqual(detector.ingest(cs(kills)), []);
  assert.deepEqual(
    detector.ingest(cs(5, { player: { steamid: Number(LOCAL), state: { round_kills: 5 } } })),
    [],
  );
  assert.deepEqual(detector.ingest(null), []);
  assert.throws(() => new GameEventDetector({ game: 'unknown' }));
  assert.throws(() => new GameEventDetector({ game: 'cs2', steamId: Number(LOCAL) }));
});
