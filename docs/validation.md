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

## Webcam — versão 0.2

- `npm test`: 35 testes aprovados, incluindo limites de tamanho, posições, recorte 16:9 e configurações de webcam.
- `npm run test:webcam`: pipeline real de composição → MediaRecorder → IPC → FFmpeg → MP4, com jogo, câmera e tom de áudio inteiramente sintéticos. Nenhuma câmera física foi aberta.
- MP4 H.264/AAC de 10 segundos, 640 × 360 a 30 FPS, decodificado e inspecionado por pixels.
- Quatro cantos e modo sem câmera verificados na saída do compositor. No MP4, câmera espelhada, preservação do fundo do jogo e movimento do marcador de câmera com o app minimizado foram aprovados.
- Fontes e saída de vídeo encerradas antes da exportação; o fechamento do pipeline preserva a propriedade das fontes de entrada.

O teste de webcam foi separado da enumeração/captura de janelas do Windows após falhas intermitentes de WGC ao reencontrar a janela sintética. A gravação de câmera física junto a uma partida e o desempenho real em 1080p60 continuam pendentes de validação com Guilherme.
