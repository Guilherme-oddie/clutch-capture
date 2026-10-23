# Clutch Capture

- Código de aplicação em JavaScript/JSX. Não migrar para TypeScript.
- Interface e documentação para Guilherme em português brasileiro.
- Manter captura limitada à janela do jogo escolhida; nunca fazer fallback silencioso para monitor.
- Áudio padrão: computador inteiro e microfone, com controles independentes.
- Preservar o buffer temporal anterior/posterior; não salvar subconjuntos de blobs MediaRecorder sem os headers.
- GSI deve continuar autenticado e limitado a loopback. Não versionar tokens/configs exportadas, vídeos, dados pessoais ou settings locais.
- Informar claramente quais funções foram testadas com vídeo sintético e quais foram verificadas durante jogo real.
- Antes de commit, executar `npm run check`, `npm test` e `npm run build` quando houver alteração de código.
