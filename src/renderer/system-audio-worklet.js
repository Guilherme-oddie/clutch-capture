/** Fixed 200 ms interleaved stereo ring; no per-render allocation or unbounded array. */
export class SystemAudioBuffer {
  constructor({ sampleRate = 48000, channels = 2, maxFrames = 9600, prefillFrames = 1920 } = {}) {
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.maxFrames = maxFrames;
    this.prefillFrames = Math.min(prefillFrames, maxFrames);
    this.data = new Float32Array(maxFrames * channels);
    this.readAt = 0;
    this.writeAt = 0;
    this.frames = 0;
    this.primed = false;
    this.droppedFrames = 0;
    this.underrunFrames = 0;
  }

  push(pcm) {
    if (
      !(pcm instanceof Float32Array) ||
      !pcm.length ||
      pcm.length % this.channels ||
      pcm.length > 1920
    )
      return false;
    const count = pcm.length / this.channels;
    const drop = Math.max(0, this.frames + count - this.maxFrames);
    this.readAt = (this.readAt + drop) % this.maxFrames;
    this.frames -= drop;
    this.droppedFrames += drop;
    for (let frame = 0; frame < count; frame++) {
      for (let channel = 0; channel < this.channels; channel++) {
        const value = pcm[frame * this.channels + channel];
        this.data[this.writeAt * this.channels + channel] = Number.isFinite(value) ? value : 0;
      }
      this.writeAt = (this.writeAt + 1) % this.maxFrames;
    }
    this.frames += count;
    return true;
  }

  read(outputs) {
    const count = outputs[0]?.length || 0;
    for (const channel of outputs) channel.fill(0);
    if (!this.primed && this.frames < this.prefillFrames) return;
    this.primed = true;
    const available = Math.min(count, this.frames);
    for (let frame = 0; frame < available; frame++) {
      for (let channel = 0; channel < outputs.length; channel++)
        outputs[channel][frame] =
          this.data[this.readAt * this.channels + Math.min(channel, this.channels - 1)];
      this.readAt = (this.readAt + 1) % this.maxFrames;
    }
    this.frames -= available;
    if (available < count) {
      this.underrunFrames += count - available;
      this.primed = false;
    }
  }
}

const ProcessorBase = globalThis.AudioWorkletProcessor || class {};
class SystemAudioProcessor extends ProcessorBase {
  constructor() {
    super();
    this.buffer = new SystemAudioBuffer();
    this.closed = false;
    this.port.onmessage = ({ data }) => {
      if (data?.type === 'stop') {
        this.closed = true;
        return;
      }
      if (data?.type !== 'pcm' || this.closed) return;
      if (!this.buffer.push(data.pcm)) {
        this.port.postMessage({
          type: 'error',
          message: 'O áudio recebido está em um formato inválido.',
        });
        return;
      }
      // ACK only after PCM entered the bounded audio-thread buffer.
      this.port.postMessage({
        type: 'accepted',
        sessionId: data.sessionId,
        sequence: data.sequence,
      });
    };
  }
  process(_inputs, outputs) {
    if (this.closed) return false;
    if (outputs[0]) this.buffer.read(outputs[0]);
    return true;
  }
}
if (typeof globalThis.registerProcessor === 'function')
  globalThis.registerProcessor('clutch-system-audio', SystemAudioProcessor);
