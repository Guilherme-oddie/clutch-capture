import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, GAME_INFO } from '../core/settings.js';

const initialState = {
  ...DEFAULT_SETTINGS,
  platform: 'browser',
  recording: false,
  busy: false,
  sourceId: '',
  sources: [],
  bufferSeconds: 0,
  pendingCount: 0,
  clips: [],
  events: [],
  error: '',
  notice: '',
  gsi: { connected: false },
  previewStream: null,
  setupInfo: GAME_INFO.dota2,
};

export function useController() {
  const [state, setState] = useState(initialState);
  const current = useRef(state);
  current.current = state;
  const capture = useRef(null);
  const stopRef = useRef(null);
  const bridge = window.clutch;
  const patch = (value) => setState((previous) => ({ ...previous, ...value }));
  const fail = (error) => patch({ error: error?.message || String(error) });
  const needDesktop = () => {
    if (bridge) return true;
    patch({
      notice:
        'Esta é a prévia da interface. Abra o aplicativo desktop com npm run dev para capturar o jogo.',
    });
    return false;
  };

  useEffect(() => {
    if (!bridge) return;
    bridge.getInitialState().then(patch).catch(fail);
    const unsubscribers = [
      bridge.onState((value) => {
        patch(value);
        if (!value.recording && capture.current?.recorder?.state === 'recording') {
          void stopRef.current?.();
        }
      }),
      bridge.onError((message) => fail(new Error(message))),
      bridge.onCloseRequest(async () => {
        await stopRef.current?.();
        await bridge.finishClose();
      }),
    ];
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, []);

  async function refreshSources() {
    if (!bridge) return needDesktop();
    try {
      const sources = await bridge.getSources();
      const previous = current.current.sourceId;
      patch({
        sources,
        sourceId: sources.some((source) => source.id === previous)
          ? previous
          : sources[0]?.id || '',
      });
    } catch (error) {
      fail(error);
    }
  }
  useEffect(() => {
    void refreshSources();
  }, [state.game]);

  async function saveSettings(value) {
    if (current.current.recording && Object.keys(value).some((key) => key !== 'overlayEnabled'))
      return;
    try {
      if (bridge) patch(await bridge.saveSettings(value));
      else
        patch({
          ...value,
          ...(value.game ? { sourceId: '', sources: [], setupInfo: GAME_INFO[value.game] } : {}),
        });
    } catch (error) {
      fail(error);
    }
  }

  async function stop() {
    const active = capture.current;
    if (!active || active.stopping) return active?.stopPromise;
    active.stopping = true;
    patch({ busy: true });
    active.stopPromise = (async () => {
      try {
        if (active.recorder?.state !== 'inactive' && active.recorder) {
          await new Promise((resolve) => {
            active.recorder.addEventListener('stop', resolve, { once: true });
            active.recorder.stop();
          });
        }
        await active.queue;
        await bridge.stopCapture();
      } catch (error) {
        fail(error);
      } finally {
        active.display?.getTracks().forEach((track) => track.stop());
        active.mic?.getTracks().forEach((track) => track.stop());
        await active.context?.close().catch(() => {});
        capture.current = null;
        patch({ busy: false, recording: false, previewStream: null, bufferSeconds: 0 });
      }
    })();
    return active.stopPromise;
  }
  stopRef.current = stop;

  async function start() {
    if (!needDesktop() || capture.current || current.current.busy) return;
    if (!current.current.sourceId)
      return fail(new Error('Abra o jogo, atualize as janelas e selecione a janela do jogo.'));
    const active = {
      display: null,
      mic: null,
      context: null,
      recorder: null,
      queue: Promise.resolve(),
      pendingBytes: 0,
      stopping: false,
    };
    capture.current = active;
    patch({ busy: true, error: '', notice: '' });
    try {
      await bridge.prepareSource(current.current.sourceId);
      active.display = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { max: 1920 },
          height: { max: 1080 },
          frameRate: { ideal: current.current.fps, max: current.current.fps },
        },
        audio: current.current.systemAudioEnabled,
      });
      const inputs = [];
      if (current.current.systemAudioEnabled) {
        if (!active.display.getAudioTracks().some((track) => track.readyState === 'live'))
          throw new Error(
            'O áudio do PC não está disponível. Confira a saída de áudio do Windows ou desative essa opção.',
          );
        inputs.push(active.display);
      }
      if (current.current.micEnabled) {
        active.mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          video: false,
        });
        inputs.push(active.mic);
      }
      const combined = new MediaStream(active.display.getVideoTracks());
      if (inputs.length) {
        active.context = new AudioContext({ sampleRate: 48000 });
        await active.context.resume();
        const destination = active.context.createMediaStreamDestination();
        const compressor = active.context.createDynamicsCompressor();
        compressor.connect(destination);
        for (const stream of inputs) {
          const source = active.context.createMediaStreamSource(
            new MediaStream(stream.getAudioTracks()),
          );
          const gain = active.context.createGain();
          gain.gain.value = inputs.length > 1 ? 0.8 : 1;
          source.connect(gain).connect(compressor);
        }
        combined.addTrack(destination.stream.getAudioTracks()[0]);
      }
      const candidates = combined.getAudioTracks().length
        ? ['video/webm;codecs=vp8,opus', 'video/webm']
        : ['video/webm;codecs=vp8', 'video/webm'];
      const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('Este sistema não oferece o codificador de captura esperado.');
      active.recorder = new MediaRecorder(combined, {
        mimeType,
        videoBitsPerSecond: current.current.fps === 60 ? 12_000_000 : 8_000_000,
        audioBitsPerSecond: 192_000,
      });
      active.recorder.addEventListener('dataavailable', (event) => {
        if (!event.data.size) return;
        active.pendingBytes += event.data.size;
        if (active.pendingBytes > 24 * 1024 * 1024) {
          fail(
            new Error(
              'O computador não acompanhou a gravação. A captura será finalizada para preservar os clipes.',
            ),
          );
          void stopRef.current?.();
          return;
        }
        active.queue = active.queue
          .then(async () => {
            try {
              await bridge.writeChunk(new Uint8Array(await event.data.arrayBuffer()));
            } finally {
              active.pendingBytes -= event.data.size;
            }
          })
          .catch((error) => {
            fail(error);
            void stopRef.current?.();
          });
      });
      active.recorder.addEventListener('error', (event) => {
        fail(event.error || new Error('A gravação foi interrompida.'));
        void stopRef.current?.();
      });
      active.display
        .getVideoTracks()[0]
        .addEventListener('ended', () => void stopRef.current?.(), { once: true });
      await bridge.startCapture();
      active.recorder.start(250);
      patch({ recording: true, busy: false, previewStream: active.display });
    } catch (error) {
      fail(error);
      await stop();
    }
  }

  return {
    state,
    actions: {
      setGame: (game) => saveSettings({ game }),
      refreshSources,
      selectSource: (sourceId) => {
        if (!current.current.recording) patch({ sourceId });
      },
      setMicEnabled: (micEnabled) => saveSettings({ micEnabled }),
      setSystemAudioEnabled: (systemAudioEnabled) => saveSettings({ systemAudioEnabled }),
      setOverlayEnabled: (overlayEnabled) => saveSettings({ overlayEnabled }),
      setTiming: (timing) => saveSettings(timing),
      start,
      stop,
      setFps: (fps) => saveSettings({ fps }),
      saveHighlight: async () => {
        if (!needDesktop()) return;
        try {
          await bridge.triggerHighlight();
          patch({ notice: 'Jogada marcada. O clipe será salvo após os segundos seguintes.' });
        } catch (error) {
          fail(error);
        }
      },
      openClipsFolder: async () => {
        if (needDesktop())
          try {
            await bridge.openClipsFolder();
          } catch (error) {
            fail(error);
          }
      },
      openClip: async (id) => {
        if (needDesktop())
          try {
            await bridge.openClip(id);
          } catch (error) {
            fail(error);
          }
      },
      exportGsiConfig: async () => {
        if (!needDesktop()) return;
        try {
          const result = await bridge.exportGsiConfig();
          if (!result.canceled)
            patch({
              notice: `Configuração exportada. Coloque o arquivo em ${result.configPath} dentro da pasta do jogo e reinicie o jogo.${result.launchOption ? ` No Steam, adicione ${result.launchOption} às opções de inicialização.` : ''}`,
            });
        } catch (error) {
          fail(error);
        }
      },
      dismissError: () => patch({ error: '', notice: '' }),
    },
  };
}
