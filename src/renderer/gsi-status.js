export function describeGameDetection(gsi = {}, recording = false) {
  // A previously accepted snapshot can keep connected=true for 30 seconds.
  // A subsequent rejection must not continue to display ready detection.
  if (!gsi.connected || gsi.rejectionReason) {
    if (gsi.rejectionReason === 'authentication') {
      return {
        label: 'Outdated configuration',
        detail: `Export the configuration again, replace the installed file, and restart ${gsi.game === 'cs2' ? 'CS2' : 'Dota 2'}.`,
      };
    }
    if (gsi.rejectionReason) {
      return {
        label: 'Waiting for valid data',
        detail:
          'The received data could not be used. Check the configuration and restart the game.',
      };
    }
    return {
      label: 'Waiting for game',
      detail: 'Join a match with the integration configured to recognize your kills.',
    };
  }
  if (gsi.detectionStatus === 'ready' || gsi.detectionStatus === 'baseline') {
    return {
      label: 'Detection ready',
      detail: `Reading your kills: ${gsi.killsCounter ?? 0}. ${recording ? 'Multikills generate highlights automatically.' : 'Start capture before the play to save the highlight automatically.'}`,
    };
  }
  const reasons = {
    'game-unavailable': 'Join a match or hero demo to recognize kills.',
    'not-playing': 'Waiting for you to control your hero or player.',
    'player-unavailable': 'The game is connected but has not sent your player data yet.',
    'identity-unavailable':
      'Waiting for your player data; spectating another player does not generate highlights.',
    'invalid-identity': 'The game has not sent a valid player identity yet.',
    'identity-mismatch': 'The received data belongs to another player.',
    'invalid-counter': 'The game is connected but has not sent your kill count yet.',
    'stale-packet': 'Waiting for current game data to resume detection.',
  };
  return {
    label: 'Waiting for data',
    detail: reasons[gsi.detectionStatus] || 'Waiting for match data to recognize your kills.',
  };
}
