export const INTEGRATION_TIMEOUT_MS = 30_000;

const EVENT_LABELS = Object.freeze({
  kill: 'Eliminação',
  'double-kill': 'Double kill',
  'triple-kill': 'Triple kill',
  'ultra-kill': 'Ultra kill',
  rampage: 'Rampage',
  ace: 'Ace',
  manual: 'Jogada marcada',
});

const PLAYER_REASONS = Object.freeze({
  'game-unavailable': 'Entre em uma partida ou demonstração de herói.',
  'not-playing': 'O jogo ainda não informou que você está controlando o jogador.',
  'player-unavailable': 'O jogo ainda não enviou seus dados de jogador.',
  'identity-unavailable': 'Aguardando os dados do jogador local; espectadores não geram clipes.',
  'invalid-identity': 'O jogo não enviou uma identificação válida do jogador.',
  'identity-mismatch': 'Os dados recebidos pertencem a outro jogador.',
  'invalid-counter': 'O jogo ainda não enviou um contador de abates válido.',
  'stale-packet': 'Aguardando um snapshot atual do jogo.',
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
      : { label: 'Highlight automático', type: 'automatic', timestamp: savedAt };
  const triggerFailed = automatic.lastTriggerStatus === 'error';
  const queueFull = automatic.lastTriggerStatus === 'queue-full';
  const saveErrorAt = timestamp(automatic.lastSaveErrorAt, now);
  const saveFailed = saveErrorAt !== null && (savedAt === null || saveErrorAt >= savedAt);
  const hasCaptureStart =
    automatic.captureStartedAt !== undefined || state.captureStartedAt !== undefined;
  const captureStartedAt = timestamp(automatic.captureStartedAt ?? state.captureStartedAt, now);
  const belongsToCapture = (entry) =>
    Boolean(
      entry &&
      (!hasCaptureStart || (captureStartedAt !== null && entry.timestamp >= captureStartedAt)),
    );
  const savedForCapture = belongsToCapture(lastClip);
  const eventForCapture = belongsToCapture(lastEvent);

  const configReady = configuration.installed === true && configuration.matches === true;
  const launchOptionMissing = game === 'dota2' && configuration.launchOptionConfigured === false;
  const missingGame = configuration.gameFound === false;
  const missingConfig = configuration.installed === false;
  const mismatchedConfig = configuration.installed === true && configuration.matches === false;
  const configError = !missingGame && !missingConfig && (mismatchedConfig || launchOptionMissing);
  const steps = [
    {
      id: 'configuration',
      label: 'Configuração instalada',
      state: configError ? 'error' : configReady ? 'ok' : 'waiting',
      detail: missingGame
        ? 'Localize a pasta ou o executável do jogo.'
        : missingConfig
          ? 'A configuração ainda não está instalada. Configure o jogo para receber eventos.'
          : mismatchedConfig
            ? 'O arquivo instalado difere da configuração atual. Configure o jogo novamente.'
            : launchOptionMissing
              ? 'Ative -gamestateintegration nas opções de inicialização do Dota 2 e reinicie o jogo.'
              : configuration.restartRequired && !transportReady
                ? 'Arquivo configurado. Reinicie o jogo para ele carregar a integração.'
                : configReady
                  ? 'Arquivo local conferido. A confirmação depende dos dados enviados pelo jogo.'
                  : configuration.gameFound === false
                    ? 'Localize a pasta ou o executável do jogo.'
                    : 'Confira ou instale a configuração do jogo.',
    },
    {
      id: 'transport',
      label: 'Dados autenticados do jogo',
      state: rejected || listenerFailed ? 'error' : transportReady ? 'ok' : 'waiting',
      detail:
        gsi.rejectionReason === 'authentication'
          ? 'O jogo está usando outra configuração. Configure novamente e reinicie o jogo.'
          : rejected
            ? 'O último pedido foi rejeitado. A integração ainda não está confirmada.'
            : listenerFailed
              ? 'O receptor local está indisponível; outra instância pode estar usando a porta.'
              : !listening
                ? 'Aguardando o aplicativo iniciar o receptor local.'
                : transportReady
                  ? `Último pacote válido há ${lastPacketAgeSeconds} s.`
                  : lastPacketAt !== null
                    ? 'O jogo parou de enviar dados recentes. Confira o jogo e a integração.'
                    : 'Aguardando o primeiro pacote válido enviado pelo jogo.',
    },
    {
      id: 'player',
      label: 'Abates do jogador local',
      state: playerReady ? 'ok' : 'waiting',
      detail: playerReady
        ? `${gsi.killsCounter} abates lidos do jogo.`
        : transportReady
          ? PLAYER_REASONS[gsi.detectionStatus] || 'Aguardando dados válidos do jogador local.'
          : 'Depende de receber dados recentes e autenticados.',
    },
    {
      id: 'capture',
      label: 'Captura e buffer',
      state: recording && bufferSeconds >= preSeconds ? 'ok' : 'waiting',
      detail: recording
        ? `${Math.floor(bufferSeconds)} de ${Math.ceil(preSeconds)} s de contexto disponíveis.`
        : state.busy
          ? 'Preparando ou finalizando a captura.'
          : 'Clique em Iniciar captura para guardar o vídeo.',
    },
    {
      id: 'highlights',
      label: 'Highlights automáticos',
      state:
        triggerFailed || saveFailed
          ? 'error'
          : queueFull || pendingCount > 0
            ? 'waiting'
            : savedForCapture
              ? 'ok'
              : 'waiting',
      detail: saveFailed
        ? 'O vídeo marcado não pôde ser salvo. Confira o erro da captura antes de testar novamente.'
        : triggerFailed
          ? 'O último multikill não pôde ser marcado. Confira o erro da captura antes de testar novamente.'
          : queueFull
            ? 'O último multikill não entrou porque a fila estava cheia. A captura continua; novos pedidos entram quando houver espaço.'
            : pendingCount > 0
              ? `${pendingCount} highlight${pendingCount > 1 ? 's' : ''} aguardando o fim da sequência, os segundos posteriores ou a exportação.`
              : savedForCapture
                ? 'Há um highlight automático desta captura salvo na biblioteca.'
                : eventForCapture
                  ? 'Evento recebido. Multikills com a captura ativa geram um pedido de clipe.'
                  : lastClip
                    ? 'O último highlight salvo é de outra captura. Aguardando um multikill desta sessão.'
                    : 'Aguardando um multikill recebido durante a captura.',
    },
  ];

  let code, tone, label, detail;
  if (listenerFailed) {
    code = 'listener-unavailable';
    tone = 'error';
    label = 'Receptor indisponível';
    detail = steps[1].detail;
  } else if (!listening) {
    code = 'initializing';
    tone = 'neutral';
    label = 'Aguardando integração';
    detail = steps[1].detail;
  } else if (rejected) {
    code = 'request-rejected';
    tone = 'error';
    label = 'Integração não confirmada';
    detail = steps[1].detail;
  } else if (!recentPacket) {
    code = lastPacketAt === null ? 'waiting-handshake' : 'signal-lost';
    tone = 'warning';
    label = lastPacketAt === null ? 'Aguardando confirmação do jogo' : 'Sem sinal recente do jogo';
    detail = steps[1].detail;
  } else if (!playerReady) {
    code = 'waiting-player';
    tone = 'warning';
    label = 'Jogo conectado · aguardando jogador';
    detail = steps[2].detail;
  } else if (saveFailed) {
    code = 'highlight-save-error';
    tone = 'error';
    label = 'Falha ao salvar highlight';
    detail = steps[4].detail;
  } else if (triggerFailed) {
    code = 'highlight-error';
    tone = 'error';
    label = 'Falha ao preparar highlight';
    detail = steps[4].detail;
  } else if (queueFull) {
    code = 'highlight-queue-full';
    tone = 'warning';
    label = 'Último multikill não entrou na fila';
    detail = steps[4].detail;
  } else if (!recording) {
    code = 'capture-stopped';
    tone = 'warning';
    label = 'Integração confirmada · captura parada';
    detail = steps[3].detail;
  } else if (pendingCount > 0) {
    code = 'highlight-pending';
    tone = 'success';
    label = 'Preparando highlight';
    detail = steps[4].detail;
  } else if (bufferSeconds < preSeconds) {
    code = 'buffering';
    tone = 'success';
    label = 'Automático ativo · preenchendo buffer';
    detail = 'Os eventos já podem marcar clipes; o primeiro pode ter menos contexto anterior.';
  } else {
    code = 'automatic-ready';
    tone = 'success';
    label = 'Automático ativo';
    detail =
      'Dados do jogo confirmados, abates disponíveis e captura ativa. O próximo multikill gera um highlight.';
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
