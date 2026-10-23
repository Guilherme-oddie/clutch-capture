import { createVideoCompositor } from './video-compositor.js';

/** Build the exact stream used by preview and recording, leaving input streams owned by the caller. */
export async function createRecordingStream({
  displayStream,
  microphoneStream,
  cameraStream,
  settings,
}) {
  let compositor;
  let context;
  let destination;
  const nodes = [];
  try {
    if (!displayStream?.getVideoTracks().some((track) => track.readyState === 'live')) {
      throw new Error(
        'A janela do jogo não possui uma imagem ativa. Selecione a janela novamente.',
      );
    }
    if (settings.webcamEnabled) {
      if (!cameraStream?.getVideoTracks().some((track) => track.readyState === 'live')) {
        throw new Error(
          'A câmera não está disponível. Selecione outra câmera ou desative a câmera no vídeo.',
        );
      }
      compositor = await createVideoCompositor({
        gameStream: displayStream,
        cameraStream,
        fps: settings.fps,
        position: settings.webcamPosition,
        size: settings.webcamSize,
        mirror: settings.webcamMirror,
      });
    }
    const stream = new MediaStream((compositor?.stream || displayStream).getVideoTracks());
    const inputs = [];
    if (settings.systemAudioEnabled) {
      if (!displayStream.getAudioTracks().some((track) => track.readyState === 'live')) {
        throw new Error(
          'O áudio do PC não está disponível. Confira a saída de áudio do Windows ou desative essa opção.',
        );
      }
      inputs.push(displayStream);
    }
    if (settings.micEnabled) {
      if (!microphoneStream?.getAudioTracks().some((track) => track.readyState === 'live')) {
        throw new Error(
          'O microfone não está disponível. Confira o dispositivo de áudio do Windows.',
        );
      }
      inputs.push(microphoneStream);
    }
    if (inputs.length) {
      context = new AudioContext({ sampleRate: 48000 });
      await context.resume();
      destination = context.createMediaStreamDestination();
      const compressor = context.createDynamicsCompressor();
      compressor.connect(destination);
      nodes.push(compressor);
      for (const input of inputs) {
        const source = context.createMediaStreamSource(new MediaStream(input.getAudioTracks()));
        const gain = context.createGain();
        gain.gain.value = inputs.length > 1 ? 0.8 : 1;
        source.connect(gain).connect(compressor);
        nodes.push(source, gain);
      }
      stream.addTrack(destination.stream.getAudioTracks()[0]);
    }
    let stopped = false;
    return {
      stream,
      async stop() {
        if (stopped) return;
        stopped = true;
        compositor?.stop();
        destination?.stream.getTracks().forEach((track) => track.stop());
        nodes.forEach((node) => node.disconnect());
        await context?.close();
      },
    };
  } catch (error) {
    compositor?.stop();
    destination?.stream.getTracks().forEach((track) => track.stop());
    nodes.forEach((node) => node.disconnect());
    await context?.close().catch(() => {});
    throw error;
  }
}
