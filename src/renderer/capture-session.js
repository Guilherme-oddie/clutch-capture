import { createRecordingStream } from './capture-pipeline.js';
import { getCameraConstraints } from './camera-source.js';
import { getMicrophoneConstraints } from '../core/microphone-constraints.js';
import { selectRecordingFormat, splitRecordingChunk } from '../core/recording-format.js';

const MAX_PENDING_BYTES = 24 * 1024 * 1024;

/** Own capture devices in the dedicated renderer. Public methods return JSON, never streams. */
export function createCaptureSession(api) {
  let active = null;
  let previewEnabled = false;
  let lastError = '';
  let lastNotice = '';

  const getStatus = () => ({
    recording: Boolean(active?.recording && !active.stopping),
    busy: Boolean(active && (!active.recording || active.stopping)),
    recordingFormat: active?.plan?.recordingFormat || '',
    notice: active?.plan?.notice || lastNotice,
    error: lastError,
    previewEnabled,
    pendingBytes: active?.pendingBytes || 0,
    cameraInfo: active?.cameraInfo || null,
    microphoneName: active?.microphoneName || '',
  });

  const report = (value) => {
    try {
      Promise.resolve(api.reportCaptureDiagnostics?.(value)).catch(() => {});
    } catch {
      // A closed UI must not interrupt the recording worker's cleanup.
    }
  };

  function releasePreview(session) {
    const preview = session.preview;
    if (!preview) return;
    session.preview = null;
    preview.closed = true;
    clearInterval(preview.timer);
    preview.video.pause();
    preview.video.srcObject = null;
    preview.canvas.width = preview.canvas.height = 0;
  }

  function enablePreview(session) {
    if (!previewEnabled || session.preview || !session.pipeline || session.stopping) return;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = session.pipeline.stream;
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 216;
    const context = canvas.getContext('2d', { alpha: false });
    const preview = { video, canvas, context, timer: null, busy: false, closed: false };
    session.preview = preview;
    const paint = async () => {
      if (
        preview.closed ||
        preview.busy ||
        session.stopping ||
        !previewEnabled ||
        video.readyState < 2 ||
        !video.videoWidth ||
        !video.videoHeight ||
        !context
      )
        return;
      preview.busy = true;
      try {
        const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
        const width = video.videoWidth * scale;
        const height = video.videoHeight * scale;
        context.fillStyle = '#000';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(
          video,
          (canvas.width - width) / 2,
          (canvas.height - height) / 2,
          width,
          height,
        );
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.6));
        if (
          !blob ||
          preview.closed ||
          session.stopping ||
          session.preview !== preview ||
          !previewEnabled
        )
          return;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (!preview.closed && !session.stopping && session.preview === preview && previewEnabled)
          await api.sendCapturePreview?.(bytes);
      } catch {
        // Preview is optional; keep the recording alive if the UI disappears.
      } finally {
        preview.busy = false;
      }
    };
    void video
      .play()
      .then(paint)
      .catch(() => {});
    preview.timer = setInterval(() => void paint(), 500);
  }

  function setPreviewEnabled(enabled) {
    previewEnabled = Boolean(enabled);
    if (active) {
      if (previewEnabled) enablePreview(active);
      else releasePreview(active);
    }
    return { previewEnabled };
  }

  async function releaseInputs(session) {
    clearInterval(session.diagnosticsTimer);
    session.diagnosticsTimer = null;
    releasePreview(session);
    for (const stream of [session.display, session.microphone, session.camera])
      stream?.getTracks().forEach((track) => track.stop());
    await session.pipeline?.stop().catch(() => {});
  }

  async function stop() {
    const session = active;
    if (!session) return getStatus();
    if (session.stopping) return session.stopPromise;
    session.stopping = true;
    session.stopPromise = (async () => {
      try {
        if (session.recorder && session.recorder.state !== 'inactive')
          await new Promise((resolve) => {
            session.recorder.addEventListener('stop', resolve, { once: true });
            session.recorder.stop();
          });
        // Release the camera, microphone, canvases and preview before any clip exports.
        await releaseInputs(session);
        await session.queue;
        await session.engineStartPromise?.catch(() => {});
        await api.stopCapture();
      } catch (error) {
        lastError = error?.message || String(error);
      } finally {
        await releaseInputs(session);
        if (active === session) active = null;
        report({ ...getStatus(), recording: false, audio: {}, video: null });
      }
      return getStatus();
    })();
    return session.stopPromise;
  }

  function fail(session, error) {
    if (active !== session || session.stopping) return;
    lastError = error?.message || String(error);
    report({ ...getStatus(), error: lastError });
    void stop();
  }

  function receiveChunks(session, recorder) {
    recorder.addEventListener('dataavailable', (event) => {
      if (!event.data.size || session.skipChunks) return;
      if (session.pendingBytes + event.data.size > MAX_PENDING_BYTES) {
        session.skipChunks = true;
        fail(
          session,
          new Error(
            'O computador não acompanhou a gravação. A captura será finalizada para preservar os clipes.',
          ),
        );
        return;
      }
      session.pendingBytes += event.data.size;
      session.queue = session.queue
        .then(async () => {
          try {
            await session.engineStartPromise;
            const bytes = new Uint8Array(await event.data.arrayBuffer());
            for (const chunk of splitRecordingChunk(bytes)) await api.writeChunk(chunk);
          } finally {
            session.pendingBytes -= event.data.size;
          }
        })
        .catch((error) => fail(session, error));
    });
    recorder.addEventListener('error', (event) =>
      fail(session, event.error || new Error('A gravação foi interrompida.')),
    );
    recorder.addEventListener('stop', () => {
      if (!session.stopping)
        fail(
          session,
          new Error(
            session.pipeline?.getStats()?.video?.sourceError ||
              'O codificador de vídeo interrompeu a gravação.',
          ),
        );
    });
  }

  async function start(config) {
    if (active) throw new Error('Uma captura já está ativa ou sendo preparada.');
    if (!config?.sourceId) throw new Error('Selecione a janela do jogo.');
    lastError = '';
    lastNotice = '';
    const session = {
      queue: Promise.resolve(),
      pendingBytes: 0,
      stopping: false,
      recording: false,
      sawEngineRecording: false,
    };
    active = session;
    const assertActive = () => {
      if (active !== session || session.stopping)
        throw new DOMException('A captura foi cancelada.', 'AbortError');
    };
    const acquire = async (promise, key) => {
      const stream = await promise;
      if (active !== session || session.stopping) {
        stream.getTracks().forEach((track) => track.stop());
        assertActive();
      }
      session[key] = stream;
      const ended = () =>
        fail(
          session,
          new Error(
            'Uma fonte de vídeo ou áudio foi desconectada. A captura será finalizada para preservar os clipes.',
          ),
        );
      stream.getTracks().forEach((track) => track.addEventListener('ended', ended, { once: true }));
      return stream;
    };
    try {
      await api.prepareSource(config.sourceId);
      assertActive();
      await acquire(
        navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { max: 1920 },
            height: { max: 1080 },
            frameRate: { ideal: config.fps, max: config.fps },
          },
          audio: Boolean(config.systemAudioEnabled),
        }),
        'display',
      );
      if (config.micEnabled) {
        try {
          await acquire(
            navigator.mediaDevices.getUserMedia(getMicrophoneConstraints(config)),
            'microphone',
          );
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          throw new Error(
            'Não foi possível abrir o microfone escolhido. Confira a permissão do Windows e selecione um dispositivo conectado.',
            { cause: error },
          );
        }
      }
      if (config.webcamEnabled) {
        try {
          await acquire(
            navigator.mediaDevices.getUserMedia(getCameraConstraints(config)),
            'camera',
          );
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          throw new Error(
            'Não foi possível abrir a câmera escolhida. Confira a permissão do Windows, o dispositivo selecionado e se outro aplicativo está usando a câmera.',
            { cause: error },
          );
        }
      }
      assertActive();
      session.cameraInfo = session.camera?.getVideoTracks()[0]?.getSettings() || null;
      session.microphoneName = session.microphone?.getAudioTracks()[0]?.label || '';
      const pipeline = await createRecordingStream({
        displayStream: session.display,
        microphoneStream: session.microphone,
        cameraStream: session.camera,
        settings: config,
      });
      if (active !== session || session.stopping) {
        await pipeline.stop();
        assertActive();
      }
      session.pipeline = pipeline;
      const hasAudio = pipeline.stream.getAudioTracks().length > 0;
      let compatibility =
        config.recordingFormat === 'webm-vp8' || config.videoEncoder === 'software';
      for (;;) {
        session.plan = selectRecordingFormat({
          hasAudio,
          preferWebm: compatibility,
          isTypeSupported: (type) => MediaRecorder.isTypeSupported(type),
        });
        try {
          const recorder = new MediaRecorder(pipeline.stream, {
            mimeType: session.plan.mimeType,
            videoBitsPerSecond: config.fps === 30 ? 8_000_000 : 12_000_000,
            audioBitsPerSecond: 192_000,
            videoKeyFrameIntervalDuration: 2000,
          });
          session.recorder = recorder;
          receiveChunks(session, recorder);
          session.recordingStartedAt = Date.now();
          recorder.start(250);
          break;
        } catch (error) {
          if (session.plan.recordingFormat !== 'mp4-h264') throw error;
          compatibility = true;
        }
      }
      lastNotice = session.plan.notice;
      session.engineStartPromise = api.startCapture({
        recordingFormat: session.plan.recordingFormat,
        videoEncoder: config.videoEncoder,
        recordingStartedAt: session.recordingStartedAt,
      });
      await session.engineStartPromise;
      session.engineStarted = true;
      assertActive();
      session.recording = true;
      enablePreview(session);
      let expectedAt = performance.now() + 1000;
      const diagnostics = () => {
        if (active !== session || session.stopping) return;
        const now = performance.now();
        const stats = pipeline.getStats();
        if (stats.video?.sourceError) {
          fail(session, new Error(stats.video.sourceError));
          return;
        }
        report({
          ...stats,
          ...getStatus(),
          mainThreadLagMs: Math.max(0, now - expectedAt),
        });
        expectedAt = now + 1000;
      };
      report({ ...pipeline.getStats(), ...getStatus(), mainThreadLagMs: 0 });
      session.diagnosticsTimer = setInterval(diagnostics, 1000);
      return getStatus();
    } catch (error) {
      if (!session.stopping && error.name !== 'AbortError')
        lastError = error?.message || String(error);
      if (active === session) await stop();
      throw error;
    }
  }

  api.onState?.((state) => {
    const session = active;
    if (!session || session.stopping) return;
    if (state.recording) session.sawEngineRecording = true;
    else if (state.recording === false && session.engineStarted && session.sawEngineRecording)
      void stop();
  });
  api.onError?.((message) => {
    if (active) fail(active, new Error(message));
  });
  return { start, stop, setPreviewEnabled, getStatus };
}
