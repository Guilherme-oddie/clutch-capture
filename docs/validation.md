# Validação da base inicial

Executada em Windows, em 23 de outubro de 2026.

- `npm run check`: sintaxe JavaScript aprovada.
- `npm test`: 27 testes aprovados, sem skips.
- `npm run build`: build React/Vite aprovado.
- `npm run test:desktop`: UI do Electron e preload/IPC carregados.
- `npm run test:capture`: captura real de uma janela sintética própria pelo `getDisplayMedia`, envio de chunks por IPC, FFmpeg e MP4 final decodificável. Clipe de 10 segundos (5 antes/5 depois) a 640 × 370 / 30 FPS, sem áudio.
- `npm run pack:win`: executável Windows gerado. O mesmo teste de captura também passou no executável empacotado, incluindo acesso ao FFmpeg fora do ASAR.

Os testes do motor também validam H.264 com/sem AAC, janela parcial no encerramento, exportação durante gravação, retenção/limpeza em uma sessão sintética de 48 segundos e falha de inicialização do codificador.

Não foram validados em partida real: Dota 2/CS2, GSI emitido pelo jogo instalado, captura a 1080p60 sob carga, tela cheia exclusiva, áudio do computador/microfone no hardware do usuário, sincronização de sessões prolongadas ou exclusão do overlay em todas as APIs de captura.

O teste de captura do Windows usou uma janela de teste com título compatível para exercitar a seleção da janela; nenhum jogo foi aberto ou alterado. Não foi gravado áudio real.
