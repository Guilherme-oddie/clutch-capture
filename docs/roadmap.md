# Próximas etapas — versão 0.4

## Implementado

- [x] Captura em renderer separado da interface, criado por sessão e destruído ao parar.
- [x] Leitura direta por TrackProcessor com somente o último frame por fonte e fechamento dos frames substituídos.
- [x] Composição WebGL por padrão, com duas texturas reutilizadas, uploads somente de frames novos e descarte dos recursos ao parar.
- [x] H.264/AAC fragmentado no MediaRecorder, quando disponível, com buffer por cópia e alternativa VP8.
- [x] Probe real de NVENC para FFmpeg, exportação com corte preciso e fallback x264.
- [x] Compatibilidade por CPU explícita, forçando VP8 e x264.
- [x] Prévia principal local em JPEG até 2 FPS, pausada sem foco ou com janela minimizada/oculta.
- [x] Consolidar double → triple → ultra → rampage em um único highlight do maior tier; CS2 consolida a rodada.
- [x] Escolher microfone e volumes separados, com medidores e testes de mistura sintética.
- [x] Excluir highlights com confirmação e Lixeira do Windows.

## Evidências e validações pendentes

- [x] Instalar a configuração GSI na instalação real de cada jogo.
- [x] Inspecionar clipes reais de demonstração do Dota com webcam e áudio; usuário identificou eco e câmera lenta.
- [x] Confirmar que a C270 entrega aproximadamente 30 FPS via TrackProcessor nas resoluções 640 × 480 e 320 × 240 durante probes curtos, enquanto os callbacks do vídeo oculto podem cair para aproximadamente 1 FPS.
- [x] Testar NVENC sintético na RTX 5060 Ti e confirmar o caminho H.264 por hardware do MediaRecorder com diagnóstico adicional do Chromium.
- [x] Comparar Canvas2D e WebGL no pipeline completo com a mesma janela sintética via WGC, câmera C270 e áudio reais: reproduzir o crescimento de memória anterior e observar WebGL estável, incluindo rodada final de dois minutos com prévia alternada e exportação de highlight.
- [x] Verificar orientação, recorte e espelho do shader com quadrantes e marcador sintéticos, inclusive por TrackProcessor e WebGL1.
- [ ] Revalidar câmera física na arquitetura 0.4 durante uma sessão prolongada, separando FPS de entrada, composição, arquivo e prévia.
- [ ] Restaurar Dota em primeiro plano e medir FPS do jogo, CPU/GPU, memória privada, uso de disco e pressão de memória em uma sessão longa a 1080p60, inclusive após parar e reiniciar a captura. O teste WGC com janela sintética não cobre essa medição.
- [ ] Confirmar áudio do PC, Discord e microfone no arquivo final e resolver o eco real relatado. O problema não está confirmado como corrigido.
- [ ] Conferir cortes 20 s antes/10 s depois, sincronização de áudio/vídeo e os primeiros segundos sem buffer completo.
- [ ] Capturar uma partida Dota 2 e uma sessão CS2 em tela cheia exclusiva; conferir overlay fora do vídeo e limitações desse modo.
- [ ] Validar máquinas sem NVIDIA e fallback após falha de driver, além de diferentes webcams e headsets.

Os probes sintéticos e medições curtas demonstram caminhos específicos. Não certificam FPS em uma partida, ausência de eco, estabilidade de várias horas nem todos os modos de tela. Os resultados detalhados ficam em [validação](validation.md).

## Depois dessa validação

- [ ] Seleção dedicada de AMF e Quick Sync, com probe real e fallback.
- [ ] Teste de áudio guiado para isolar eco entre loopback, microfone e rotas de outros aplicativos.
- [ ] Usar o monitor do jogo e posição ajustável para o overlay.
- [ ] Miniaturas reais, player integrado e organização de clipes.
- [ ] Validação de disco livre e recuperação de temporários após crash.
- [ ] Instalador, atualização e assinatura de código.

## Detecção futura

- [ ] Configurar mínimo de kills e tipos de evento por jogo.
- [ ] CS2: headshots, abertura e regras de clutch quando houver dados suficientes.
- [ ] Dota: eventos adicionais, como sobrevivência, teamfight e objetivos, mediante dados disponíveis.
- [ ] Identificar jogadas bonitas por sinais e análise visual local, com critérios escolhidos pelo usuário.
- [ ] Exportação vertical para vídeos curtos, legendas e presets.
