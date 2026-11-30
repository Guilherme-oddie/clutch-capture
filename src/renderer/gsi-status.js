export function describeGameDetection(gsi = {}, recording = false) {
  // A previously accepted snapshot can keep connected=true for 30 seconds.
  // A subsequent rejection must not continue to display ready detection.
  if (!gsi.connected || gsi.rejectionReason) {
    if (gsi.rejectionReason === 'authentication') {
      return {
        label: 'Configuração desatualizada',
        detail: `Exporte novamente a configuração, substitua o arquivo instalado e reinicie ${gsi.game === 'cs2' ? 'o CS2' : 'o Dota 2'}.`,
      };
    }
    if (gsi.rejectionReason) {
      return {
        label: 'Aguardando dados válidos',
        detail:
          'Os dados recebidos não puderam ser usados. Confira a configuração e reinicie o jogo.',
      };
    }
    return {
      label: 'Aguardando jogo',
      detail: 'Abra uma partida com a integração configurada para reconhecer suas eliminações.',
    };
  }
  if (gsi.detectionStatus === 'ready' || gsi.detectionStatus === 'baseline') {
    return {
      label: 'Detecção pronta',
      detail: `Lendo seus abates: ${gsi.killsCounter ?? 0}. ${recording ? 'Multikills geram highlights automaticamente.' : 'Inicie a captura antes da jogada para salvar o highlight automaticamente.'}`,
    };
  }
  const reasons = {
    'game-unavailable': 'Entre em uma partida ou demonstração de herói para reconhecer os abates.',
    'not-playing': 'Aguardando você controlar seu herói ou jogador.',
    'player-unavailable': 'O jogo está conectado, mas ainda não enviou seus dados de jogador.',
    'identity-unavailable':
      'Aguardando seus dados de jogador; assistir a outro jogador não gera highlights.',
    'invalid-identity': 'O jogo ainda não enviou uma identificação válida do jogador.',
    'identity-mismatch': 'Os dados recebidos pertencem a outro jogador.',
    'invalid-counter': 'O jogo está conectado, mas ainda não enviou seu contador de abates.',
    'stale-packet': 'Aguardando dados atuais do jogo para retomar a detecção.',
  };
  return {
    label: 'Aguardando dados',
    detail:
      reasons[gsi.detectionStatus] || 'Aguardando os dados da partida para reconhecer seus abates.',
  };
}
