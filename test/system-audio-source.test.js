import test from 'node:test';
import assert from 'node:assert/strict';
import { createSystemAudioSource } from '../src/renderer/system-audio-source.js';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function fixture({ holdModule = false, holdStart = false } = {}) {
  const contexts = [],
    nodes = [],
    acks = [],
    stops = [],
    errors = [];
  let onPCM, onError, resolveModule, resolveStart;
  const moduleReady = new Promise((resolve) => {
    resolveModule = resolve;
  });
  const startReady = new Promise((resolve) => {
    resolveStart = resolve;
  });
  const track = {
    stops: 0,
    stop() {
      this.stops++;
    },
  };
  class Context {
    constructor(options) {
      this.sampleRate = options.sampleRate;
      this.closed = 0;
      this.audioWorklet = {
        addModule: async (url) => {
          this.moduleURL = url;
          if (holdModule) await moduleReady;
        },
      };
      contexts.push(this);
    }
    async resume() {}
    async close() {
      this.closed++;
    }
    createMediaStreamDestination() {
      return { stream: { getTracks: () => [track] } };
    }
  }
  class Node {
    constructor(_context, name, options) {
      this.name = name;
      this.options = options;
      this.sent = [];
      this.disconnected = 0;
      this.port = { postMessage: (value) => this.sent.push(value), close() {} };
      nodes.push(this);
    }
    connect(destination) {
      this.destination = destination;
    }
    disconnect() {
      this.disconnected++;
    }
  }
  const api = {
    onSystemAudioPCM(fn) {
      onPCM = fn;
      return () => {
        onPCM = null;
      };
    },
    onSystemAudioError(fn) {
      onError = fn;
      return () => {
        onError = null;
      };
    },
    async startSystemAudio() {
      if (holdStart) await startReady;
      return { sessionId: 'capture-one', deviceName: 'Headset', sampleRate: 48000, channels: 2 };
    },
    async stopSystemAudio(value) {
      stops.push(value);
    },
    async ackSystemAudio(value) {
      acks.push(value);
      return true;
    },
  };
  const packet = (sequence = 1) => ({
    sessionId: 'capture-one',
    sequence,
    pcm: new Uint8Array(7680),
    frames: 960,
    sampleRate: 48000,
    channels: 2,
  });
  const options = {
    api,
    deviceKey: 'chosen',
    onError: (error) => errors.push(error),
    AudioContextClass: Context,
    AudioWorkletNodeClass: Node,
  };
  return {
    contexts,
    nodes,
    acks,
    stops,
    errors,
    track,
    options,
    packet,
    emit: (packet) => onPCM?.(packet),
    error: (value) => onError?.(value),
    resolveModule,
    resolveStart,
  };
}

test('native PCM is acknowledged only after audio-thread acceptance and never played audibly', async () => {
  const f = fixture();
  const source = await createSystemAudioSource(f.options);
  assert.equal(source.deviceName, 'Headset');
  assert.equal(source.sampleRate, 48000);
  assert.equal(source.channels, 2);
  assert.match(f.contexts[0].moduleURL, /system-audio-worklet\.js\?no-inline$/);
  assert.equal(f.nodes[0].destination.stream, source.stream);
  f.emit(f.packet());
  assert.equal(f.nodes[0].sent.length, 1);
  assert.equal(f.acks.length, 0);
  f.nodes[0].port.onmessage({ data: { type: 'accepted', sessionId: 'capture-one', sequence: 1 } });
  await flush();
  assert.deepEqual(f.acks, [{ sessionId: 'capture-one', sequence: 1 }]);
  await source.stop();
  await source.stop();
  assert.equal(f.contexts[0].closed, 1);
  assert.equal(f.track.stops, 1);
  assert.equal(f.stops.length, 1);
  f.emit(f.packet(2));
  assert.equal(f.nodes[0].sent.length, 2, 'only the stop message was added');
});

test('late startup cancellation releases the context and native endpoint without exposing a stream', async () => {
  const f = fixture({ holdStart: true });
  const controller = new AbortController();
  const pending = createSystemAudioSource({ ...f.options, signal: controller.signal });
  await flush();
  controller.abort();
  f.resolveStart();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(f.contexts[0].closed, 1);
  assert.equal(f.track.stops, 1);
  assert.equal(f.stops.length, 1);
});

test('abort while loading worklet never starts native capture and closes the late context', async () => {
  const f = fixture({ holdModule: true });
  const controller = new AbortController();
  const pending = createSystemAudioSource({ ...f.options, signal: controller.signal });
  await flush();
  controller.abort();
  f.resolveModule();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(f.stops.length, 0);
  assert.equal(f.nodes.length, 0);
  assert.equal(f.contexts[0].closed, 1);
});

test('stale sessions are ignored; malformed packets and native/processor errors stop with an explicit error', async () => {
  for (const failure of ['packet', 'native', 'processor']) {
    const f = fixture();
    await createSystemAudioSource(f.options);
    f.emit({ ...f.packet(), sessionId: 'old' });
    assert.equal(f.nodes[0].sent.length, 0);
    if (failure === 'packet') f.emit({ ...f.packet(), pcm: new Uint8Array(7688), frames: 961 });
    if (failure === 'native')
      f.error({ sessionId: 'capture-one', message: 'Output disconnected.' });
    if (failure === 'processor') f.nodes[0].onprocessorerror();
    await flush();
    assert.equal(f.errors.length, 1);
    assert.equal(f.contexts[0].closed, 1);
    assert.equal(f.stops.length, 1);
  }
});
