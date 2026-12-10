import { createRecordingStream } from './capture-pipeline.js';
import { getCameraConstraints } from './camera-source.js';
import { getMicrophoneConstraints } from '../core/microphone-constraints.js';
import { selectRecordingFormat, splitRecordingChunk } from '../core/recording-format.js';
import { createCapturePreview } from './capture-preview.js';
import { createSystemAudioSource } from './system-audio-source.js';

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
    videoInfo: active?.videoInfo || null,
    microphoneName: active?.microphoneName || '',
    systemAudioDeviceName: active?.systemAudioSource?.deviceName || '',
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
    preview.stop();
  }

  function enablePreview(session) {
    if (!previewEnabled || session.preview || !session.pipeline || session.stopping) return;
    session.preview = createCapturePreview({
      stream: session.pipeline.stream,
      onFrame: (bytes) => api.sendCapturePreview?.(bytes),
    });
  }

  function setPreviewEnabled(enabled) {
    previewEnabled = Boolean(enabled);
    if (active) {
      active.pipeline?.setAudioMeteringEnabled(previewEnabled);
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
    await session.systemAudioSource?.stop().catch(() => {});
    await session.pipeline?.stop().catch(() => {});
  }

  async function stop() {
    const session = active;
    if (!session) return getStatus();
    if (session.stopping) return session.stopPromise;
    session.stopping = true;
    session.preparing.abort();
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
        await api.stopCapture({ releaseWorker: session.exportTiming === 'after-capture' });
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
            'Your computer could not keep up with recording. Capture will stop to preserve your clips.',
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
      fail(session, event.error || new Error('Recording was interrupted.')),
    );
    recorder.addEventListener('stop', () => {
      if (!session.stopping)
        fail(
          session,
          new Error(
            session.pipeline?.getStats()?.video?.sourceError ||
              'The video encoder stopped recording.',
          ),
        );
    });
  }

  async function start(config) {
    if (active) throw new Error('A capture is already active or being prepared.');
    if (!config?.sourceId) throw new Error('Select the game window.');
    lastError = '';
    lastNotice = '';
    const session = {
      queue: Promise.resolve(),
      pendingBytes: 0,
      stopping: false,
      recording: false,
      exportTiming: config.exportTiming,
      sawEngineRecording: false,
      preparing: new AbortController(),
    };
    active = session;
    const assertActive = () => {
      if (active !== session || session.stopping)
        throw new DOMException('Capture was canceled.', 'AbortError');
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
            'A video or audio source was disconnected. Capture will stop to preserve your clips.',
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
            width: { max: config.videoResolution === '720p' ? 1280 : 1920 },
            height: { max: config.videoResolution === '720p' ? 720 : 1080 },
            frameRate: { ideal: config.fps, max: config.fps },
          },
          audio: Boolean(config.systemAudioEnabled && !config.systemAudioDeviceKey),
        }),
        'display',
      );
      if (config.systemAudioEnabled && config.systemAudioDeviceKey) {
        const source = await createSystemAudioSource({
          api,
          deviceKey: config.systemAudioDeviceKey,
          signal: session.preparing.signal,
          onError: (error) => fail(session, error),
        });
        if (active !== session || session.stopping) {
          await source.stop();
          assertActive();
        }
        session.systemAudioSource = source;
      }
      if (config.micEnabled) {
        try {
          await acquire(
            navigator.mediaDevices.getUserMedia(getMicrophoneConstraints(config)),
            'microphone',
          );
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          throw new Error(
            'Could not open the selected microphone. Check Windows permissions and select a connected device.',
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
            'Could not open the selected camera. Check Windows permissions, your selected device, and whether another app is using the camera.',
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
        systemAudioStream: session.systemAudioSource?.stream,
        settings: config,
        audioMeteringEnabled: previewEnabled,
      });
      if (active !== session || session.stopping) {
        await pipeline.stop();
        assertActive();
      }
      session.pipeline = pipeline;
      pipeline.setAudioMeteringEnabled(previewEnabled);
      session.videoInfo = pipeline.stream.getVideoTracks()[0]?.getSettings() || null;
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
            videoBitsPerSecond:
              config.videoResolution === '720p'
                ? config.fps === 30
                  ? 4_000_000
                  : 6_000_000
                : config.fps === 30
                  ? 8_000_000
                  : 12_000_000,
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
