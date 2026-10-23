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

## Seleção da janela — versão 0.2.1

- `npm run check`, `npm test` e `npm run build` aprovados: 42 testes, sem skips. Os sete novos testes verificam enumeração sem miniaturas, filtro de títulos e IDs, registros incompletos e propagação de erros.
- `npm run pack:win` aprovado e smoke test do executável empacotado confirmou UI e ponte IPC.
- A busca agora solicita miniaturas 0 × 0 e não acessa a imagem das fontes. A interface mostra carregamento, lista vazia e o texto visível **Atualizar**. O início da captura fica bloqueado durante a busca.
- Com o Dota real em tela cheia exclusiva, a enumeração encontrou a janela em primeiro plano e deixou de encontrá-la após perder o foco. Miniaturas de 480 × 270 também causaram falha de primeiro frame e demora na busca.
- Guilherme aplicou janela sem bordas, mantendo 1920 × 1080. Após restaurar o jogo e alternar para o app sem minimizá-lo, confirmou que Dota 2 apareceu na lista. A árvore de acessibilidade do executável atualizado confirmou **JANELA DO JOGO: Dota 2**, **Iniciar captura** habilitado e GSI **Conectado**.

Esta verificação confirmou seleção e recepção de eventos do Dota instalado. Não iniciou captura do jogo, áudio ou câmera física. A gravação real e o comportamento do overlay durante a captura continuam para o teste do usuário.

## Qualidade, agrupamento e biblioteca — versão 0.3

Clipes reais gravados pelo usuário no modo de demonstração do Dota foram inspecionados localmente. O usuário confirmou double até Rampage, relatou eco na voz e no jogo e câmera lenta. O Rampage analisado tem 19 segundos, vídeo 1862 × 1080/60 FPS e uma única faixa AAC estéreo/48 kHz. Quadros do rosto em movimento sugerem cerca de 15 atualizações por segundo naquele trecho; isso é uma inferência após compressão, não uma medição da entrega USB. Não há duas faixas AAC para o player sobrepor. Pequenas descontinuidades AAC nas fronteiras dos segmentos não explicam sozinhas o eco contínuo; as fontes originais já estavam misturadas no MP4.

- `npm run check`, `npm test` e build aprovados: 74 testes, sem skips.
- Agrupamento validado com FFmpeg real e fontes sintéticas: double → triple → ultra → Rampage gera exatamente um MP4 e um JSON com o resultado final, durante a captura. Testes cobrem upgrade após a janela posterior inicial, expiração Dota, rodadas CS conectadas além de 180 segundos com Ace posterior, desconexão e parada.
- Marcações manuais e sequências distintas continuam independentes. Apenas uma exportação pode rodar por vez.
- Seleção exata de microfone e processamento somente nele foram testados por constraints; nenhuma chamada de teste abriu hardware físico.
- `npm run test:webcam` aprovado com 15 verificações: pipeline composto → MediaRecorder → IPC → FFmpeg → H.264/AAC; câmera sintética espelhada, quatro cantos, movimento com app minimizado e liberação de entradas. O vídeo é sintético, 640 × 360/30 FPS, de 10 segundos.
- Regressão WebAudio real com tons sintéticos separados, PC/440 Hz e mic/880 Hz: ganhos 25%/75% produziram razão de amplitudes aproximadamente 3. Desligar um volume preservou o outro tom e zerou somente seu medidor. O teste consome o stream com MediaRecorder e analisa áudio sem reproduzir os tons.
- Exclusão testada com arquivos sintéticos e adaptador de Lixeira: caminhos externos e metadados divergentes são rejeitados, falha ao mover o vídeo preserva a biblioteca, e falha apenas no JSON retorna aviso. Nenhum highlight real foi excluído nos testes.

### Memória

`scripts/profile-capture.mjs` usa jogo sintético 1080p60, câmera sintética, MediaRecorder VP8 e blobs descartados; não inclui captura WGC, áudio, IPC ou FFmpeg. Memória privada comprometida e working set são registrados separadamente. Somar working sets conta páginas compartilhadas mais de uma vez e não mede RAM física exclusiva.

| Ensaio                           | Câmera       | Duração | Memória privada comprometida no fim |
| -------------------------------- | ------------ | ------- | ----------------------------------- |
| Compositor anterior              | 720p30       | 60 s    | 462,6 MiB                           |
| Compositor final, mesma fonte HD | 720p30       | 40 s    | 453,6 MiB                           |
| Compositor final, padrão Fluidez | 640 × 480/30 | 40 s    | 449,1 MiB                           |

A captura manual de canvas testada durante a investigação aumentou a memória; a versão final mantém captura automática e contexto desynchronized. O compositor reutiliza geometria e elimina blur por quadro. No ensaio final, GPU privada ficou em aproximadamente 238 MiB entre 10 e 40 segundos, heap JS caiu de 4,66 para 3,45 MiB e renderer privado caiu para 39,2 MiB após parar. O contador de composição marcou 60 FPS; ele não mede os quadros codificados no arquivo.

São execuções únicas e curtas. A câmera tem carga diferente no modo Fluidez; um teste menor de mídia ocorreu simultaneamente em parte dos ensaios. A melhora medida é pequena e não comprova resolução do consumo de vários GB observado na captura real. É necessário repetir a medição com Dota, câmera física e sessão prolongada na versão atualizada. Eco e fluidez no hardware também aguardam esse novo teste; a seleção do HyperX e os filtros não garantem remover duplicação que já venha no loopback do PC.

### Entrega Windows

O executável 0.3 foi empacotado e seu smoke test confirmou UI e preload/IPC. Na abertura normal, a interface mostrou os cinco clipes existentes preservados, botões **Excluir**, Dota selecionado, GSI conectado e modo **Fluidez**. As preferências existentes e o token local foram preservados. A seleção do microfone HyperX foi aplicada sem iniciar captura. O atalho **Clutch Capture** foi criado na pasta pessoal do menu Iniciar e seu destino foi conferido como o executável existente.

O usuário interrompeu a automação da interface com Esc após essa configuração; não houve mais ações de interface. A confirmação nativa de exclusão não foi acionada com um clipe real: os cenários de exclusão foram validados com arquivos sintéticos e adaptador de Lixeira.
