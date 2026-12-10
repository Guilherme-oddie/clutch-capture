const GAMES = new Set(['dota2', 'cs2']);

function sourceKey(source) {
  return source && GAMES.has(source.game) && typeof source.id === 'string' && source.id
    ? `${source.game}\n${source.id}`
    : null;
}

function candidates(value) {
  if (!Array.isArray(value)) throw new TypeError('Invalid game window list.');
  const unique = new Map();
  for (const source of value) {
    const key = sourceKey(source);
    if (key) unique.set(key, { game: source.game, id: source.id, name: source.name || '' });
  }
  return [...unique.values()];
}

/** Coordinate optional background capture without owning Electron, devices or shutdown. */
export function createAutoCapture({
  listSources,
  getState,
  start: startCapture,
  stop: stopCapture,
  onChange = () => {},
  onError = () => {},
  now = Date.now,
  setTimeout: schedule = globalThis.setTimeout,
  clearTimeout: cancel = globalThis.clearTimeout,
  scanIntervalMs = 15000,
  presenceIntervalMs = 3000,
  missingGraceMs = 3000,
  wakeThrottleMs = 1000,
  maxAttempts = 3,
  retryBaseMs = 15000,
  stopRetryBaseMs = 3000,
} = {}) {
  for (const dependency of [
    listSources,
    getState,
    startCapture,
    stopCapture,
    now,
    schedule,
    cancel,
  ]) {
    if (typeof dependency !== 'function')
      throw new TypeError('Invalid automatic capture dependency.');
  }
  for (const value of [
    scanIntervalMs,
    presenceIntervalMs,
    wakeThrottleMs,
    retryBaseMs,
    stopRetryBaseMs,
  ]) {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError('Invalid capture interval.');
  }
  if (
    !Number.isFinite(missingGraceMs) ||
    missingGraceMs < 0 ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1
  ) {
    throw new RangeError('Invalid automatic capture retry policy.');
  }

  let running = false;
  let disposed = false;
  let timer = null;
  let scheduledAt = Infinity;
  let scanPromise = null;
  let requestedAt = Infinity;
  let lastScanAt = -Infinity;
  let lastEnabled = null;
  let paused = false;
  let pausedSource = null;
  let target = null;
  let stopAttempt = null;
  let status = { phase: 'disabled', paused: false, error: null, game: null };
  const attempts = new Map();
  const missing = new Map();
  const reportedErrors = new Map();

  const getStatus = () => ({ ...status });
  const readState = () => {
    const state = getState() || {};
    return {
      enabled: state.enabled === true,
      busy: Boolean(state.busy),
      recording: Boolean(state.recording),
      blocked: Boolean(state.blocked),
      game: GAMES.has(state.game) ? state.game : null,
      sourceId: typeof state.sourceId === 'string' ? state.sourceId : '',
    };
  };
  const stateSource = (state) => sourceKey({ game: state.game, id: state.sourceId });
  const publish = (phase, game = null, error = null) => {
    if (disposed) return getStatus();
    const next = { phase, paused, error, game };
    if (JSON.stringify(next) !== JSON.stringify(status)) {
      status = next;
      try {
        onChange(getStatus());
      } catch {
        /* Notifications cannot interrupt capture cleanup. */
      }
    }
    return getStatus();
  };
  const report = (error, key) => {
    const message = String(error?.message || error || 'Automatic capture failed.').slice(0, 1200);
    if (!disposed && reportedErrors.get(key) !== message) {
      reportedErrors.set(key, message);
      try {
        onError(error instanceof Error ? error : new Error(message));
      } catch {
        /* Observer only. */
      }
    }
    return message;
  };
  const clearRetries = () => {
    attempts.clear();
    missing.clear();
    reportedErrors.clear();
    stopAttempt = null;
  };
  const enabled = (state) => {
    if (lastEnabled === false && state.enabled) {
      paused = false;
      pausedSource = null;
      clearRetries();
    }
    lastEnabled = state.enabled;
    if (!state.enabled) {
      publish('disabled');
      return false;
    }
    return true;
  };
  const blocked = (state) => {
    if (paused) publish('paused', state.game || target?.game || null);
    else if (state.recording) publish('recording', state.game);
    else publish('waiting', state.game);
  };

  function scheduleAt(at) {
    if (!running || disposed) return;
    if (scanPromise) {
      requestedAt = Math.min(requestedAt, at);
      return;
    }
    if (timer !== null && scheduledAt <= at) return;
    if (timer !== null) cancel(timer);
    scheduledAt = at;
    timer = schedule(
      () => {
        timer = null;
        scheduledAt = Infinity;
        void scan();
      },
      Math.max(0, at - now()),
    );
    timer?.unref?.();
  }

  function observePresence(sources, state) {
    const present = new Set(sources.map(sourceKey));
    const active = state.recording ? stateSource(state) : null;
    const tracked = new Set([...attempts.keys(), pausedSource, active].filter(Boolean));
    const absent = new Set();
    for (const key of tracked) {
      if (present.has(key)) {
        missing.delete(key);
        if (stopAttempt?.key === key) stopAttempt = null;
        continue;
      }
      const previous = missing.get(key);
      const observation = previous || { since: now(), checks: 0, lastAt: null };
      if (observation.lastAt !== now()) observation.checks++;
      observation.lastAt = now();
      missing.set(key, observation);
      if (observation.checks >= 2 && now() - observation.since >= missingGraceMs) {
        absent.add(key);
        attempts.delete(key);
        reportedErrors.delete(key);
        if (target && sourceKey(target) === key) target = null;
      }
    }
    for (const key of missing.keys()) if (!tracked.has(key)) missing.delete(key);
    if (pausedSource && absent.has(pausedSource)) {
      paused = false;
      pausedSource = null;
    }
    return absent;
  }

  async function stopMissing(state, key) {
    if (state.busy || state.blocked) return blocked(state);
    if (!stopAttempt || stopAttempt.key !== key) {
      stopAttempt = { key, count: 0, nextAt: 0, error: null };
    }
    const attempt = stopAttempt;
    if (attempt.count >= maxAttempts) return publish('error', state.game, attempt.error);
    if (now() < attempt.nextAt) return publish('retrying', state.game, attempt.error);
    attempt.count++;
    publish('stopping', state.game);
    const beforeStop = readState();
    if (disposed || !enabled(beforeStop)) {
      attempt.count--;
      return;
    }
    if (
      paused ||
      beforeStop.busy ||
      beforeStop.blocked ||
      !beforeStop.recording ||
      stateSource(beforeStop) !== key
    ) {
      attempt.count--;
      return blocked(beforeStop);
    }
    try {
      await stopCapture();
      if (disposed) return;
      const current = readState();
      if (!enabled(current)) return;
      if (!current.recording) {
        stopAttempt = null;
        return blocked(current);
      }
      throw new Error('The closed game window could not be stopped.');
    } catch (error) {
      if (disposed) return;
      const current = readState();
      if (!enabled(current)) return;
      if (paused || current.blocked) return blocked(current);
      attempt.error = report(error, `stop:${key}`);
      attempt.nextAt = now() + stopRetryBaseMs * 2 ** (attempt.count - 1);
      publish(attempt.count >= maxAttempts ? 'error' : 'retrying', state.game, attempt.error);
    }
  }

  async function inspect() {
    let state = readState();
    if (!enabled(state)) return;
    if ((state.busy || state.blocked) && !state.recording) return blocked(state);
    if (paused && !pausedSource) return publish('paused', state.game);
    const sources = candidates(await listSources());
    if (disposed) return;
    reportedErrors.delete('discovery');
    state = readState();
    if (!enabled(state)) return;
    const absent = observePresence(sources, state);
    if (paused) return publish('paused', state.game || target?.game || null);
    if (state.recording) {
      const key = stateSource(state);
      if (key) target = { game: state.game, id: state.sourceId };
      if (key && absent.has(key)) return stopMissing(state, key);
      return publish('recording', state.game);
    }
    stopAttempt = null;
    if (state.busy || state.blocked) return blocked(state);
    let preferred = sources.filter(
      (source) => source.game === state.game && source.id === state.sourceId,
    );
    if (preferred.length !== 1) preferred = sources.filter((source) => source.game === state.game);
    const source = sources.length === 1 ? sources[0] : preferred.length === 1 ? preferred[0] : null;
    if (!source) return publish(sources.length ? 'ambiguous' : 'waiting', state.game);
    const key = sourceKey(source);
    const attempt = attempts.get(key) || { count: 0, nextAt: 0, error: null };
    if (attempt.count >= maxAttempts) {
      attempt.error ||= report(
        new Error('Automatic capture stopped repeatedly. Resume to try again.'),
        key,
      );
      return publish('error', source.game, attempt.error);
    }
    if (now() < attempt.nextAt) return publish('retrying', source.game, attempt.error);
    attempt.count++;
    attempts.set(key, attempt);
    target = source;
    publish('starting', source.game);
    // onChange may synchronously pause, dispose, or change application state.
    state = readState();
    if (disposed || !enabled(state)) {
      attempt.count--;
      return;
    }
    if (paused || state.busy || state.blocked || state.recording) {
      attempt.count--;
      return blocked(state);
    }
    try {
      await startCapture({ game: source.game, sourceId: source.id });
      if (disposed) return;
      attempt.nextAt = now() + retryBaseMs * 2 ** (attempt.count - 1);
      state = readState();
      if (!enabled(state)) return;
      if (paused || state.blocked) return blocked(state);
      // Successful starts still consume a budget: a camera/encoder that dies
      // immediately must not cause an unlimited start/stop loop for one window.
      return publish(state.recording ? 'recording' : 'retrying', source.game);
    } catch (error) {
      if (disposed) return;
      state = readState();
      if (!enabled(state)) return;
      if (paused || state.blocked) return blocked(state);
      attempt.error = report(error, key);
      attempt.nextAt = now() + retryBaseMs * 2 ** (attempt.count - 1);
      publish(attempt.count >= maxAttempts ? 'error' : 'retrying', source.game, attempt.error);
    }
  }

  function scan() {
    if (!running || disposed) return Promise.resolve(getStatus());
    if (scanPromise) return scanPromise;
    if (timer !== null) cancel(timer);
    timer = null;
    scheduledAt = Infinity;
    lastScanAt = now();
    scanPromise = Promise.resolve()
      .then(inspect)
      .catch((error) => {
        if (disposed) return;
        const state = readState();
        if (!enabled(state)) return;
        if (state.blocked) return blocked(state);
        const message = report(error, 'discovery');
        publish(paused ? 'paused' : 'error', target?.game || null, message);
      })
      .finally(() => {
        scanPromise = null;
        if (disposed || !running) return;
        const state = readState();
        const interval = state.recording || pausedSource ? presenceIntervalMs : scanIntervalMs;
        let dueAt = now() + interval;
        const attempt = target && attempts.get(sourceKey(target));
        if (!state.recording && !paused && attempt?.count < maxAttempts && attempt.nextAt > now())
          dueAt = Math.min(dueAt, attempt.nextAt);
        const next = Math.max(now(), lastScanAt + wakeThrottleMs, Math.min(dueAt, requestedAt));
        requestedAt = Infinity;
        scheduleAt(next);
      })
      .then(getStatus);
    return scanPromise;
  }

  return {
    start() {
      if (disposed) return Promise.resolve(getStatus());
      if (running) return scanPromise || Promise.resolve(getStatus());
      running = true;
      return scan();
    },
    wake() {
      if (!running || disposed) return;
      const state = readState();
      // Explicit state changes may request an early reevaluation. Recording and
      // source-specific pauses retain their regular presence checks.
      if (
        (state.recording || paused) &&
        state.enabled &&
        lastEnabled === state.enabled &&
        !state.blocked
      )
        return;
      scheduleAt(Math.max(now(), lastScanAt + wakeThrottleMs));
    },
    hint() {
      if (!running || disposed || scanPromise) return;
      const state = readState();
      // GSI may arrive at 10 Hz. It must not turn idle discovery into packet-rate
      // polling or queue another enumeration behind a slow native request.
      if (!state.enabled || state.recording || paused || state.busy || state.blocked) return;
      scheduleAt(Math.max(now(), lastScanAt + scanIntervalMs));
    },
    pause() {
      if (disposed) return getStatus();
      const state = readState();
      paused = true;
      pausedSource = stateSource(state) || (target && sourceKey(target));
      return publish('paused', state.game || target?.game || null);
    },
    resume() {
      if (disposed) return getStatus();
      paused = false;
      pausedSource = null;
      clearRetries();
      const state = readState();
      publish(state.enabled ? 'waiting' : 'disabled', state.game);
      scheduleAt(now());
      return getStatus();
    },
    getStatus,
    dispose() {
      disposed = true;
      running = false;
      if (timer !== null) cancel(timer);
      timer = null;
      requestedAt = Infinity;
      clearRetries();
      status = { phase: 'disabled', paused: false, error: null, game: null };
    },
  };
}
