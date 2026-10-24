import { randomUUID } from 'node:crypto';

const GAMES = new Set(['dota2', 'cs2']);
const APP_IDS = { dota2: 570, cs2: 730 };
const CONNECTION_TIMEOUT_MS = 30_000;
export const DOTA_SEQUENCE_WINDOW_MS = 18_000;
const LABELS = {
  'double-kill': 'Double kill',
  'triple-kill': 'Triple kill',
  'ultra-kill': 'Ultra kill',
  rampage: 'Rampage',
  ace: 'Ace',
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function steamId(value) {
  // SteamID64 exceeds Number.MAX_SAFE_INTEGER: never coerce a number into an ID.
  return typeof value === 'string' && /^\d{17}$/.test(value) ? value : '';
}

function counter(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function eventType(game, kills) {
  if (kills >= 5) return game === 'cs2' ? 'ace' : 'rampage';
  if (kills === 4) return 'ultra-kill';
  if (kills === 3) return 'triple-kill';
  if (kills === 2) return 'double-kill';
  return null;
}

/** Detect local-player multi-kills from complete GSI snapshots, without memory access. */
export class GameEventDetector {
  constructor({
    game,
    now = Date.now,
    windowMs = DOTA_SEQUENCE_WINDOW_MS,
    steamId: localSteamId = '',
    onSequenceClosed,
    onSequenceActivity,
    onPlayerActivity,
  }) {
    if (!GAMES.has(game)) throw new TypeError('Unsupported game.');
    if (typeof now !== 'function') throw new TypeError('now must be a function.');
    if (!Number.isFinite(windowMs) || windowMs <= 0) throw new TypeError('Invalid kill window.');
    if (localSteamId !== '' && !steamId(localSteamId)) throw new TypeError('Invalid SteamID64.');
    this.game = game;
    this.now = now;
    this.windowMs = windowMs;
    this.localSteamId = localSteamId;
    this.onSequenceClosed = onSequenceClosed;
    this.onSequenceActivity = onSequenceActivity;
    this.onPlayerActivity = onPlayerActivity;
    this.reset();
  }

  reset() {
    this.lastSeen = null;
    this.playerName = '';
    this.playerSteamId = '';
    this.detectionStatus = 'waiting';
    this.localPlayerStatus = 'player-unavailable';
    this.context = null;
    this.clearSequence();
  }

  clearSequence(reason = 'reset', timestamp = this.now()) {
    this.closeSequence(reason, timestamp);
    this.previousKills = null;
    this.previousProviderTime = null;
    this.killsCounter = null;
    this.chainKills = 0;
    this.highestTier = 0;
    this.sequence = null;
  }

  /** Start recording with a fresh Dota chain, without replaying earlier kills. */
  resetCaptureSequence(timestamp = this.now()) {
    // CS2 groups by its real round boundary rather than a multi-kill timer.
    if (this.game !== 'dota2') return this.getStatus();
    this.closeSequence('recording-started', timestamp);
    this.chainKills = 0;
    this.highestTier = 0;
    this.sequence = null;
    // Keep the local-player context, counter baseline and packet ordering. The
    // next unchanged heartbeat is still a no-op; only new kills can highlight.
    return this.getStatus();
  }

  closeSequence(reason, timestamp = this.now()) {
    const sequence = this.sequence;
    if (!sequence || sequence.closed) return;
    sequence.closed = true;
    if (sequence.hadEvent) {
      this.onSequenceClosed?.({
        sequenceId: sequence.id,
        game: this.game,
        timestamp,
        reason,
      });
    }
  }

  beginSequence(timestamp) {
    this.sequence = {
      // The public grouping key contains no SteamID, match ID or player name.
      id: randomUUID(),
      kind: this.game === 'dota2' ? 'dota-multikill' : 'cs2-round',
      expiresAt: this.game === 'dota2' ? timestamp + this.windowMs : null,
      closed: false,
      hadEvent: false,
    };
    return this.sequence;
  }

  getStatus() {
    const connected = this.lastSeen !== null && this.now() - this.lastSeen <= CONNECTION_TIMEOUT_MS;
    return {
      connected,
      lastSeen: this.lastSeen,
      playerName: this.playerName,
      steamId: this.playerSteamId || this.localSteamId,
      game: this.game,
      // Only fixed reason codes and bounded counters reach connection diagnostics.
      detectionStatus: connected
        ? this.detectionStatus
        : this.lastSeen === null
          ? 'waiting'
          : 'disconnected',
      killsCounter: connected ? this.killsCounter : null,
      sequenceKills: connected
        ? this.game === 'dota2'
          ? this.chainKills
          : Math.min(this.previousKills || 0, 5)
        : 0,
    };
  }

  /** Call once a second so a silent GSI connection also closes pending groups. */
  tick(timestamp = this.now()) {
    if (this.lastSeen !== null && timestamp - this.lastSeen > CONNECTION_TIMEOUT_MS) {
      this.context = null;
      this.clearSequence('connection-lost', timestamp);
    } else if (
      this.game === 'dota2' &&
      this.sequence?.expiresAt !== null &&
      this.sequence?.expiresAt <= timestamp
    ) {
      this.closeSequence('window-expired', timestamp);
      this.sequence = null;
      this.chainKills = 0;
      this.highestTier = 0;
    }
    return this.getStatus();
  }

  localPlayer(payload) {
    this.localPlayerStatus = 'player-unavailable';
    const providerId = steamId(payload.provider?.steamid);
    const suppliedProviderId = payload.provider?.steamid;
    if (suppliedProviderId !== undefined && !providerId) {
      this.localPlayerStatus = 'invalid-identity';
      return null;
    }
    if (this.localSteamId && providerId && providerId !== this.localSteamId) {
      this.localPlayerStatus = 'identity-mismatch';
      return null;
    }
    const expectedId = this.localSteamId || providerId;
    const player = payload.player;
    if (!isRecord(player)) return null;

    if (steamId(player.steamid)) {
      if (expectedId && player.steamid !== expectedId) {
        this.localPlayerStatus = 'identity-mismatch';
        return null;
      }
      // CS2's player can be the spectated player. Dota's flat player is local,
      // and its usual provider schema does not contain a steamid at all.
      if (this.game === 'cs2' && !expectedId) {
        this.localPlayerStatus = 'identity-unavailable';
        return null;
      }
      return player;
    }

    // Dota spectator snapshots have player.team2.player0 etc. Never pick an
    // arbitrary player when the local identity cannot be proven.
    if (this.game !== 'dota2' || !expectedId) {
      this.localPlayerStatus = 'identity-unavailable';
      return null;
    }
    for (const [teamKey, team] of Object.entries(player)) {
      if (!/^team\d+$/.test(teamKey) || !isRecord(team)) continue;
      for (const [playerKey, candidate] of Object.entries(team)) {
        if (
          /^player\d+$/.test(playerKey) &&
          isRecord(candidate) &&
          candidate.steamid === expectedId
        ) {
          return candidate;
        }
      }
    }
    return null;
  }

  ingest(payload) {
    if (!isRecord(payload) || !isRecord(payload.provider)) return [];
    if (
      payload.provider.appid !== undefined &&
      Number(payload.provider.appid) !== APP_IDS[this.game]
    )
      return [];
    const timestamp = this.now();
    this.tick(timestamp);
    this.lastSeen = timestamp;
    const player = this.localPlayer(payload);
    if (!player || (player.activity !== undefined && player.activity !== 'playing')) {
      this.detectionStatus = player ? 'not-playing' : this.localPlayerStatus;
      this.context = null;
      this.clearSequence('player-unavailable', timestamp);
      return [];
    }

    const map = isRecord(payload.map) ? payload.map : {};
    const round = isRecord(payload.round) ? payload.round : {};
    const dotaState = map.game_state ?? map.gamestate;
    const unavailable =
      this.game === 'cs2'
        ? (map.phase !== undefined && map.phase !== 'live') ||
          (round.phase !== undefined && !['live', 'over'].includes(round.phase))
        : dotaState !== undefined &&
          !['DOTA_GAMERULES_STATE_PRE_GAME', 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS'].includes(
            dotaState,
          );
    if (unavailable) {
      this.detectionStatus = 'game-unavailable';
      this.context = null;
      this.clearSequence(this.game === 'cs2' ? 'round-ended' : 'game-unavailable', timestamp);
      return [];
    }

    const id = player.steamid;
    const match = String(map.matchid ?? map.name ?? '');
    const roundId = this.game === 'cs2' ? String(map.round ?? '') : '';
    const context = `${id}:${match}:${roundId}`;
    if (context !== this.context) {
      this.clearSequence('context-changed', timestamp);
      this.context = context;
    }
    this.playerSteamId = id;
    this.playerName = typeof player.name === 'string' ? player.name : '';

    const rawProviderTime = Number(payload.provider.timestamp);
    const providerTime = Number.isFinite(rawProviderTime) ? rawProviderTime : null;
    // GSI timestamps can have only one-second precision. Equal timestamps may
    // contain distinct kills; counters deduplicate them. Older packets are stale.
    if (
      providerTime !== null &&
      this.previousProviderTime !== null &&
      providerTime < this.previousProviderTime
    ) {
      this.detectionStatus = 'stale-packet';
      return [];
    }
    const kills = counter(this.game === 'cs2' ? player.state?.round_kills : player.kills);
    if (kills === null) {
      this.detectionStatus = 'invalid-counter';
      this.clearSequence('invalid-state', timestamp);
      return [];
    }
    this.killsCounter = kills;
    this.detectionStatus = 'ready';
    this.previousProviderTime = providerTime;
    const finish = (detected) => {
      if (this.game === 'cs2' && round.phase === 'over') {
        this.closeSequence('round-ended', timestamp);
      }
      return detected;
    };
    if (this.previousKills === null || kills < this.previousKills) {
      this.detectionStatus = 'baseline';
      this.closeSequence('counter-reset', timestamp);
      this.sequence = null;
      this.previousKills = kills;
      this.chainKills = 0;
      this.highestTier = 0;
      return finish([]);
    }

    const added = kills - this.previousKills;
    this.previousKills = kills;
    if (!added) return finish([]);
    if (this.game === 'dota2' && this.sequence?.closed && this.highestTier === 5) {
      // Rampage already finalized its highest-tier clip. Further real kills
      // belong to a new group, even when a demo keeps spawning enemies without
      // an 18-second pause. Keep the counter baseline: unchanged heartbeats and
      // the five kills already captured must never be replayed into this group.
      this.sequence = null;
      this.chainKills = 0;
      this.highestTier = 0;
    }
    let highlightKills;
    if (this.game === 'cs2') {
      // Round kills are more reliable than a time window for Counter-Strike.
      highlightKills = kills;
    } else {
      // Dota renews its multi-kill window after every kill. Older kills remain
      // part of a live chain even when the entire fight lasts over 18 seconds.
      // tick() expires that chain only after the latest kill's deadline.
      this.chainKills = Math.min(this.chainKills + added, 5);
      highlightKills = this.chainKills;
    }
    const sequence = this.sequence || this.beginSequence(timestamp);
    if (this.game === 'dota2') {
      sequence.expiresAt = timestamp + this.windowMs;
      if (sequence.hadEvent && !sequence.closed) {
        this.onSequenceActivity?.({
          sequenceId: sequence.id,
          game: this.game,
          sequenceExpiresAt: sequence.expiresAt,
        });
      }
    }
    const tier = Math.min(highlightKills, 5);
    const type = eventType(this.game, tier);
    if (!type || tier <= this.highestTier || sequence.closed) {
      // Activity and clip triggers have different jobs. A first kill, or more
      // kills after a closed CS2 Ace, remain visible without triggering a clip.
      // Dota's first kill after Rampage starts a new group above. Emit per delta.
      this.onPlayerActivity?.({
        id: randomUUID(),
        game: this.game,
        type: 'kill',
        label: added === 1 ? 'Eliminação' : `${added} eliminações`,
        kills: added,
        timestamp,
        capture: false,
      });
      return finish([]);
    }
    this.highestTier = tier;
    sequence.hadEvent = true;
    const detected = [
      {
        id: randomUUID(),
        game: this.game,
        type,
        label: LABELS[type],
        kills: highlightKills,
        timestamp,
        sequenceId: sequence.id,
        sequenceKind: sequence.kind,
        sequenceExpiresAt: sequence.expiresAt,
        settleAt: sequence.expiresAt,
        waitForClose: this.game === 'cs2',
        sequenceClosed: tier === 5 || (this.game === 'cs2' && round.phase === 'over'),
      },
    ];
    if (tier === 5) this.closeSequence('max-tier', timestamp);
    return finish(detected);
  }
}
