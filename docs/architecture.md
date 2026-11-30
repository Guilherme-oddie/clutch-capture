# Arquitetura — versão 0.6.2

## Processos e responsabilidades

- A interface React controla preferências, biblioteca e comandos. Durante a gravação, não é dona das fontes de mídia nem do compositor; recebe diagnósticos em JSON e uma prévia JPEG limitada a 12 FPS. Seu renderer permite o throttling normal do Chromium ao ficar minimizado ou oculto, enquanto a janela separada de captura conserva `backgroundThrottling: false`.
- Um renderer de captura separado, criado sob demanda por `capture-host.js`, é dono de `capture-session.js`, dispositivos, Web Audio, compositor e MediaRecorder. Sua janela fica oculta, com sandbox e isolamento de contexto. É destruída depois de parar a sessão, para liberar os recursos do renderer.
- O processo principal Electron autoriza a janela do jogo, valida remetentes IPC, coordena início/parada, FFmpeg, arquivos, atalhos, overlay e dois endpoints GSI.
- Quando há uma saída de áudio explícita, um processo Node descartável abre somente esse endpoint de reprodução como loopback WASAPI. O addon `audify` fica nesse processo, separado do principal e do renderer. O serviço aguarda a saída confirmada do helper antes de liberar a sessão; falha de encerramento mantém a propriedade e bloqueia reinício.
- `src/core` contém configurações, seleção do formato e detector de eventos independentes da interface. O código da aplicação permanece em JavaScript/JSX.

## Fontes e composição

`source-refresh.js` compartilha uma enumeração entre eventos simultâneos de foco/visibilidade e refaz a busca para o jogo atual se a seleção mudar durante uma solicitação. O controlador bloqueia a busca durante captura, preparação, teste de câmera, ajustes ou integração, e descarta resultados que cheguem depois de uma mudança de estado. Não existe polling de janelas em segundo plano. Um CS2 autenticado, mas sem janela capturável, recebe orientação explícita para Tela cheia em janela; o filtro de título e a proibição de fallback para monitor permanecem.

1. O usuário escolhe uma janela de Dota/CS2. `getDisplayMedia` recebe somente a janela aprovada; não existe fallback silencioso para monitor. Microfone e webcam são abertos separadamente por `getUserMedia` conforme as preferências.
2. Com webcam habilitada, `video-frame-source.js` usa `MediaStreamTrackProcessor` sobre uma track clonada de cada fonte. A aplicação conserva no máximo o último `VideoFrame` de cada fonte, fecha o anterior ao substituí-lo e fecha os frames e clones ao parar. A fila solicitada ao processor tem tamanho 1. Estatísticas usam contadores de tamanho fixo, sem histórico de imagens.
3. `webgl-compositor.js` é o compositor padrão. Usa um canvas e contexto WebGL por sessão, duas texturas e um shader para combinar jogo, recorte 16:9, espelho, cantos e borda da câmera. Só envia uma imagem quando muda o frame da fonte: `texImage2D` aloca a textura inicialmente ou quando a resolução muda; `texSubImage2D` atualiza o armazenamento existente nas demais trocas. Desenha no ritmo solicitado de 30/60 FPS, sem leitura de pixels pela CPU. A contagem de entrada é independente dos callbacks de exibição de vídeos ocultos. Se TrackProcessor estiver indisponível, existe uma alternativa por elemento de vídeo. Sem webcam, o pipeline pode usar diretamente o vídeo da janela.
4. O pipeline mistura loopback do computador e microfone. Só a entrada de microfone recebe as preferências de cancelamento de eco e redução de ruído. Ganhos e medidores por fonte antecedem um limitador; a saída termina em `MediaStreamDestination`, sem reprodução audível do mix pelo app.

Com `systemAudioDeviceKey` vazio, o PC continua usando o loopback do Electron. Uma saída explícita desliga esse loopback e usa o PCM WASAPI correspondente, sem capturar a mesma trilha duas vezes. A chave persistida deriva do nome normalizado e do número de canais da saída; IDs numéricos de enumeração não são persistidos. Nomes duplicados são rejeitados. Ausência ou desconexão da saída encerra a captura sem escolher outro dispositivo.

O helper envia PCM Float32 estéreo a 48 kHz em blocos de até 960 frames. Conserva no máximo 200 ms e um pacote IPC sem confirmação. O renderer de captura alimenta um AudioWorklet com ring fixo de 200 ms e preroll de 40 ms; só confirma o pacote depois da entrada no ring. Remetente IPC, geração de captura, chave e sessão são validados. O caminho gera uma trilha MediaStream silenciosa para o mixer existente, sem conectar à saída audível do contexto. O microfone conserva seu caminho independente.

A webcam começa em modo Fluidez, até 640 × 480/30 FPS, com HD opcional. O compositor aplica recorte, posição e espelhamento definidos por `webcam-layout.js`. A captura continua solicitando até 1080p60, mas os FPS de entrada, de submissão ao canvas e efetivamente codificados são medidas diferentes. A C270 variou entre aproximadamente 15 e 30 FPS nos testes; a taxa nominal solicitada não elimina efeitos de iluminação, autoexposição e condições do dispositivo.

No WebGL2, uma FIFO de até duas fences limita os draws pendentes na GPU. O timer verifica as fences sem espera bloqueante; quando ambas estão ocupadas, descarta a tentativa antes de enviar novas texturas. `flush()` envia os comandos explicitamente no renderer oculto, que usa timer em vez de `requestAnimationFrame`. Ao parar ou perder contexto, as fences também são liberadas. WebGL1 faz flush, mas não possui esse controle por fences. O limite mantém a fila pequena quando o jogo ocupa a GPU; nesses momentos a taxa efetiva gravada pode cair abaixo da solicitada.

O caminho Canvas2D permanece somente para comparações de desenvolvimento. Um teste A/B pelo aplicativo completo usou a mesma janela sintética via WGC, C270, loopback do PC e microfone reais, com a prévia desligada. Reproduziu o crescimento de memória em Canvas2D e observou um patamar de memória com WebGL. A rodada final de dois minutos incluiu prévia alternada e exportação de highlight. Isso não mede o impacto no FPS de Dota em primeiro plano nem certifica partidas prolongadas; consulte os limites e medições em [validação](validation.md).

A composição pula o redraw quando jogo e câmera conservam os mesmos frames, depois de verificar as fences pendentes. O shader só calcula e amostra a câmera na região ocupada por ela. `videoResolution` limita a saída a 1080p ou 720p, mantendo aspecto e dimensões pares, sem ampliar fontes menores. A solicitação ao Windows já aplica esse limite; se a fonte ignorá-lo, o compositor redimensiona inclusive sem câmera, em ambos os modos. Dimensões desconhecidas também passam pela verificação do compositor. Sem câmera e com a fonte já dentro do limite, o vídeo passa diretamente. A escolha existente de 1080p60 permanece preservada.

## Formato e buffer

O modo Automático prefere MediaRecorder H.264/AAC em MP4 fragmentado quando suportado, com solicitação de keyframes a cada dois segundos. Isso não garante, por si só, uso de hardware: a seleção do encoder do MediaRecorder pertence ao Chromium. O caminho `H264Hw` foi confirmado por diagnóstico adicional na máquina com RTX 5060 Ti; essa evidência não certifica outros dispositivos.

No caminho `mp4-h264`, o FFmpeg recebe o contêiner MP4 contínuo e usa `-c:v copy` e, quando há áudio, `-c:a copy` para formar o buffer. Não aplica escala, alteração de FPS nem recodificação nessa etapa. Os limites dos segmentos seguem os keyframes reais da origem; o CSV registra seus timestamps.

O modo explícito Compatibilidade por CPU força MediaRecorder VP8 e x264 por software. VP8/WebM também é a alternativa quando o formato MP4 não está disponível. No caminho legado, FFmpeg transcodifica VP8 para H.264 e Opus para AAC; no modo Automático pode usar NVENC nessa transcodificação se o teste do driver passar.

Todos os bytes do MediaRecorder são enviados em ordem, incluindo headers iniciais. Cada mensagem IPC tem até 1 MiB, com backpressure e limite de bytes pendentes. Não é válido guardar somente os blobs próximos do evento ou reiniciar o contêiner a cada chunk.

`recordingStartedAt` ancora os eventos no início real do MediaRecorder, mesmo quando o probe do encoder ou a preparação do backend terminam depois. O principal e a engine validam esse timestamp. Uma parada durante o probe cancela o início e aguarda a limpeza, evitando um encoder sem produtor.

## Exportação e limpeza

A fila aceita no máximo 12 pedidos pendentes. `HIGHLIGHT_QUEUE_FULL` rejeita uma nova marcação e gera um aviso limitado a uma vez por cinco segundos; não envia o erro fatal ao worker nem encerra a captura. Os níveis maiores de um grupo já pendente continuam sendo aceitos. Assim que uma exportação libera espaço, novos grupos voltam a entrar.

Um evento define uma janela anterior/posterior. Um tier maior da mesma sequência atualiza esse pedido, inclusive seu instante de referência. O exportador aguarda o fechamento da sequência e os segmentos posteriores necessários; concatena os arquivos completos e recodifica o recorte exato em um único MP4. Marcações manuais não se agrupam. Há apenas uma exportação simultânea.

`video-encoder.js` testa NVENC com uma pequena codificação sintética real, com timeout, e guarda o resultado por caminho do executável FFmpeg. Exportações usam NVENC quando esse teste passa e tentam x264 se NVENC falhar. A preferência por software dispensa o probe. A exportação preserva a cadência variável da origem, evitando preencher artificialmente um MP4 VFR com quadros duplicados na taxa nominal do contêiner. `-enc_time_base:v -1` conserva a precisão do relógio de entrada; somente `-fps_mode vfr` ainda arredondava timestamps finos para a taxa nominal do encoder. O áudio final continua AAC.

O status ativo e os metadados do clipe registram `captureCodec`, `captureMode` e `exportEncoder` em `encoding`. Um buffer por cópia não significa que o recorte final também seja por cópia; o recorte continua preciso.

Ao parar, o renderer emite o último Blob, libera câmera, microfone, compositor e prévia, drena a fila de bytes e aguarda o backend finalizar os clipes. O compositor remove timers, fecha suas fontes clonadas, encerra a saída e libera texturas, buffers, programa e contexto WebGL. A janela de captura só é destruída após esse encerramento, ou após falha/timeout com limpeza pelo principal. Recomeçar exige terminar a sessão anterior. Fontes retornadas depois de um cancelamento têm suas tracks encerradas imediatamente.

O buffer rotativo apaga segmentos antigos que não estão sendo usados. Segmentos selecionados por uma exportação não são apagados enquanto ela estiver ativa. Os temporários dispensam `faststart`, evitando reposicionar o índice de cada segmento; os MP4 finais conservam `+faststart`. O decoder da exportação usa duas threads e o processo FFmpeg recebe prioridade abaixo da normal. Uma recusa do sistema operacional a essa prioridade não interrompe o salvamento. Isso não altera a prioridade da captura nem garante uma quantidade de FPS recuperados no jogo. Encerrar o renderer libera seus recursos; caches do Chromium/driver podem persistir em outros processos, portanto isso não promete retorno instantâneo de toda a memória ao valor inicial.

## Prévia e interface

A prévia principal amostra o stream composto por `VideoFrameSource` e usa JPEGs de 1280 × 720, qualidade 0,85, até 12 vezes por segundo. Conserva um frame e uma operação JPEG/IPC em voo, sem fila de conversões; cada mensagem tem no máximo 384 KiB. A transmissão pausa e libera suas fontes com a interface sem foco, minimizada ou oculta. O componente de imagem atualiza isoladamente e revoga URLs substituídas, sem renderizar o dashboard a cada frame. Esses JPEGs transitam apenas no IPC local e não são arquivos de clipe. Esse tamanho corrige a ampliação excessiva da antiga prévia 384 × 216.

O limite da prévia não reduz a solicitação de 30/60 FPS do gravador. A prévia continua mostrando menos detalhes temporais que o arquivo final. O dashboard não recebe estados periódicos enquanto minimizado ou oculto; mostrar ou restaurar sua janela publica imediatamente o estado atual. Clipes e eventos usam coleções imutáveis e só são incluídos no IPC quando mudam. Um reload reinicia essa sincronização. O overlay recebe somente jogo, gravação, segundos inteiros de buffer e contagem pendente, com supressão de resumos repetidos. O worker mantém suas notificações independentes da visibilidade da interface. Separar os processos também impede que a composição pesada ocupe o mesmo event loop da interface; isso não elimina o compartilhamento de CPU, GPU e memória do computador. O processo principal coordena a parada e o fechamento diretamente com o worker, sem depender de uma confirmação do renderer da interface. Se esse renderer falhar, o principal também encerra a captura.

## Eventos e GSI

`game-installation.js` descobre Steam pelo registro e pelos arquivos `libraryfolders.vdf`/`appmanifest`, verifica o executável em `game/bin/win64` e aceita uma seleção manual independente por jogo. A inspeção compara URI, campos e credencial do CFG sem expor a credencial. A instalação escreve atomicamente apenas o CFG do Clutch em uma raiz validada; caminhos que escapam por junctions são rejeitados. A flag Dota é inspecionada somente em um perfil Steam identificável, sem alterar opções de inicialização.

O painel usa `integration-status.js` para separar arquivo instalado, receptor, último pacote autenticado recente, dados do jogador, captura/buffer e entrega do clipe. Configuração em disco ou listener aberto não significam conexão confirmada. Uma rejeição de autenticação remove a prontidão imediatamente, mesmo se um snapshot anterior ainda estiver dentro dos 30 segundos. O principal mantém telemetria limitada por jogo dos últimos eventos, marcações, falhas de salvamento e clipe automático; não grava payloads nem histórico ilimitado. Clipes manuais e de capturas anteriores não confirmam salvamento da sessão atual. A atividade mostrada é filtrada pelo jogo selecionado.

Jogo → HTTP POST autenticado no loopback → validação de tamanho/formato/provider → detector → evento → engine.

O primeiro snapshot estabelece baseline. O detector rejeita outra identidade, troca de observador e pacotes antigos; reinicia ao mudar partida/rodada ou cair o contador. Dota geralmente não fornece SteamID no provider: snapshots locais planos são aceitos, estruturas de espectador exigem identidade explícita.

Cada sequência recebe um UUID opaco. Dota renova sua janela após cada kill: uma luta inteira pode durar mais de 18 segundos. Encerra após 18 segundos sem kill ou ao atingir Rampage. Iniciar a gravação cria uma cadeia Dota nova preservando o contador já lido, para não herdar um Rampage fechado enquanto o app estava ocioso. CS2 encerra no fim da rodada ou Ace, sem prazo artificial enquanto o jogo continua conectado. O timer de um segundo também verifica desconexão GSI após 30 segundos sem pacote. Fechamentos por contexto, desconexão e parada liberam os pedidos pendentes. O buffer de vídeo fica em disco; rodadas longas podem prolongar sua retenção até a consolidação.

O status distingue conexão HTTP de detecção pronta. A interface informa quando há dados do jogador e quantos abates foram lidos. Não há gravação de payloads GSI ou credenciais em logs do aplicativo.

O servidor também publica horários de último pedido/aceite e um motivo fixo de rejeição, sem valores de credenciais ou corpo HTTP. Resultados iguais têm notificações limitadas a 500 ms; mudanças e recuperação são imediatas. O painel distingue configuração desatualizada, pacote inválido e ausência de dados.

Atividade e gatilho de clipe são separados: `onPlayerActivity` publica abates que não elevaram um tier, como a primeira eliminação de cada grupo. Esses eventos têm `capture: false`. O retorno de `ingest()` continua reservado aos tiers capturáveis, preservando um clipe por sequência. Depois de um Rampage no Dota, o próximo aumento real do contador inicia outro grupo com UUID novo, sem exigir 18 segundos sem matar. Heartbeats não reabrem grupos nem reaproveitam os cinco abates anteriores; um delta agrupado não inventa múltiplos eventos. CS2 continua limitado à rodada/Ace.

GSI não exige leitura de memória do jogo nem injeção no processo. O overlay é uma janela visual separada, transparente e sem foco. Tela cheia exclusiva continua sendo uma limitação de validação, não uma garantia.

## Dados locais e limites

`clip-library.js` reconcilia pares de MP4/JSON da biblioteca em leituras de até 16 metadados por vez. A atualização solicitada pela interface remove somente entradas ausentes/inválidas da lista e conserva arquivos órfãos no disco. Refresh e exclusões compartilham uma fila; clipes exportados enquanto a leitura aguarda I/O são incorporados à lista resultante. A interface conserva seleção por ID e a poda quando um replay sai da lista.

A exclusão em lote recebe somente IDs, elimina duplicados e pede uma única confirmação com a quantidade conhecida. Cada item usa as mesmas verificações de pertencimento e metadados da exclusão individual. Sucessos saem da biblioteca; falhas permanecem selecionadas para nova tentativa, com erro visível. Cancelar não move arquivos. Os canais de atualização e exclusão são restritos ao renderer principal.

- Configuração e token: `app.getPath('userData')/settings.json`.
- Clipes e JSON: `app.getPath('videos')/Clutch Capture`.
- Buffer: `app.getPath('temp')/clutch-capture-buffer/capture-*`.
- Nenhum upload ou serviço remoto é usado pelo app.

Excluir resolve somente arquivos de highlights dentro da biblioteca, rejeita links simbólicos e verifica os metadados antes de chamar a Lixeira do sistema. A interface envia o ID; não escolhe caminhos de exclusão.

A captura solicita qualidade, não uma quantidade garantida de FPS do jogo. Uso de hardware, fallback, modo de tela e sincronização prolongada exigem validação no ambiente real. Após a versão 0.4, o usuário confirmou câmera e áudio bons na gravação; isso é uma validação no seu ambiente, não uma garantia para outras rotas de áudio. Consulte [validação](validation.md).
