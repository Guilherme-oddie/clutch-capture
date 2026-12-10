import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecordingStream } from '../src/renderer/capture-pipeline.js';

function audioFixture(t) {
  const previous = { MediaStream: globalThis.MediaStream, AudioContext: globalThis.AudioContext };
  t.after(() => Object.assign(globalThis, previous));
  const timers = new Map();
  t.mock.method(globalThis, 'setInterval', (callback) => {
    const timer = {};
    timers.set(timer, callback);
    return timer;
  });
  t.mock.method(globalThis, 'clearInterval', (timer) => timers.delete(timer));
  class Track {
    readyState = 'live';
    constructor(kind) {
      this.kind = kind;
    }
    getSettings() {
      return { width: 640, height: 480 };
    }
    stop() {
      this.readyState = 'ended';
    }
  }
  globalThis.MediaStream = class {
    constructor(tracks = []) {
      this.tracks = [...tracks];
    }
    getTracks() {
      return this.tracks;
    }
    getVideoTracks() {
      return this.tracks.filter((track) => track.kind === 'video');
    }
    getAudioTracks() {
      return this.tracks.filter((track) => track.kind === 'audio');
    }
    addTrack(track) {
      this.tracks.push(track);
    }
  };
  const nodes = [],
    analysers = [];
  let reads = 0,
    closes = 0;
  const node = (type) => {
    const result = {
      type,
      connections: new Set(),
      gain: { value: 1 },
      connect(destination) {
        this.connections.add(destination);
        return destination;
      },
      disconnect(destination) {
        if (destination) this.connections.delete(destination);
        else this.connections.clear();
      },
    };
    nodes.push(result);
    return result;
  };
  globalThis.AudioContext = class {
    async resume() {}
    async close() {
      closes++;
    }
    createMediaStreamDestination() {
      return Object.assign(node('destination'), { stream: new MediaStream([new Track('audio')]) });
    }
    createDynamicsCompressor() {
      return Object.assign(
        node('compressor'),
        Object.fromEntries(
          ['threshold', 'knee', 'ratio', 'attack', 'release'].map((key) => [key, { value: 0 }]),
        ),
      );
    }
    createMediaStreamSource() {
      return node('source');
    }
    createGain() {
      return node('gain');
    }
    createAnalyser() {
      const analyser = Object.assign(node('analyser'), {
        fftSize: 2048,
        getFloatTimeDomainData(data) {
          reads++;
          data.fill(0);
          data[0] = 0.25;
        },
      });
      analysers.push(analyser);
      return analyser;
    }
  };
  return {
    timers,
    nodes,
    analysers,
    reads: () => reads,
    closes: () => closes,
    displayStream: new MediaStream([new Track('video'), new Track('audio')]),
    microphoneStream: new MediaStream([new Track('audio')]),
    settings: {
      videoResolution: '1080p',
      webcamEnabled: false,
      systemAudioEnabled: true,
      micEnabled: true,
    },
  };
}

test('hidden audio meters do no analysis while the recording mix stays connected', async (t) => {
  const f = audioFixture(t);
  const pipeline = await createRecordingStream({ ...f, audioMeteringEnabled: false });
  t.after(() => pipeline.stop());
  const mixedTrack = pipeline.stream.getAudioTracks()[0];
  const compressor = f.nodes.find((node) => node.type === 'compressor');
  const gains = f.nodes.filter((node) => node.type === 'gain');
  assert.equal(gains.length, 2);
  assert.ok(gains.every((gain) => gain.connections.has(compressor)));
  assert.equal(f.analysers.length, 0);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(pipeline.getStats().audio, { system: 0, microphone: 0 });
  assert.equal(f.reads(), 0);
  assert.equal(mixedTrack.readyState, 'live');

  pipeline.setAudioMeteringEnabled(true);
  assert.equal(f.analysers.length, 2);
  assert.equal(f.timers.size, 1);
  assert.ok(gains.every((gain) => gain.connections.has(compressor) && gain.connections.size === 2));
  assert.deepEqual(pipeline.getStats().audio, { system: 0.25, microphone: 0.25 });
  pipeline.setAudioMeteringEnabled(true);
  assert.equal(f.timers.size, 1, 'repeated visibility updates share one timer');

  pipeline.setAudioMeteringEnabled(false);
  const before = f.reads();
  assert.deepEqual(pipeline.getStats().audio, { system: 0, microphone: 0 });
  assert.equal(f.reads(), before, 'diagnostics do not reactivate hidden analysis');
  assert.equal(f.timers.size, 0);
  assert.ok(gains.every((gain) => gain.connections.size === 1 && gain.connections.has(compressor)));
  assert.equal(mixedTrack.readyState, 'live');

  pipeline.setAudioMeteringEnabled(true);
  assert.equal(f.analysers.length, 2, 'returning to the dashboard reuses analyser allocations');
  assert.equal(f.timers.size, 1);
  assert.deepEqual(pipeline.getStats().audio, { system: 0.25, microphone: 0.25 });
  await pipeline.stop();
  pipeline.setAudioMeteringEnabled(true);
  assert.equal(f.timers.size, 0);
  assert.equal(f.closes(), 1);
  assert.equal(mixedTrack.readyState, 'ended');
  assert.ok(f.displayStream.getTracks().every((track) => track.readyState === 'live'));
});

test('standalone pipelines retain metering by default and stop releases its timer', async (t) => {
  const f = audioFixture(t);
  const pipeline = await createRecordingStream(f);
  t.after(() => pipeline.stop());
  assert.equal(f.timers.size, 1);
  assert.deepEqual(pipeline.getStats().audio, { system: 0.25, microphone: 0.25 });
  await pipeline.stop();
  const before = f.reads();
  pipeline.getStats();
  assert.equal(f.reads(), before);
  assert.equal(f.timers.size, 0);
});

test('muted inputs never create a meter timer or an audio context', async (t) => {
  const f = audioFixture(t);
  const pipeline = await createRecordingStream({
    ...f,
    settings: { ...f.settings, systemAudioEnabled: false, micEnabled: false },
    audioMeteringEnabled: false,
  });
  t.after(() => pipeline.stop());
  pipeline.setAudioMeteringEnabled(true);
  assert.deepEqual(pipeline.getStats().audio, {});
  assert.equal(pipeline.stream.getAudioTracks().length, 0);
  assert.equal(f.nodes.length, 0);
  assert.equal(f.timers.size, 0);
});
