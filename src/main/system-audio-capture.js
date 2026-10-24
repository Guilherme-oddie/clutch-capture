import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  SYSTEM_AUDIO_CHANNELS,
  SYSTEM_AUDIO_DEVICE_KEY,
  SYSTEM_AUDIO_MAX_PACKET_BYTES,
  SYSTEM_AUDIO_SAMPLE_RATE,
} from '../core/system-audio.js';

const helperPath = fileURLToPath(new URL('./system-audio-helper.cjs', import.meta.url));

function nativeProcess(args) {
  return fork(helperPath, args, {
    execPath: process.execPath,
    execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
}

/** Own a selected render-endpoint loopback process and one acknowledged PCM packet. */
export function createSystemAudioCapture({
  forkProcess = nativeProcess,
  platform = process.platform,
  stopTimeoutMs = 3000,
  killTimeoutMs = 1000,
} = {}) {
  let active = null;

  const assertWindows = () => {
    if (platform !== 'win32')
      throw new Error('A seleção da saída de áudio está disponível no Windows.');
  };
  const getStatus = () => ({
    recording: Boolean(active?.ready && !active.stopping),
    sessionId: active?.sessionId || '',
    deviceKey: active?.deviceKey || '',
    deviceName: active?.deviceName || '',
  });

  async function listOutputDevices() {
    assertWindows();
    return new Promise((resolve, reject) => {
      let child;
      let settled = false;
      let timer;
      const finish = (error, devices) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          child?.kill();
          reject(error);
        } else resolve(devices);
      };
      try {
        child = forkProcess(['--list']);
        child.stderr?.on('data', () => {});
        child.once('error', () => finish(new Error('Não foi possível listar as saídas de áudio.')));
        child.once('exit', () => {
          if (!settled)
            finish(new Error('O processo de áudio encerrou antes de listar as saídas.'));
        });
        child.on('message', (message) => {
          if (message?.type === 'devices' && Array.isArray(message.devices)) {
            const devices = message.devices.filter(
              (device) =>
                SYSTEM_AUDIO_DEVICE_KEY.test(device?.key || '') &&
                typeof device.name === 'string' &&
                device.name.length <= 512 &&
                Number.isInteger(device.channels) &&
                device.channels > 0,
            );
            finish(null, devices);
          } else if (message?.type === 'error') {
            finish(
              new Error(String(message.message || 'Não foi possível listar as saídas de áudio.')),
            );
          }
        });
        timer = setTimeout(
          () => finish(new Error('A busca de saídas de áudio demorou demais.')),
          5000,
        );
      } catch {
        finish(new Error('Não foi possível abrir o processo de áudio.'));
      }
    });
  }

  function stop() {
    const entry = active;
    if (!entry) return Promise.resolve();
    if (entry.stopPromise) return entry.stopPromise;
    entry.stopping = true;
    clearTimeout(entry.startTimer);
    clearTimeout(entry.ackTimer);
    if (!entry.ready) entry.rejectStart(new Error('O início da captura de áudio foi cancelado.'));
    entry.stopPromise = new Promise((resolve, reject) => {
      let settled = false;
      let killRequested = false;
      const done = () => {
        clearTimeout(entry.killTimer);
        clearTimeout(entry.confirmTimer);
        // This is invoked only after a confirmed exit, even when a previous
        // confirmation timeout already rejected the stop request.
        if (active === entry) active = null;
        settled = true;
        resolve();
      };
      if (entry.exited) return done();
      entry.child.once('exit', done);
      const kill = () => {
        if (entry.exited) return done();
        if (killRequested) return;
        killRequested = true;
        clearTimeout(entry.killTimer);
        try {
          entry.child.kill();
        } catch {}
        if (!entry.exited) {
          entry.confirmTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            // Keep active/stopping and the exit listener: restart remains
            // blocked until this exact process actually exits.
            reject(new Error('Não foi possível confirmar o encerramento do processo de áudio.'));
          }, killTimeoutMs);
        }
      };
      entry.killTimer = setTimeout(kill, stopTimeoutMs);
      try {
        entry.child.send({ type: 'stop' }, (error) => {
          if (error) kill();
        });
      } catch {
        kill();
      }
    });
    return entry.stopPromise;
  }

  async function start({ deviceKey, onPCM = () => {}, onError = () => {} } = {}) {
    assertWindows();
    if (!SYSTEM_AUDIO_DEVICE_KEY.test(deviceKey || ''))
      throw new Error('Selecione uma saída de áudio válida.');
    if (active) throw new Error('Uma captura de áudio já está ativa ou sendo finalizada.');
    const entry = {
      sessionId: randomUUID(),
      deviceKey,
      ready: false,
      stopping: false,
      exited: false,
      flight: null,
      lastSequence: 0,
    };
    let resolveStart;
    let rejectStart;
    const started = new Promise((resolve, reject) => {
      resolveStart = resolve;
      rejectStart = reject;
    });
    entry.rejectStart = rejectStart;
    active = entry;
    const fail = (error) => {
      if (active !== entry || entry.stopping) return;
      if (!entry.ready) rejectStart(error);
      else {
        try {
          onError(error);
        } catch {}
      }
      void stop().catch(() => {});
    };
    try {
      entry.child = forkProcess(['--capture', deviceKey, entry.sessionId]);
      entry.child.stderr?.on('data', () => {});
      entry.child.on('error', () => fail(new Error('O processo de áudio não pôde continuar.')));
      entry.child.once('exit', () => {
        entry.exited = true;
        clearTimeout(entry.startTimer);
        clearTimeout(entry.ackTimer);
        if (!entry.stopping)
          fail(new Error('A captura da saída de áudio foi encerrada inesperadamente.'));
      });
      entry.child.on('message', (message) => {
        if (entry.stopping || active !== entry || message?.sessionId !== entry.sessionId) return;
        if (message.type === 'started') {
          if (entry.ready) return;
          if (
            message.deviceKey !== deviceKey ||
            typeof message.deviceName !== 'string' ||
            message.sampleRate !== SYSTEM_AUDIO_SAMPLE_RATE ||
            message.channels !== SYSTEM_AUDIO_CHANNELS
          )
            return fail(new Error('O dispositivo não iniciou no formato de áudio esperado.'));
          entry.ready = true;
          entry.deviceName = message.deviceName;
          clearTimeout(entry.startTimer);
          resolveStart({
            ...getStatus(),
            sampleRate: SYSTEM_AUDIO_SAMPLE_RATE,
            channels: SYSTEM_AUDIO_CHANNELS,
          });
        } else if (message.type === 'pcm') {
          if (
            !entry.ready ||
            entry.flight !== null ||
            !(message.pcm instanceof Uint8Array) ||
            !message.pcm.byteLength ||
            message.pcm.byteLength > SYSTEM_AUDIO_MAX_PACKET_BYTES ||
            message.pcm.byteLength % 8 !== 0 ||
            message.frames !== message.pcm.byteLength / 8 ||
            message.sampleRate !== SYSTEM_AUDIO_SAMPLE_RATE ||
            message.channels !== SYSTEM_AUDIO_CHANNELS ||
            !Number.isSafeInteger(message.sequence) ||
            message.sequence <= entry.lastSequence
          )
            return fail(new Error('O dispositivo enviou um bloco de áudio inválido.'));
          entry.flight = message.sequence;
          entry.lastSequence = message.sequence;
          entry.ackTimer = setTimeout(
            () => fail(new Error('A gravação não confirmou o bloco de áudio a tempo.')),
            1250,
          );
          try {
            onPCM(message);
          } catch {
            fail(new Error('Não foi possível entregar o áudio à gravação.'));
          }
        } else if (message.type === 'error') {
          fail(new Error(String(message.message || 'A saída de áudio foi interrompida.')));
        }
      });
      entry.startTimer = setTimeout(
        () => fail(new Error('O dispositivo demorou demais para iniciar o áudio.')),
        5000,
      );
    } catch {
      active = null;
      rejectStart(new Error('Não foi possível abrir o processo de áudio.'));
    }
    return started;
  }

  function ack({ sessionId, sequence } = {}) {
    const entry = active;
    if (!entry || entry.stopping || entry.sessionId !== sessionId || entry.flight !== sequence)
      return false;
    clearTimeout(entry.ackTimer);
    entry.flight = null;
    try {
      entry.child.send({ type: 'ack', sessionId, sequence });
      return true;
    } catch {
      return false;
    }
  }

  return { listOutputDevices, start, stop, ack, getStatus };
}
