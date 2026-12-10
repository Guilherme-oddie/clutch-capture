import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEventDetector } from '../src/core/game-events.js';

const LOCAL = '76561198000000001';
const OTHER = '76561198000000002';

function dota(kills, overrides = {}) {
  return {
    provider: { appid: 570, timestamp: 10 },
    map: { matchid: '123', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
    player: { steamid: LOCAL, name: 'Player', kills, activity: 'playing' },
    ...overrides,
  };
}

function cs(kills, overrides = {}) {
  return {
    provider: { appid: 730, steamid: LOCAL, timestamp: 10 },
    map: { name: 'de_dust2', round: 2, phase: 'live' },
    round: { phase: 'live' },
    player: { steamid: LOCAL, name: 'Player', activity: 'playing', state: { round_kills: kills } },
    ...overrides,
  };
}

function knifeWeapons(name = 'weapon_knife', overrides = {}) {
  return { weapon_0: { name, type: 'Knife', state: 'active', paintkit: 'default', ...overrides } };
}

function csKnife(kills, overrides = {}) {
  return cs(kills, {
    ...overrides,
    player: {
      steamid: LOCAL,
      name: 'Player',
      activity: 'playing',
      state: { round_kills: kills },
      weapons: knifeWeapons(),
      ...overrides.player,
    },
  });
}

const knifeCandidates = (events) => events.filter((event) => event.type === 'knife-kill-candidate');

function zeusWeapons(overrides = {}) {
  return {
    ...knifeWeapons('weapon_knife', { state: 'holstered' }),
    weapon_1: { name: 'weapon_taser', type: 'Taser', state: 'active', ...overrides },
  };
}

function csZeus(kills, overrides = {}) {
  const snapshot = cs(kills);
  return {
    ...snapshot,
    ...overrides,
    player: { ...snapshot.player, weapons: zeusWeapons(), ...overrides.player },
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

test('hero-demo snapshots accept match ID zero and a local player without provider SteamID', () => {
  let time = 1000;
  const detector = new GameEventDetector({ game: 'dota2', now: () => time });
  // Minimal anonymous fixture of the observed hero-demo schema. Match ID zero
  // and an absent provider SteamID do not make a flat local player ambiguous.
  const demo = (kills) =>
    dota(kills, {
      provider: { name: 'Dota 2', appid: 570, timestamp: time / 1000 },
      map: { matchid: '0', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
    });
  assert.deepEqual(detector.ingest(demo(22)), []);
  const types = [];
  for (let kills = 23; kills <= 27; kills += 1) {
    time += 1000;
    types.push(...detector.ingest(demo(kills)).map((event) => event.type));
  }
  assert.deepEqual(types, ['double-kill', 'triple-kill', 'ultra-kill', 'rampage']);
  assert.equal(detector.getStatus().detectionStatus, 'ready');
  assert.equal(detector.getStatus().killsCounter, 27);
});

test('starting a recording after an idle Rampage detects only its new kills', () => {
  // Start both immediately after the closed Rampage and after an additional
  // idle Double kill. Neither an old closed nor an open chain may leak through.
  for (const baseline of [25, 27]) {
    let time = 0;
    const detector = new GameEventDetector({ game: 'dota2', now: () => time });
    detector.ingest(dota(20));
    const [idleRampage] = detector.ingest(dota(25));
    time = 1000;
    detector.ingest(dota(baseline));
    const status = detector.resetCaptureSequence();
    assert.equal(status.killsCounter, baseline, 'the cumulative counter baseline remains intact');
    assert.equal(status.sequenceKills, 0);
    assert.deepEqual(detector.ingest(dota(baseline)), [], 'unchanged old kills cannot be replayed');
    const events = [];
    for (let kills = baseline + 1; kills <= baseline + 5; kills += 1) {
      time += 1000;
      events.push(...detector.ingest(dota(kills)));
    }
    assert.deepEqual(
      events.map((event) => event.type),
      ['double-kill', 'triple-kill', 'ultra-kill', 'rampage'],
    );
    assert.notEqual(events[0].sequenceId, idleRampage.sequenceId);
    assert.equal(new Set(events.map((event) => event.sequenceId)).size, 1);
  }
});

test('a capture reset closes an open old chain while preserving stale-packet protection', () => {
  const closed = [];
  const detector = new GameEventDetector({
    game: 'dota2',
    onSequenceClosed: (value) => closed.push(value),
  });
  detector.ingest(dota(0));
  const [oldDouble] = detector.ingest(dota(2));
  detector.resetCaptureSequence();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].sequenceId, oldDouble.sequenceId);
  assert.equal(closed[0].reason, 'recording-started');
  assert.deepEqual(detector.ingest(dota(5, { provider: { appid: 570, timestamp: 9 } })), []);
  assert.deepEqual(detector.ingest(dota(3)), []);
  const [nextDouble] = detector.ingest(dota(4));
  assert.equal(nextDouble.type, 'double-kill');
  assert.notEqual(nextDouble.sequenceId, oldDouble.sequenceId);
});

test('a capture reset preserves CS2 grouping by its existing round', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  detector.resetCaptureSequence();
  const [triple] = detector.ingest(cs(3));
  assert.equal(triple.type, 'triple-kill');
  assert.equal(triple.sequenceId, double.sequenceId);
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
  assert.deepEqual(detector.ingest(cs(0)), [], 'a spectated counter cannot advance own kills');
  assert.equal(detector.ingest(cs(4))[0].type, 'ultra-kill');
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
    playerName: 'Player',
    steamId: LOCAL,
    game: 'dota2',
    detectionStatus: 'baseline',
    killsCounter: 0,
    sequenceKills: 0,
  });
  time += 30_001;
  assert.equal(detector.getStatus().connected, false);
  assert.deepEqual(detector.ingest(dota(8)), []);
  detector.reset();
  assert.equal(detector.getStatus().lastSeen, null);
  assert.equal(detector.getStatus().playerName, '');
});

test('a connected feed reports whether local kills are available for automatic detection', () => {
  const detector = new GameEventDetector({ game: 'dota2' });
  assert.equal(detector.getStatus().detectionStatus, 'waiting');
  detector.ingest(dota(0, { player: {} }));
  assert.equal(detector.getStatus().connected, true);
  assert.equal(detector.getStatus().detectionStatus, 'identity-unavailable');
  assert.equal(detector.getStatus().killsCounter, null);
  detector.ingest(dota(0, { player: { steamid: LOCAL } }));
  assert.equal(detector.getStatus().detectionStatus, 'invalid-counter');
  detector.ingest(dota(12));
  assert.equal(detector.getStatus().detectionStatus, 'baseline');
  assert.equal(detector.getStatus().killsCounter, 12);
  detector.ingest(dota(14));
  assert.equal(detector.getStatus().detectionStatus, 'ready');
  assert.equal(detector.getStatus().killsCounter, 14);
  assert.equal(detector.getStatus().sequenceKills, 2);
  detector.ingest(dota(14, { player: { steamid: LOCAL, kills: 14, activity: 'menu' } }));
  assert.equal(detector.getStatus().detectionStatus, 'not-playing');
  assert.equal(detector.getStatus().killsCounter, null);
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
  const [ultra] = detector.ingest(dota(4));
  assert.equal(ultra.type, 'ultra-kill');
  assert.equal(ultra.sequenceId, triple.sequenceId);
  assert.equal(activity.at(-1).sequenceId, triple.sequenceId);
  assert.equal(activity.at(-1).sequenceExpiresAt, 38_000);
  time = 37_000;
  detector.ingest(dota(4));
  assert.equal(closed.length, 0);
  time = 38_000;
  detector.ingest(dota(4));
  assert.equal(closed.length, 1);
});

test('Dota counts an extended multi-kill chain from the latest kill, not from the first', () => {
  let time = 0;
  const detector = new GameEventDetector({ game: 'dota2', now: () => time });
  detector.ingest(dota(10));
  const events = [];
  for (let kills = 11; kills <= 15; kills += 1) {
    time += 17_000;
    events.push(...detector.ingest(dota(kills)));
  }
  assert.deepEqual(
    events.map((event) => event.type),
    ['double-kill', 'triple-kill', 'ultra-kill', 'rampage'],
  );
  assert.equal(new Set(events.map((event) => event.sequenceId)).size, 1);
  assert.equal(events.at(-1).kills, 5);
  assert.equal(events.at(-1).timestamp - events[0].timestamp, 51_000);
  assert.equal(events.at(-1).sequenceClosed, true);
});

test('Dota heartbeats cannot renew a chain, and kills after its deadline start a new chain', () => {
  let time = 0;
  const detector = new GameEventDetector({ game: 'dota2', now: () => time });
  detector.ingest(dota(0));
  detector.ingest(dota(1));
  time = 17_000;
  assert.deepEqual(detector.ingest(dota(1)), []);
  time = 18_001;
  assert.deepEqual(detector.ingest(dota(2)), []);
  time = 19_000;
  const [double] = detector.ingest(dota(3));
  assert.equal(double.type, 'double-kill');
  assert.equal(double.kills, 2);
});

test('the next real Dota kills after Rampage open a fresh group without needing a pause', () => {
  let time = 0;
  const detector = new GameEventDetector({ game: 'dota2', now: () => time });
  detector.ingest(dota(0));
  const [rampage] = detector.ingest(dota(5));
  time = 1000;
  assert.deepEqual(detector.ingest(dota(5)), [], 'unchanged heartbeat cannot rearm old kills');
  assert.equal(detector.getStatus().sequenceKills, 5);
  time = 2000;
  assert.deepEqual(detector.ingest(dota(6)), []);
  assert.equal(detector.getStatus().sequenceKills, 1);
  time = 3000;
  const [double] = detector.ingest(dota(7));
  assert.equal(double.type, 'double-kill');
  assert.equal(double.kills, 2);
  assert.notEqual(double.sequenceId, rampage.sequenceId);
  assert.equal(detector.ingest(dota(8))[0].type, 'triple-kill');
  assert.equal(detector.ingest(dota(9))[0].type, 'ultra-kill');
  assert.equal(detector.ingest(dota(10))[0].type, 'rampage');
});

test('continuous hero-demo kills produce independent groups with one highest tier per five new kills', () => {
  let time = 0;
  const activity = [];
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onPlayerActivity: (event) => activity.push(event),
  });
  detector.ingest(dota(100, { map: { matchid: '0' } }));
  const highlights = [];
  for (let kills = 101; kills <= 130; kills += 1) {
    time += 1000;
    const snapshot = dota(kills, { map: { matchid: '0' } });
    highlights.push(...detector.ingest(snapshot));
    assert.deepEqual(detector.ingest(snapshot), [], 'an unchanged heartbeat cannot replay kills');
  }
  assert.deepEqual(
    highlights.map((event) => event.type),
    Array.from({ length: 6 }, () => ['double-kill', 'triple-kill', 'ultra-kill', 'rampage']).flat(),
  );
  assert.equal(new Set(highlights.map((event) => event.sequenceId)).size, 6);
  for (let index = 0; index < highlights.length; index += 4) {
    assert.equal(
      new Set(highlights.slice(index, index + 4).map((event) => event.sequenceId)).size,
      1,
    );
    assert.equal(highlights[index + 3].sequenceClosed, true);
  }
  assert.equal(activity.length, 6, 'each group begins with a visible first kill');
  assert.equal(activity[0].timestamp, 1000);
  assert.equal(activity.at(-1).timestamp, 26_000);
  assert.ok(activity.every((event) => event.type === 'kill' && event.capture === false));
  assert.ok(activity.every((event) => event.kills === 1 && event.label === 'Kill'));
  assert.ok(
    activity.every(
      (event) =>
        !['steamid', 'steamId', 'playerName', 'sequenceId', 'provider'].some((key) => key in event),
    ),
    'display-only activities contain no player identity or clip grouping key',
  );
});

test('display-only activity deduplicates batched kills and never replays baselines or stale data', () => {
  let time = 0;
  const activity = [];
  const detector = new GameEventDetector({
    game: 'dota2',
    now: () => time,
    onPlayerActivity: (event) => activity.push(event),
  });
  detector.ingest(dota(10));
  time = 1000;
  assert.deepEqual(detector.ingest(dota(11)), []);
  assert.equal(activity.length, 1);
  assert.equal(activity[0].kills, 1);
  assert.equal(activity[0].label, 'Kill');
  assert.deepEqual(detector.ingest(dota(11)), []);
  assert.deepEqual(detector.ingest(dota(20, { provider: { appid: 570, timestamp: 9 } })), []);
  assert.equal(activity.length, 1);
  detector.ingest(dota(0));
  assert.equal(activity.length, 1, 'a reset counter is a fresh baseline, not a kill');
  time = 2000;
  detector.ingest(dota(1));
  assert.equal(activity.length, 2);
  assert.equal(activity.at(-1).kills, 1);
});

test('a batched delta after Rampage belongs only to new kills and cannot invent unseen groups', () => {
  const detector = new GameEventDetector({ game: 'dota2' });
  detector.ingest(dota(0));
  const [first] = detector.ingest(dota(5));
  const [second] = detector.ingest(dota(8));
  assert.equal(second.type, 'triple-kill');
  assert.equal(second.kills, 3);
  assert.notEqual(first.sequenceId, second.sequenceId);
  const [nextRampage] = detector.ingest(dota(15));
  assert.equal(nextRampage.type, 'rampage');
  assert.equal(nextRampage.sequenceId, second.sequenceId);
  const afterLargeDelta = detector.ingest(dota(30));
  assert.equal(afterLargeDelta.length, 1, 'one snapshot cannot invent multiple timestamps');
  assert.equal(afterLargeDelta[0].type, 'rampage');
  assert.notEqual(afterLargeDelta[0].sequenceId, nextRampage.sequenceId);
  assert.deepEqual(detector.ingest(dota(30)), []);
});

test('CS2 first kills are display activity while multikills remain capture triggers', () => {
  const activity = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    onPlayerActivity: (event) => activity.push(event),
  });
  detector.ingest(cs(0));
  assert.deepEqual(detector.ingest(cs(1)), []);
  assert.equal(activity.length, 1);
  assert.equal(activity[0].game, 'cs2');
  assert.equal(activity[0].capture, false);
  assert.equal(detector.ingest(cs(2))[0].type, 'double-kill');
  assert.equal(
    activity.length,
    1,
    'the returned tier supplies the only activity row for this kill',
  );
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

test('CS2 retains the ending logical round when its final snapshot increments map.round', () => {
  const closed = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    onSequenceClosed: (event) => closed.push(event),
  });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  const ending = (kills, round = 3) =>
    cs(kills, {
      map: { name: 'de_dust2', round, phase: 'live' },
      round: { phase: 'over' },
    });
  const [triple] = detector.ingest(ending(3));
  assert.equal(triple?.type, 'triple-kill');
  assert.equal(triple.sequenceId, double.sequenceId);
  assert.equal(triple.sequenceClosed, true);
  assert.deepEqual(detector.ingest(ending(3)), []);
  const [ultra] = detector.ingest(ending(4));
  const [ace] = detector.ingest(ending(5));
  assert.equal(ultra.type, 'ultra-kill');
  assert.equal(ace.type, 'ace');
  assert.equal(ace.sequenceId, double.sequenceId);
  assert.equal(closed.length, 1, 'late upgrades do not close an already closed group again');
  assert.equal(closed[0].reason, 'round-ended');
  assert.deepEqual(detector.ingest(ending(5)), []);
  assert.deepEqual(detector.ingest(ending(5, 4)), [], 'the terminal increment is latched once');
});

test('CS2 accepts a late higher round-over counter without replaying the closed tier', () => {
  const closed = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    onSequenceClosed: (event) => closed.push(event),
  });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2, { round: { phase: 'over' } }));
  for (const [kills, type] of [
    [3, 'triple-kill'],
    [4, 'ultra-kill'],
    [5, 'ace'],
  ]) {
    const [event] = detector.ingest(cs(kills, { round: { phase: 'over' } }));
    assert.equal(event?.type, type);
    assert.equal(event.sequenceId, double.sequenceId);
    assert.equal(event.sequenceClosed, true);
    assert.deepEqual(detector.ingest(cs(kills, { round: { phase: 'over' } })), []);
  }
  assert.deepEqual(detector.ingest(cs(6, { round: { phase: 'over' } })), []);
  assert.equal(closed.length, 1);
});

test('CS2 recovers its own round counter after temporary incomplete or unavailable snapshots', () => {
  const unavailable = [
    ['missing player', { player: undefined }],
    ['missing state', { player: { steamid: LOCAL, activity: 'playing' } }],
    ['missing activity', { player: { steamid: LOCAL, state: { round_kills: 99 } } }],
    ['missing map', { map: undefined }],
    ['missing round ID', { map: { name: 'de_dust2', phase: 'live' } }],
    ['missing round phase', { round: undefined }],
    ['menu', { player: { steamid: LOCAL, activity: 'menu', state: { round_kills: 99 } } }],
    ['spectator', { player: { steamid: OTHER, activity: 'playing', state: { round_kills: 99 } } }],
  ];
  for (const [label, overrides] of unavailable) {
    let time = 0;
    const closed = [];
    const activity = [];
    const detector = new GameEventDetector({
      game: 'cs2',
      now: () => time,
      onSequenceClosed: (event) => closed.push(event),
      onPlayerActivity: (event) => activity.push(event),
    });
    detector.ingest(cs(0));
    time = 1000;
    const [double] = detector.ingest(cs(2));
    time = 2000;
    assert.deepEqual(detector.ingest(cs(99, overrides)), [], label);
    assert.equal(detector.getStatus().killsCounter, null, label);
    assert.equal(detector.getStatus().sequenceKills, 0, label);
    assert.equal(closed.length, 1, label);
    assert.equal(activity.length, 0, 'unproven counters never become display activity');
    time = 3000;
    assert.deepEqual(detector.ingest(cs(2)), [], 'unchanged own kills cannot replay');
    const [triple] = detector.ingest(cs(3));
    assert.equal(triple?.type, 'triple-kill', label);
    assert.equal(triple.sequenceId, double.sequenceId, label);
    assert.equal(triple.sequenceClosed, true, label);
    assert.equal(closed.length, 1, label);
  }
});

test('CS2 map identity remains stable when optional match IDs appear or disappear', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  const withMatch = (kills, matchid) =>
    cs(kills, { map: { name: 'de_dust2', round: 2, phase: 'live', matchid } });
  const [triple] = detector.ingest(withMatch(3, 'optional-match'));
  assert.equal(triple?.type, 'triple-kill');
  assert.equal(triple.sequenceId, double.sequenceId);
  const [ultra] = detector.ingest(cs(4));
  assert.equal(ultra.sequenceId, double.sequenceId);
  assert.deepEqual(detector.ingest(withMatch(5, 'different-match')), []);
  assert.equal(detector.getStatus().detectionStatus, 'baseline');
});

test('CS2 treats zero optional match IDs as unknown while enriching its stable map context', () => {
  for (const matchid of [0, '0', '000', undefined]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    const snapshot = (kills, id) =>
      cs(kills, {
        map: { name: 'de_dust2', round: 2, phase: 'live', matchid: id },
      });
    detector.ingest(snapshot(0, matchid));
    const [double] = detector.ingest(snapshot(2, matchid));
    const [triple] = detector.ingest(snapshot(3, 'optional-match'));
    assert.equal(triple?.type, 'triple-kill');
    assert.equal(triple.sequenceId, double.sequenceId);
    const [ultra] = detector.ingest(snapshot(4, matchid));
    assert.equal(ultra.sequenceId, double.sequenceId);
    assert.deepEqual(detector.ingest(snapshot(5, 'different-match')), []);
  }
});

test('CS2 recovery expires from the last trusted snapshot even when unavailable packets continue', () => {
  for (const duration of [30_000, 30_001]) {
    let time = 0;
    const detector = new GameEventDetector({ game: 'cs2', now: () => time });
    detector.ingest(cs(0));
    const [double] = detector.ingest(cs(2));
    for (time = 10_000; time < duration; time += 10_000) {
      assert.deepEqual(detector.ingest(cs(99, { player: undefined })), []);
    }
    time = duration;
    const events = detector.ingest(cs(3));
    if (duration === 30_000) {
      assert.equal(events[0]?.type, 'triple-kill');
      assert.equal(events[0].sequenceId, double.sequenceId);
    } else {
      assert.deepEqual(events, [], 'continued invalid heartbeats cannot extend recovery');
      assert.equal(detector.getStatus().detectionStatus, 'baseline');
      const [next] = detector.ingest(cs(4));
      assert.notEqual(next.sequenceId, double.sequenceId);
    }
  }
});

test('CS2 stale packets cannot reset the logical round, identity, phase or counter baseline', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  const stale = { appid: 730, steamid: LOCAL, timestamp: 9 };
  for (const overrides of [
    { map: { name: 'de_other', round: 10, phase: 'live' } },
    { round: { phase: 'freezetime' } },
    { player: undefined },
    {
      provider: { ...stale, steamid: OTHER },
      player: { steamid: OTHER, activity: 'playing', state: { round_kills: 0 } },
    },
  ]) {
    assert.deepEqual(detector.ingest(cs(0, { provider: stale, ...overrides })), []);
    assert.equal(detector.getStatus().detectionStatus, 'stale-packet');
  }
  const [triple] = detector.ingest(cs(3));
  assert.equal(triple?.type, 'triple-kill');
  assert.equal(triple.sequenceId, double.sequenceId);
});

test('CS2 new contexts and counter resets cannot revive a quarantined round', () => {
  const boundaries = [
    ['new map', cs(3, { map: { name: 'de_other', round: 2, phase: 'live' } })],
    ['new live round', cs(3, { map: { name: 'de_dust2', round: 3, phase: 'live' } })],
    [
      'round jump',
      cs(3, { map: { name: 'de_dust2', round: 4, phase: 'live' }, round: { phase: 'over' } }),
    ],
    [
      'backward round',
      cs(3, { map: { name: 'de_dust2', round: 1, phase: 'live' }, round: { phase: 'over' } }),
    ],
    ['counter decrease', cs(0)],
    [
      'new local identity',
      cs(3, {
        provider: { appid: 730, steamid: OTHER, timestamp: 10 },
        player: { steamid: OTHER, activity: 'playing', state: { round_kills: 3 } },
      }),
    ],
  ];
  for (const [label, boundary] of boundaries) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(cs(0));
    detector.ingest(cs(2));
    detector.ingest(cs(99, { player: undefined }));
    assert.deepEqual(detector.ingest(boundary), [], label);
    assert.equal(detector.getStatus().detectionStatus, 'baseline', label);
  }
  for (const phase of ['freezetime', 'warmup']) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(cs(0));
    detector.ingest(cs(2));
    assert.deepEqual(detector.ingest(cs(3, { round: { phase } })), []);
    assert.deepEqual(detector.ingest(cs(3)), [], `${phase} starts a fresh baseline`);
  }
});

test('CS2 recovery requires a complete proven local playing snapshot and bounded counter', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  detector.ingest(cs(2, { player: undefined }));
  for (const overrides of [
    { provider: { appid: 730, timestamp: 10 } },
    { player: { steamid: LOCAL, activity: 'menu', state: { round_kills: 3 } } },
    { map: { round: 2, phase: 'live' } },
    { map: { name: 'de_dust2', round: 2 } },
  ]) {
    assert.deepEqual(detector.ingest(cs(3, overrides)), []);
    assert.equal(detector.getStatus().killsCounter, null);
  }
  assert.deepEqual(detector.ingest(cs(99)), [], 'an implausible recovery cannot produce an Ace');
  const [triple] = detector.ingest(cs(3));
  assert.equal(triple?.type, 'triple-kill');
  assert.equal(triple.sequenceId, double.sequenceId);
});

test('a terminal CS2 round transitions to the next live round without replaying old kills', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  const nextRound = { name: 'de_dust2', round: 3, phase: 'live' };
  const [triple] = detector.ingest(cs(3, { map: nextRound, round: { phase: 'over' } }));
  assert.equal(triple?.sequenceId, double.sequenceId);
  assert.deepEqual(detector.ingest(cs(3, { map: nextRound })), [], 'live starts a new baseline');
  const [ultra] = detector.ingest(cs(4, { map: nextRound }));
  assert.notEqual(ultra.sequenceId, double.sequenceId);
});

test('CS2 cannot join more than one terminal round increment to an old sequence', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  const ending = (kills, round) =>
    cs(kills, {
      map: { name: 'de_dust2', round, phase: 'live' },
      round: { phase: 'over' },
    });
  const [triple] = detector.ingest(ending(3, 3));
  assert.equal(triple.sequenceId, double.sequenceId);
  assert.deepEqual(detector.ingest(ending(4, 4)), []);
  assert.equal(detector.getStatus().detectionStatus, 'baseline');
  const [ace] = detector.ingest(ending(5, 4));
  assert.notEqual(ace.sequenceId, double.sequenceId);
});

test('CS2 can prove a terminal round increment after temporary player loss', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(cs(0));
  const [double] = detector.ingest(cs(2));
  const ending = {
    map: { name: 'de_dust2', round: 3, phase: 'live' },
    round: { phase: 'over' },
  };
  assert.deepEqual(detector.ingest(cs(99, { ...ending, player: undefined })), []);
  const [triple] = detector.ingest(cs(3, ending));
  assert.equal(triple?.type, 'triple-kill');
  assert.equal(triple.sequenceId, double.sequenceId);
});

test('CS2 never establishes a baseline from an unknown or spectated player', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  assert.deepEqual(
    detector.ingest(
      cs(99, {
        player: { steamid: OTHER, activity: 'playing', state: { round_kills: 99 } },
      }),
    ),
    [],
  );
  assert.deepEqual(detector.ingest(cs(3)), [], 'the first proven own counter is only a baseline');
  assert.equal(detector.ingest(cs(4))[0].type, 'ultra-kill');
});

test('CS2 packets without a valid provider timestamp cannot change a trusted context', () => {
  for (const timestamp of [undefined, null, '10', false, []]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(cs(0));
    const [double] = detector.ingest(cs(2));
    assert.deepEqual(
      detector.ingest(
        cs(99, {
          provider: { appid: 730, steamid: OTHER, timestamp },
          map: { name: 'de_other', round: 10, phase: 'warmup' },
        }),
      ),
      [],
    );
    assert.equal(detector.getStatus().killsCounter, null);
    const [triple] = detector.ingest(cs(3));
    assert.equal(triple?.type, 'triple-kill');
    assert.equal(triple.sequenceId, double.sequenceId);
  }
});

test('CS2 confirmed identity changes and new live phases discard old recovery state', () => {
  for (const transition of [
    cs(99, { provider: { appid: 730, steamid: OTHER, timestamp: 10 } }),
    cs(99, { player: undefined }),
  ]) {
    const detector = new GameEventDetector({ game: 'cs2', steamId: LOCAL });
    detector.ingest(cs(0));
    detector.ingest(cs(2, { round: { phase: 'over' } }));
    assert.deepEqual(detector.ingest(transition), []);
    assert.deepEqual(detector.ingest(cs(3, { round: { phase: 'over' } })), []);
    assert.equal(detector.getStatus().detectionStatus, 'baseline');
  }
});

test('CS2 saves a standalone possible knife kill from consecutive trusted knife snapshots', () => {
  let time = 1000;
  const activity = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    now: () => time,
    onPlayerActivity: (event) => activity.push(event),
  });
  assert.deepEqual(detector.ingest(csKnife(0)), []);
  time += 1000;
  const [event] = detector.ingest(csKnife(1));
  assert.equal(event?.type, 'knife-kill-candidate');
  assert.equal(event.label, 'Possible knife kill');
  assert.equal(event.kills, 1);
  assert.equal(event.timestamp, time);
  assert.equal(event.game, 'cs2');
  assert.ok(event.id);
  assert.equal(event.sequenceClosed, true);
  assert.equal(event.waitForClose, false);
  for (const field of ['sequenceId', 'sequenceKind', 'tier', 'steamId', 'steamid', 'playerName']) {
    assert.equal(field in event, false, `${field} must not leak into the standalone event`);
  }
  assert.deepEqual(detector.ingest(csKnife(1)), [], 'unchanged counters never replay a candidate');
  assert.equal(activity.length, 1, 'the existing first-kill display activity remains intact');
});

test('CS2 knife candidates follow normal tiers without changing round grouping or Ace closure', () => {
  const closed = [];
  const detector = new GameEventDetector({
    game: 'cs2',
    onSequenceClosed: (event) => closed.push(event),
  });
  detector.ingest(csKnife(0));
  const tiers = [];
  const candidateIds = [];
  for (let kills = 1; kills <= 6; kills++) {
    const events = detector.ingest(csKnife(kills));
    const candidates = knifeCandidates(events);
    assert.equal(candidates.length, 1, `new knife-equipped kill ${kills}`);
    candidateIds.push(candidates[0].id);
    const tier = events.find((event) => event.type !== 'knife-kill-candidate');
    if (kills >= 2 && kills <= 5) {
      assert.equal(events[0], tier, 'the normal tier must reach the capture queue first');
      tiers.push(tier);
    } else {
      assert.equal(events.length, 1);
    }
    assert.deepEqual(detector.ingest(csKnife(kills)), []);
  }
  assert.deepEqual(
    tiers.map((event) => event.type),
    ['double-kill', 'triple-kill', 'ultra-kill', 'ace'],
  );
  assert.equal(new Set(tiers.map((event) => event.sequenceId)).size, 1);
  assert.equal(new Set(candidateIds).size, 6);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, 'max-tier');
});

test('CS2 knife detection does not replay a baseline or attribute batched kill updates', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  assert.deepEqual(detector.ingest(csKnife(3)), []);
  assert.deepEqual(detector.ingest(csKnife(3)), []);
  assert.equal(
    knifeCandidates(detector.ingest(csKnife(5))).length,
    0,
    'a delta of two has ambiguous weapons',
  );
  assert.equal(
    knifeCandidates(detector.ingest(csKnife(6))).length,
    1,
    'one later real kill remains independent',
  );
});

test('missing, malformed, nonknife and ambiguous weapons clear evidence even without new kills', () => {
  const invalid = [
    undefined,
    null,
    [],
    {},
    knifeWeapons('weapon_taser'),
    knifeWeapons('weapon_ak47'),
    knifeWeapons('weapon_knife_fake!'),
    knifeWeapons('weapon_knife', { type: 'Taser' }),
    knifeWeapons('weapon_knife', { type: undefined }),
    knifeWeapons('weapon_knife', { paintkit: null }),
    knifeWeapons('weapon_knife', { state: 'holstered' }),
    knifeWeapons('weapon_knife', { state: 'reloading' }),
    { weapon_0: null },
    { ...knifeWeapons(), weapon_1: { name: 'weapon_ak47', type: 'Rifle', state: 'active' } },
    { ...knifeWeapons(), weapon_1: { name: 'weapon_ak47', type: 'Rifle', state: 'reloading' } },
    { ...knifeWeapons(), weapon_1: { name: 'weapon_knife_t', type: 'Knife', state: 'active' } },
  ];
  for (const weapons of invalid) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(csKnife(0));
    detector.ingest(csKnife(0, { player: { weapons } }));
    assert.equal(knifeCandidates(detector.ingest(csKnife(1))).length, 0);
    assert.equal(
      knifeCandidates(detector.ingest(csKnife(2))).length,
      1,
      'a new trusted pair can re-arm',
    );
  }
});

test('one active knife remains valid alongside ordinary holstered inventory weapons', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  const player = {
    weapons: {
      ...knifeWeapons(),
      weapon_1: { name: 'weapon_ak47', type: 'Rifle', state: 'holstered' },
      weapon_2: { name: 'weapon_hegrenade', type: 'Grenade', state: 'holstered' },
    },
  };
  detector.ingest(csKnife(0, { player }));
  assert.equal(knifeCandidates(detector.ingest(csKnife(1, { player }))).length, 1);
});

test('CS2 accepts supported knife names but requires consistent weapon identity', () => {
  for (const name of [
    'weapon_knife',
    'weapon_knife_t',
    'weapon_bayonet',
    'weapon_knife_m9_bayonet',
    'weapon_knife_karambit',
    'weapon_knife_kukri',
  ]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    const player = { weapons: knifeWeapons(name) };
    detector.ingest(csKnife(0, { player }));
    assert.equal(knifeCandidates(detector.ingest(csKnife(1, { player }))).length, 1, name);
  }
  for (const weapons of [
    knifeWeapons('weapon_knife_t'),
    knifeWeapons('weapon_knife', { paintkit: 'different' }),
    { weapon_1: knifeWeapons().weapon_0 },
  ]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(csKnife(0));
    assert.equal(knifeCandidates(detector.ingest(csKnife(1, { player: { weapons } }))).length, 0);
    assert.equal(knifeCandidates(detector.ingest(csKnife(2, { player: { weapons } }))).length, 1);
  }
});

test('switching from a gun to a knife on the kill snapshot is not enough evidence', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(
    csKnife(0, { player: { weapons: knifeWeapons('weapon_ak47', { type: 'Rifle' }) } }),
  );
  assert.equal(knifeCandidates(detector.ingest(csKnife(1))).length, 0);
  assert.equal(knifeCandidates(detector.ingest(csKnife(2))).length, 1);
});

test('knife evidence must be fresh by both receive and provider clocks, including equal provider times', () => {
  for (const [receiveGap, providerGap, expected] of [
    [6000, 6, 1],
    [6001, 6, 0],
    [1000, 6.001, 0],
    [1000, 0, 1],
    [-1, 0, 0],
  ]) {
    let time = 10_000;
    const detector = new GameEventDetector({ game: 'cs2', now: () => time });
    const provider = (timestamp) => ({ appid: 730, steamid: LOCAL, timestamp });
    detector.ingest(csKnife(0, { provider: provider(100) }));
    time += receiveGap;
    assert.equal(
      knifeCandidates(detector.ingest(csKnife(1, { provider: provider(100 + providerGap) })))
        .length,
      expected,
    );
  }
});

test('a knife heartbeat after a gap starts new evidence without attributing the missed interval', () => {
  let time = 0;
  const detector = new GameEventDetector({ game: 'cs2', now: () => time });
  detector.ingest(csKnife(0));
  time = 6001;
  assert.equal(knifeCandidates(detector.ingest(csKnife(1))).length, 0);
  time += 1000;
  assert.equal(knifeCandidates(detector.ingest(csKnife(2))).length, 1);
});

test('knife candidates do not bridge unavailable local data, even when multikills recover', () => {
  for (const unavailable of [
    cs(2, { player: undefined }),
    cs(2, {
      player: {
        steamid: OTHER,
        activity: 'playing',
        state: { round_kills: 99 },
        weapons: knifeWeapons(),
      },
    }),
    cs(2, {
      player: {
        steamid: LOCAL,
        activity: 'menu',
        state: { round_kills: 2 },
        weapons: knifeWeapons(),
      },
    }),
    cs(2, { player: { steamid: LOCAL, activity: 'playing', weapons: knifeWeapons() } }),
    csKnife(2, { map: undefined }),
    csKnife(2, { round: undefined }),
    csKnife(-1),
  ]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(csKnife(0));
    const [double] = detector.ingest(csKnife(2));
    assert.equal(knifeCandidates(detector.ingest(unavailable)).length, 0);
    const recovered = detector.ingest(csKnife(3));
    assert.equal(knifeCandidates(recovered).length, 0);
    assert.equal(recovered[0].type, 'triple-kill');
    assert.equal(recovered[0].sequenceId, double.sequenceId);
    assert.equal(knifeCandidates(detector.ingest(csKnife(4))).length, 1);
  }
});

test('stale and invalid packets cannot retain knife evidence while normal counters stay protected', () => {
  for (const invalid of [
    csKnife(99, { provider: { appid: 730, steamid: LOCAL, timestamp: 9 } }),
    csKnife(99, { provider: { appid: 730, steamid: LOCAL, timestamp: null } }),
    csKnife(99, { provider: { appid: 570, steamid: LOCAL, timestamp: 10 } }),
    null,
  ]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(csKnife(0));
    assert.deepEqual(detector.ingest(invalid), []);
    assert.equal(knifeCandidates(detector.ingest(csKnife(1))).length, 0);
    assert.equal(knifeCandidates(detector.ingest(csKnife(2))).length, 1);
  }
});

test('context, round and counter resets establish a new knife baseline instead of replaying kills', () => {
  for (const changed of [
    { map: { name: 'de_other', round: 2, phase: 'live' } },
    { map: { name: 'de_dust2', round: 3, phase: 'live' } },
    { map: { name: 'de_dust2', round: 2, phase: 'live', matchid: 'different-match' } },
  ]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(
      csKnife(0, { map: { name: 'de_dust2', round: 2, phase: 'live', matchid: 'original-match' } }),
    );
    assert.equal(knifeCandidates(detector.ingest(csKnife(1, changed))).length, 0);
    assert.equal(knifeCandidates(detector.ingest(csKnife(2, changed))).length, 1);
  }
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(csKnife(3));
  assert.deepEqual(detector.ingest(csKnife(0)), []);
  assert.equal(
    knifeCandidates(detector.ingest(csKnife(1))).length,
    1,
    'the reset is a fresh baseline',
  );
});

test('knife evidence cannot cross connection expiry or an explicit detector reset', () => {
  for (const reset of [false, true]) {
    let time = 0;
    const detector = new GameEventDetector({ game: 'cs2', now: () => time });
    detector.ingest(csKnife(0));
    if (reset) detector.reset();
    else {
      time = 30_001;
      detector.tick();
    }
    assert.equal(knifeCandidates(detector.ingest(csKnife(1))).length, 0);
    assert.equal(knifeCandidates(detector.ingest(csKnife(2))).length, 1);
  }
});

test('a newly proven local identity must establish its own knife baseline', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(csKnife(0));
  const other = {
    provider: { appid: 730, steamid: OTHER, timestamp: 10 },
    player: { steamid: OTHER },
  };
  assert.deepEqual(detector.ingest(csKnife(1, other)), []);
  assert.equal(knifeCandidates(detector.ingest(csKnife(2, other))).length, 1);
});

test('a trusted terminal round increment can emit a candidate after the normal final tier', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(csKnife(0));
  detector.ingest(csKnife(2));
  const events = detector.ingest(
    csKnife(3, {
      map: { name: 'de_dust2', round: 3, phase: 'live' },
      round: { phase: 'over' },
    }),
  );
  assert.deepEqual(
    events.map((event) => event.type),
    ['triple-kill', 'knife-kill-candidate'],
  );
});

test('possible knife detection explicitly cannot rule out delayed grenade damage', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  detector.ingest(csKnife(0));
  // A previously thrown grenade could cause this kill while the knife remains
  // equipped. GSI supplies no causal kill-weapon field here; this fixture's
  // descriptive flag is not a game-provided attribution or a detector input.
  const events = detector.ingest(csKnife(1, { syntheticCause: 'delayed-grenade' }));
  const [candidate] = knifeCandidates(events);
  assert.equal(candidate?.label, 'Possible knife kill');
  assert.notEqual(candidate?.label, 'Knife kill');
});

test('CS2 estimates Zeus kills without ammo data and keeps them separate from multikills', () => {
  const detector = new GameEventDetector({ game: 'cs2' });
  assert.deepEqual(detector.ingest(csZeus(0)), []);
  const [candidate] = detector.ingest(csZeus(1));
  assert.equal(candidate?.type, 'zeus-kill-candidate');
  assert.equal(candidate.label, 'Possible Zeus kill');
  assert.equal(candidate.game, 'cs2');
  assert.equal(candidate.kills, 1);
  assert.equal(candidate.sequenceId, undefined);
  assert.equal(candidate.sequenceKind, undefined);
  assert.equal(candidate.sequenceClosed, true);
  assert.equal(candidate.waitForClose, false);
  assert.deepEqual(detector.ingest(csZeus(1)), []);

  const [double, second] = detector.ingest(csZeus(2));
  assert.equal(double.type, 'double-kill');
  assert.equal(double.sequenceKind, 'cs2-round');
  assert.ok(double.sequenceId);
  assert.equal(second.type, 'zeus-kill-candidate');
  assert.notEqual(second.id, candidate.id);
  assert.equal(second.sequenceId, undefined);
  assert.deepEqual(
    detector.ingest(csZeus(4)).map((event) => event.type),
    ['ultra-kill'],
    'a batched kill increment cannot attribute a Zeus kill',
  );
});

test('CS2 requires the same uniquely active Zeus both before and after a new kill', () => {
  const unsupported = [
    undefined,
    zeusWeapons({ state: 'holstered' }),
    zeusWeapons({ name: 'weapon_zeus' }),
    { ...zeusWeapons(), ...knifeWeapons() },
    knifeWeapons(),
    { weapon_2: zeusWeapons().weapon_1 },
  ];
  for (const weapons of unsupported) {
    const detector = new GameEventDetector({ game: 'cs2' });
    assert.deepEqual(detector.ingest(csZeus(0)), []);
    assert.deepEqual(detector.ingest(csZeus(1, { player: { weapons } })), []);
    assert.deepEqual(
      detector.ingest(csZeus(2)).map((event) => event.type),
      ['double-kill'],
    );
  }
});

test('CS2 Zeus evidence expires and does not carry across stale, spectator or new-round snapshots', () => {
  const newRound = { map: { name: 'de_dust2', round: 3, phase: 'live' } };
  for (const disruption of [
    csZeus(0, { provider: { appid: 730, steamid: LOCAL, timestamp: 9 } }),
    csZeus(0, { player: { steamid: OTHER } }),
    csZeus(0, newRound),
  ]) {
    const detector = new GameEventDetector({ game: 'cs2' });
    detector.ingest(csZeus(0));
    assert.deepEqual(detector.ingest(disruption), []);
    assert.deepEqual(detector.ingest(csZeus(1)), []);
  }
  let time = 1000;
  const detector = new GameEventDetector({ game: 'cs2', now: () => time });
  detector.ingest(csZeus(0));
  time += 6001;
  assert.deepEqual(detector.ingest(csZeus(1)), []);
  const fresh = detector.ingest(csZeus(2, newRound));
  assert.deepEqual(fresh, [], 'entering a new round cannot attribute its baseline');
});

test('Dota weapon-like payloads do not enable CS2 knife detection', () => {
  const detector = new GameEventDetector({ game: 'dota2' });
  const snapshot = (kills) =>
    dota(kills, {
      player: { steamid: LOCAL, activity: 'playing', kills, weapons: knifeWeapons() },
    });
  detector.ingest(snapshot(0));
  assert.deepEqual(detector.ingest(snapshot(1)), []);
  assert.deepEqual(
    detector.ingest(snapshot(2)).map((event) => event.type),
    ['double-kill'],
  );
});
