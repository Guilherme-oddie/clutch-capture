# Arquitetura

## Processos

- `src/renderer`: React e controlador da captura. `getDisplayMedia` recebe a janela aprovada pelo processo principal; `getUserMedia` recebe o microfone e, opcionalmente, a webcam em chamadas separadas. Web Audio mistura as trilhas e um único MediaRecorder produz WebM contínuo.
- `src/main`: Electron coordena janelas, atalhos, arquivos, os dois endpoints GSI e o FFmpeg. O renderer tem sandbox, isolamento de contexto e uma API IPC restrita no preload.
- `src/core`: configurações validadas e detector de eventos independente da UI.

## Fluxo de mídia

1. Usuário seleciona uma janela com título de Dota/CS2. Não há captura de monitor como fallback.
   Se a câmera estiver habilitada, `video-compositor.js` desenha jogo e webcam em um canvas com layout definido por `webcam-layout.js`. `capture-pipeline.js` entrega o stream final, com vídeo composto e áudio misturado, tanto à prévia quanto ao gravador. O overlay de status continua separado.
2. O renderer envia todos os chunks WebM em ordem, com backpressure, ao processo principal. Não descarta pedaços do MediaRecorder: esses pedaços dependem dos headers iniciais.
3. FFmpeg gera segmentos MP4 completos de dois segundos com keyframes regulares e timestamps no CSV.
4. Um evento fixa a janela temporal anterior e posterior. Tiers maiores da mesma sequência atualizam esse pedido. O exportador espera o encerramento da sequência e os segmentos posteriores; concatena e recorta um único MP4. Marcações manuais seguem independentes, e há apenas uma exportação simultânea.
5. O buffer rotativo remove segmentos antigos que não estão sendo usados. A biblioteca persiste metadados ao lado do clipe.

O evento usa relógio local em milissegundos. O início da engine fica imediatamente antes do MediaRecorder para reduzir diferença de relógios; sincronização em sessões prolongadas ainda exige medição real.

O controlador é dono das fontes de jogo, câmera e microfone; o pipeline é dono da saída de canvas e do AudioContext. Ao parar, o último Blob é emitido e os dispositivos são liberados antes de aguardar a exportação. Prévia de câmera não grava arquivos. Respostas de câmera atrasadas após cancelamento têm suas tracks encerradas imediatamente.

A câmera começa em VGA/30 FPS, com HD opcional. O compositor reutiliza geometria e recorte, evita sombra desfocada por frame e mantém apenas contadores de quadros de tamanho fixo. Estatísticas não retêm imagens. A prévia libera o vídeo ao sair da tela, e o app permite uma única instância normal.

O microfone tem seleção explícita e processamento de eco/ruído; loopback do PC é mantido separado desse processamento. Ganhos e medidores por fonte antecedem um limitador de picos próximo do nível máximo. O grafo termina em MediaStreamDestination, sem monitor audível do mix.

## Fluxo de eventos

Jogo → HTTP POST autenticado no loopback → validação de tamanho/formato/provider → detector → evento → engine.

O primeiro snapshot estabelece baseline. O detector rejeita outra identidade, troca de observador e pacotes antigos; reinicia ao mudar partida/rodada ou cair o contador. Dota geralmente não fornece SteamID no provider: snapshots locais planos são aceitos, estruturas de espectador exigem identidade explícita.

Cada sequência recebe um UUID opaco. Dota encerra após 18 segundos sem kill ou ao atingir Rampage. CS2 encerra no fim da rodada ou Ace, sem timeout artificial enquanto o jogo continua conectado. O timer de um segundo também verifica desconexão GSI após 30 segundos sem pacote. Fechamentos por contexto, desconexão e parada liberam pedidos pendentes. O buffer de vídeo fica em disco; pedidos de rodadas longas podem prolongar a retenção em disco até sua consolidação.

GSI independe de leitura de memória do jogo e de injeção no processo. A janela do overlay também é um processo visual separado, transparente e sem foco. Suporte a tela cheia exclusiva é um ponto de validação, não uma garantia da implementação.

## Dados locais

- Configuração e token: `app.getPath('userData')/settings.json`.
- Clipes e JSON: `app.getPath('videos')/Clutch Capture`.
- Buffer: `app.getPath('temp')/clutch-capture-buffer/capture-*`.
- Nenhum upload ou serviço remoto é usado pelo app.

Excluir resolve somente arquivos de highlights dentro da biblioteca, rejeita links simbólicos e verifica os metadados correspondentes antes de chamar a Lixeira do sistema. O renderer envia o ID do card; não escolhe caminhos de exclusão.

## Decisões para evoluir

Manter adaptadores de evento desacoplados do motor permite adicionar outros jogos. As próximas medições devem incluir sessões longas, áudio real e câmera física. Codificação por hardware e novas heurísticas continuam como evoluções separadas.
