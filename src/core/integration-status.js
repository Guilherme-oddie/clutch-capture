export const INTEGRATION_TIMEOUT_MS = 30_000;

const EVENT_LABELS = Object.freeze({
  kill: 'Kill',
  'double-kill': 'Double kill',
  'triple-kill': 'Triple kill',
  'ultra-kill': 'Ultra kill',
  rampage: 'Rampage',
  ace: 'Ace',
  'zeus-kill-candidate': 'Possible Zeus kill',
  manual: 'Manual highlight',
});

const PLAYER_REASONS = Object.freeze({
  'game-unavailable': 'Join a match or hero demo.',
  'not-playing': 'The game has not confirmed that you are controlling the player yet.',
  'player-unavailable': 'The game has not sent your player data yet.',
  'identity-unavailable': 'Waiting for local player data; spectators do not generate highlights.',
  'invalid-identity': 'The game did not send a valid player identity.',
  'identity-mismatch': 'The received data belongs to another player.',
  'invalid-counter': 'The game has not sent a valid kill counter yet.',
  'stale-packet': 'Waiting for an up-to-date game snapshot.',
});

function timestamp(value, now) {
  return Number.isFinite(value) && value >= 0 && value <= now + 1000 ? value : null;
}

function latestEntry(entries, game, now, clip = false) {
  if (!Array.isArray(entries)) return null;
  let latest = null;
  for (const entry of entries) {
    if (!entry || entry.game !== game) continue;
    if (!clip && (entry.type === 'manual' || !Object.hasOwn(EVENT_LABELS, entry.type))) continue;
    if (clip && !['dota-multikill', 'cs2-round'].includes(entry.sequenceKind)) continue;
    const at = timestamp(clip ? Date.parse(entry.createdAt) : entry.timestamp, now);
    if (at === null || (latest && latest.timestamp >= at)) continue;
    // Diagnostics deliberately exclude free-form labels, paths, identities and
    // payloads. Only a fixed event label and its timestamp reach this summary.
    const type = Object.hasOwn(EVENT_LABELS, entry.type)
      ? entry.type
      : clip && Number.isInteger(entry.kills) && entry.kills >= 2
        ? entry.kills >= 5
          ? game === 'cs2'
            ? 'ace'
            : 'rampage'
          : entry.kills === 4
            ? 'ultra-kill'
            : entry.kills === 3
              ? 'triple-kill'
              : 'double-kill'
        : 'manual';
    latest = { label: EVENT_LABELS[type], type, timestamp: at };
  }
  return latest;
}

/** Present evidence of each integration stage; configuration alone is not a handshake. */
export function describeIntegrationStatus(state = {}, now = Date.now()) {
  const game = state.game === 'cs2' ? 'cs2' : 'dota2';
  const gsi = state.gsi || {};
  const configuration = state.integrationConfiguration || {};
  const lastPacketAt = timestamp(gsi.lastAcceptedAt, now);
  const lastPacketAgeSeconds =
    lastPacketAt === null ? null : Math.max(0, Math.floor((now - lastPacketAt) / 1000));
  const recentPacket = lastPacketAt !== null && now - lastPacketAt <= INTEGRATION_TIMEOUT_MS;
  const listening = gsi.listening === true;
  const listenerFailed = gsi.listening === false || Boolean(gsi.error);
  const rejected = Boolean(gsi.rejectionReason);
  const transportReady = listening && recentPacket && !rejected;
  const playerReady =
    transportReady &&
    ['ready', 'baseline'].includes(gsi.detectionStatus) &&
    Number.isSafeInteger(gsi.killsCounter) &&
    gsi.killsCounter >= 0;
  const recording = state.recording === true;
  const bufferSeconds = Number.isFinite(state.bufferSeconds) ? Math.max(0, state.bufferSeconds) : 0;
  const preSeconds = Number.isFinite(state.preSeconds) ? Math.max(0, state.preSeconds) : 20;
  const pendingCount = Number.isInteger(state.pendingCount)
    ? Math.max(0, Math.min(12, state.pendingCount))
    : 0;
  const automatic = state.automaticHighlights || {};
  const eventAt = timestamp(automatic.lastEventAt, now);
  const savedAt = timestamp(automatic.lastSavedAt, now);
  const knownLabel = Object.values(EVENT_LABELS).includes(automatic.label)
    ? automatic.label
    : 'Multikill';
  const lastEvent =
    eventAt === null
      ? latestEntry(state.events, game, now)
      : { label: knownLabel, type: 'automatic', timestamp: eventAt };
  const lastClip =
    savedAt === null
      ? latestEntry(state.clips, game, now, true)
      : { label: 'Automatic highlight', type: 'automatic', timestamp: savedAt };
  const triggerFailed = automatic.lastTriggerStatus === 'error';
  const queueFull = automatic.lastTriggerStatus === 'queue-full';
  const saveErrorAt = timestamp(automatic.lastSaveErrorAt, now);
  const saveFailed = saveErrorAt !== null && (savedAt === null || saveErrorAt >= savedAt);
  const captureStartedAt = timestamp(automatic.captureStartedAt ?? state.captureStartedAt, now);
  const belongsToCapture = (entry) =>
    Boolean(entry && captureStartedAt !== null && entry.timestamp >= captureStartedAt);
  const savedForCapture = belongsToCapture(lastClip);
  const eventForCapture = belongsToCapture(lastEvent);

  const configReady = configuration.installed === true && configuration.matches === true;
  const launchOptionMissing = game === 'dota2' && configuration.launchOptionConfigured === false;
  const missingGame = configuration.gameFound === false;
  const missingConfig = configuration.installed === false;
  const mismatchedConfig = configuration.installed === true && configuration.matches === false;
  const missingWeaponData = game === 'cs2' && mismatchedConfig && configuration.missingWeaponData;
  const mismatchDetail = missingWeaponData
    ? 'The installed configuration is missing weapon data. Choose Repair configuration and restart CS2.'
    : 'The installed file differs from the current configuration. Configure the game again.';
  const configError = !missingGame && !missingConfig && (mismatchedConfig || launchOptionMissing);
  const steps = [
    {
      id: 'configuration',
      label: 'Configuration installed',
      state: configError ? 'error' : configReady ? 'ok' : 'waiting',
      detail: missingGame
        ? 'Locate the game folder or executable.'
        : missingConfig
          ? 'The configuration is not installed yet. Configure the game to receive events.'
          : mismatchedConfig
            ? mismatchDetail
            : launchOptionMissing
              ? 'Enable -gamestateintegration in the Dota 2 launch options and restart the game.'
              : configuration.restartRequired && !transportReady
                ? 'Configuration file ready. Restart the game to load the integration.'
                : configReady
                  ? 'Local file verified. Confirmation depends on data sent by the game.'
                  : configuration.gameFound === false
                    ? 'Locate the game folder or executable.'
                    : 'Check or install the game configuration.',
    },
    {
      id: 'transport',
      label: 'Authenticated game data',
      state: rejected || listenerFailed ? 'error' : transportReady ? 'ok' : 'waiting',
      detail:
        gsi.rejectionReason === 'authentication'
          ? 'The game is using a different configuration. Configure it again and restart the game.'
          : rejected
            ? 'The last request was rejected. Integration is not confirmed yet.'
            : listenerFailed
              ? 'The local receiver is unavailable; another instance may be using the port.'
              : !listening
                ? 'Waiting for the app to start the local receiver.'
                : transportReady
                  ? `Last valid packet received ${lastPacketAgeSeconds} s ago.`
                  : lastPacketAt !== null
                    ? 'The game stopped sending recent data. Check the game and integration.'
                    : 'Waiting for the first valid packet from the game.',
    },
    {
      id: 'player',
      label: 'Local player kills',
      state: playerReady ? 'ok' : 'waiting',
      detail: playerReady
        ? `${gsi.killsCounter} kills read from the game.`
        : transportReady
          ? PLAYER_REASONS[gsi.detectionStatus] || 'Waiting for valid local player data.'
          : 'Requires recent, authenticated game data.',
    },
    {
      id: 'capture',
      label: 'Capture and buffer',
      state: recording && bufferSeconds >= preSeconds ? 'ok' : 'waiting',
      detail: recording
        ? `${Math.floor(bufferSeconds)} of ${Math.ceil(preSeconds)} s of context available.`
        : state.busy
          ? 'Preparing or finalizing capture.'
          : 'Click Start capture to begin buffering video.',
    },
    {
      id: 'highlights',
      label: 'Automatic highlights',
      state:
        triggerFailed || saveFailed
          ? 'error'
          : queueFull || pendingCount > 0
            ? 'waiting'
            : savedForCapture
              ? 'ok'
              : 'waiting',
      detail: saveFailed
        ? 'The marked video could not be saved. Check the capture error before trying again.'
        : triggerFailed
          ? 'The last multikill could not be marked. Check the capture error before trying again.'
          : queueFull
            ? 'The last multikill was not queued because the queue was full. Capture continues; new requests will be accepted when space becomes available.'
            : pendingCount > 0
              ? state.exportTiming === 'after-capture' && recording
                ? `${pendingCount} highlight${pendingCount > 1 ? 's' : ''} queued. Stop capture to finish and save the videos.`
                : `${pendingCount} highlight${pendingCount > 1 ? 's' : ''} waiting for the sequence to end, the post-event window or export.`
              : savedForCapture
                ? 'An automatic highlight from this capture is saved in the library.'
                : eventForCapture
                  ? 'Event received. Multikills during active capture generate highlight requests.'
                  : lastClip
                    ? 'The last saved highlight is from another capture. Waiting for a multikill in this session.'
                    : 'Waiting for a multikill during capture.',
    },
  ];

  let code, tone, label, detail;
  if (listenerFailed) {
    code = 'listener-unavailable';
    tone = 'error';
    label = 'Receiver unavailable';
    detail = steps[1].detail;
  } else if (!listening) {
    code = 'initializing';
    tone = 'neutral';
    label = 'Waiting for integration';
    detail = steps[1].detail;
  } else if (rejected) {
    code = 'request-rejected';
    tone = 'error';
    label = 'Integration not confirmed';
    detail = steps[1].detail;
  } else if (missingWeaponData && !saveFailed && !triggerFailed && !queueFull) {
    code = 'cs2-weapon-data-missing';
    tone = 'warning';
    label = 'CS2 knife and Zeus highlights unavailable';
    detail = steps[0].detail;
  } else if (!recentPacket) {
    code = lastPacketAt === null ? 'waiting-handshake' : 'signal-lost';
    tone = 'warning';
    label = lastPacketAt === null ? 'Waiting for game confirmation' : 'No recent game signal';
    detail = steps[1].detail;
  } else if (!playerReady) {
    code = 'waiting-player';
    tone = 'warning';
    label = 'Game connected · waiting for player';
    detail = steps[2].detail;
  } else if (saveFailed) {
    code = 'highlight-save-error';
    tone = 'error';
    label = 'Failed to save highlight';
    detail = steps[4].detail;
  } else if (triggerFailed) {
    code = 'highlight-error';
    tone = 'error';
    label = 'Failed to prepare highlight';
    detail = steps[4].detail;
  } else if (queueFull) {
    code = 'highlight-queue-full';
    tone = 'warning';
    label = 'Last multikill was not queued';
    detail = steps[4].detail;
  } else if (!recording) {
    code = 'capture-stopped';
    tone = 'warning';
    label = 'Integration confirmed · capture stopped';
    detail = steps[3].detail;
  } else if (pendingCount > 0) {
    code = 'highlight-pending';
    tone = 'success';
    label = state.exportTiming === 'after-capture' ? 'Highlights queued' : 'Preparing highlight';
    detail = steps[4].detail;
  } else if (bufferSeconds < preSeconds) {
    code = 'buffering';
    tone = 'success';
    label = 'Automatic highlights active · filling buffer';
    detail = 'Events can already mark highlights; the first may have less pre-event context.';
  } else {
    code = 'automatic-ready';
    tone = 'success';
    label = 'Automatic highlights active';
    detail =
      'Game data confirmed, kills available and capture active. The next multikill generates a highlight.';
  }
  return {
    tone,
    code,
    label,
    detail,
    steps,
    lastPacketAt,
    lastPacketAgeSeconds,
    lastEvent,
    lastClip,
  };
}
