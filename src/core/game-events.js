import { randomUUID } from 'node:crypto';

const GAMES = new Set(['dota2', 'cs2']);
const APP_IDS = { dota2: 570, cs2: 730 };
const CONNECTION_TIMEOUT_MS = 30_000;
const WEAPON_EVIDENCE_MAX_GAP_MS = 6000;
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

function activeHighlightWeapon(weapons) {
  if (!isRecord(weapons)) return null;
  let active;
  for (const [slot, weapon] of Object.entries(weapons)) {
    if (
      !/^weapon_\d+$/.test(slot) ||
      !isRecord(weapon) ||
      !['active', 'holstered', 'reloading'].includes(weapon.state) ||
      typeof weapon.name !== 'string' ||
      typeof weapon.type !== 'string'
    )
      return null;
    if (weapon.state === 'holstered') continue;
    if (active) return null;
    active = { slot, weapon };
  }
  if (
    !active ||
    active.weapon.state !== 'active' ||
    (active.weapon.paintkit !== undefined && typeof active.weapon.paintkit !== 'string')
  )
    return null;
  const { name, type, paintkit } = active.weapon;
  const zeus = name === 'weapon_taser';
  if (!zeus && (type !== 'Knife' || !/^weapon_(?:knife(?:_[a-z0-9]+)*|bayonet)$/.test(name)))
    return null;
  return {
    identity: JSON.stringify([active.slot, name, paintkit ?? null]),
    type: zeus ? 'zeus-kill-candidate' : 'knife-kill-candidate',
    label: zeus ? 'Possible Zeus kill' : 'Possible knife kill',
  };
}

function matchId(value) {
  const id =
    typeof value === 'string'
      ? value.trim()
      : Number.isSafeInteger(value) && value >= 0
        ? String(value)
        : '';
  // CS2 may omit this optional identity or report an unknown zero sentinel.
  // Dota's valid match-ID-zero/demo handling does not use this helper.
  return id && !/^0+$/.test(id) ? id : null;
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
    this.cs2LastTrustedAt = null;
    this.cs2PacketTime = null;
    this.cs2Quarantined = false;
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
    this.cs2WeaponEvidence = null;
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
    sequence.closedReason = reason;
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
          : this.killsCounter === null
            ? 0
            : Math.min(this.previousKills || 0, 5)
        : 0,
    };
  }

  /** Call once a second so a silent GSI connection also closes pending groups. */
  tick(timestamp = this.now()) {
    if (this.lastSeen !== null && timestamp - this.lastSeen > CONNECTION_TIMEOUT_MS) {
      this.context = null;
      this.cs2LastTrustedAt = null;
      this.cs2Quarantined = false;
      this.clearSequence('connection-lost', timestamp);
    } else if (
      this.game === 'cs2' &&
      this.cs2LastTrustedAt !== null &&
      timestamp - this.cs2LastTrustedAt > CONNECTION_TIMEOUT_MS
    ) {
      // Incomplete or spectated snapshots keep the transport connected, but
      // cannot keep a local player's old round available for recovery forever.
      this.resetCs2Context('source-expired', timestamp);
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

  resetCs2Context(reason, timestamp) {
    this.context = null;
    this.cs2LastTrustedAt = null;
    this.cs2Quarantined = false;
    this.clearSequence(reason, timestamp);
    // Keep cs2PacketTime across context resets: an older packet must not undo
    // a confirmed round, map or identity transition. reset() clears it fully.
  }

  quarantineCs2(status, timestamp) {
    this.detectionStatus = status;
    this.killsCounter = null;
    this.cs2Quarantined = true;
    this.cs2WeaponEvidence = null;
    // Settle any pending export as before. Only internally retain the last
    // proven local counter; no unavailable/spectator counter is ever counted.
    this.closeSequence('temporary-source-unavailable', timestamp);
    return [];
  }

  possibleWeaponKill(player, added, timestamp, providerTime) {
    const weapon = activeHighlightWeapon(player.weapons);
    const previous = this.cs2WeaponEvidence;
    // A discontinuity cannot attribute the missed interval. The current full
    // snapshot can only seed fresh evidence for a subsequent snapshot.
    this.cs2WeaponEvidence = weapon
      ? { identity: weapon.identity, context: this.context, timestamp, providerTime }
      : null;
    if (
      !weapon ||
      !previous ||
      added !== 1 ||
      previous.identity !== weapon.identity ||
      previous.context !== this.context
    )
      return null;
    const receivedGap = timestamp - previous.timestamp;
    const providerGap = (providerTime - previous.providerTime) * 1000;
    if (
      receivedGap < 0 ||
      receivedGap > WEAPON_EVIDENCE_MAX_GAP_MS ||
      providerGap < 0 ||
      providerGap > WEAPON_EVIDENCE_MAX_GAP_MS
    )
      return null;
    // GSI reports the equipped weapon, not the cause of death. Delayed grenade
    // damage can still satisfy this heuristic, so never label it confirmed.
    return {
      id: randomUUID(),
      game: 'cs2',
      type: weapon.type,
      label: weapon.label,
      kills: 1,
      timestamp,
      sequenceClosed: true,
      waitForClose: false,
    };
  }

  ingestCs2(payload) {
    const timestamp = this.now();
    const rawProviderTime = payload.provider.timestamp;
    const providerTime =
      typeof rawProviderTime === 'number' && Number.isFinite(rawProviderTime)
        ? rawProviderTime
        : null;
    this.tick(timestamp);
    this.lastSeen = timestamp;
    // Check ordering before any payload-driven identity/context/counter reset.
    // Equal timestamps are valid: GSI may send several kills in one second.
    if (providerTime !== null && this.cs2PacketTime !== null && providerTime < this.cs2PacketTime) {
      this.detectionStatus = 'stale-packet';
      this.cs2WeaponEvidence = null;
      return [];
    }
    if (providerTime === null) return this.quarantineCs2('game-unavailable', timestamp);
    this.cs2PacketTime = providerTime;

    const map = isRecord(payload.map) ? payload.map : {};
    const round = isRecord(payload.round) ? payload.round : {};
    const mapName = typeof map.name === 'string' && map.name.trim() ? map.name : null;
    const rawRound = counter(map.round);
    const currentMatchId = matchId(map.matchid);
    const providerId = steamId(payload.provider.steamid);
    const context = this.context;
    if (
      context &&
      ((providerId && providerId !== context.steamId) ||
        (mapName && mapName !== context.mapName) ||
        (currentMatchId && context.matchId && currentMatchId !== context.matchId) ||
        (mapName &&
          rawRound !== null &&
          round.phase === 'live' &&
          (context.endingRawRound !== null || this.sequence?.closedReason === 'round-ended')) ||
        (rawRound !== null &&
          rawRound !== (context.endingRawRound ?? context.round) &&
          !(
            round.phase === 'over' &&
            context.endingRawRound === null &&
            rawRound === context.round + 1
          )))
    ) {
      this.resetCs2Context('context-changed', timestamp);
    }
    if (
      (map.phase !== undefined && map.phase !== 'live') ||
      (round.phase !== undefined && !['live', 'over'].includes(round.phase))
    ) {
      this.resetCs2Context('round-ended', timestamp);
      this.detectionStatus = 'game-unavailable';
      return [];
    }

    const player = this.localPlayer(payload);
    if (!player || player.activity !== 'playing') {
      return this.quarantineCs2(player ? 'not-playing' : this.localPlayerStatus, timestamp);
    }
    if (
      !mapName ||
      rawRound === null ||
      map.phase !== 'live' ||
      !['live', 'over'].includes(round.phase)
    ) {
      return this.quarantineCs2('game-unavailable', timestamp);
    }
    const kills = counter(player.state?.round_kills);
    if (kills === null) return this.quarantineCs2('invalid-counter', timestamp);

    const sameContext = this.context;
    const recovering =
      sameContext &&
      (this.cs2Quarantined ||
        (this.sequence?.closed &&
          ['round-ended', 'temporary-source-unavailable'].includes(this.sequence.closedReason)));
    if (recovering && kills > 5) {
      // A late competitive-round upgrade must be a plausible Double through
      // Ace, not a spectator/unproven counter jump masquerading as an upgrade.
      return this.quarantineCs2('invalid-counter', timestamp);
    }
    if (sameContext && kills < this.previousKills) {
      this.resetCs2Context('counter-reset', timestamp);
    }
    if (this.context && rawRound !== (this.context.endingRawRound ?? this.context.round)) {
      if (
        round.phase === 'over' &&
        this.context.endingRawRound === null &&
        rawRound === this.context.round + 1 &&
        this.previousKills !== null &&
        kills >= this.previousKills &&
        kills <= 5
      ) {
        // Some terminal snapshots already expose the next raw map.round. Keep
        // this one finishing round, then latch it so +1 cannot repeat forever.
        this.context.endingRawRound = rawRound;
      } else {
        this.resetCs2Context('context-changed', timestamp);
      }
    }

    const baseline = this.previousKills === null;
    if (!this.context) {
      this.context = {
        steamId: player.steamid,
        mapName,
        matchId: currentMatchId,
        round: rawRound,
        endingRawRound: null,
      };
    } else if (currentMatchId) {
      // map.name is the primary identity. An optional match ID can enrich it
      // without replacing the key or resetting when that field disappears.
      this.context.matchId = currentMatchId;
    }
    this.playerSteamId = player.steamid;
    this.playerName = typeof player.name === 'string' ? player.name : '';
    this.cs2LastTrustedAt = timestamp;
    this.cs2Quarantined = false;
    this.killsCounter = kills;
    this.detectionStatus = baseline ? 'baseline' : 'ready';
    const added = baseline ? 0 : kills - this.previousKills;
    this.previousKills = kills;
    const weaponKill = this.possibleWeaponKill(player, added, timestamp, providerTime);
    const finish = (events) => {
      if (round.phase === 'over') this.closeSequence('round-ended', timestamp);
      // Normal multikills retain queue priority and their existing round group.
      if (weaponKill) events.push(weaponKill);
      return events;
    };
    if (!added) return finish([]);

    const sequence = this.sequence || this.beginSequence(timestamp);
    const tier = Math.min(kills, 5);
    const type = eventType('cs2', tier);
    const lateUpgrade =
      this.highestTier < 5 &&
      ['round-ended', 'temporary-source-unavailable'].includes(sequence.closedReason);
    if (!type || tier <= this.highestTier || (sequence.closed && !lateUpgrade)) {
      this.onPlayerActivity?.({
        id: randomUUID(),
        game: this.game,
        type: 'kill',
        label: added === 1 ? 'Kill' : `${added} kills`,
        kills: added,
        timestamp,
        capture: false,
      });
      return finish([]);
    }
    this.highestTier = tier;
    sequence.hadEvent = true;
    const events = [
      {
        id: randomUUID(),
        game: this.game,
        type,
        label: LABELS[type],
        kills,
        timestamp,
        sequenceId: sequence.id,
        sequenceKind: sequence.kind,
        sequenceExpiresAt: null,
        settleAt: null,
        waitForClose: true,
        sequenceClosed: sequence.closed || tier === 5 || round.phase === 'over',
      },
    ];
    if (tier === 5) this.closeSequence('max-tier', timestamp);
    return finish(events);
  }

  ingest(payload) {
    if (!isRecord(payload) || !isRecord(payload.provider)) {
      if (this.game === 'cs2') this.cs2WeaponEvidence = null;
      return [];
    }
    if (
      payload.provider.appid !== undefined &&
      Number(payload.provider.appid) !== APP_IDS[this.game]
    ) {
      if (this.game === 'cs2') this.cs2WeaponEvidence = null;
      return [];
    }
    if (this.game === 'cs2') return this.ingestCs2(payload);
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
    const dotaState = map.game_state ?? map.gamestate;
    const unavailable =
      dotaState !== undefined &&
      !['DOTA_GAMERULES_STATE_PRE_GAME', 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS'].includes(
        dotaState,
      );
    if (unavailable) {
      this.detectionStatus = 'game-unavailable';
      this.context = null;
      this.clearSequence('game-unavailable', timestamp);
      return [];
    }

    const id = player.steamid;
    const match = String(map.matchid ?? map.name ?? '');
    const context = `${id}:${match}:`;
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
    const kills = counter(player.kills);
    if (kills === null) {
      this.detectionStatus = 'invalid-counter';
      this.clearSequence('invalid-state', timestamp);
      return [];
    }
    this.killsCounter = kills;
    this.detectionStatus = 'ready';
    this.previousProviderTime = providerTime;
    if (this.previousKills === null || kills < this.previousKills) {
      this.detectionStatus = 'baseline';
      this.closeSequence('counter-reset', timestamp);
      this.sequence = null;
      this.previousKills = kills;
      this.chainKills = 0;
      this.highestTier = 0;
      return [];
    }

    const added = kills - this.previousKills;
    this.previousKills = kills;
    if (!added) return [];
    if (this.sequence?.closed && this.highestTier === 5) {
      // Rampage already finalized its highest-tier clip. Further real kills
      // belong to a new group, even when a demo keeps spawning enemies without
      // an 18-second pause. Keep the counter baseline: unchanged heartbeats and
      // the five kills already captured must never be replayed into this group.
      this.sequence = null;
      this.chainKills = 0;
      this.highestTier = 0;
    }
    // Dota renews its multi-kill window after every kill. Older kills remain
    // part of a live chain even when the entire fight lasts over 18 seconds.
    // tick() expires that chain only after the latest kill's deadline.
    this.chainKills = Math.min(this.chainKills + added, 5);
    const highlightKills = this.chainKills;
    const sequence = this.sequence || this.beginSequence(timestamp);
    sequence.expiresAt = timestamp + this.windowMs;
    if (sequence.hadEvent && !sequence.closed) {
      this.onSequenceActivity?.({
        sequenceId: sequence.id,
        game: this.game,
        sequenceExpiresAt: sequence.expiresAt,
      });
    }
    const tier = Math.min(highlightKills, 5);
    const type = eventType(this.game, tier);
    if (!type || tier <= this.highestTier || sequence.closed) {
      // Activity and clip triggers have different jobs. Dota's first kill
      // starts a live chain without triggering a clip. Emit per delta.
      this.onPlayerActivity?.({
        id: randomUUID(),
        game: this.game,
        type: 'kill',
        label: added === 1 ? 'Kill' : `${added} kills`,
        kills: added,
        timestamp,
        capture: false,
      });
      return [];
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
        waitForClose: false,
        sequenceClosed: tier === 5,
      },
    ];
    if (tier === 5) this.closeSequence('max-tier', timestamp);
    return detected;
  }
}
