export const DEFAULT_SETTINGS = Object.freeze({
  game: 'dota2',
  startWithWindows: false,
  autoCaptureEnabled: false,
  preSeconds: 20,
  postSeconds: 10,
  fps: 60,
  videoResolution: '1080p',
  gameExecutablePaths: Object.freeze({ dota2: '', cs2: '' }),
  videoEncoder: 'auto',
  exportTiming: 'live',
  micEnabled: true,
  micDeviceId: '',
  micEchoCancellation: true,
  micNoiseSuppression: true,
  micVolume: 80,
  systemAudioEnabled: true,
  systemAudioVolume: 80,
  systemAudioDeviceKey: '',
  systemAudioDeviceName: '',
  overlayEnabled: true,
  webcamEnabled: false,
  webcamDeviceId: '',
  webcamQuality: 'smooth',
  webcamPosition: 'bottom-right',
  webcamSize: 22,
  webcamMirror: true,
});

export const GAME_INFO = Object.freeze({
  dota2: {
    name: 'Dota 2',
    port: 27654,
    configPath: 'game/dota/cfg/gamestate_integration/',
    launchOption: '-gamestateintegration',
  },
  cs2: { name: 'Counter-Strike 2', port: 27655, configPath: 'game/csgo/cfg/', launchOption: '' },
});

export function isIntegratedGame(game) {
  return game === 'dota2' || game === 'cs2';
}

export function isAutomaticCaptureEnabled(settings) {
  return isIntegratedGame(settings.game) && settings.autoCaptureEnabled === true;
}

export function normalizeSettings(value = {}) {
  const integer = (key, min, max) =>
    Number.isInteger(value[key]) ? Math.max(min, Math.min(max, value[key])) : DEFAULT_SETTINGS[key];
  return {
    game: isIntegratedGame(value.game) || value.game === 'other' ? value.game : 'dota2',
    startWithWindows: value.startWithWindows === true,
    autoCaptureEnabled: value.autoCaptureEnabled === true,
    fps: value.fps === 30 ? 30 : 60,
    videoResolution: value.videoResolution === '720p' ? '720p' : '1080p',
    gameExecutablePaths: Object.fromEntries(
      ['dota2', 'cs2'].map((game) => {
        const selected = value.gameExecutablePaths?.[game];
        const executable = game === 'dota2' ? /[\\/]dota2\.exe$/i : /[\\/]cs2\.exe$/i;
        return [
          game,
          typeof selected === 'string' &&
          selected.length <= 2048 &&
          !selected.includes('\0') &&
          /^(?:[a-z]:[\\/]|\\\\)/i.test(selected) &&
          executable.test(selected)
            ? selected
            : '',
        ];
      }),
    ),
    videoEncoder: value.videoEncoder === 'software' ? 'software' : 'auto',
    exportTiming: value.exportTiming === 'after-capture' ? 'after-capture' : 'live',
    preSeconds: integer('preSeconds', 5, 60),
    postSeconds: integer('postSeconds', 5, 30),
    micEnabled: typeof value.micEnabled === 'boolean' ? value.micEnabled : true,
    micDeviceId:
      typeof value.micDeviceId === 'string' && value.micDeviceId.length <= 256
        ? value.micDeviceId
        : '',
    micEchoCancellation: value.micEchoCancellation !== false,
    micNoiseSuppression: value.micNoiseSuppression !== false,
    micVolume: integer('micVolume', 0, 100),
    systemAudioEnabled:
      typeof value.systemAudioEnabled === 'boolean' ? value.systemAudioEnabled : true,
    systemAudioVolume: integer('systemAudioVolume', 0, 100),
    systemAudioDeviceKey:
      typeof value.systemAudioDeviceKey === 'string' &&
      /^wasapi:[a-f0-9]{64}$/.test(value.systemAudioDeviceKey)
        ? value.systemAudioDeviceKey
        : '',
    systemAudioDeviceName:
      typeof value.systemAudioDeviceKey === 'string' &&
      /^wasapi:[a-f0-9]{64}$/.test(value.systemAudioDeviceKey) &&
      typeof value.systemAudioDeviceName === 'string' &&
      value.systemAudioDeviceName.length <= 512
        ? value.systemAudioDeviceName
        : '',
    overlayEnabled: typeof value.overlayEnabled === 'boolean' ? value.overlayEnabled : true,
    webcamEnabled: typeof value.webcamEnabled === 'boolean' ? value.webcamEnabled : false,
    webcamDeviceId:
      typeof value.webcamDeviceId === 'string' && value.webcamDeviceId.length <= 256
        ? value.webcamDeviceId
        : '',
    webcamQuality: value.webcamQuality === 'hd' ? 'hd' : 'smooth',
    webcamPosition: ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(
      value.webcamPosition,
    )
      ? value.webcamPosition
      : 'bottom-right',
    webcamSize: integer('webcamSize', 10, 35),
    webcamMirror: typeof value.webcamMirror === 'boolean' ? value.webcamMirror : true,
  };
}

export function isGameWindow(game, name) {
  if (typeof name !== 'string') return false;
  return game === 'cs2'
    ? /^(Counter-Strike 2|Counter-Strike: Global Offensive|CS2)$/i.test(name.trim())
    : /^Dota\s?2$/i.test(name.trim());
}

export function buildGsiConfig(game, token) {
  if (!isIntegratedGame(game)) throw new Error('Invalid game.');
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid token.');
  const fields =
    game === 'dota2'
      ? ['provider', 'map', 'player', 'hero']
      : [
          'provider',
          'map',
          'round',
          'player_id',
          'player_state',
          'player_match_stats',
          'player_weapons',
        ];
  return `"Clutch Capture"\n{\n  "uri" "http://127.0.0.1:${GAME_INFO[game].port}/gsi"\n  "timeout" "5.0"\n  "buffer" "0.1"\n  "throttle" "0.1"\n  "heartbeat" "5.0"\n  "auth"\n  {\n    "token" "${token}"\n  }\n  "data"\n  {\n${fields.map((field) => `    "${field}" "1"`).join('\n')}\n  }\n}\n`;
}
