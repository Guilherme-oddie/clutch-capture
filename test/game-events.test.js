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

test('all Dota tiers share an opaque sequence, with a deadline renewed by the final kill', () => {
  let time = 0;
  const closed = [];
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(dota(0));
  detector.ingest(dota(1));
  const tiers = [];
  for (let kills = 2; kills <= 5; kills++) {
    time += 3000;
    tiers.push(detector.ingest(dota(kills))[0]);
  }
  assert.equal(new Set(tiers.map((event) => event.sequenceId)).size, 1);
  assert.match(tiers[0].sequenceId, /^[a-f0-9-]{36}$/);
  assert.ok(!tiers[0].sequenceId.includes(LOCAL));
  assert.equal(tiers[0].sequenceKind, 'dota-multikill');
  assert.equal(tiers[2].settleAt, tiers[2].timestamp + 18_000);
  assert.equal(tiers[3].sequenceClosed, true);
  assert.deepEqual(closed, [
    { sequenceId: tiers[0].sequenceId, game: 'dota2', timestamp: time, reason: 'max-tier' },
  ]);
});

test('unchanged Dota heartbeats close an expired chain and the next chain has a new ID', () => {
  let time = 0;
  const closed = [];
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(dota(0));
  detector.ingest(dota(1));
  time = 1000;
  const [first] = detector.ingest(dota(2));
  time = 18_999;
  assert.deepEqual(detector.ingest(dota(2)), []);
  assert.equal(closed.length, 0);
  time = 19_000;
  assert.deepEqual(detector.ingest(dota(2)), []);
  assert.equal(closed[0].reason, 'window-expired');
  time += 1;
  detector.ingest(dota(3));
  const [next] = detector.ingest(dota(4));
  assert.notEqual(next.sequenceId, first.sequenceId);
});

test('Dota activity extends a live chain without adding duplicate lower-tier events', () => {
  let time = 0;
  const activity = [];
  const closed = [];
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onSequenceActivity: (value) => activity.push(value),
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(dota(0));
  detector.ingest(dota(1));
  time = 1000;
  detector.ingest(dota(2));
  time = 17_000;
  const [triple] = detector.ingest(dota(3));
  time = 20_000;
  assert.deepEqual(detector.ingest(dota(4)), []);
  assert.equal(activity.at(-1).sequenceId, triple.sequenceId);
  assert.equal(activity.at(-1).sequenceExpiresAt, 38_000);
  time = 37_000;
  detector.ingest(dota(4));
  assert.equal(closed.length, 0);
  time = 38_000;
  detector.ingest(dota(4));
  assert.equal(closed.length, 1);
});

test('CS2 groups a connected long round until round-over without an artificial deadline', () => {
  let time = 0;
  const closed = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    now: () => time,
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(cs(0));
  time = 1000;
  const [double] = detector.ingest(cs(2));
  for (let step = 1; step <= 10; step++) {
    time += 20_000;
    detector.ingest(cs(2));
  }
  const [triple] = detector.ingest(cs(3));
  assert.equal(triple.sequenceId, double.sequenceId);
  assert.equal(triple.sequenceExpiresAt, null);
  assert.equal(triple.settleAt, null);
  assert.equal(triple.waitForClose, true);
  assert.equal(closed.length, 0);
  assert.equal(triple.sequenceClosed, false);
  assert.deepEqual(detector.ingest(cs(3, { round: { phase: 'over' } })), []);
  assert.equal(closed[0].reason, 'round-ended');
  assert.equal(closed[0].sequenceId, double.sequenceId);
  detector.ingest(cs(0, { map: { name: 'de_dust2', round: 3, phase: 'live' } }));
  const [next] = detector.ingest(cs(2, { map: { name: 'de_dust2', round: 3, phase: 'live' } }));
  assert.notEqual(next.sequenceId, double.sequenceId);
});

test('tick closes a silent GSI connection once after 30 seconds and establishes a fresh baseline', () => {
  let time = 0;
  const closed = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    now: () => time,
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(cs(0));
  time = 1000;
  const [double] = detector.ingest(cs(2));
  time = 31_000;
  detector.tick();
  assert.equal(closed.length, 0);
  time = 31_001;
  assert.equal(detector.tick().connected, false);
  assert.deepEqual(closed, [
    { sequenceId: double.sequenceId, game: 'cs2', timestamp: time, reason: 'connection-lost' },
  ]);
  detector.tick();
  assert.equal(closed.length, 1);
  assert.deepEqual(detector.ingest(cs(3)), [], 'reconnection cannot replay old kills');
  const [next] = detector.ingest(cs(4));
  assert.notEqual(next.sequenceId, double.sequenceId);
});

test('tick expires an idle Dota group even without a new GSI heartbeat', () => {
  let time = 0;
  const closed = [];
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(dota(0));
  const [double] = detector.ingest(dota(2));
  time = 18_000;
  detector.tick();
  assert.equal(closed[0].sequenceId, double.sequenceId);
  assert.equal(closed[0].reason, 'window-expired');
  detector.tick();
  assert.equal(closed.length, 1);
});

test('a final CS2 kill in the round-over snapshot is marked closed with its highest tier', () => {
  const closed = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  const [triple] = detector.ingest(cs(3, { round: { phase: 'over' } }));
  assert.equal(triple.type, 'triple-kill');
  assert.equal(triple.sequenceId, double.sequenceId);
  assert.equal(triple.sequenceClosed, true);
  assert.equal(closed.length, 1);
});
