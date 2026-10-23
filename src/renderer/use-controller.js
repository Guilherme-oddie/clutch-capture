import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, GAME_INFO } from '../core/settings.js';
import { createRecordingStream } from './capture-pipeline.js';
import { getMicrophoneConstraints } from '../core/microphone-constraints.js';
import { getCameraConstraints } from './camera-source.js';

const initialState = {
  ...DEFAULT_SETTINGS,
  platform: 'browser',
  recording: false,
  busy: false,
  sourceId: '',
  sources: [],
  sourcesBusy: false,
  sourceStatus: 'idle',
  bufferSeconds: 0,
  pendingCount: 0,
  clips: [],
  deletingClipId: '',
  events: [],
  error: '',
  notice: '',
  gsi: { connected: false },
  previewStream: null,
  cameras: [],
  microphones: [],
  captureDiagnostics: null,
  cameraInfo: null,
  cameraPreviewStream: null,
  cameraPreviewBusy: false,
  cameraPreviewActive: false,
  settingsBusy: false,
  setupInfo: GAME_INFO.dota2,
};

export function useController() {
  const [state, setState] = useState(initialState);
  const current = useRef(state);
  current.current = state;
  const capture = useRef(null);
  const cameraPreview = useRef(null);
  const stopCameraPreviewRef = useRef(null);
  const pendingSettings = useRef(0);
  const sourceRequest = useRef(0);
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
    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      stopCameraPreviewRef.current?.();
      void stopRef.current?.();
    };
  }, []);

  async function refreshSources() {
    if (!bridge) return needDesktop();
    if (capture.current || current.current.busy) return;
    const request = ++sourceRequest.current;
    const game = current.current.game;
    patch({ sourcesBusy: true, sourceStatus: 'loading' });
    try {
      const sources = await bridge.getSources();
      if (request !== sourceRequest.current || game !== current.current.game) return;
      const previous = current.current.sourceId;
      patch({
        sources,
        sourceStatus: sources.length ? 'ready' : 'empty',
        sourceId: sources.some((source) => source.id === previous)
          ? previous
          : sources[0]?.id || '',
      });
    } catch (error) {
      if (request !== sourceRequest.current || game !== current.current.game) return;
      patch({ sourceStatus: 'error' });
      fail(error);
    } finally {
      if (request === sourceRequest.current && game === current.current.game)
        patch({ sourcesBusy: false });
    }
  }
  useEffect(() => {
    void refreshSources();
  }, [state.game]);

  async function refreshCameras() {
    if (!bridge) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      patch({
        cameras: devices
          .filter((device) => device.kind === 'videoinput' && device.deviceId)
          .map((device, index) => ({
            deviceId: device.deviceId,
            label: device.label || `Câmera ${index + 1}`,
          })),
        microphones: devices
          .filter(
            (device) =>
              device.kind === 'audioinput' &&
              device.deviceId &&
              !['default', 'communications'].includes(device.deviceId),
          )
          .map((device, index) => ({
            deviceId: device.deviceId,
            label: device.label || `Microfone ${index + 1}`,
          })),
      });
    } catch (error) {
      fail(error);
    }
  }
  useEffect(() => {
    if (!bridge) return;
    void refreshCameras();
    const changed = () => void refreshCameras();
    navigator.mediaDevices.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices.removeEventListener('devicechange', changed);
  }, []);

  function stopCameraPreview() {
    const active = cameraPreview.current;
    cameraPreview.current = null;
    if (active) {
      active.cancelled = true;
      active.stream?.getTracks().forEach((track) => track.stop());
    }
    patch({
      cameraPreviewStream: null,
      cameraPreviewBusy: false,
      cameraPreviewActive: false,
      cameraInfo: null,
    });
  }
  stopCameraPreviewRef.current = stopCameraPreview;

  async function requestCamera(config) {
    try {
      return await navigator.mediaDevices.getUserMedia(getCameraConstraints(config));
    } catch (error) {
      const detail = ['NotAllowedError', 'SecurityError'].includes(error.name)
        ? 'Permita o acesso à câmera para o Clutch Capture no Windows.'
        : ['NotFoundError', 'OverconstrainedError'].includes(error.name)
          ? 'Atualize a lista e escolha uma câmera conectada, ou use a câmera padrão.'
          : 'Confira se outro aplicativo está usando a câmera e tente novamente.';
      throw new Error(`Não foi possível abrir a câmera. ${detail}`);
    }
  }

  async function startCameraPreview() {
    if (
      !needDesktop() ||
      !current.current.webcamEnabled ||
      capture.current ||
      current.current.busy ||
      pendingSettings.current ||
      cameraPreview.current
    )
      return;
    const active = {
      cancelled: false,
      stream: null,
      requestedDeviceId: current.current.webcamDeviceId,
      requestedQuality: current.current.webcamQuality,
    };
    cameraPreview.current = active;
    patch({ cameraPreviewBusy: true, error: '' });
    try {
      active.stream = await requestCamera(current.current);
      if (
        active.cancelled ||
        cameraPreview.current !== active ||
        active.requestedDeviceId !== current.current.webcamDeviceId ||
        active.requestedQuality !== current.current.webcamQuality ||
        !current.current.webcamEnabled
      ) {
        active.stream.getTracks().forEach((track) => track.stop());
        if (cameraPreview.current === active) stopCameraPreview();
        return;
      }
      active.stream.getVideoTracks()[0].addEventListener(
        'ended',
        () => {
          if (cameraPreview.current === active) {
            stopCameraPreview();
            fail(new Error('A câmera foi desconectada ou interrompida.'));
          }
        },
        { once: true },
      );
      patch({
        cameraPreviewStream: active.stream,
        cameraPreviewBusy: false,
        cameraPreviewActive: true,
        cameraInfo: active.stream.getVideoTracks()[0].getSettings(),
      });
      void refreshCameras();
    } catch (error) {
      if (cameraPreview.current === active) {
        stopCameraPreview();
        fail(error);
      }
    }
  }

  async function saveSettings(value) {
    if (
      (current.current.recording || current.current.busy) &&
      Object.keys(value).some((key) => key !== 'overlayEnabled')
    )
      return;
    pendingSettings.current++;
    patch({ settingsBusy: true });
    try {
      const updated = bridge
        ? await bridge.saveSettings(value)
        : {
            ...value,
            ...(value.game ? { sourceId: '', sources: [], setupInfo: GAME_INFO[value.game] } : {}),
          };
      current.current = { ...current.current, ...updated };
      patch(updated);
    } catch (error) {
      fail(error);
    } finally {
      pendingSettings.current--;
      patch({ settingsBusy: pendingSettings.current > 0 });
    }
  }

  async function releaseCaptureInputs(active) {
    clearInterval(active.diagnosticsTimer);
    active.display?.getTracks().forEach((track) => track.stop());
    active.mic?.getTracks().forEach((track) => track.stop());
    active.camera?.getTracks().forEach((track) => track.stop());
    await active.pipeline?.stop().catch(() => {});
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
        await releaseCaptureInputs(active);
        await active.queue;
        await active.engineStartPromise?.catch(() => {});
        await bridge.stopCapture();
      } catch (error) {
        fail(error);
      } finally {
        await releaseCaptureInputs(active);
        capture.current = null;
        patch({
          busy: false,
          recording: false,
          previewStream: null,
          bufferSeconds: 0,
          captureDiagnostics: null,
          cameraInfo: null,
        });
      }
    })();
    return active.stopPromise;
  }
  stopRef.current = stop;

  async function start() {
    if (
      !needDesktop() ||
      capture.current ||
      current.current.busy ||
      current.current.sourcesBusy ||
      current.current.cameraPreviewBusy ||
      pendingSettings.current
    )
      return;
    if (!current.current.sourceId)
      return fail(new Error('Abra o jogo, atualize as janelas e selecione a janela do jogo.'));
    const active = {
      display: null,
      mic: null,
      camera: null,
      pipeline: null,
      engineStartPromise: null,
      recorder: null,
      queue: Promise.resolve(),
      pendingBytes: 0,
      stopping: false,
    };
    capture.current = active;
    const config = { ...current.current };
    const cancelled = () => active.stopping || capture.current !== active;
    const assertActive = () => {
      if (cancelled()) throw new DOMException('A captura foi cancelada.', 'AbortError');
    };
    const receiveStream = async (promise, key) => {
      const stream = await promise;
      if (cancelled()) {
        stream.getTracks().forEach((track) => track.stop());
        assertActive();
      }
      active[key] = stream;
      return stream;
    };
    patch({ busy: true, error: '', notice: '' });
    try {
      await bridge.prepareSource(config.sourceId);
      assertActive();
      await receiveStream(
        navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { max: 1920 },
            height: { max: 1080 },
            frameRate: { ideal: config.fps, max: config.fps },
          },
          audio: config.systemAudioEnabled,
        }),
        'display',
      );
      const stopForAudioLoss = () => {
        if (capture.current === active && !active.stopping) {
          fail(
            new Error(
              'Uma fonte de áudio foi desconectada. A captura será finalizada para preservar os clipes.',
            ),
          );
          void stopRef.current?.();
        }
      };
      active.display
        .getAudioTracks()
        .forEach((track) => track.addEventListener('ended', stopForAudioLoss, { once: true }));
      active.display.getVideoTracks()[0].addEventListener(
        'ended',
        () => {
          if (capture.current === active && !active.stopping) void stopRef.current?.();
        },
        { once: true },
      );
      if (config.micEnabled) {
        try {
          await receiveStream(
            navigator.mediaDevices.getUserMedia(getMicrophoneConstraints(config)),
            'mic',
          );
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          throw new Error(
            'Não foi possível abrir o microfone escolhido. Atualize a lista e selecione o dispositivo conectado.',
          );
        }
        active.mic
          .getAudioTracks()
          .forEach((track) => track.addEventListener('ended', stopForAudioLoss, { once: true }));
      }
      if (config.webcamEnabled) {
        const preview = cameraPreview.current;
        if (
          preview?.requestedDeviceId === config.webcamDeviceId &&
          preview?.requestedQuality === config.webcamQuality &&
          preview?.stream?.getVideoTracks().some((track) => track.readyState === 'live')
        ) {
          active.camera = preview.stream;
          cameraPreview.current = null;
          patch({ cameraPreviewStream: null, cameraPreviewActive: false });
        } else {
          stopCameraPreview();
          await receiveStream(requestCamera(config), 'camera');
        }
        active.camera.getVideoTracks()[0].addEventListener(
          'ended',
          () => {
            if (!active.stopping) {
              fail(
                new Error(
                  'A câmera foi desconectada. A captura será finalizada para preservar os clipes.',
                ),
              );
              void stopRef.current?.();
            }
          },
          { once: true },
        );
        void refreshCameras();
        patch({ cameraInfo: active.camera.getVideoTracks()[0].getSettings() });
      }
      const pipeline = await createRecordingStream({
        displayStream: active.display,
        microphoneStream: active.mic,
        cameraStream: active.camera,
        settings: config,
      });
      if (cancelled()) {
        await pipeline.stop();
        assertActive();
      }
      active.pipeline = pipeline;
      const combined = active.pipeline.stream;
      const candidates = combined.getAudioTracks().length
        ? ['video/webm;codecs=vp8,opus', 'video/webm']
        : ['video/webm;codecs=vp8', 'video/webm'];
      const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('Este sistema não oferece o codificador de captura esperado.');
      active.recorder = new MediaRecorder(combined, {
        mimeType,
        videoBitsPerSecond: config.fps === 60 ? 12_000_000 : 8_000_000,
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
      assertActive();
      active.engineStartPromise = bridge.startCapture();
      await active.engineStartPromise;
      assertActive();
      active.recorder.start(250);
      const updateDiagnostics = () => {
        if (capture.current === active && !active.stopping) {
          patch({
            captureDiagnostics: {
              ...pipeline.getStats(),
              microphoneName: active.mic?.getAudioTracks()[0]?.label || '',
            },
          });
        }
      };
      updateDiagnostics();
      active.diagnosticsTimer = setInterval(updateDiagnostics, 1000);
      patch({ recording: true, busy: false, previewStream: combined });
    } catch (error) {
      if (error.name !== 'AbortError' || !cancelled()) fail(error);
      if (capture.current === active) await stop();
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
      setMicDeviceId: (micDeviceId) => saveSettings({ micDeviceId }),
      setMicEchoCancellation: (micEchoCancellation) => saveSettings({ micEchoCancellation }),
      setMicNoiseSuppression: (micNoiseSuppression) => saveSettings({ micNoiseSuppression }),
      setMicVolume: (micVolume) => saveSettings({ micVolume }),
      setSystemAudioVolume: (systemAudioVolume) => saveSettings({ systemAudioVolume }),
      refreshMicrophones: refreshCameras,
      setSystemAudioEnabled: (systemAudioEnabled) => saveSettings({ systemAudioEnabled }),
      setOverlayEnabled: (overlayEnabled) => saveSettings({ overlayEnabled }),
      setTiming: (timing) => saveSettings(timing),
      start,
      stop,
      setFps: (fps) => saveSettings({ fps }),
      setWebcamEnabled: async (webcamEnabled) => {
        if (!webcamEnabled) stopCameraPreview();
        await saveSettings({ webcamEnabled });
      },
      setWebcamDeviceId: async (webcamDeviceId) => {
        stopCameraPreview();
        await saveSettings({ webcamDeviceId });
      },
      setWebcamQuality: async (webcamQuality) => {
        stopCameraPreview();
        await saveSettings({ webcamQuality });
      },
      setWebcamPosition: (webcamPosition) => saveSettings({ webcamPosition }),
      setWebcamSize: (webcamSize) => saveSettings({ webcamSize }),
      setWebcamMirror: (webcamMirror) => saveSettings({ webcamMirror }),
      refreshCameras,
      startCameraPreview,
      stopCameraPreview,
      saveHighlight: async () => {
        if (!needDesktop()) return;
        try {
          await bridge.triggerHighlight();
          patch({ notice: 'Jogada marcada. O clipe será salvo após os segundos seguintes.' });
        } catch (error) {
          fail(error);
        }
      },
      deleteClip: async (id) => {
        if (!needDesktop() || current.current.deletingClipId) return;
        patch({ deletingClipId: id, error: '' });
        try {
          const result = await bridge.deleteClip(id);
          if (result.deleted)
            patch({ notice: result.warning || 'Highlight movido para a Lixeira.' });
        } catch (error) {
          fail(error);
        } finally {
          patch({ deletingClipId: '' });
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
