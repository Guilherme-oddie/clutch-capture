import { createRecordingStream } from './capture-pipeline.js';
import { getWebcamLayout } from '../core/webcam-layout.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function toneAmplitude(samples, sampleRate, frequency) {
  let real = 0;
  let imaginary = 0;
  const step = (2 * Math.PI * frequency) / sampleRate;
  for (let index = 0; index < samples.length; index++) {
    real += samples[index] * Math.cos(step * index);
    imaginary -= samples[index] * Math.sin(step * index);
  }
  return (2 * Math.hypot(real, imaginary)) / samples.length;
}

async function inspectAudioOutput(pipeline) {
  const context = new AudioContext({ sampleRate: 48000 });
  const audioStream = new MediaStream(pipeline.stream.getAudioTracks());
  const source = context.createMediaStreamSource(audioStream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 8192;
  const silentDestination = context.createMediaStreamDestination();
  // Render the analysis graph into a stream; never play test tones through the speakers.
  source.connect(analyser).connect(silentDestination);
  // Keep a real recording consumer attached as well; discard every encoded blob.
  const consumer = new MediaRecorder(audioStream, { mimeType: 'audio/webm;codecs=opus' });
  let consumerError;
  consumer.ondataavailable = () => {};
  consumer.onerror = (event) => {
    consumerError = event.error || new Error('The synthetic audio consumer failed.');
  };
  try {
    consumer.start(100);
    await context.resume();
    // MediaStream destinations cross audio rendering graphs; let their startup buffers settle.
    await wait(700);
    const samples = new Float32Array(analyser.fftSize);
    let pc440 = 0;
    let mic880 = 0;
    const meters = { system: 0, microphone: 0 };
    for (let index = 0; index < 8; index++) {
      analyser.getFloatTimeDomainData(samples);
      pc440 += toneAmplitude(samples, context.sampleRate, 440) / 8;
      mic880 += toneAmplitude(samples, context.sampleRate, 880) / 8;
      const currentMeters = pipeline.getStats().audio;
      meters.system = Math.max(meters.system, currentMeters.system || 0);
      meters.microphone = Math.max(meters.microphone, currentMeters.microphone || 0);
      if (index < 7) await wait(40);
    }
    if (consumerError) throw consumerError;
    const track = audioStream.getAudioTracks()[0];
    return {
      pc440,
      mic880,
      meters,
      contextState: context.state,
      sampleRate: context.sampleRate,
      outputChannels: track.getSettings().channelCount,
      outputTrackState: track.readyState,
    };
  } finally {
    if (consumer.state !== 'inactive')
      await new Promise((resolve) => {
        consumer.onstop = resolve;
        consumer.stop();
      });
    source.disconnect();
    analyser.disconnect();
    silentDestination.stream.getTracks().forEach((track) => track.stop());
    await context.close();
  }
}

async function verifyAudioMix(display, settings, checks) {
  const context = new AudioContext({ sampleRate: 48000 });
  const pcDestination = context.createMediaStreamDestination();
  const micDestination = context.createMediaStreamDestination();
  const oscillators = [];
  const gains = [];
  const pcStream = new MediaStream([
    ...display.getVideoTracks(),
    ...pcDestination.stream.getAudioTracks(),
  ]);
  const microphoneStream = micDestination.stream;
  let pipeline;
  const observations = {};
  try {
    await context.resume();
    for (const [frequency, destination] of [
      [440, pcDestination],
      [880, micDestination],
    ]) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.value = 0.08;
      oscillator.connect(gain).connect(destination);
      oscillator.start();
      oscillators.push(oscillator);
      gains.push(gain);
    }
    await wait(400);
    for (const [name, systemAudioVolume, micVolume] of [
      ['mixed', 25, 75],
      ['pcMuted', 0, 75],
      ['micMuted', 25, 0],
    ]) {
      pipeline = await createRecordingStream({
        displayStream: pcStream,
        microphoneStream,
        settings: {
          ...settings,
          webcamEnabled: false,
          systemAudioEnabled: true,
          micEnabled: true,
          systemAudioVolume,
          micVolume,
        },
      });
      observations[name] = await inspectAudioOutput(pipeline);
      await pipeline.stop();
      pipeline = null;
      if (
        [pcStream, microphoneStream].some((stream) =>
          stream.getTracks().some((track) => track.readyState !== 'live'),
        )
      )
        throw new Error('Audio pipeline cleanup stopped an input source.');
    }
    const { mixed, pcMuted, micMuted } = observations;
    if (!(mixed.pc440 > 0.005 && mixed.mic880 > 0.005))
      throw new Error(`The mixed output is missing a source tone: ${JSON.stringify(mixed)}.`);
    if (!(mixed.meters.system > 0.005 && mixed.meters.microphone > 0.005))
      throw new Error(
        `The independent input meters did not detect both sources: ${JSON.stringify(mixed.meters)}.`,
      );
    const ratio = mixed.mic880 / mixed.pc440;
    if (!(ratio > 2.5 && ratio < 3.5))
      throw new Error(
        `Independent 25%/75% audio gains produced an unexpected amplitude ratio: ${ratio}; ${JSON.stringify(observations)}.`,
      );
    if (!(
      pcMuted.pc440 < mixed.pc440 * 0.05 &&
      pcMuted.mic880 > mixed.mic880 * 0.85 &&
      pcMuted.mic880 < mixed.mic880 * 1.15
    ))
      throw new Error(
        `Muting PC audio changed the microphone or retained the PC tone: ${JSON.stringify(pcMuted)}.`,
      );
    if (!(pcMuted.meters.system < 0.00001 && pcMuted.meters.microphone > 0.005))
      throw new Error('The PC input meter did not follow its independent mute.');
    if (!(
      micMuted.mic880 < mixed.mic880 * 0.05 &&
      micMuted.pc440 > mixed.pc440 * 0.85 &&
      micMuted.pc440 < mixed.pc440 * 1.15
    ))
      throw new Error(
        `Muting the microphone changed PC audio or retained the microphone tone: ${JSON.stringify(micMuted)}.`,
      );
    if (!(micMuted.meters.microphone < 0.00001 && micMuted.meters.system > 0.005))
      throw new Error('The microphone input meter did not follow its independent mute.');
    checks.push(
      'audio-two-source-tones',
      'audio-independent-gains',
      'audio-system-mute-only',
      'audio-microphone-mute-only',
      'audio-input-ownership',
    );
    return observations;
  } finally {
    await pipeline?.stop();
    oscillators.forEach((oscillator) => {
      oscillator.stop();
      oscillator.disconnect();
    });
    gains.forEach((gain) => gain.disconnect());
    pcDestination.stream.getTracks().forEach((track) => track.stop());
    micDestination.stream.getTracks().forEach((track) => track.stop());
    await context.close();
  }
}

/** Synthetic only: do not add getUserMedia here. */
export async function runWebcamSmoke(sourceId) {
  const api = window.clutch;
  const cameraCanvas = document.createElement('canvas');
  cameraCanvas.width = 320;
  cameraCanvas.height = 180;
  const context = cameraCanvas.getContext('2d');
  let display, camera, microphone, audioContext, oscillator, timer, pipeline, recorder;
  let gameTimer;
  let queue = Promise.resolve();
  let failure;
  let audioChecks;
  const checks = [];
  const started = performance.now();
  const paintCamera = () => {
    context.fillStyle = '#e02828';
    context.fillRect(0, 0, 160, 180);
    context.fillStyle = '#2848e0';
    context.fillRect(160, 0, 160, 180);
    context.fillStyle = '#ffffff';
    context.fillRect(20 + (((performance.now() - started) / 200) % 240), 135, 20, 15);
  };
  const settings = {
    game: 'dota2',
    preSeconds: 5,
    postSeconds: 5,
    fps: 30,
    micEnabled: true,
    systemAudioEnabled: false,
    overlayEnabled: false,
    webcamEnabled: true,
    webcamDeviceId: '',
    webcamPosition: 'bottom-right',
    webcamSize: 25,
    webcamMirror: true,
  };
  try {
    await api.saveSettings(settings);
    const gameCanvas = document.createElement('canvas');
    gameCanvas.width = 640;
    gameCanvas.height = 360;
    const gameContext = gameCanvas.getContext('2d');
    const paintGame = () => {
      gameContext.fillStyle = '#112018';
      gameContext.fillRect(0, 0, 640, 360);
      gameContext.fillStyle = '#b4fa70';
      gameContext.font = 'bold 24px sans-serif';
      gameContext.fillText('CLUTCH CAPTURE / TESTE', 30, 65);
      gameContext.fillRect(((performance.now() - started) / 8) % 590, 220, 45, 45);
    };
    paintGame();
    gameTimer = setInterval(paintGame, 1000 / 30);
    display = gameCanvas.captureStream(30);
    paintCamera();
    camera = cameraCanvas.captureStream(30);
    timer = setInterval(paintCamera, 1000 / 30);
    // Each corner is checked on the actual composed stream; this never opens a physical camera.
    for (const position of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
      const samplePipeline = await createRecordingStream({
        displayStream: display,
        cameraStream: camera,
        settings: { ...settings, micEnabled: false, webcamPosition: position, webcamMirror: false },
      });
      const video = document.createElement('video');
      video.muted = true;
      video.srcObject = samplePipeline.stream;
      try {
        await video.play();
        await wait(150);
        const sample = document.createElement('canvas');
        sample.width = video.videoWidth;
        sample.height = video.videoHeight;
        const sampleContext = sample.getContext('2d');
        sampleContext.drawImage(video, 0, 0);
        const box = getWebcamLayout(sample.width, sample.height, { position, size: 25 });
        const left = sampleContext.getImageData(
          Math.floor(box.x + box.width * 0.2),
          Math.floor(box.y + box.height * 0.5),
          1,
          1,
        ).data;
        const right = sampleContext.getImageData(
          Math.floor(box.x + box.width * 0.8),
          Math.floor(box.y + box.height * 0.5),
          1,
          1,
        ).data;
        if (!(left[0] > left[2] * 2 && right[2] > right[0] * 2))
          throw new Error(`Wrong camera pixels at ${position}`);
        checks.push(position);
      } finally {
        video.pause();
        video.srcObject = null;
        await samplePipeline.stop();
      }
    }
    const uncomposed = await createRecordingStream({
      displayStream: display,
      settings: { ...settings, webcamEnabled: false, micEnabled: false },
    });
    if (uncomposed.stream.getVideoTracks()[0] !== display.getVideoTracks()[0])
      throw new Error('Camera-off mode changed the game track.');
    await uncomposed.stop();
    if (display.getVideoTracks()[0].readyState !== 'live')
      throw new Error('Pipeline cleanup stopped an input stream.');
    checks.push('webcam-off');
    audioChecks = await verifyAudioMix(display, settings, checks);
    audioContext = new AudioContext({ sampleRate: 48000 });
    await audioContext.resume();
    const destination = audioContext.createMediaStreamDestination();
    oscillator = audioContext.createOscillator();
    oscillator.frequency.value = 440;
    oscillator.connect(destination);
    oscillator.start();
    microphone = destination.stream;
    pipeline = await createRecordingStream({
      displayStream: display,
      microphoneStream: microphone,
      cameraStream: camera,
      settings,
    });
    window.clutchWebcamSmokeStage = 'ready';
    while (!window.clutchWebcamBackendStarted) await wait(20);
    recorder = new MediaRecorder(pipeline.stream, {
      mimeType: 'video/webm;codecs=vp8,opus',
      videoBitsPerSecond: 2_000_000,
    });
    recorder.ondataavailable = (event) => {
      if (event.data.size)
        queue = queue
          .then(async () => api.writeChunk(new Uint8Array(await event.data.arrayBuffer())))
          .catch((error) => {
            failure = error.message;
          });
    };
    recorder.start(250);
    window.clutchWebcamSmokeStage = 'recording';
    await wait(6000);
    await api.triggerHighlight();
    await wait(6500);
    await new Promise((resolve) => {
      recorder.onstop = resolve;
      recorder.stop();
    });
    await queue;
    if (failure) throw new Error(failure);
    const videoSettings = pipeline.stream.getVideoTracks()[0].getSettings();
    await pipeline.stop();
    camera.getTracks().forEach((track) => track.stop());
    display.getTracks().forEach((track) => track.stop());
    microphone.getTracks().forEach((track) => track.stop());
    if (
      [display, camera, microphone, pipeline.stream].some((stream) =>
        stream.getTracks().some((track) => track.readyState !== 'ended'),
      )
    )
      throw new Error('Recording sources were not released before export.');
    checks.push('sources-released-before-export');
    await api.stopCapture();
    const state = await api.getInitialState();
    return {
      videoSettings,
      clip: state.clips[0],
      recording: state.recording,
      webcam: true,
      checks,
      audioChecks,
    };
  } finally {
    if (recorder && recorder.state !== 'inactive') {
      await new Promise((resolve) => {
        recorder.onstop = resolve;
        recorder.stop();
      });
    }
    await queue;
    await api.stopCapture();
    clearInterval(timer);
    clearInterval(gameTimer);
    await pipeline?.stop();
    for (const stream of [camera, display, microphone])
      stream?.getTracks().forEach((track) => track.stop());
    oscillator?.stop();
    await audioContext?.close();
  }
}
