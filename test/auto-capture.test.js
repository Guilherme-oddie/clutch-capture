import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoCapture } from '../src/main/auto-capture.js';
import { createGameSourceCatalog } from '../src/main/game-sources.js';

const CS = { game: 'cs2', id: 'window:cs2:0', name: 'Counter-Strike 2' };
const DOTA = { game: 'dota2', id: 'window:dota:0', name: 'Dota 2' };
const CS_OTHER = { ...CS, id: 'window:cs2:1' };

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function fakeClock() {
  let at = 0,
    sequence = 0;
  const timers = new Map();
  return {
    now: () => at,
    setTimeout(callback, delay) {
      const id = ++sequence;
      timers.set(id, { callback, at: at + Math.max(0, delay) });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    timerCount: () => timers.size,
    async advance(milliseconds) {
      const end = at + milliseconds;
      let executions = 0;
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next || next[1].at > end) break;
        assert.ok(++executions < 1000, 'timer loop must remain bounded');
        at = next[1].at;
        timers.delete(next[0]);
        next[1].callback();
        await settle();
      }
      at = end;
      await settle();
    },
  };
}

function harness(t, options = {}) {
  const clock = fakeClock();
  const state = {
    enabled: true,
    busy: false,
    recording: false,
    game: 'cs2',
    sourceId: '',
    blocked: false,
    ...options.state,
  };
  let sources = options.sources || [];
  const starts = [],
    stops = [],
    statuses = [],
    errors = [],
    lists = [];
  const controller = createAutoCapture({
    ...clock,
    listSources: async () => {
      lists.push(clock.now());
      return options.listSources ? options.listSources() : sources;
    },
    getState: () => state,
    start: async (request) => {
      starts.push({ ...request, at: clock.now() });
      if (options.start) return options.start(request, state);
      Object.assign(state, { recording: true, game: request.game, sourceId: request.sourceId });
    },
    stop: async () => {
      stops.push(clock.now());
      if (options.stop) return options.stop(state);
      Object.assign(state, { recording: false, sourceId: '' });
    },
    onChange: (value) => {
      statuses.push(value);
      options.onChange?.(value);
    },
    onError: (error) => errors.push(error.message),
    ...options.policy,
  });
  t.after(() => controller.dispose());
  return {
    controller,
    clock,
    state,
    starts,
    stops,
    statuses,
    errors,
    lists,
    setSources: (value) => {
      sources = value;
    },
  };
}

test('disabled monitoring opens no sources; enabling starts one valid window', async (t) => {
  const h = harness(t, { state: { enabled: false }, sources: [CS] });
  await h.controller.start();
  await h.clock.advance(9000);
  assert.equal(h.lists.length, 0);
  assert.equal(h.controller.getStatus().phase, 'disabled');
  h.state.enabled = true;
  h.controller.wake();
  await h.clock.advance(1000);
  assert.deepEqual(
    h.starts.map(({ game, sourceId }) => ({ game, sourceId })),
    [{ game: 'cs2', sourceId: CS.id }],
  );
  assert.equal(h.controller.getStatus().phase, 'recording');
});

test('one available game can start even when the saved preference is another game', async (t) => {
  const h = harness(t, { sources: [DOTA, DOTA, { game: 'other', id: 'bad' }, null] });
  await h.controller.start();
  assert.equal(h.starts.length, 1);
  assert.equal(h.starts[0].game, 'dota2');
});

test('a unique preferred game or explicit preferred source resolves multiple windows', async (t) => {
  for (const [sources, sourceId, expected] of [
    [[CS, DOTA], '', CS.id],
    [[CS, CS_OTHER, DOTA], CS_OTHER.id, CS_OTHER.id],
  ]) {
    const h = harness(t, { sources, state: { sourceId } });
    await h.controller.start();
    assert.equal(h.starts.length, 1);
    assert.equal(h.starts[0].sourceId, expected);
  }
});

test('ambiguous windows never pick an arbitrary candidate', async (t) => {
  for (const state of [{ game: 'cs2' }, { game: 'dota2' }]) {
    const h = harness(t, { sources: [CS, CS_OTHER], state });
    await h.controller.start();
    await h.clock.advance(12_000);
    assert.equal(h.starts.length, 0);
    assert.equal(h.controller.getStatus().phase, 'ambiguous');
  }
});

test('an existing recording keeps its game and source while other windows appear', async (t) => {
  const h = harness(t, {
    sources: [CS, CS_OTHER, DOTA],
    state: { recording: true, game: 'dota2', sourceId: DOTA.id },
  });
  await h.controller.start();
  await h.clock.advance(9000);
  assert.equal(h.starts.length, 0);
  assert.equal(h.stops.length, 0);
  assert.equal(h.controller.getStatus().game, 'dota2');
});

test('slow discovery stays serialized and GSI hints cannot queue another native request', async (t) => {
  const gate = deferred();
  let active = 0,
    maximum = 0,
    calls = 0;
  const h = harness(t, {
    listSources: async () => {
      calls++;
      maximum = Math.max(maximum, ++active);
      try {
        return calls === 1 ? await gate.promise : [];
      } finally {
        active--;
      }
    },
  });
  const pending = h.controller.start();
  await settle();
  for (let i = 0; i < 100; i++) h.controller.hint();
  await h.clock.advance(15_000);
  assert.equal(calls, 1);
  gate.resolve([]);
  await pending;
  await h.clock.advance(0);
  assert.equal(maximum, 1);
  assert.equal(calls, 1, 'GSI hints cannot queue a back-to-back query after a slow discovery');
  await h.clock.advance(15_000);
  assert.equal(calls, 2);
  assert.equal(h.clock.timerCount(), 1);
});

test('idle discovery makes four queries per minute despite frequent GSI hints', async (t) => {
  const h = harness(t);
  await h.controller.start();
  for (let i = 0; i < 599; i++) {
    h.controller.hint();
    await h.clock.advance(100);
  }
  await h.clock.advance(99);
  assert.deepEqual(h.lists, [0, 15_000, 30_000, 45_000]);
});

test('a newly discovered window starts immediately once, then uses three-second presence checks', async (t) => {
  const h = harness(t);
  await h.controller.start();
  h.setSources([CS]);
  await h.clock.advance(14_999);
  assert.equal(h.starts.length, 0);
  await h.clock.advance(1);
  assert.deepEqual(h.starts, [{ game: 'cs2', sourceId: CS.id, at: 15_000 }]);
  h.setSources([CS, DOTA]);
  await h.clock.advance(9000);
  assert.equal(h.starts.length, 1, 'a valid recording never restarts for another open game');
  assert.deepEqual(h.lists, [0, 15_000, 18_000, 21_000, 24_000]);
});

test('shared dashboard refreshes cannot create stale or duplicate absence observations', async (t) => {
  const gate = deferred();
  let calls = 0;
  let sources = [{ id: CS.id, name: CS.name }];
  const catalog = createGameSourceCatalog({
    getSources: () => {
      calls++;
      return calls === 1 ? gate.promise : sources;
    },
  });
  const h = harness(t, { listSources: () => catalog.all() });
  const dashboard = catalog.forGame('cs2');
  const automatic = h.controller.start();
  await settle();
  assert.equal(calls, 1, 'concurrent UI and automatic requests share native work');
  gate.resolve(sources);
  await Promise.all([dashboard, automatic]);
  assert.equal(h.starts.length, 1);
  sources = [];
  assert.deepEqual(await catalog.forGame('cs2'), [], 'manual refresh reads the closed window');
  assert.equal(h.stops.length, 0, 'a UI snapshot alone cannot count as automatic absence');
  await h.clock.advance(3000);
  assert.equal(h.stops.length, 0, 'the first automatic observation starts the grace period');
  await h.clock.advance(2999);
  assert.equal(h.stops.length, 0);
  await h.clock.advance(1);
  assert.deepEqual(h.stops, [6000]);
  assert.equal(calls, 4, 'each later observation reads current native data');
});

test('explicit wake bursts cannot bypass the startup retry delay or limited budget', async (t) => {
  const h = harness(t, {
    sources: [CS],
    start: () => {
      throw new Error('Encoder unavailable');
    },
  });
  await h.controller.start();
  for (let i = 0; i < 600; i++) {
    h.controller.wake();
    h.controller.hint();
    await h.clock.advance(100);
  }
  assert.deepEqual(
    h.starts.map((value) => value.at),
    [0, 15_000, 45_000],
  );
  assert.equal(h.controller.getStatus().phase, 'error');
  assert.deepEqual(h.errors, ['Encoder unavailable']);
});

test('GSI traffic does not accelerate regular presence checks during recording or pause', async (t) => {
  for (const pause of [false, true]) {
    const h = harness(t, { sources: [CS] });
    await h.controller.start();
    if (pause) {
      h.controller.pause();
      Object.assign(h.state, { recording: false, sourceId: '' });
    }
    for (let i = 0; i < 600; i++) {
      h.controller.hint();
      await h.clock.advance(10);
    }
    assert.deepEqual(h.lists, [0, 3000, 6000]);
  }
});

test('starting the monitor repeatedly is idempotent', async (t) => {
  const h = harness(t);
  await h.controller.start();
  await h.controller.start();
  assert.equal(h.lists.length, 1);
  assert.equal(h.clock.timerCount(), 1);
});

test('busy and blocked idle states do not enumerate or begin capture', async (t) => {
  for (const state of [{ busy: true }, { blocked: true }]) {
    const h = harness(t, { state, sources: [CS] });
    await h.controller.start();
    await h.clock.advance(9000);
    assert.equal(h.lists.length, 0);
    assert.equal(h.starts.length, 0);
  }
});

test('state is checked again after discovery, before opening devices', async (t) => {
  for (const patch of [
    { enabled: false },
    { busy: true },
    { blocked: true },
    { recording: true, sourceId: CS.id },
  ]) {
    const gate = deferred();
    const h = harness(t, { listSources: () => gate.promise });
    const pending = h.controller.start();
    await settle();
    Object.assign(h.state, patch);
    gate.resolve([CS]);
    await pending;
    assert.equal(h.starts.length, 0);
  }
});

test('manual pause during discovery prevents a start and never invokes stop itself', async (t) => {
  const gate = deferred();
  const h = harness(t, { listSources: () => gate.promise });
  const pending = h.controller.start();
  await settle();
  h.controller.pause();
  gate.resolve([CS]);
  await pending;
  assert.equal(h.starts.length, 0);
  assert.equal(h.stops.length, 0);
  assert.equal(h.controller.getStatus().phase, 'paused');
});

test('a manual stop stays paused for that window until it disappears and reopens', async (t) => {
  const h = harness(t, { sources: [CS] });
  await h.controller.start();
  h.controller.pause();
  Object.assign(h.state, { recording: false, sourceId: '' });
  await h.clock.advance(12_000);
  assert.equal(h.starts.length, 1);
  assert.equal(h.stops.length, 0);
  h.setSources([]);
  await h.clock.advance(3000);
  assert.equal(h.controller.getStatus().paused, true);
  await h.clock.advance(3000);
  assert.equal(h.controller.getStatus().paused, false);
  h.setSources([CS]);
  await h.clock.advance(15_000);
  assert.equal(h.starts.length, 2);
});

test('a global manual pause without a source requires explicit resume', async (t) => {
  const h = harness(t);
  h.controller.pause();
  await h.controller.start();
  h.setSources([CS]);
  await h.clock.advance(15_000);
  assert.equal(h.starts.length, 0);
  h.controller.resume();
  await h.clock.advance(0);
  assert.equal(h.starts.length, 1);
});

test('missing recording sources require two observations and the complete grace period', async (t) => {
  const h = harness(t, { sources: [CS] });
  await h.controller.start();
  h.setSources([]);
  await h.clock.advance(3000);
  assert.equal(h.stops.length, 0);
  await h.clock.advance(2999);
  assert.equal(h.stops.length, 0);
  await h.clock.advance(1);
  assert.deepEqual(h.stops, [6000]);
  assert.equal(h.controller.getStatus().phase, 'waiting');
});

test('a transient disappearance or failed discovery is not confirmation that the game closed', async (t) => {
  let sources = [CS],
    failed = false;
  const h = harness(t, {
    listSources: () => {
      if (failed) throw new Error('Enumeration unavailable');
      return sources;
    },
  });
  await h.controller.start();
  sources = [];
  await h.clock.advance(3000);
  failed = true;
  await h.clock.advance(3000);
  assert.equal(h.stops.length, 0);
  failed = false;
  sources = [CS];
  await h.clock.advance(3000);
  sources = [];
  await h.clock.advance(3000);
  assert.equal(h.stops.length, 0, 'reappearance resets the absence grace');
  await h.clock.advance(3000);
  assert.equal(h.stops.length, 1);
});

test('busy recording still checks presence but defers stop until the transition finishes', async (t) => {
  const h = harness(t, { sources: [CS] });
  await h.controller.start();
  h.state.busy = true;
  h.setSources([]);
  await h.clock.advance(6000);
  assert.equal(h.lists.length, 3);
  assert.equal(h.stops.length, 0);
  h.state.busy = false;
  await h.clock.advance(3000);
  assert.equal(h.stops.length, 1);
});

test('a recording without a known source ID is never stopped from guessed absence', async (t) => {
  const h = harness(t, { state: { recording: true } });
  await h.controller.start();
  await h.clock.advance(30_000);
  assert.equal(h.stops.length, 0);
  assert.equal(h.starts.length, 0);
});

test('start failures wait at least fifteen seconds with bounded exponential retries', async (t) => {
  const h = harness(t, {
    sources: [CS],
    start: () => {
      throw new Error('Camera unavailable');
    },
  });
  await h.controller.start();
  await h.clock.advance(60_000);
  assert.deepEqual(
    h.starts.map((value) => value.at),
    [0, 15_000, 45_000],
  );
  assert.deepEqual(h.errors, ['Camera unavailable']);
  assert.equal(h.controller.getStatus().phase, 'error');
  assert.equal(h.controller.getStatus().error, 'Camera unavailable');
});

test('successful starts that immediately die consume the same bounded source budget', async (t) => {
  const h = harness(t, { sources: [CS], start: () => {} });
  await h.controller.start();
  await h.clock.advance(60_000);
  assert.deepEqual(
    h.starts.map((value) => value.at),
    [0, 15_000, 45_000],
  );
  assert.equal(h.controller.getStatus().phase, 'error');
  assert.equal(h.errors.length, 1);
});

test('recordings that end between scans cannot restart forever after successful starts', async (t) => {
  const h = harness(t, { sources: [CS] });
  await h.controller.start();
  for (let i = 0; i < 3; i++) {
    Object.assign(h.state, { recording: false, sourceId: '' });
    await h.clock.advance(30_000);
  }
  assert.equal(h.starts.length, 3);
  assert.equal(h.controller.getStatus().phase, 'error');
});

test('resume explicitly clears the retry budget for the same source', async (t) => {
  const h = harness(t, {
    sources: [CS],
    start: () => {
      throw new Error('Camera unavailable');
    },
    policy: { maxAttempts: 2 },
  });
  await h.controller.start();
  await h.clock.advance(15_000);
  assert.equal(h.starts.length, 2);
  h.controller.resume();
  await h.clock.advance(0);
  assert.equal(h.starts.length, 3);
  assert.equal(h.controller.getStatus().phase, 'retrying');
});

test('only confirmed disappearance resets a failed source budget', async (t) => {
  const h = harness(t, {
    sources: [CS],
    start: () => {
      throw new Error('Camera unavailable');
    },
    policy: { maxAttempts: 2 },
  });
  await h.controller.start();
  await h.clock.advance(15_000);
  h.setSources([]);
  await h.clock.advance(15_000);
  h.setSources([CS]);
  await h.clock.advance(15_000);
  assert.equal(h.starts.length, 2, 'one absent snapshot cannot grant another retry');
  h.setSources([]);
  await h.clock.advance(30_000);
  h.setSources([CS]);
  await h.clock.advance(15_000);
  assert.equal(h.starts.length, 3);
});

test('disabling and re-enabling clears the old manual pause and retry budget', async (t) => {
  const h = harness(t, { sources: [CS] });
  await h.controller.start();
  h.controller.pause();
  Object.assign(h.state, { recording: false, sourceId: '', enabled: false });
  await h.clock.advance(3000);
  h.state.enabled = true;
  h.controller.wake();
  await h.clock.advance(1000);
  assert.equal(h.starts.length, 2);
  assert.equal(h.controller.getStatus().paused, false);
});

test('synchronous status observers cannot race a pause or disable into starting devices', async (t) => {
  for (const action of ['pause', 'disable', 'dispose']) {
    let h;
    h = harness(t, {
      sources: [CS],
      onChange: (status) => {
        if (status.phase !== 'starting') return;
        if (action === 'disable') h.state.enabled = false;
        else h.controller[action]();
      },
    });
    await h.controller.start();
    assert.equal(h.starts.length, 0, action);
    assert.equal(
      h.controller.getStatus().phase,
      action === 'pause' ? 'paused' : 'disabled',
      action,
    );
  }
});

test('stop failures are bounded and cannot create a notification storm', async (t) => {
  const h = harness(t, {
    sources: [CS],
    stop: () => {
      throw new Error('Stop failed');
    },
  });
  await h.controller.start();
  h.setSources([]);
  await h.clock.advance(45_000);
  assert.deepEqual(h.stops, [6000, 9000, 15_000]);
  assert.deepEqual(h.errors, ['Stop failed']);
  assert.equal(h.controller.getStatus().phase, 'error');
});

test('a stop observer cannot race manual pause, shutdown or a new recording into a stop', async (t) => {
  for (const action of ['pause', 'dispose', 'different-source', 'busy', 'disable']) {
    let h;
    h = harness(t, {
      sources: [CS],
      onChange: (status) => {
        if (status.phase !== 'stopping') return;
        if (action === 'different-source') h.state.sourceId = CS_OTHER.id;
        else if (action === 'busy') h.state.busy = true;
        else if (action === 'disable') h.state.enabled = false;
        else h.controller[action]();
      },
    });
    await h.controller.start();
    h.setSources([]);
    await h.clock.advance(6000);
    assert.equal(h.stops.length, 0, action);
  }
});

test('a pending stop prevents overlapping scans and never starts another game before draining', async (t) => {
  const gate = deferred();
  const h = harness(t, {
    sources: [CS],
    stop: async (state) => {
      await gate.promise;
      Object.assign(state, { recording: false, sourceId: '' });
    },
  });
  await h.controller.start();
  h.setSources([DOTA]);
  await h.clock.advance(6000);
  assert.equal(h.stops.length, 1);
  const before = h.lists.length;
  await h.clock.advance(30_000);
  assert.equal(h.lists.length, before);
  assert.equal(h.starts.length, 1);
  gate.resolve();
  await settle();
  await h.clock.advance(15_000);
  assert.equal(h.starts.length, 2);
  assert.equal(h.starts[1].game, 'dota2');
});

test('dispose while discovering cancels future starts, notifications and timers', async (t) => {
  const gate = deferred();
  const h = harness(t, { listSources: () => gate.promise });
  const pending = h.controller.start();
  await settle();
  h.controller.dispose();
  const count = h.statuses.length;
  gate.resolve([CS]);
  await pending;
  h.controller.wake();
  h.controller.resume();
  await h.clock.advance(60_000);
  assert.equal(h.starts.length, 0);
  assert.equal(h.statuses.length, count);
  assert.equal(h.clock.timerCount(), 0);
});

test('dispose during startup does not issue more work or take over root shutdown', async (t) => {
  const gate = deferred();
  const h = harness(t, { sources: [CS], start: () => gate.promise });
  const pending = h.controller.start();
  await settle();
  assert.equal(h.starts.length, 1);
  h.controller.dispose();
  const count = h.statuses.length;
  gate.reject(new Error('Startup aborted'));
  await pending;
  await h.clock.advance(60_000);
  assert.equal(h.starts.length, 1);
  assert.equal(h.stops.length, 0);
  assert.equal(h.errors.length, 0);
  assert.equal(h.statuses.length, count);
});

test('a discovery failure after disabling cannot overwrite disabled status', async (t) => {
  const gate = deferred();
  const h = harness(t, { listSources: () => gate.promise });
  const pending = h.controller.start();
  await settle();
  h.state.enabled = false;
  gate.reject(new Error('Old discovery failed'));
  await pending;
  assert.equal(h.errors.length, 0);
  assert.equal(h.controller.getStatus().phase, 'disabled');
});
