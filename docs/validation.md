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

## Captura, interface e memória — versão 0.4

O usuário autorizou novos testes locais durante sua ausência. A gravação foi movida para um renderer descartável separado da interface. O caminho preferido grava H.264/AAC fragmentado e copia as trilhas para o buffer; somente o recorte final é recodificado, com NVENC testado no driver e alternativa x264. A interface recebe diagnósticos e JPEGs de 384 × 216 a até 2 FPS. Fechar o app finaliza pelo processo principal, sem depender de resposta da interface.

### Diagnóstico com Dota instalado

- Uma captura local com Dota de demonstração, C270 e HyperX produziu MP4 de 30 segundos, H.264/AAC, 1862 × 1080, com 1.704 quadros (aproximadamente 56,8 FPS efetivos). O arquivo decodificou inteiro. Biblioteca e retorno à visão geral responderam durante a captura.
- A primeira candidata ainda usava Canvas2D. No app completo, a memória privada do processo GPU cresceu para vários GiB e a câmera caiu para 1–2 FPS. Parar liberou os recursos. Portanto, apenas separar a interface e trocar codecs não resolveu esse consumo.
- O problema também ocorreu com prévia explicitamente desligada, overlay desligado e nenhuma exportação pendente. Com câmera desligada, mantendo áudio do PC, HyperX, IPC e FFmpeg reais, uma rodada de 30 segundos ficou entre aproximadamente 252–295 MiB no processo GPU.
- O Dota ficou minimizado antes da comparação final. A ferramenta não conseguiu restaurá-lo; o teste final de FPS dentro do jogo permanece pendente. Não houve fallback para capturar o monitor.

### Comparação controlada do compositor

Uma janela própria com animação foi capturada pelo WGC do Windows, selecionando exclusivamente seu ID. A janela solicitava 1920 × 1080; o Windows a limitou à área útil, resultando em captura de 1920 × 1020. C270, áudio do computador, HyperX, processo principal, interface, IPC, buffer FFmpeg e perfil local eram reais. A janela do jogo nesta comparação era sintética; as duas variantes usaram a mesma fonte.

| Compositor                                | Duração                              | Memória privada do processo GPU                               | Câmera recebida                  |
| ----------------------------------------- | ------------------------------------ | ------------------------------------------------------------- | -------------------------------- |
| Canvas2D                                  | Cerca de 20 s, encerrado pela guarda | Atingiu o limite de aproximadamente 2 GiB                     | Caiu de cerca de 15 para 1–2 FPS |
| WebGL, duas texturas reutilizadas         | 45 s                                 | Pico de 664 MiB; aproximadamente 648–659 MiB após aquecimento | Cerca de 13–16 FPS estáveis      |
| WebGL, prévia alternada e exportação real | 120 s                                | Pico de 796,9 MiB; 647,8 MiB no final                         | Cerca de 15 FPS estáveis         |

WebGL passou a ser o padrão. Apenas frames novos são enviados às texturas; a resolução determina realocações. Frames descartados, clones, texturas e contexto são liberados ao parar. A alternativa Canvas2D permanece somente para comparação interna de desenvolvimento.

Na rodada de 120 segundos, a prévia foi ligada/desligada quatro vezes e entregou 120 JPEGs à interface. Uma marca manual aos 30 segundos gerou um highlight pela engine real, com buffer de 20 segundos e 10 segundos posteriores, durante a captura. Durante a exportação houve redução breve nas taxas de entrada/submissão da captura, seguida de recuperação; esses contadores não medem o FPS interno do jogo. O worker foi encerrado e as preferências locais foram preservadas. O ensaio inclui WGC e dispositivos físicos, mas usa nossa janela de animação como imagem principal.

Esse MP4 foi decodificado inteiro, sem avisos: 30 segundos, 1.780 frames, H.264 Main/AAC estéreo a 48 kHz, 1920 × 1020 e aproximadamente 59,33 FPS médios. Somente o clipe de teste gerado nessa rodada foi identificado na biblioteca como **Teste do Clutch Capture**; highlights anteriores foram preservados.

Esses números são memória privada comprometida do processo GPU, e não uma leitura isolada da VRAM ou da RAM física exclusiva. Working sets e contadores de memória dedicada/compartilhada têm sobreposição e não devem ser somados. Os ensaios curtos não certificam uma partida de várias horas.

A C270 entregou aproximadamente 15–30 FPS nos ensaios físicos, mesmo informando 30 nas configurações. A exposição automática também variou; nenhum controle global de exposição ou configuração de privacidade do Windows foi alterado. A interface distingue FPS informados, quadros recebidos, prévia e taxa solicitada ao arquivo.

### Verificações de mídia e ciclo de vida

- `npm run check`, `npm test` e `npm run build` aprovados na versão final: 118 testes Node, sem skips. Cobrem também cancelamento durante o probe, isolamento IPC, controle de fila e reuso/liberação das texturas WebGL.

- O probe físico da C270 contou aproximadamente 30 frames/s por `MediaStreamTrackProcessor`, enquanto callbacks de apresentação de um vídeo oculto marcavam aproximadamente 1/s. O compositor passou a consumir os frames diretamente, com um único frame retido por origem.
- A fixture WebGL verificou orientação, quatro quadrantes, recorte 16:9 e espelho com canvas, VideoFrame, TrackProcessor e WebGL1: sete casos aprovados.
- O teste do worker usa fontes inteiramente sintéticas. Verifica PID separado da interface, descarte real do processo, reinício em outro PID, liberação das entradas antes do backend, H.264/AAC, duração, movimento e espelho no MP4, dois tons de áudio e heartbeat da interface. Não abre hardware físico.
- O smoke final do worker passou 18 verificações: MP4 de 10 segundos em 1920 × 1080, 33 JPEGs carregados na interface sob a CSP, dois PIDs de captura encerrados e maior intervalo do heartbeat de aproximadamente 64 ms.
- A regressão de webcam com o compositor WebGL passou 15 verificações, incluindo quatro posições, modo sem câmera, espelho, movimento com app minimizado e controles independentes do áudio. O executável Windows 0.4 também passou as 18 verificações do worker, usando seu próprio FFmpeg fora do ASAR.
- O diagnóstico do MediaRecorder confirmou H.264 por hardware nesta máquina; a enumeração do formato, sozinha, não é uma garantia para outros computadores. NVENC também foi testado por codificação real.
- O eco relatado no jogo e na voz não foi considerado resolvido: testes de mistura não substituem um novo teste com a voz do usuário e suas rotas de áudio.

## Prévia e detecção Dota — versão 0.4.1

Após reiniciar o PC, o usuário confirmou que câmera e áudio ficaram bons nos vídeos da versão 0.4. Relatou prévia pouco fluida e falta de highlight automático em demonstração de herói, embora o app mostrasse conexão. Essa confirmação substitui a pendência anterior de áudio/câmera para o teste feito por ele; não certifica outras configurações ou sessões prolongadas.

- A prévia passou de 2 para até 12 FPS, mantendo 384 × 216 e uma única conversão/IPC em voo. Atualiza somente seu componente de imagem. O smoke com mídia sintética passou 21 verificações: aproximadamente 10,39 FPS, 40,7 kB/s, 172 JPEGs carregados, nenhum quadro durante a pausa e retomada confirmada; maior intervalo do heartbeat da interface de 65,5 ms. Continua solicitando 60 FPS ao vídeo.
- A janela Dota agora renova a contagem após cada abate, em vez de descartar todos os abates anteriores a 18 segundos. Testes cobrem um Rampage distribuído por 68 segundos, mantendo intervalos de 17 segundos, e o agendamento de um único clipe final.
- Começar a gravação reinicia a cadeia Dota preservando o contador e a ordenação de pacotes. O teste de regressão demonstra que um Rampage reconhecido enquanto o app estava ocioso não bloqueia a nova captura nem reproduz kills antigas. CS2 continua seguindo a rodada.
- O status informa separadamente conexão e disponibilidade de dados do jogador, com contador de abates. A configuração instalada foi conferida: token correspondente, loopback ativo e pacotes reais da demonstração recebidos. O schema local plano, com `matchid: "0"` e provider sem SteamID, era válido e não exigiu relaxar a validação de identidade.
- Um teste com Dota real em demonstração, C270, áudio do PC e microfone produziu automaticamente um único **Rampage**, sem marca manual nem clipes separados de Double/Triple/Ultra. A gravação começou com abates contínuos, reproduzindo o caso de cadeia ociosa. O MP4 contém H.264/AAC, 1920 × 1080 e aproximadamente 57,13 FPS, com 12,18 segundos disponíveis; o buffer ainda estava aquecendo, portanto não comprova a janela completa de 30 segundos. O arquivo inteiro decodificou sem erros; não houve inspeção humana da qualidade do áudio dessa rodada.
- As verificações Node passaram: 137 testes, sem skips; sintaxe, formatação, build e empacotamento aprovados.
- O worker do executável Windows, com FIFO de fences, passou as 21 verificações de mídia sintética: aproximadamente 10,38 FPS de prévia, 40,7 kB/s, 171 JPEGs carregados, pausa sem quadros e retomada com cinco quadros. O heartbeat teve intervalo máximo de 64,9 ms. O MP4 sintético de 10 segundos manteve H.264/AAC em 1920 × 1080, câmera móvel/espelhada e ambos os tons de áudio. Os dois processos de captura do teste foram encerrados.

### Diagnóstico e limite de fila na GPU

Antes da proteção da fila GPU, o teste automatizado do app completo com Dota acionou a guarda de memória privada GPU de 2 GiB em cerca de 15 segundos, com prévia desligada. A câmera perdeu FPS. Isso ocorreu tanto em 1280 × 720 quanto em 640 × 480, com WebGL confirmado; reduzir a resolução não resolveu essa rodada. Parar encerrou o worker, liberou as entradas e reduziu a memória. As preferências e o token ficaram preservados.

O compositor agora faz `flush()` explícito no loop de timer e limita a duas fences pendentes no WebGL2. A checagem não bloqueia o JavaScript; tentativas que excederiam essa fila são descartadas antes dos uploads. Os testes incluem FIFO, 100 tentativas com GPU ocupada, falhas de sincronização e liberação de todas as fences.

Com uma fence, uma nova rodada real de 60 segundos terminou normalmente, com pico de 689,7 MiB e cerca de 647,7 MiB após parar. A câmera ficou em torno de 15 FPS em HD e um Rampage automático produziu um único MP4 de 30 segundos, 1920 × 1080, H.264/AAC, decodificado inteiro sem erros. Essa variante conservadora produziu vídeo perto de 30 FPS.

A variante final com duas fences também terminou os 60 segundos sem acionar a guarda: pico de 704,5 MiB, aproximadamente 677,2 MiB médios e 655,7 MiB depois de parar. Nos últimos 50 segundos, a submissão ao canvas variou de 31 a 54 FPS, com média de 41,2 FPS, câmera perto de 15 FPS e entrada do jogo perto de 52–57 FPS. São contadores da captura, não uma comparação do FPS interno do Dota. Essa rodada final não contém um novo clipe: o comando de ataque chegou após a janela observada. A regra de eventos é a mesma da rodada que gerou Rampage. Configurações, token e biblioteca anterior foram preservados.

Assim, 1080p60 continua sendo o alvo solicitado; a taxa efetiva pode cair para limitar a fila e o consumo quando a GPU está ocupada. A interface informa esse limite. Dois ensaios de um minuto não certificam uma partida prolongada. As medições representam memória privada comprometida do processo GPU, não VRAM isolada.

Um A/B adicional, apenas no processo de desenvolvimento e antes da proteção, desabilitou `MediaFoundationD3D11VideoCapture`: a câmera manteve cerca de 15 FPS em HD, mas a memória ainda atingiu a guarda. A opção não foi aplicada ao aplicativo entregue e nenhuma preferência persistente foi alterada. Os ensaios reais usaram o bootstrap de diagnóstico.

## Prévia 720p, atividade e saída de áudio — versão 0.5.0

Validação em 24 de outubro de 2026. O usuário confirmou que o microfone estava bom, mas relatou áudio do computador ruim, ausência de atividade na demonstração e perda de nitidez da prévia.

### Atividade no Dota real

A instância aberta mostrava **Aguardando jogo** apesar de capturar a imagem. Um receptor temporário de diagnóstico recebeu 52 pacotes reais da demonstração: POST JSON, provider 570, autenticação correspondente à configuração atual, jogador local válido, `matchid: "0"` e contador de abates. Reabrir o app restaurou **Detecção pronta**. Não foi possível confirmar retrospectivamente a causa interna da instância anterior; o token instalado não foi alterado.

Foi reproduzido outro problema independente: depois de Rampage, abates contínuos deixavam o painel sem novos eventos até haver 18 segundos sem kill. A versão 0.5 publica essas eliminações como atividade sem captura. Os gatilhos de vídeo continuam consolidados pelo maior tier; não há um novo clipe para cada abate.

No app empacotado, uma observação de 60 segundos com Dota em demonstração, C270, HyperX e áudio nativo registrou o contador de 15 para 44: quatro tiers, 25 atividades de eliminação e um único Rampage automático. O MP4 novo tem 30 segundos, H.264/AAC estéreo a 48 kHz, 1920 × 1080 e aproximadamente 29,70 FPS efetivos; decodificou inteiro sem erros. A captura solicitava 60 FPS, mantendo o limite de fila GPU. Os dois clipes manuais anteriores foram preservados. O clipe de teste foi identificado na biblioteca como **Rampage · teste HyperX**.

O processo GPU teve pico de aproximadamente 689,9 MiB privados nessa observação. Não houve erro de captura; a sessão e o helper de áudio terminaram ao parar. Isso não certifica uma partida de várias horas nem compara o FPS interno do Dota antes/depois.

### Áudio por saída

- A aplicação enumera somente saídas de reprodução. A saída HyperX foi selecionada por chave derivada do nome/canais, sem persistir o ID numérico transitório e sem mudar o dispositivo padrão do Windows. O microfone, seus filtros e ganho foram preservados; o volume do PC ficou em 60%, conforme a configuração observada do usuário.
- O serviço nativo foi verificado em Electron e no executável empacotado: importação dentro do ASAR, fork da própria EXE em modo Node, addon/DLLs desempacotados, 250 blocos e 240.000 frames em cinco segundos, sem erros ou saltos de sequência e com saída normal do helper. O PCM estava zerado nesse probe silencioso; ele comprova abertura, relógio e encerramento, não qualidade audível.
- A repetição no pacote final manteve os mesmos 250 blocos/240.000 frames, sequência contínua, zero erros, saída 0 e sinal presente com pico aproximado de 0,0358. A sessão nativa foi encerrada normalmente.
- Na observação com Dota, todos os 60 registros ativos tinham a saída HyperX e sinal de PC acima de 0,001 no medidor. A captura não usou o loopback Chromium simultaneamente. O arquivo contém a mistura final AAC; as fontes permanecem independentes até o mixer.
- Um probe separado, inteiramente sintético, passou nove verificações do frontend: CSP/AudioWorklet por arquivo, 261 blocos/ACKs, MediaRecorder de aproximadamente 5,21 segundos, estéreo a 48 kHz, tons 440 Hz à esquerda e 660 Hz à direita, interferência abaixo de 0,0003, limpeza de tracks/contextos/assinaturas e propagação de falha. Instrumentação bloqueava conexões à saída audível do contexto: nenhuma tentativa foi registrada.
- A propriedade do helper é mantida até `exit` confirmado, inclusive depois de pedir kill. Testes cobrem saída atrasada e processo que não confirma encerramento; o segundo caso rejeita a parada e continua bloqueando reinício.

O julgamento de eco/qualidade do novo áudio ainda depende de ouvir e comparar o clipe no ambiente do usuário. O teste técnico não foi tratado como confirmação subjetiva dessa correção.

### Nitidez e transporte

A prévia agora usa JPEG 1280 × 720 em qualidade 0,85, com até 12 FPS e 384 KiB por quadro. Mantém uma operação em voo e pausa quando a interface perde foco. O smoke do executável passou 23 verificações: aproximadamente 10,17 FPS, 246 kB/s, 167 JPEGs decodificados em 720p e 32 de 32 barras de três pixels distinguíveis. O heartbeat teve intervalo máximo de 64,7 ms, pausa sem quadros e retomada confirmada. O MP4 sintético preservou 1080p, H.264/AAC, câmera móvel/espelhada e ambos os tons de áudio.

O servidor GSI informa apenas horários e motivos fixos de rejeição, sem guardar corpo, credenciais ou nomes em logs. Testes cobrem autenticação, JSON, provider, recuperação, limite de frequência e privacidade. A interface diferencia ausência de jogo, configuração desatualizada e dados inválidos.

Na versão final: sintaxe, formatação, 160 testes Node, build e empacotamento Windows aprovados. A ponte de captura sintética passou 23 verificações no executável; o serviço WASAPI empacotado também passou seu probe físico. O atalho existente do menu Iniciar continua apontando ao mesmo executável atualizado.

## Sequências contínuas e carga de captura — versão 0.5.1

O usuário esclareceu que os clipes faltavam na demonstração de herói, matando sem pausa. A versão anterior fechava o grupo no Rampage e só abria outro depois de 18 segundos sem eliminações; cada novo kill renovava essa espera. Agora o próximo aumento real do contador inicia um grupo novo, preservando o baseline e sem reproduzir abates antigos. A mesma sequência continua consolidada no maior resultado. CS2 conserva o agrupamento por rodada.

Snapshots e agendamento sintéticos validaram 15 eliminações contínuas como três grupos Rampage, sem pedidos finais de Double, Triple ou Ultra. Também cobriram iniciar a captura depois de Rampage/Double enquanto o app estava ocioso e deltas agrupados. Um burst de 70 eliminações em sete segundos manteve a fila em 12 pedidos; os excedentes geraram aviso limitado, sem erro fatal ou parada. Após drenar, os 12 grupos foram processados uma vez e um novo grupo voltou a ser aceito. Esse teste de agendamento não gera MP4s para cada grupo; os testes de mídia existentes usam FFmpeg real com fontes sintéticas.

O compositor pula redesenhos quando as duas fontes não mudam, mantendo a drenagem das fences. Um teste com fontes a 30 FPS e timer a 60 passou de 61 para 31 draws em um segundo, incluindo o inicial. Isso mede submissões do compositor, não o FPS do jogo. O shader limita os cálculos da webcam à caixa dela; 48 comparações reais de pixels WebGL1/2, quatro posições, três tamanhos e espelho tiveram diferença máxima zero.

A opção explícita **720p · menor carga** limita a solicitação ao Windows e a saída do compositor, com ou sem câmera. Preserva o aspecto, não amplia fontes menores e mantém 1080p60 como preferência existente. O smoke Electron com fontes sintéticas confirmou trilhas de 1280 × 720/30 a partir de uma fonte 1920 × 1080 que deliberadamente ignora as constraints, inclusive sem abrir câmera na sessão sem webcam. A gravação principal de regressão continuou em MP4 H.264/AAC 1920 × 1080, com movimento, espelho, áudio das duas fontes e liberação dos três workers. Nenhum microfone ou webcam físico foi aberto nesses testes.

Sintaxe, formatação, build e **169 testes Node** passaram, sem falhas ou skips. O smoke integrado passou **27 verificações**. Os arquivos instalados de Dota e CS2 correspondem ao token/URI locais, e a Steam já contém `-gamestateintegration`; nenhuma configuração de jogo foi alterada nesta rodada.

O controle de janelas foi interrompido por Esc e não foi retomado. O Dota não estava aberto na observação inicial; não houve comparação nova de FPS dentro dele. A queda relatada de aproximadamente 40 FPS continua exigindo uma comparação em jogo após reabrir a atualização. As otimizações e a opção 720p/30 não foram tratadas como garantia de recuperar esse valor. O microfone e suas preferências permaneceram preservados.

O pacote Windows 0.5.1 passou as mesmas 27 verificações do worker, sem stderr, e teve seus 29 arquivos de aplicação/bundle conferidos contra as fontes finais. O MP4 sintético de 10 segundos decodificou em H.264/AAC 1080p, a prévia manteve aproximadamente 10 FPS e o heartbeat máximo ficou em 64,6 ms. Como a versão anterior estava aberta e o controle de janelas havia sido interrompido, o novo executável foi preparado em `release/0.5.1/win-unpacked/`, e o atalho do menu Iniciar foi atualizado para ele. A ativação depende de fechar a instância anterior e reabrir pelo atalho; nenhum processo do usuário foi forçado a encerrar.

## Confirmação de integração e localização dos jogos — versão 0.6.0

Validação em 27 de outubro de 2026. O usuário relatou que o automático ainda não salvava após ativar o Dota, pediu uma confirmação visível e não conseguiu localizar o executável do CS2. Havia outra instância de desenvolvimento no VS Code. As alterações foram feitas em outro worktree/branch, sem editar a árvore original, controlar o VS Code, iniciar jogos ou encerrar processos existentes.

Uma inspeção somente de leitura encontrou os executáveis reais de Dota e CS2 nas bibliotecas Steam em `D:\Steam`, incluindo `Counter-Strike Global Offensive/game/bin/win64/cs2.exe`. Os CFGs locais correspondem à URI, aos campos e à credencial atual; a flag Dota também foi confirmada no perfil Steam identificável. Encontrar o executável não comprova que a janela esteja aberta ou que os dados estejam chegando. Nenhuma configuração real foi regravada nesta rodada.

O painel agora separa configuração, dados autenticados, abates locais, captura/buffer e entrega do clipe. Inclui horários do último sinal/evento/MP4 automático, o executável encontrado e o motivo que impede prontidão. O resumo fica compacto quando está pronto; o diagnóstico abre quando há aviso ou erro. Configuração em disco e listener aberto não dão verde sozinhos; clipes manuais ou de outra sessão não confirmam o automático atual. Erros de exportação e fila cheia ficam explícitos. A versão aparece no rodapé.

Foi corrigido um defeito comprovado do indicador anterior: ele podia continuar pronto após uma rejeição 401 enquanto o último snapshot aceito ainda estivesse dentro dos 30 segundos. O fluxo de detecção por abates não teve outro defeito reproduzido nesta rodada. O relato do usuário não foi tratado como resolvido apenas por encontrar um arquivo CFG correto; a nova confirmação exige dados reais do jogo e captura ativa.

**200 testes Node passaram**, sem falhas/skips. O teste novo de HTTP GSI autenticado → detector real → engine/FFmpeg x264 real exportou um único Rampage em MP4 com vídeo sintético, rejeitou autenticação inválida e recuperou depois de um pedido válido. Os testes de instalação cobrem bibliotecas em outros discos, manifests, seleção manual de executável, preservação de outros CFGs, configuração antiga e bloqueio de junctions externos. As guardas do processo principal impedem mutações concorrentes, troca de jogo/início de captura durante instalação e publicação de uma inspeção antiga após trocar o executável.

O smoke completo passou **36 verificações**: localizou executáveis de fixture pela ponte IPC, instalou ambos CFGs somente em diretórios temporários isolados, apresentou confirmação de GSI, removeu o verde ao receber 401, recuperou, leu cinco eliminações e criou um único pedido de Rampage. O MP4 foi salvo enquanto a captura continuava ativa, sem usar marcação manual nem depender da parada; o recibo de salvamento chegou à interface. O arquivo decodificou em H.264/AAC 1080p com webcam espelhada/móvel e os dois tons de áudio. Também passaram saída 720p com/sem webcam e liberação dos três workers.

Todas as imagens, eliminações, identidades e fontes de áudio desses testes são sintéticas, e os receptores usam portas aleatórias. Os testes não abriram dispositivos físicos, não enviaram pacotes aos endpoints de produção e não certificam uma partida real de Dota/CS2. Na observação inicial desta rodada, Clutch, Dota e CS2 não estavam em execução. A confirmação do cenário específico relatado depende do próximo teste do usuário com o novo painel.

O executável Windows 0.6.0 repetiu as 36 verificações sem stderr: MP4 sintético de 10 segundos, prévia aproximadamente 10,44 FPS e heartbeat máximo de 64,1 ms. Os 31 arquivos de aplicação/bundle foram conferidos contra as fontes finais. A cópia de entrega ficou em `release/integration-0.6.0/win-unpacked` na árvore original, somente no diretório ignorado de artefatos; seu ASAR também foi conferido. O atalho do menu Iniciar aponta para esse executável e a versão 0.6.0 foi verificada. O código permanece na branch `codex/integration-status`, preservando o checkout `main` usado pelo outro ambiente.

## Janela e teste real de CS2 — versão 0.6.1

Em 27 de outubro de 2026, o usuário confirmou que o Dota funcionou e autorizou usar as instâncias abertas para testar CS2. O executável, o título **Counter-Strike 2** e o GSI estavam corretos; o modo ativo era **Tela cheia**, com minimização ao perder foco. Pela interface do jogo foi aplicado **Tela cheia em janela**, mantendo 1920 × 1080. O arquivo ativo passou a `fullscreen=0`, `coop_fullscreen=1`, `nowindowborder=1`, `fullscreen_min_on_focus_loss=0`. Ao atualizar no Clutch, a janela apareceu e a captura real iniciou. O filtro não precisou ser ampliado.

Um treino local em Dust2 usou bots parados e comandos de prática somente no servidor local, sem iniciar partida online nem enviar dados sintéticos ao GSI de produção. Dois abates reais com AWP na mesma rodada foram reconhecidos e geraram automaticamente um **Double kill de 30 segundos**, sem clicar em salvar ou depender de parar a captura. O contexto da sequência foi fechado ao abrir o console/alternar o foco (`player-unavailable` nos metadados), antes do encerramento da rodada. Portanto, esse ensaio comprova o caminho real nesse fechamento; os demais fechamentos por rodada/Ace continuam cobertos por testes sintéticos.

O MP4 decodificou inteiro com saída 0 do FFmpeg: H.264 Main, 1920 × 1080, aproximadamente 29,50 FPS efetivos, AAC estéreo/48 kHz e duração de 30 segundos. A webcam física e o áudio HyperX estavam ativos. Os dois abates foram espaçados pela preparação dos alvos; o buffer mantém os 20 segundos anteriores ao gatilho final, não a rodada inteira. Somente o clipe criado neste teste foi identificado como **Double kill · teste CS2**. Os três clipes Dota anteriores foram preservados. Depois, a captura foi encerrada, os dispositivos liberados e o servidor local foi desconectado, deixando o CS2 no menu em modo de janela.

Uma primeira leitura imediata do painel ao recuperar foco mostrou o estado antigo; após o próximo repaint, a prévia e a atividade passaram a mostrar o treino e **Eliminação**. Não foi tratado como defeito do detector: console/Alt+Tab também podem produzir `activity != playing`. Nenhuma regra de identidade, atividade ou contagem foi relaxada.

A interface agora destaca o ajuste de exibição quando CS2 envia dados válidos, mas não há janela capturável. Retornar ao Clutch atualiza a lista automaticamente, sem buscas concorrentes nem enumeração durante a captura. Quatro testes novos verificam rajadas de eventos, troca de jogo durante busca, recuperação de falha e liberação dos listeners. Sintaxe, build e **204 testes Node** passaram. O executável 0.6.1 repetiu as **36 verificações** de gravação sintética, sem stderr, com heartbeat máximo de 64,1 ms e prévia perto de 10,42 FPS. Seus 31 arquivos de aplicação/bundle foram conferidos. Não houve medição comparável do FPS interno do CS2 antes/depois, nem validação de uma partida online prolongada.

Ao reabrir a entrega, a janela **Counter-Strike 2** foi selecionada sem usar Atualizar, mas o receptor rejeitou a autenticação. A preferência local continha uma chave válida diferente da chave comum aos dois CFGs existentes. A origem da divergência não foi identificada; o código de persistência não mudou nesta versão. Com o aplicativo encerrado e uma cópia local das preferências preservada, somente essa preferência foi alinhada aos dois jogos, sem editar seus CFGs ou registrar chaves no repositório.

A mesma conferência revelou que um clipe histórico podia deixar a etapa Highlights automáticos verde após relançar o app sem captura iniciada. Essa afirmação agora exige um horário válido de início da captura; o último clipe continua visível como histórico. Um teste de regressão cobre início ausente, nulo ou inválido.

Após esses ajustes, os **205 testes Node** passaram. O pacote final repetiu as **36 verificações** sem stderr (heartbeat máximo de 64 ms e prévia sintética de 10,50 FPS) e os 31 arquivos foram conferidos também na cópia de entrega. O atalho aponta para o executável 0.6.1. Na abertura normal, sem flags de teste, **Counter-Strike 2** entrou automaticamente na seleção e o painel voltou a receber pacotes autenticados reais, com as duas primeiras etapas verdes e o clipe antigo corretamente tratado como histórico. A captura ficou parada e o jogo permaneceu no menu. Os dois CFGs continuam usando a mesma chave das preferências; nenhuma chave aparece nos logs desta validação.

## Cadência do vídeo — investigação da versão 0.6.2

Os dois clipes CS2 mais recentes do usuário tinham aproximadamente 30 FPS efetivos, apesar da preferência 1080p60. Dois segmentos já fechados do buffer foram copiados apenas para análise local: ambos continham 60 quadros em aproximadamente dois segundos. Portanto, a gravação já chegava perto de 30 FPS antes da exportação. Nenhum vídeo anterior foi alterado.

Um ensaio isolado com fonte sintética de 60 FPS gerada por `MediaStreamTrackGenerator`, câmera sintética de 30 FPS e o compositor WebGL original produziu cerca de 59,3 FPS codificados. Trocar para captura manual do canvas não trouxe ganho nesse ensaio. Os dois contextos já usavam a RTX 5060 Ti; solicitar `powerPreference: high-performance` não mudou o adaptador. Após autorização para pausar a captura, um ensaio físico apenas de WGC/CS2, C270 HD e AAC silencioso produziu 56,66 FPS com o compositor original e 56,22 FPS com captura manual. O maior consumo de memória da variante manual também não justificou sua adoção isolada. Esses ensaios não incluem o loopback/microfone/buffer completos nem medem o FPS interno do jogo.

A exportação tinha um defeito adicional: `-fps_mode vfr` ainda arredondava os horários dos quadros para o relógio nominal do encoder, podendo descartar aqueles que caíam no mesmo instante arredondado. `-enc_time_base:v -1` mantém a precisão do relógio de origem, conforme as opções do [FFmpeg](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options). A regressão gera H.264/AAC com timestamps finos em 1/30000 e pares de intervalos de 10/56,67 ms, aplica um recorte não zero e exige preservar cada quadro e seus intervalos com erro inferior a 1 ms, além da duração AAC. Libx264 e NVENC passam. O motor anterior perde um dos 30 quadros no ensaio CPU. O teste isola um recorte dentro de um segmento: durações de áudio nas fronteiras da concatenação ainda podem introduzir pequenos deslocamentos e não foram tratadas como resolvidas por esse ajuste.

O mesmo código do aplicativo completo, mas iniciado pelo `electron.exe` de desenvolvimento, produziu cerca de 55 FPS antes e depois, sem reproduzir a queda. Por isso, a validação seguinte usou os **executáveis instalados reais** nos respectivos caminhos de entrega, com diagnóstico efêmero restrito a loopback e somente as APIs públicas do próprio aplicativo. O usuário autorizou pausar a captura; o Clutch foi minimizado pela interface e o CS2 permaneceu em primeiro plano. As duas sessões de 36 segundos usaram 1080p60 solicitado, C270 HD, áudio WASAPI do HyperX, microfone e buffer reais, com um clipe manual de 20 segundos em cada versão, conforme os 10 + 10 segundos atuais do usuário.

| Medida                                     | Executável 0.6.1 | Executável 0.6.2 |
| ------------------------------------------ | ---------------: | ---------------: |
| Quadros no clipe de 20 segundos            |              600 |              906 |
| FPS efetivos do MP4                        |            30,00 |            45,32 |
| Entrada de janela medida                   |        32,16 FPS |        32,06 FPS |
| Submissão ao compositor                    |        46,19 FPS |        46,77 FPS |
| Memória privada máxima do processo GPU     |        712,9 MiB |        679,6 MiB |
| CPU média normalizada dos processos do app |            6,13% |            6,09% |

A entrada e as submissões ficaram semelhantes; o ganho foi conservar os quadros na exportação. A composição também pode atualizar apenas a câmera enquanto conserva o frame do jogo, portanto FPS do MP4 e FPS de movimento da janela não são medidas equivalentes. Os números de CPU incluem os processos Clutch encontrados, normalizados pelo número de processadores, e excluem FFmpeg e o coletor. Os picos de memória representam compromisso privado do processo GPU, não VRAM isolada. Não foi feita uma comparação controlada do FPS interno do CS2 nem uma partida online prolongada; os números não prometem 60 FPS sustentados.

Uma comparação causal adicional usou **exatamente o mesmo segmento real fechado**: 94 quadros, 46,63 FPS e timestamps em 1/30000. A exportação antiga por libx264 deixou 62 quadros/30 FPS; a corrigida preservou 94 de 94 quadros/46,63 FPS e todos os intervalos, com erro relativo máximo de 0 ms. Apenas o relógio do encoder mudou, sem `-r`, duplicação de imagens ou alteração da fonte. Isso confirma a causa do ganho sem depender de comparar cenas de duas sessões.

Uma candidata com consultas mais frequentes às fences foi descartada: embora melhorasse um ensaio com latência GPU simulada de 35 ms, piorou o cenário de 40 ms. O compositor e seu limite de duas fences permaneceram inalterados na entrega. O dashboard passou a permitir o throttling normal do Chromium ao ser minimizado/oculto; o renderer separado de captura continua sem throttling. Os dois clipes reais foram identificados como **Teste FPS · 0.6.1** e **Teste FPS · 0.6.2**. Preferências, CFGs, credenciais locais e os seis clipes anteriores foram preservados. As sessões de diagnóstico foram encerradas normalmente e seus receptores de depuração terminaram com os aplicativos.

Na entrega final, sintaxe, formatação, build e **207 testes Node** passaram. O executável repetiu **40 verificações** sintéticas, com stderr vazio. A nova etapa minimizou nativamente o dashboard por 2,8 segundos: o mesmo worker continuou gravando, avançou 164 frames de jogo e 86 de câmera, e o fim dos segmentos FFmpeg foi de 6,003 para 8,036 segundos. Nenhum JPEG foi enviado durante a pausa; cinco chegaram após restaurar. O heartbeat da interface excluiu o período minimizado e teve intervalo máximo de 63,6 ms enquanto ativo. A gravação sintética H.264/AAC 1080p, os dois tons de áudio, câmera móvel/espelhada, o automático GSI e as variantes 720p passaram. Os 31 arquivos de aplicação/bundle foram conferidos também na cópia de entrega, em `release/performance-0.6.2/win-unpacked`; o atalho do menu Iniciar foi atualizado. A branch isolada é `codex/video-fps`, sem alterações nas fontes da árvore usada pelo VS Code.

Por fim, o executável de entrega foi aberto normalmente, sem flags de depuração: versão 0.6.2, CS2 selecionado, dados autenticados e os dois clipes de comparação visíveis na biblioteca. A captura normal foi retomada com C270 HD, HyperX e as preferências preservadas; o Clutch ficou minimizado e o CS2 recebeu o foco. A inspeção dos processos confirmou um helper de áudio ativo e nenhuma flag de depuração.

## Redução de trabalho durante a captura — versão 0.6.3

Validação em 30 de novembro de 2026. O limite de resolução agora também cobre uma fonte maior que 1080p sem webcam. O dashboard recebe deltas de biblioteca/atividade e pausa seus estados quando oculto ou minimizado; o overlay recebe somente o resumo que exibe. A exportação usa prioridade de CPU abaixo da normal e duas threads para decodificar a entrada. Segmentos temporários não usam mais `faststart`; o MP4 final mantém esse recurso.

- Sintaxe JavaScript, formatação e build aprovados. A suíte Node executou **225 testes: 224 aprovados e um bloqueado pelo ambiente**, sem testes desativados. O teste antigo de junction em `game-installation.test.js` recebeu `EPERM` ao criar sua própria pasta ligada, antes de alcançar as asserções do produto. Nenhum código dessa integração foi alterado.
- As novas regressões de resolução exercitam o compositor WebGL com fontes simuladas, incluindo 4K → 1080p, retrato, ultrawide, 720p, dimensões desconhecidas e passagem direta de fontes já limitadas. As regressões de estado cobrem biblioteca preservada com deltas, adição/exclusão, pausa, retomada e reload. Com mil clipes sintéticos, a mensagem periódica sem coleções ficou abaixo de 1% do snapshot inicial dessa fixture; isso não é uma medição de CPU ou FPS do app.
- Os testes FFmpeg com mídia sintética passaram para concatenação de segmentos, cortes, AAC, retenção de buffer e timestamps VFR finos, usando libx264 e NVENC. A prioridade foi conferida em um processo filho real, sem mudar a do processo de captura. A estrutura dos MP4 confirma índice no fim dos temporários e no início do clipe final.
- O executável empacotado **0.6.3 passou 42 verificações** de mídia sintética, com código de saída zero e stderr vazio. Incluem H.264/AAC 1080p, os dois tons de áudio, movimento/espelho de câmera, GSI autenticado gerando um único Rampage, reinício e liberação dos workers, além de 720p com e sem câmera. Nenhum jogo, microfone ou webcam físicos foram abertos por esse teste.
- Durante 2,8 segundos minimizado, o mesmo worker avançou 168 frames de jogo e 90 de câmera, e o buffer avançou de 6,038 para 8,051 segundos. Foram enviados **zero estados periódicos e zero JPEGs** ao dashboard durante a pausa; ao restaurar, o estado alcançou a captura atual e cinco JPEGs voltaram a chegar. A prévia sintética entregou aproximadamente 10,01 FPS enquanto ativa e o heartbeat da interface teve intervalo máximo de 62,8 ms fora da pausa.
- O smoke agora mostra o dashboard sem tomar foco antes de testar a minimização: uma janela nunca exibida deve receber a mesma pausa de estados que o produto aplica a janelas ocultas. O teste nativo foi iniciado por um launcher local de validação porque o token restrito do terminal impede a inicialização do Electron. As verificações usaram o sandbox normal do Chromium, sem flags para desativá-lo.
- Os **32 arquivos de aplicação/bundle** foram comparados com o pacote por SHA256, sem divergências; as versões internas e do executável são 0.6.3. A abertura normal pelo Windows carregou a biblioteca existente com oito highlights. Os atalhos da Área de Trabalho e do menu Iniciar foram atualizados para a nova entrega.

Não houve comparação nova de FPS ou frametime em partida real. A entrada de janela próxima de 32 FPS observada no ensaio histórico da 0.6.2 continua sendo um ponto a investigar sob carga; os resultados sintéticos acima não demonstram sua correção nem um ganho específico de FPS no CS2/Dota.

## Seleção múltipla e atualização da biblioteca — versão 0.6.4

Validação em 30 de novembro de 2026. A biblioteca ganhou seleção por card, selecionar todos, limpar e excluir selecionados com uma confirmação por lote. Os botões **Atualizar biblioteca** e **Atualizar** conferem os pares de vídeo/metadados existentes no disco para refletir exclusões manuais.

- Sintaxe, formatação e build aprovados. A suíte Node executou **236 testes: 235 aprovados e o mesmo teste antigo de junction bloqueado por `EPERM` do ambiente**, antes das asserções. Nenhum teste foi desativado. As regressões novas cobrem arquivos removidos manualmente, órfãos preservados, IDs inválidos/duplicados/desconhecidos, cancelamento, falhas parciais e concorrência entre refresh, exportação e exclusão.
- O executável empacotado **0.6.4 passou 50 verificações** com mídia sintética, código de saída zero e stderr vazio. Oito verificações novas exercitam a interface e o IPC reais: importar os clipes encontrados, selecionar todos/limpar, excluir um vídeo diretamente da pasta e atualizar a lista, podar somente a seleção ausente, cancelar um lote mantendo arquivos/seleção, confirmar uma única vez, preservar o item com falha e tentar novamente somente o restante.
- As exclusões do smoke usam três cópias temporárias de um vídeo sintético em uma biblioteca isolada, com adaptadores de confirmação e Lixeira falsos. Foram movidos quatro arquivos de teste, correspondentes aos dois vídeos escolhidos e seus metadados. O JSON órfão do vídeo removido manualmente permaneceu no disco. Nenhum replay da biblioteca do usuário foi excluído pelo teste.
- Os **34 arquivos de aplicação/bundle** foram conferidos por SHA256 no pacote, sem divergências; o pacote e o executável informam 0.6.4. A entrega conserva as otimizações e a validação de captura da 0.6.3. Não foi feita uma nova medição de FPS em partida real.
