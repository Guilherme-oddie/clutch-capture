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

1. Escolha Dota 2 ou CS2. Em **Conectar meu jogo**, exporte `gamestate_integration_clutch_capture.cfg`.
2. Coloque o arquivo na pasta do jogo:
   - Dota 2: `game/dota/cfg/gamestate_integration/`.
   - CS2: `game/csgo/cfg/`.
3. Para Dota 2, adicione `-gamestateintegration` nas opções de inicialização do jogo no Steam.
4. Reinicie o jogo e use **janela sem bordas**. Em **JANELA DO JOGO**, clique **Atualizar**, escolha a janela e clique **Iniciar captura**.
5. Espere o buffer acumular contexto. Multikills recebidas do jogo geram clipes automaticamente; `Ctrl+Shift+F8` marca uma jogada manualmente.

A exportação abre uma caixa de diálogo e não instala a configuração automaticamente. Os endpoints usam `127.0.0.1:27654` para Dota e `127.0.0.1:27655` para CS2. O arquivo inclui um token local: não o publique nem envie ao GitHub.

Se a lista estiver vazia, confira o jogo selecionado e deixe sua janela aberta, sem minimizar. Nesta versão, a tela cheia exclusiva pode retirar o jogo da lista ao alternar para o app. A busca lista janelas sem capturar miniaturas e informa quando está carregando ou quando não encontrou uma janela.

## Preferências iniciais

| Opção                   | Padrão                                                        |
| ----------------------- | ------------------------------------------------------------- |
| Vídeo                   | Somente a janela do jogo, até 1920 × 1080, 60 FPS solicitados |
| Áudio                   | Todo o áudio do PC + microfone padrão do Windows              |
| Webcam                  | Opcional, quatro cantos, tamanho de 10–35% e espelhamento     |
| Highlight               | 20 segundos antes + 10 depois do evento                       |
| Formato                 | MP4 / H.264 / AAC                                             |
| Salvar manualmente      | `Ctrl+Shift+F8`                                               |
| Mostrar/ocultar overlay | `Ctrl+Shift+F9`                                               |
| Destino                 | Pasta Vídeos do Windows → `Clutch Capture`                    |

O app acessa imagem do jogo e áudio ao iniciar a captura. A webcam liga ao iniciar uma captura com câmera habilitada ou ao clicar **Testar câmera**. Os clipes ficam localmente. O buffer de vídeo usa arquivos temporários rotativos; a sessão apaga seus temporários ao encerrar normalmente. Sessões interrompidas à força podem deixar temporários no diretório temporário do Windows. Os arquivos permanentes são apenas os clipes marcados e seus metadados JSON.

## Câmera no highlight

1. Ative **Câmera no vídeo** e escolha a webcam ou use a câmera padrão do Windows.
2. Clique **Testar câmera** para conferir a imagem. **Fechar prévia** libera o dispositivo sem iniciar uma gravação.
3. Escolha um dos quatro cantos, ajuste o tamanho de 10 a 35% da largura do vídeo e selecione se deseja espelhar a câmera.
4. Inicie a captura. A prévia principal mostra a mesma composição que será gravada no MP4.

A webcam é solicitada em até 720p/30 FPS e recortada para 16:9. O vídeo do jogo mantém a configuração de 30/60 FPS. Os ajustes de câmera ficam bloqueados durante a captura. Para alterar posição ou tamanho, pare e inicie outra captura. Se a câmera ou uma fonte de áudio for desconectada, a captura é finalizada para preservar o contexto disponível.

A câmera fica desligada por padrão em configurações novas. Nenhuma imagem é enviada para serviços externos pelo app.

## Estado desta versão

Versão 0.2 executável. Contém seleção de janela, composição de webcam, mistura de áudio via Web Audio, buffer segmentado, exportação MP4, biblioteca local, configuração GSI e overlay separado.

- Dota: inferência de double/triple/ultra/rampage pelo aumento de eliminações em uma janela de 18 segundos. É uma heurística e pode diferir do anúncio oficial.
- CS2: double/triple/4K/ace a partir das eliminações do jogador local na rodada.
- Jogadas bonitas: atalho manual. Reconhecimento visual e regras de clutch ainda não foram implementados.
- A captura solicita até 1080p60; o jogo, o Windows e o hardware determinam os quadros realmente disponíveis. A primeira engine usa CPU para codificar; NVENC/AMF/Quick Sync ficam para a próxima etapa.
- Overlay no monitor principal, excluído da captura via mecanismo do Windows. Em tela cheia exclusiva ele pode não aparecer; não houve validação em partida real ou em todos os modos de captura.
- Janelas minimizadas ou tela cheia exclusiva podem produzir imagem congelada/preta dependendo do jogo e driver. Os testes sintéticos não certificam esses modos.
- Eventos GSI são snapshots, portanto podem agrupar eliminações ou perder transições. Cada novo nível de multikill gera um clipe; agrupamento de clipes sobrepostos está no roadmap.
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

Os testes usam `node:test`: detector de eventos, servidor GSI autenticado e FFmpeg real com vídeo sintético. Os testes do motor verificam que o MP4 pode ser decodificado com e sem áudio.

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
