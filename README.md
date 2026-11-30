# Clutch Capture

App desktop para Windows feito em **JavaScript, Electron e React**. Guarda highlights de Dota 2 e Counter-Strike 2 em MP4, com áudio do computador, microfone e webcam opcional.

## Começar

Requer Node.js 24 LTS ou superior compatível e Windows 10/11 de 64 bits.

```powershell
npm install
npm run dev
```

Para abrir a versão compilada:

```powershell
npm run build
npm start
```

`npm run dev:ui` abre somente a interface no navegador; captura, atalhos e integração com os jogos dependem do aplicativo Electron.

## Primeira configuração

1. Escolha Dota 2 ou CS2. No painel **Integração**, clique **Verificar integração**. O app encontra as bibliotecas Steam e o executável, inclusive em outros discos; se necessário, use **Localizar executável**.
2. Clique **Conectar jogo** ou **Reparar configuração** para instalar somente `gamestate_integration_clutch_capture.cfg`. A exportação manual continua disponível em **Ver configuração**, com os destinos:
   - Dota 2: `game/dota/cfg/gamestate_integration/`.
   - CS2: `game/csgo/cfg/`.
3. Para Dota 2, adicione `-gamestateintegration` nas opções de inicialização do jogo no Steam.
4. Reinicie o jogo e use **janela sem bordas**. Em **JANELA DO JOGO**, clique **Atualizar**, escolha a janela e clique **Iniciar captura**.
5. Confira o painel: **Automático ativo** exige dados autenticados recentes, abates do jogador e captura ativa. Espere o buffer acumular contexto. Multikills recebidas do jogo geram clipes automaticamente; `Ctrl+Shift+F8` marca uma jogada manualmente.

A instalação pelo painel escreve o arquivo na instalação verificada; a opção de exportar apenas salva uma cópia onde você escolher. Reabra o jogo depois de instalar ou reparar. Os endpoints usam `127.0.0.1:27654` para Dota e `127.0.0.1:27655` para CS2. O arquivo inclui um token local: não o publique nem envie ao GitHub.

Se a lista estiver vazia, confira o jogo selecionado e deixe sua janela aberta, sem minimizar. Nesta versão, a tela cheia exclusiva pode retirar o jogo da lista ao alternar para o app. A busca lista janelas sem capturar miniaturas e informa quando está carregando ou quando não encontrou uma janela.

No CS2, use **Configurações → Vídeo → Modo de exibição → Tela cheia em janela**. Em **Tela cheia**, o jogo pode se minimizar ao voltar ao Clutch e ficar fora da lista. A lista atualiza ao retornar ao app; eventos simultâneos de foco/visibilidade compartilham a mesma busca. Durante captura, preparação ou teste de câmera, a enumeração fica suspensa. Se há dados do CS2 chegando e nenhuma janela encontrada, o app destaca esse ajuste de vídeo.

O executável instalado e a janela aberta são verificações diferentes. Encontrar `cs2.exe` confirma a instalação; a janela precisa estar aberta para entrar na lista de captura. O painel separa configuração instalada, dados autenticados, abates locais, buffer e salvamento. Mostra os horários do último sinal, evento e clipe automático; clipes manuais ou de outra sessão não comprovam o automático da captura atual. Falhas de autenticação, fila cheia e falhas de exportação ficam visíveis. A confirmação depende dos dados reais enviados pelo jogo, sem leitura de memória ou injeção.

## Preferências iniciais

| Opção                   | Padrão                                                          |
| ----------------------- | --------------------------------------------------------------- |
| Vídeo                   | Somente a janela do jogo, até 1920 × 1080, 60 FPS solicitados   |
| Áudio                   | Saída do PC selecionável + microfone, com volumes separados     |
| Microfone               | Redução de eco/ruído ligada; ganho automático desligado         |
| Webcam                  | Modo Fluidez até 640 × 480/30 FPS, quatro cantos e espelhamento |
| Highlight               | 20 segundos antes + 10 depois do evento                         |
| Formato                 | MP4 / H.264 / AAC                                               |
| Codificador             | Automático; modo de compatibilidade por CPU disponível          |
| Salvar manualmente      | `Ctrl+Shift+F8`                                                 |
| Mostrar/ocultar overlay | `Ctrl+Shift+F9`                                                 |
| Destino                 | Pasta Vídeos do Windows → `Clutch Capture`                      |

O app acessa imagem do jogo e áudio ao iniciar a captura. A webcam liga ao iniciar uma captura com câmera habilitada ou ao clicar **Testar câmera**. Os clipes ficam localmente. O buffer de vídeo usa arquivos temporários rotativos; a sessão apaga seus temporários ao encerrar normalmente. Sessões interrompidas à força podem deixar temporários no diretório temporário do Windows. Os arquivos permanentes são apenas os clipes marcados e seus metadados JSON.

## Câmera no highlight

1. Ative **Câmera no vídeo** e escolha a webcam ou use a câmera padrão do Windows.
2. Clique **Testar câmera** para conferir a imagem. **Fechar prévia** libera o dispositivo sem iniciar uma gravação.
3. Escolha um dos quatro cantos, ajuste o tamanho de 10 a 35% da largura do vídeo e selecione se deseja espelhar a câmera.
4. Inicie a captura. A prévia principal mostra amostras da composição que será gravada no MP4.

A webcam usa **Fluidez**, até 640 × 480/30 FPS, por padrão. **HD** solicita até 1280 × 720/30 FPS. Ambos são recortados para 16:9 no canto do jogo. O app mostra a resolução/FPS informados pela câmera e, durante a captura, a taxa de quadros recebidos. Uma solicitação de 30 FPS não garante que o dispositivo os entregue em todas as condições: iluminação e autoexposição podem influenciar a taxa, que variou entre aproximadamente 15 e 30 FPS nos testes com a C270. O vídeo do jogo mantém a configuração de 30/60 FPS.

Os ajustes de câmera ficam bloqueados durante a captura. Para alterar posição, tamanho ou qualidade, pare e inicie outra captura. Se a câmera ou uma fonte de áudio for desconectada, a captura é finalizada para preservar o contexto disponível.

A câmera fica desligada por padrão em configurações novas. Nenhuma imagem é enviada para serviços externos pelo app.

## Captura e desempenho

A gravação roda em um processo de captura separado da interface. A prévia principal recebe JPEGs em **720p, até 12 FPS**, e pausa quando a janela perde o foco, fica minimizada ou é ocultada. Essa taxa é somente da prévia: o arquivo continua solicitando os **30/60 FPS** escolhidos. Câmera, jogo e saída têm contadores próprios; a taxa recebida pela webcam pode ser diferente da taxa do vídeo final.

Em **QUALIDADE DO VÍDEO**, escolha **720p · menor carga** e **30 FPS** para priorizar o FPS do jogo. A resolução e os FPS só mudam quando você os escolhe; as preferências existentes de 1080p60 são preservadas. O limite de 720p também é aplicado pelo compositor se a fonte do Windows enviar uma imagem maior. Isso reduz o trabalho de composição e codificação, mas não garante uma quantidade específica de FPS recuperados no Dota.

No modo **Automático**, o app prefere MediaRecorder H.264/AAC em MP4 fragmentado quando disponível. O FFmpeg copia essas trilhas para o buffer, evitando uma segunda codificação contínua. Na exportação do highlight, faz o recorte preciso com NVENC se um pequeno teste real do driver funcionar; usa x264 por software se o teste falhar ou se a exportação NVENC precisar de fallback.

O suporte a um MIME H.264, sozinho, não comprova aceleração por hardware. Nesta máquina com RTX 5060 Ti, um diagnóstico adicional do Chromium confirmou o caminho `H264Hw`; outras máquinas podem escolher outro caminho. O modo explícito **Compatibilidade por CPU** força VP8 no MediaRecorder e x264 no FFmpeg. O mesmo caminho VP8 permanece como alternativa quando MP4/H.264 não está disponível.

O compositor padrão usa **WebGL**, com duas texturas reutilizadas para jogo e câmera. Lê diretamente os frames com `MediaStreamTrackProcessor` quando disponível, mantém somente o último de cada fonte e fecha o anterior. Atualiza as texturas e redesenha somente quando chega um frame novo, sem depender dos callbacks de exibição de um vídeo oculto. O shader limita os cálculos da câmera à região onde ela aparece. Ao parar, libera dispositivos, frames, compositor e prévia antes de finalizar os clipes; depois destrói o processo de captura. Isso libera os recursos daquela sessão, mas não implica que os caches do Chromium ou do driver voltem imediatamente ao valor inicial.

Uma comparação local pelo pipeline completo reproduziu o crescimento de memória da composição anterior e manteve o WebGL estável. A rodada final durou dois minutos, alternou a prévia e exportou um highlight com NVENC. Usou uma **janela sintética capturada por WGC**, câmera C270 e áudio reais. Isso valida esse cenário controlado; a medição de FPS com Dota em primeiro plano continua pendente.

1080p60 é uma solicitação, não uma garantia de fluidez ou de FPS do jogo. Resolução, composição, fontes, driver, modo de tela e carga do computador continuam influenciando o resultado. Consulte os testes e seus limites em [validação](docs/validation.md).

## Áudio e eco

Escolha o microfone do headset em **MICROFONE**; uma seleção explícita não troca silenciosamente para outro dispositivo. Os volumes do PC e microfone são independentes, com medidores durante a captura. Redução de eco e ruído atuam somente no microfone. O mix não é reproduzido pelo aplicativo.

O microfone foi confirmado pelo usuário como bom. Na versão 0.5, **SAÍDA DE ÁUDIO DO PC** permite escolher o headset ou outra saída conectada. A captura WASAPI grava os sons enviados a essa saída; o microfone continua separado, com os mesmos filtros e ganho. O modo **Saída padrão do Windows · automático** mantém o caminho anterior do Electron. Se a saída escolhida desaparecer, o app informa o erro e encerra a captura, sem trocar silenciosamente para outro dispositivo.

A nova captura do PC foi verificada com HyperX conectado e áudio presente no arquivo. A avaliação subjetiva de eco/qualidade ainda depende de ouvir o clipe no ambiente do usuário. Nenhuma reprodução de monitoramento foi acrescentada ao app.

## Um vídeo por sequência

Double → triple → ultra → rampage produz **um único Rampage**, com 20 segundos antes e 10 depois do último tier, nas preferências iniciais. Dota aguarda até 18 segundos sem novo kill para confirmar um resultado inferior; Rampage já encerra a evolução da sequência. O próximo abate após Rampage inicia um novo grupo, mesmo na demonstração de herói sem pausas: os cinco abates anteriores não entram novamente na contagem. No CS2, o maior resultado é consolidado no fim da rodada ou ao alcançar Ace. Encerrar a captura ou perder a integração também finaliza o que estiver pendente com o contexto disponível.

Marcações manuais são independentes. Os eventos intermediários continuam aparecendo na atividade do jogo, mas não geram arquivos separados dentro da mesma sequência. Uma única exportação roda por vez.

## Excluir highlights

Use **Excluir** no card, na visão geral ou em **Meus highlights**. O app pede confirmação e move o MP4 e seus metadados para a Lixeira do Windows. Cancelar mantém o clipe; erros ao mover o vídeo preservam sua entrada na biblioteca.

Para excluir vários de uma vez, abra **Meus highlights**, marque os cards ou use **Selecionar todos** e clique em **Excluir selecionados (N)**. Uma única confirmação informa a quantidade. Se algum arquivo estiver ocupado, o app mantém esse replay selecionado para tentar novamente e informa os que foram excluídos.

Se você apagar vídeos diretamente na pasta, clique em **Atualizar biblioteca**, em **Meus highlights**, ou em **Atualizar**, ao lado de **Últimos highlights** na visão geral. O app confere a pasta, retira da lista os replays cujos vídeos não existem mais e carrega os clipes válidos encontrados. Essa atualização não apaga arquivos da pasta.

## Estado desta versão

Versão 0.6.4: seleção múltipla para exclusão com uma confirmação por lote e atualização da biblioteca para refletir arquivos removidos manualmente. Preserva as otimizações da 0.6.3: o limite escolhido de 720p/1080p também é aplicado sem webcam quando a fonte do Windows envia uma imagem maior. O dashboard deixa de receber estados periódicos quando minimizado ou oculto e recupera o estado atual ao voltar. A biblioteca e a atividade só são reenviadas quando mudam; o overlay recebe apenas seu resumo de captura. Exportações usam prioridade de CPU abaixo da normal, quando permitida pelo sistema, e duas threads de decodificação. Segmentos temporários dispensam a reorganização de MP4 usada para reprodução progressiva; os clipes finais mantêm esse recurso. Essas mudanças preservam os tempos dos quadros corrigidos na 0.6.2, a captura em processo separado e o limite de duas imagens em processamento. Vídeo de até 1080p60 é solicitado; a taxa efetiva depende da fonte e da carga do PC.

- Dota: inferência de double/triple/ultra/rampage pelo aumento de eliminações em uma janela de 18 segundos. É uma heurística e pode diferir do anúncio oficial.
- CS2: double/triple/4K/ace a partir das eliminações do jogador local na rodada.
- Jogadas bonitas: atalho manual. Reconhecimento visual e regras de clutch ainda não foram implementados.
- A captura solicita até 1080p60; o jogo, o Windows e o hardware determinam os quadros realmente disponíveis. NVENC é testado em tempo de execução; AMF e Quick Sync ainda não possuem seleção dedicada no app.
- Overlay no monitor principal, excluído da captura via mecanismo do Windows. Em tela cheia exclusiva ele pode não aparecer; não houve validação em partida real ou em todos os modos de captura.
- Janelas minimizadas ou tela cheia exclusiva podem produzir imagem congelada/preta dependendo do jogo e driver. Os testes sintéticos não certificam esses modos.
- Eventos GSI são snapshots, portanto podem agrupar eliminações ou perder transições. Os níveis da mesma sequência são consolidados no maior resultado recebido.
- Ao parar antes dos segundos seguintes terminarem, o app salva o contexto disponível. Antes de completar o buffer inicial, o clipe também será menor.

## Desenvolvimento

```powershell
npm run check
npm test
npm run test:desktop
npm run test:capture
npm run test:webcam
npm run build
npm run pack:win
```

`pack:win` gera a pasta executável em `release/win-unpacked`. O binário não tem assinatura de código nesta etapa.

Para reproduzir o benchmark histórico do Canvas2D com fontes inteiramente sintéticas: `node scripts/profile-capture.mjs --variant=current --seconds=60 --sample=10`. Esse script não mede o compositor WebGL padrão nem o app completo. O relatório separa memória privada comprometida e working set; a soma de working sets inclui páginas compartilhadas e não representa RAM física exclusiva. O teste não abre câmera/microfone, não captura um jogo e não inclui FFmpeg.

Os testes usam `node:test`: detector de eventos, GSI autenticado, ciclo de vida do processo de captura, frames com descarte controlado e FFmpeg real com vídeo sintético. Os testes do motor cobrem MP4 fragmentado com AAC, buffer por cópia, recorte preciso, cadência variável, agrupamento do maior multikill e alternativas por software. O teste NVENC usa o driver disponível e o caminho de software permite execução sem GPU NVIDIA.

`test:desktop` verifica a abertura do Electron e a ponte IPC. `test:capture` abre por alguns segundos uma janela sintética própria, captura somente essa janela sem áudio e valida o MP4 resultante. `test:webcam` compõe jogo, câmera e áudio sintéticos pelo pipeline real, exporta MP4 e inspeciona pixels, espelho e movimento com o app minimizado. Os testes usam dados temporários isolados; não abrem webcam ou microfone físicos. Veja [a validação desta versão](docs/validation.md).

Veja [arquitetura](docs/architecture.md) e [próximas etapas](docs/roadmap.md).

## Referências técnicas

- [Captura desktop no Electron](https://www.electronjs.org/docs/latest/api/desktop-capturer)
- [Áudio loopback e autorização de captura](https://www.electronjs.org/docs/latest/api/session#sessetdisplaymediarequesthandlerhandler-opts)
- [Proteção de conteúdo do overlay](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable)
- [Segmentação de vídeo no FFmpeg](https://ffmpeg.org/ffmpeg-formats.html#segment_002c-stream_005fsegment_002c-ssegment)
- [Formato de GSI do CS](https://developer.valvesoftware.com/wiki/Counter-Strike:_Global_Offensive_Game_State_Integration)
- [GSI de Dota 2](https://github.com/antonpup/Dota2GSI) e [CS2](https://github.com/antonpup/CounterStrike2GSI)

Todo o código do app está em JavaScript/JSX; o processamento de mídia usa o executável FFmpeg distribuído pela dependência `ffmpeg-static`.
