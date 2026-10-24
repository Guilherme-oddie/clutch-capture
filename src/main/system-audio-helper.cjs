// Native audio lives in a disposable process: a driver/addon cannot pin the app after stop.
const { RtAudio, RtAudioApi, RtAudioFormat } = require('audify');
let rt;
let closed = false;
let inFlight = null;
let queue = [];
let queuedFrames = 0;
let sequence = 0;
let healthTimer;
let lastPacketAt = Date.now();
const mode = process.argv[2];
const deviceKey = process.argv[3];
const sessionId = process.argv[4];
const MAX_QUEUED_FRAMES = 9600;
const RATE = 48000;
const CHANNELS = 2;
const PACKET_FRAMES = 960;
let nativeChannels = 2;

function send(value, callback) {
  if (!process.connected) return finish();
  try {
    process.send(value, callback || ((error) => error && finish()));
  } catch {
    finish();
  }
}

function finish(code = 0) {
  if (closed) return;
  closed = true;
  clearInterval(healthTimer);
  queue = [];
  queuedFrames = 0;
  try {
    rt?.stop();
  } catch {}
  try {
    rt?.closeStream();
  } catch {}
  // audify retains its ThreadSafeFunctions after closeStream(). Exiting this owned
  // helper releases those handles, native buffers and the exact endpoint session.
  process.exit(code);
}

function fail(error) {
  if (closed) return;
  const message = error?.message || String(error);
  send({ type: 'error', sessionId, message }, () => finish(1));
}

function flush() {
  if (closed || inFlight || !queue.length) return;
  const pcm = queue.shift();
  const frames = pcm.byteLength / 8;
  queuedFrames -= frames;
  inFlight = { sequence: ++sequence, at: Date.now() };
  send({ type: 'pcm', sessionId, sequence, pcm, frames, channels: CHANNELS, sampleRate: RATE });
}

function receive(pcm) {
  if (closed) return;
  if (!(pcm instanceof Uint8Array) || pcm.byteLength % (nativeChannels * 4) !== 0)
    return fail(new Error('O dispositivo enviou um bloco de áudio inválido.'));
  lastPacketAt = Date.now();
  const frames = pcm.byteLength / (nativeChannels * 4);
  for (let first = 0; first < frames; first += PACKET_FRAMES) {
    const count = Math.min(PACKET_FRAMES, frames - first);
    const packet = Buffer.allocUnsafe(count * 8);
    if (nativeChannels === 2) {
      Buffer.from(pcm.buffer, pcm.byteOffset + first * 8, count * 8).copy(packet);
    } else {
      for (let index = 0; index < count; index++) {
        const value = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).readFloatLE(
          (first + index) * 4,
        );
        packet.writeFloatLE(value, index * 8);
        packet.writeFloatLE(value, index * 8 + 4);
      }
    }
    while (queuedFrames + count > MAX_QUEUED_FRAMES && queue.length)
      queuedFrames -= queue.shift().byteLength / 8;
    queue.push(packet);
    queuedFrames += count;
  }
  flush();
}

process.on('message', (message) => {
  if (message?.type === 'stop') return finish();
  if (
    message?.type === 'ack' &&
    message.sessionId === sessionId &&
    message.sequence === inFlight?.sequence
  ) {
    inFlight = null;
    flush();
  }
});
process.on('disconnect', () => finish());

void (async () => {
  const { outputDevices, resolveOutputDevice } = await import('./system-audio-devices.js');
  rt = new RtAudio(RtAudioApi.WINDOWS_WASAPI);
  const devices = rt.getDevices();
  if (mode === '--list') {
    return send({ type: 'devices', devices: outputDevices(devices) }, () => finish());
  }
  if (mode !== '--capture' || !/^wasapi:[a-f0-9]{64}$/.test(deviceKey || '') || !sessionId)
    throw new Error('Pedido de captura de áudio inválido.');
  const selected = resolveOutputDevice(devices, deviceKey);
  nativeChannels = Math.min(2, selected.outputChannels);
  rt.openStream(
    null,
    { deviceId: selected.id, nChannels: nativeChannels, firstChannel: 0 },
    RtAudioFormat.RTAUDIO_FLOAT32,
    RATE,
    PACKET_FRAMES,
    'Clutch Capture',
    receive,
    null,
    0,
    (type, message) => {
      if (type > 1) fail(new Error(message));
    },
  );
  rt.start();
  send({
    type: 'started',
    sessionId,
    deviceKey,
    deviceName: selected.name,
    sampleRate: RATE,
    channels: CHANNELS,
  });
  healthTimer = setInterval(() => {
    const now = Date.now();
    if (inFlight && now - inFlight.at > 1000)
      return fail(new Error('A captura de áudio parou de responder. Inicie a captura novamente.'));
    if (now - lastPacketAt > 2000)
      fail(new Error('A saída de áudio foi interrompida ou desconectada.'));
  }, 250);
})().catch(fail);
