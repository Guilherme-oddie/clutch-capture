import { createVideoCompositor } from './video-compositor.js';
import { createWebGLCompositor } from './webgl-compositor.js';

/** Build the exact stream used by preview and recording, leaving input streams owned by the caller. */
export async function createRecordingStream({
  displayStream,
  microphoneStream,
  cameraStream,
  systemAudioStream,
  settings,
  audioMeteringEnabled = true,
}) {
  let compositor;
  let context;
  let destination;
  let meterTimer;
  let stopped = false;
  let meteringEnabled = false;
  const nodes = [];
  const meters = [];
  const sampleMeters = () => {
    if (stopped || !meteringEnabled) return;
    for (const meter of meters) {
      meter.analyser.getFloatTimeDomainData(meter.data);
      for (const sample of meter.data) meter.peak = Math.max(meter.peak, Math.abs(sample));
    }
  };
  const setAudioMeteringEnabled = (enabled) => {
    if (stopped) return;
    const next = enabled === true;
    if (next === meteringEnabled) return;
    meteringEnabled = next;
    clearInterval(meterTimer);
    meterTimer = undefined;
    for (const meter of meters) {
      meter.peak = 0;
      if (next) {
        if (!meter.analyser) {
          meter.analyser = context.createAnalyser();
          meter.analyser.fftSize = 2048;
          meter.data = new Float32Array(meter.analyser.fftSize);
          nodes.push(meter.analyser);
        }
        meter.gain.connect(meter.analyser);
      } else {
        meter.gain.disconnect(meter.analyser);
      }
    }
    if (next && meters.length) {
      sampleMeters();
      meterTimer = setInterval(sampleMeters, 40);
    }
  };
  try {
    if (!displayStream?.getVideoTracks().some((track) => track.readyState === 'live')) {
      throw new Error('The game window has no active image. Select the window again.');
    }
    if (settings.webcamEnabled) {
      if (!cameraStream?.getVideoTracks().some((track) => track.readyState === 'live')) {
        throw new Error(
          'The camera is unavailable. Select another camera or turn off the camera in video.',
        );
      }
    }
    const inputVideo = displayStream.getVideoTracks()[0].getSettings?.() || {};
    const maxWidth = settings.videoResolution === '720p' ? 1280 : 1920;
    const maxHeight = settings.videoResolution === '720p' ? 720 : 1080;
    const resizeVideo =
      !inputVideo.width ||
      !inputVideo.height ||
      inputVideo.width > maxWidth ||
      inputVideo.height > maxHeight;
    if (settings.webcamEnabled || resizeVideo) {
      // Enforce the selected limit even when a Windows source ignores its
      // display-capture constraints. Already bounded video can pass straight through.
      const createCompositor =
        settings.webcamEnabled && settings.videoCompositor === 'canvas2d'
          ? createVideoCompositor
          : createWebGLCompositor;
      compositor = await createCompositor({
        gameStream: displayStream,
        cameraStream: settings.webcamEnabled ? cameraStream : undefined,
        fps: settings.fps,
        videoResolution: settings.videoResolution,
        position: settings.webcamPosition,
        size: settings.webcamSize,
        mirror: settings.webcamMirror,
      });
    }
    const stream = new MediaStream((compositor?.stream || displayStream).getVideoTracks());
    const inputs = [];
    if (settings.systemAudioEnabled) {
      if (settings.systemAudioDeviceKey && !systemAudioStream)
        throw new Error('The selected audio output was not opened. Select it again.');
      const computerStream = systemAudioStream || displayStream;
      if (!computerStream.getAudioTracks().some((track) => track.readyState === 'live')) {
        throw new Error(
          'PC audio is unavailable. Check your Windows audio output or turn this option off.',
        );
      }
      inputs.push({ stream: computerStream, key: 'system', volume: settings.systemAudioVolume });
    }
    if (settings.micEnabled) {
      if (!microphoneStream?.getAudioTracks().some((track) => track.readyState === 'live')) {
        throw new Error('The microphone is unavailable. Check your Windows audio device.');
      }
      inputs.push({ stream: microphoneStream, key: 'microphone', volume: settings.micVolume });
    }
    if (inputs.length) {
      context = new AudioContext({ sampleRate: 48000 });
      await context.resume();
      destination = context.createMediaStreamDestination();
      const compressor = context.createDynamicsCompressor();
      // Only contain peaks near full scale; keep normal game dynamics intact.
      compressor.threshold.value = -3;
      compressor.knee.value = 0;
      compressor.ratio.value = 20;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.15;
      compressor.connect(destination);
      nodes.push(compressor);
      for (const input of inputs) {
        const source = context.createMediaStreamSource(
          new MediaStream(input.stream.getAudioTracks()),
        );
        const gain = context.createGain();
        gain.gain.value = Number.isFinite(input.volume)
          ? Math.max(0, Math.min(100, input.volume)) / 100
          : 0.8;
        // Meter analysis is a removable branch, never part of the recorded mix.
        source.connect(gain).connect(compressor);
        meters.push({
          key: input.key,
          gain,
          analyser: null,
          data: null,
          peak: 0,
        });
        nodes.push(source, gain);
      }
      stream.addTrack(destination.stream.getAudioTracks()[0]);
      // Cover the interval between UI reads without publishing React state at audio cadence.
      setAudioMeteringEnabled(audioMeteringEnabled);
    }
    return {
      stream,
      setAudioMeteringEnabled,
      getStats() {
        const audio = {};
        if (!stopped) {
          sampleMeters();
          for (const meter of meters) {
            audio[meter.key] = Math.min(1, meter.peak);
            meter.peak = 0;
          }
        }
        return { audio, video: compositor?.getStats?.() || null };
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        clearInterval(meterTimer);
        meterTimer = undefined;
        compositor?.stop();
        destination?.stream.getTracks().forEach((track) => track.stop());
        nodes.forEach((node) => node.disconnect());
        await context?.close();
      },
    };
  } catch (error) {
    stopped = true;
    clearInterval(meterTimer);
    compositor?.stop();
    destination?.stream.getTracks().forEach((track) => track.stop());
    nodes.forEach((node) => node.disconnect());
    await context?.close().catch(() => {});
    throw error;
  }
}
