import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  outputDevices,
  outputDeviceKey,
  resolveOutputDevice,
} from '../src/main/system-audio-devices.js';
import { createSystemAudioCapture } from '../src/main/system-audio-capture.js';
import { SystemAudioBuffer } from '../src/renderer/system-audio-worklet.js';
import { normalizeSettings } from '../src/core/settings.js';

const headset = {
  id: 130,
  name: 'Fones de ouvido (Headset)',
  outputChannels: 2,
  inputChannels: 0,
  isDefaultOutput: true,
  preferredSampleRate: 48000,
};
const speaker = {
  id: 129,
  name: 'Alto-falantes',
  outputChannels: 2,
  inputChannels: 0,
  preferredSampleRate: 48000,
};
const key = outputDeviceKey(headset);

function fixture({ stopTimeoutMs, killTimeoutMs, stopExits = true, killExits = true } = {}) {
  const children = [];
  const errors = [];
  const packets = [];
  const service = createSystemAudioCapture({
    platform: 'win32',
    stopTimeoutMs,
    killTimeoutMs,
    forkProcess(args) {
      const child = new EventEmitter();
      child.args = args;
      child.stderr = new EventEmitter();
      child.sent = [];
      child.exits = 0;
      child.killCalls = 0;
      child.send = (value, callback) => {
        child.sent.push(value);
        callback?.();
        if (value.type === 'stop' && stopExits) {
          child.exits++;
          child.emit('exit', 0);
        }
      };
      child.kill = () => {
        child.killCalls++;
        if (killExits) {
          child.exits++;
          child.emit('exit', 1);
        }
      };
      children.push(child);
      return child;
    },
  });
  async function begin() {
    const pending = service.start({
      deviceKey: key,
      onPCM: (packet) => packets.push(packet),
      onError: (error) => errors.push(error),
    });
    const child = children.at(-1);
    const sessionId = child.args[2];
    child.emit('message', {
      type: 'started',
      sessionId,
      deviceKey: key,
      deviceName: headset.name,
      sampleRate: 48000,
      channels: 2,
    });
    const state = await pending;
    return { child, sessionId, state };
  }
  return { service, children, errors, packets, begin };
}
function packet(sessionId, sequence = 1) {
  return {
    type: 'pcm',
    sessionId,
    sequence,
    pcm: new Uint8Array(960 * 8),
    frames: 960,
    sampleRate: 48000,
    channels: 2,
  };
}

test('output enumeration never lists microphones and identities survive numeric ID changes', () => {
  const mic = { id: 131, name: 'Microfone', inputChannels: 1, outputChannels: 0 };
  const outputs = outputDevices([headset, speaker, mic]);
  assert.equal(outputs.length, 2);
  assert.equal(outputs[0].isDefault, true);
  assert.equal(outputDeviceKey({ ...headset, id: 999 }), key);
  assert.equal(resolveOutputDevice([{ ...headset, id: 999 }, mic], key).id, 999);
  assert.throws(() => resolveOutputDevice([mic], key), /não está disponível/);
  assert.throws(() => resolveOutputDevice([headset, { ...headset, id: 999 }], key), /mesmo nome/);
  assert.equal(
    outputDevices([headset, { ...headset, id: 999 }]).every((d) => !d.available),
    true,
  );
});

test('chosen output settings reject arbitrary/native IDs and keep microphone preferences unchanged', () => {
  const valid = normalizeSettings({
    systemAudioDeviceKey: key,
    systemAudioDeviceName: headset.name,
    micDeviceId: 'my-mic',
    micVolume: 70,
  });
  assert.equal(valid.systemAudioDeviceKey, key);
  assert.equal(valid.systemAudioDeviceName, headset.name);
  assert.equal(valid.micDeviceId, 'my-mic');
  assert.equal(valid.micVolume, 70);
  const invalid = normalizeSettings({
    systemAudioDeviceKey: '130',
    systemAudioDeviceName: headset.name,
  });
  assert.equal(invalid.systemAudioDeviceKey, '');
  assert.equal(invalid.systemAudioDeviceName, '');
  assert.equal(
    normalizeSettings({ systemAudioDeviceKey: key, systemAudioDeviceName: 'x'.repeat(513) })
      .systemAudioDeviceName,
    '',
  );
});

test('device listing and capture live in owned helper processes without default-device mutation', async () => {
  const f = fixture();
  const listing = f.service.listOutputDevices();
  const listed = f.children[0];
  assert.deepEqual(listed.args, ['--list']);
  listed.emit('message', { type: 'devices', devices: outputDevices([headset, speaker]) });
  listed.emit('exit', 0);
  assert.equal((await listing)[0].key, key);
  const { child, state } = await f.begin();
  assert.equal(state.deviceName, headset.name);
  assert.equal(state.recording, true);
  assert.deepEqual(child.args.slice(0, 2), ['--capture', key]);
  await assert.rejects(f.service.start({ deviceKey: key }), /já está ativa/);
  await f.service.stop();
  assert.equal(child.exits, 1);
  assert.equal(f.service.getStatus().recording, false);
  await f.service.stop();
  assert.equal(child.exits, 1);
});

test('PCM requires matching session, increasing sequence and receiver acknowledgement', async () => {
  const f = fixture();
  const { child, sessionId } = await f.begin();
  child.emit('message', packet('old'));
  assert.equal(f.packets.length, 0);
  child.emit('message', packet(sessionId));
  assert.equal(f.packets.length, 1);
  assert.equal(f.service.ack({ sessionId: 'old', sequence: 1 }), false);
  assert.equal(f.service.ack({ sessionId, sequence: 2 }), false);
  assert.equal(f.service.ack({ sessionId, sequence: 1 }), true);
  assert.deepEqual(child.sent.at(-1), { type: 'ack', sessionId, sequence: 1 });
  child.emit('message', packet(sessionId, 2));
  assert.equal(f.packets.length, 2);
  f.service.ack({ sessionId, sequence: 2 });
  child.emit('message', packet(sessionId, 1));
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0].message, /bloco de áudio inválido/);
  await f.service.stop();
});

test('another in-flight block, oversized data and driver failure stop the owned endpoint', async () => {
  for (const failure of ['concurrent', 'oversize', 'driver']) {
    const f = fixture();
    const { child, sessionId } = await f.begin();
    if (failure === 'concurrent') {
      child.emit('message', packet(sessionId));
      child.emit('message', packet(sessionId, 2));
    }
    if (failure === 'oversize')
      child.emit('message', { ...packet(sessionId), pcm: new Uint8Array(7688), frames: 961 });
    if (failure === 'driver')
      child.emit('message', { type: 'error', sessionId, message: 'Saída desconectada.' });
    assert.equal(f.errors.length, 1);
    await f.service.stop();
    assert.equal(child.exits, 1);
  }
});

test('helper crash fails capture and a cancelled startup cannot later become active', async () => {
  const f = fixture();
  const { child } = await f.begin();
  child.emit('exit', 1);
  assert.equal(f.errors.length, 1);
  await f.service.stop();
  assert.equal(f.service.getStatus().recording, false);
  const pending = f.service.start({ deviceKey: key });
  const cancelled = f.children.at(-1);
  const rejected = assert.rejects(pending, /cancelado/);
  await f.service.stop();
  await rejected;
  cancelled.emit('message', {
    type: 'started',
    sessionId: cancelled.args[2],
    deviceKey: key,
    deviceName: 'late',
    sampleRate: 48000,
    channels: 2,
  });
  assert.equal(f.service.getStatus().recording, false);
});

test('hard kill does not release ownership or resolve stop before the delayed exit', async () => {
  const f = fixture({ stopExits: false, killExits: false, stopTimeoutMs: 5, killTimeoutMs: 1000 });
  const { child, sessionId } = await f.begin();
  let completed = false;
  const stopping = f.service.stop();
  stopping.then(() => {
    completed = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(child.killCalls, 1);
  assert.equal(completed, false);
  assert.equal(f.service.getStatus().sessionId, sessionId);
  await assert.rejects(f.service.start({ deviceKey: key }), /sendo finalizada/);
  child.emit('exit', 1);
  await stopping;
  assert.equal(completed, true);
  assert.equal(f.service.getStatus().sessionId, '');
});

test('unconfirmed hard kill rejects stop and keeps restart blocked until an eventual exit', async () => {
  const f = fixture({ stopExits: false, killExits: false, stopTimeoutMs: 5, killTimeoutMs: 5 });
  const { child, sessionId } = await f.begin();
  await assert.rejects(f.service.stop(), /confirmar o encerramento/);
  assert.equal(child.killCalls, 1);
  assert.equal(f.service.getStatus().sessionId, sessionId);
  assert.equal(f.service.ack({ sessionId, sequence: 1 }), false);
  await assert.rejects(f.service.start({ deviceKey: key }), /sendo finalizada/);
  child.emit('exit', 1);
  assert.equal(f.service.getStatus().sessionId, '');
  await f.service.stop();
});

test('audio ring keeps stereo order through wrapping, applies finite-sample guard and zeros underruns', () => {
  const ring = new SystemAudioBuffer({ maxFrames: 4, prefillFrames: 0 });
  ring.push(new Float32Array([1, -1, 2, -2, 3, -3]));
  const first = [new Float32Array(2), new Float32Array(2)];
  ring.read(first);
  assert.deepEqual([...first[0]], [1, 2]);
  assert.deepEqual([...first[1]], [-1, -2]);
  ring.push(new Float32Array([4, -4, 5, -5]));
  const rest = [new Float32Array(4), new Float32Array(4)];
  ring.read(rest);
  assert.deepEqual([...rest[0]], [3, 4, 5, 0]);
  assert.deepEqual([...rest[1]], [-3, -4, -5, 0]);
  assert.equal(ring.underrunFrames, 1);
  ring.push(new Float32Array([NaN, Infinity]));
  ring.read(first);
  assert.deepEqual([...first[0]], [0, 0]);
});

test('ring retains at most 200 ms and drops oldest data instead of growing latency', () => {
  const ring = new SystemAudioBuffer();
  for (let packet = 0; packet < 100; packet++) {
    const data = new Float32Array(1920);
    data.fill(packet);
    ring.push(data);
  }
  assert.equal(ring.frames, 9600);
  assert.equal(ring.data.length, 19200);
  assert.equal(ring.droppedFrames, 86400);
  const out = [new Float32Array(1), new Float32Array(1)];
  ring.read(out);
  assert.equal(out[0][0], 90);
  assert.equal(ring.push(new Float32Array(1922)), false);
  assert.equal(ring.frames, 9599);
});

test('40 ms preroll absorbs 20 ms packets across 128-frame audio render quanta', () => {
  const ring = new SystemAudioBuffer();
  const out = [new Float32Array(128), new Float32Array(128)];
  let nextPacket = 0;
  let rendered = 0;
  let value = 0;
  for (let quantum = 0; quantum < 750; quantum++) {
    while (nextPacket <= rendered) {
      const data = new Float32Array(1920);
      data.fill(++value);
      ring.push(data);
      nextPacket += 960;
    }
    ring.read(out);
    rendered += 128;
  }
  assert.equal(ring.underrunFrames, 0);
  assert.equal(ring.droppedFrames, 0);
  assert.ok(ring.frames <= 1920);
});
