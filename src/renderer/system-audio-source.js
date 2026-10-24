import {
  SYSTEM_AUDIO_CHANNELS,
  SYSTEM_AUDIO_MAX_PACKET_BYTES,
  SYSTEM_AUDIO_SAMPLE_RATE,
} from '../core/system-audio.js';

/** Feed the chosen WASAPI endpoint into a silent AudioWorklet-backed MediaStream. */
export async function createSystemAudioSource({
  api,
  deviceKey,
  signal,
  onError = () => {},
  AudioContextClass = globalThis.AudioContext,
  AudioWorkletNodeClass = globalThis.AudioWorkletNode,
  workletURL = new URL('./system-audio-worklet.js?no-inline', import.meta.url),
}) {
  let context;
  let destination;
  let node;
  let closed = false;
  let started = false;
  let startAttempted = false;
  let metadata;
  let waitingPacket;
  let waitingError;
  let offPCM;
  let offError;
  let stopPromise;
  const aborted = () => new DOMException('A captura foi cancelada.', 'AbortError');
  const check = () => {
    if (closed || signal?.aborted) throw aborted();
  };

  function stop() {
    if (stopPromise) return stopPromise;
    closed = true;
    signal?.removeEventListener('abort', abort);
    offPCM?.();
    offError?.();
    waitingPacket = null;
    waitingError = null;
    try {
      node?.port.postMessage({ type: 'stop' });
    } catch {}
    node?.disconnect();
    node?.port.close?.();
    destination?.stream.getTracks().forEach((track) => track.stop());
    stopPromise = Promise.allSettled([
      context?.close(),
      startAttempted ? api.stopSystemAudio({ sessionId: metadata?.sessionId }) : undefined,
    ]).then(() => {});
    return stopPromise;
  }
  function fail(error) {
    if (closed) return;
    void stop();
    try {
      onError(error instanceof Error ? error : new Error(String(error)));
    } catch {}
  }
  const abort = () => {
    void stop();
  };
  function accept(packet) {
    if (closed) return;
    if (!metadata) {
      waitingPacket = packet;
      return;
    }
    if (packet?.sessionId !== metadata.sessionId) return;
    const bytes = packet.pcm;
    if (
      !(bytes instanceof Uint8Array) ||
      !bytes.byteLength ||
      bytes.byteLength > SYSTEM_AUDIO_MAX_PACKET_BYTES ||
      bytes.byteLength % 8 ||
      packet.sampleRate !== SYSTEM_AUDIO_SAMPLE_RATE ||
      packet.channels !== SYSTEM_AUDIO_CHANNELS ||
      packet.frames !== bytes.byteLength / 8 ||
      !Number.isSafeInteger(packet.sequence)
    )
      return fail(new Error('O dispositivo enviou um bloco de áudio inválido.'));
    const copy = bytes.slice();
    const pcm = new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
    node.port.postMessage(
      { type: 'pcm', pcm, sessionId: packet.sessionId, sequence: packet.sequence },
      [copy.buffer],
    );
  }

  try {
    check();
    if (
      !AudioContextClass ||
      !AudioWorkletNodeClass ||
      !api?.startSystemAudio ||
      !api.onSystemAudioPCM ||
      !api.onSystemAudioError ||
      !api.ackSystemAudio ||
      !api.stopSystemAudio
    )
      throw new Error('A captura da saída de áudio não está disponível nesta versão.');
    signal?.addEventListener('abort', abort, { once: true });
    context = new AudioContextClass({ sampleRate: SYSTEM_AUDIO_SAMPLE_RATE });
    await context.resume();
    check();
    if (context.sampleRate !== SYSTEM_AUDIO_SAMPLE_RATE)
      throw new Error('A saída de áudio não pôde ser preparada em 48 kHz.');
    await context.audioWorklet.addModule(workletURL.href || String(workletURL));
    check();
    node = new AudioWorkletNodeClass(context, 'clutch-system-audio', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [SYSTEM_AUDIO_CHANNELS],
    });
    destination = context.createMediaStreamDestination();
    node.connect(destination);
    node.port.onmessage = ({ data }) => {
      if (closed) return;
      if (data?.type === 'error') return fail(new Error(data.message));
      if (data?.type === 'accepted' && data.sessionId === metadata?.sessionId)
        Promise.resolve(api.ackSystemAudio({ sessionId: data.sessionId, sequence: data.sequence }))
          .then((accepted) => {
            if (accepted === false)
              fail(new Error('A captura da saída de áudio foi interrompida.'));
          })
          .catch(() => fail(new Error('A captura da saída de áudio foi interrompida.')));
    };
    node.onprocessorerror = () =>
      fail(new Error('O processamento da saída de áudio foi interrompido.'));
    offPCM = api.onSystemAudioPCM(accept);
    offError = api.onSystemAudioError((value) => {
      if (!metadata) {
        waitingError = value;
        return;
      }
      if (!value?.sessionId || value.sessionId === metadata.sessionId)
        fail(new Error(value?.message || String(value)));
    });
    startAttempted = true;
    metadata = await api.startSystemAudio(deviceKey);
    check();
    if (
      !metadata?.sessionId ||
      typeof metadata.deviceName !== 'string' ||
      metadata.sampleRate !== SYSTEM_AUDIO_SAMPLE_RATE ||
      metadata.channels !== SYSTEM_AUDIO_CHANNELS
    )
      throw new Error('A saída de áudio não iniciou no formato esperado.');
    if (
      waitingError &&
      (!waitingError.sessionId || waitingError.sessionId === metadata.sessionId)
    ) {
      fail(new Error(waitingError.message || String(waitingError)));
      check();
    }
    waitingError = null;
    started = true;
    if (waitingPacket) {
      const packet = waitingPacket;
      waitingPacket = null;
      accept(packet);
    }
    return {
      stream: destination.stream,
      deviceName: metadata.deviceName,
      sessionId: metadata.sessionId,
      sampleRate: SYSTEM_AUDIO_SAMPLE_RATE,
      channels: SYSTEM_AUDIO_CHANNELS,
      stop,
    };
  } catch (error) {
    await stop();
    if (!started && (closed || signal?.aborted) && error?.name !== 'AbortError' && signal?.aborted)
      throw aborted();
    throw error;
  }
}
