/** Replace capture APIs only in the explicitly requested synthetic worker test. */
export async function installSyntheticCapture() {
  const query = new URLSearchParams(window.location.search);
  if (query.get('capture-worker') !== '1' || query.get('synthetic-capture') !== '1')
    throw new Error('A captura sintética exige as duas opções explícitas de teste do worker.');
  if (window.clutchSyntheticCapture?.installed) return window.clutchSyntheticCapture;

  const sources = [];
  const requests = [];
  const startedAt = performance.now();

  function register(stream, type, release) {
    const entry = { stream, type, released: false, createdAt: performance.now() - startedAt };
    sources.push(entry);
    const check = () => {
      if (!entry.released && stream.getTracks().every((track) => track.readyState === 'ended')) {
        entry.released = true;
        entry.releasedAt = performance.now() - startedAt;
        release();
      }
    };
    for (const track of stream.getTracks()) {
      const originalStop = track.stop.bind(track);
      Object.defineProperty(track, 'stop', {
        configurable: true,
        value() {
          originalStop();
          check();
        },
      });
      track.addEventListener('ended', check, { once: true });
    }
    return stream;
  }

  function video(type) {
    const camera = type === 'camera';
    const canvas = document.createElement('canvas');
    canvas.width = camera ? 640 : 1920;
    canvas.height = camera ? 480 : 1080;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Não foi possível criar o vídeo sintético.');
    const createdAt = performance.now();
    const fps = camera ? 30 : 60;
    let timer;
    let released = false;
    const paint = () => {
      const elapsed = performance.now() - createdAt;
      if (camera) {
        context.fillStyle = '#e02828';
        context.fillRect(0, 0, 320, 480);
        context.fillStyle = '#2848e0';
        context.fillRect(320, 0, 320, 480);
        context.fillStyle = '#ffffff';
        context.fillRect(60 + ((elapsed / 2000) % 1) * 480, 312, 44, 24);
      } else {
        context.fillStyle = '#113a25';
        context.fillRect(0, 0, 1920, 1080);
        context.fillStyle = '#d9f68e';
        context.font = 'bold 48px sans-serif';
        context.fillText('CLUTCH / WORKER SINTÉTICO', 60, 100);
        context.font = '30px sans-serif';
        context.fillText(
          `${(elapsed / 1000).toFixed(1)} s · nenhuma captura de dispositivo real`,
          60,
          155,
        );
        // A decoded preview must retain this fine HUD-like detail. At 720p,
        // each three-pixel source bar is two pixels wide; a 216p thumbnail loses it.
        for (let index = 0; index < 32; index++) {
          context.fillStyle = index % 2 ? '#ffffff' : '#000000';
          context.fillRect(90 + index * 3, 270, 3, 36);
        }
        context.fillStyle = '#f8d84c';
        context.fillRect((elapsed / 5) % 1800, 450, 100, 100);
      }
    };
    paint();
    const stream = canvas.captureStream(fps);
    const period = 1000 / fps;
    let deadline = performance.now() + period;
    const tick = () => {
      if (released) return;
      paint();
      deadline += period;
      const now = performance.now();
      if (deadline <= now) deadline += (Math.floor((now - deadline) / period) + 1) * period;
      timer = setTimeout(tick, Math.max(1, Math.ceil(deadline - performance.now())));
    };
    timer = setTimeout(tick, Math.ceil(period));
    return register(stream, type, () => {
      released = true;
      clearTimeout(timer);
      canvas.width = canvas.height = 0;
    });
  }

  async function audio(type, frequency) {
    const context = new AudioContext({ sampleRate: 48000 });
    const destination = context.createMediaStreamDestination();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.value = 0.08;
    // Test tones are rendered into streams, never into the speaker destination.
    oscillator.connect(gain).connect(destination);
    const stream = register(destination.stream, type, () => {
      oscillator.stop();
      oscillator.disconnect();
      gain.disconnect();
      void context.close().catch(() => {});
    });
    try {
      oscillator.start();
      await context.resume();
      return stream;
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
  }

  const getDisplayMedia = async (constraints = {}) => {
    requests.push({
      api: 'display',
      constraints: structuredClone(constraints),
      at: performance.now() - startedAt,
    });
    const game = video('game');
    try {
      const system = constraints.audio ? await audio('system', 440) : null;
      return new MediaStream([...game.getVideoTracks(), ...(system?.getAudioTracks() || [])]);
    } catch (error) {
      game.getTracks().forEach((track) => track.stop());
      throw error;
    }
  };
  const getUserMedia = async (constraints = {}) => {
    if (constraints.video && !constraints.audio) {
      requests.push({ api: 'camera', at: performance.now() - startedAt });
      return video('camera');
    }
    if (constraints.audio && !constraints.video) {
      requests.push({ api: 'microphone', at: performance.now() - startedAt });
      return audio('microphone', 880);
    }
    throw new Error('A fixture sintética bloqueou uma solicitação de mídia inesperada.');
  };
  Object.defineProperties(navigator.mediaDevices, {
    getDisplayMedia: { configurable: true, value: getDisplayMedia },
    getUserMedia: { configurable: true, value: getUserMedia },
  });

  const fixture = {
    installed: true,
    getStatus() {
      const tracks = sources.flatMap((source) =>
        source.stream.getTracks().map((track) => ({
          source: source.type,
          kind: track.kind,
          readyState: track.readyState,
          width: track.getSettings().width,
          height: track.getSettings().height,
        })),
      );
      return {
        synthetic: true,
        hardwareRequests: 0,
        requests: [...requests],
        tracks,
        liveTracks: tracks.filter((track) => track.readyState === 'live').length,
        releasedSources: sources.filter((source) => source.released).length,
        sourceCount: sources.length,
      };
    },
    releaseAll() {
      sources.forEach((source) => source.stream.getTracks().forEach((track) => track.stop()));
    },
  };
  window.clutchSyntheticCapture = fixture;
  window.addEventListener('beforeunload', fixture.releaseAll, { once: true });
  return fixture;
}
