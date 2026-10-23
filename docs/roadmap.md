# Próximas etapas

## Validação com Guilherme

- [x] Instalar a configuração GSI na instalação real de cada jogo.
- [x] Inspecionar clipes reais de demonstração do Dota com webcam e áudio; usuário identificou eco e câmera lenta.
- [ ] Revalidar áudio e fluidez da câmera física com os ajustes da versão 0.3.
- [ ] Capturar uma partida Dota 2 e uma sessão CS2 em tela cheia exclusiva.
- [ ] Confirmar áudio do PC, Discord e microfone no arquivo final.
- [ ] Conferir cortes 20s antes/10s depois, sincronização e primeiros segundos de buffer.
- [ ] Verificar overlay fora do vídeo e comportamento em tela cheia exclusiva.
- [ ] Medir FPS do jogo, CPU/GPU, uso de disco e duração de uma sessão longa a 1080p60.

## Depois da primeira partida

- [ ] Codificador por hardware (NVENC/AMF/Quick Sync) com detecção e fallback.
- [x] Consolidar double → triple → rampage em um único highlight do maior tier.
- [x] Escolher microfone e volumes separados, com medidores e regressão de mistura sintética.
- [x] Excluir highlights pelo app com confirmação e Lixeira do Windows.
- [ ] Teste de áudio guiado para isolar eco entre loopback, microfone e rotas de outros aplicativos.
- [ ] Usar monitor do jogo e posição ajustável no overlay.
- [ ] Miniaturas reais, player integrado e organização de clipes.
- [ ] Validação de disco livre e recuperação de temporários após crash.
- [ ] Instalador, atualização e assinatura de código.

## Detecção futura

- [ ] Configurar mínimo de kills e tipos de evento por jogo.
- [ ] CS2: headshots, abertura e regras de clutch quando houver dados suficientes.
- [ ] Dota: eventos adicionais (sobrevivência, teamfight, objetivos) mediante dados disponíveis.
- [ ] Identificar jogadas bonitas por sinais e análise visual local, com critérios escolhidos pelo usuário.
- [ ] Exportação vertical para vídeos curtos, legendas e presets.
