import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebGLCompositor, getWebGLGeometry } from '../src/renderer/webgl-compositor.js';

function fixture({ compile = true, glAvailable = true, webgl2 = true, subImage = true } = {}) {
  const calls = {
    textures: [],
    deletedTextures: [],
    uploads: [],
    allocations: [],
    updates: [],
    draws: 0,
    shaders: [],
    deletedShaders: [],
    buffers: [],
    deletedBuffers: [],
    programs: [],
    deletedPrograms: [],
    uniforms: {},
    lost: 0,
    syncs: [],
    deletedSyncs: [],
    waits: [],
    flushes: 0,
  };
  const constants = Object.fromEntries(
    [
      'VERTEX_SHADER',
      'FRAGMENT_SHADER',
      'COMPILE_STATUS',
      'LINK_STATUS',
      'ARRAY_BUFFER',
      'STATIC_DRAW',
      'FLOAT',
      'UNPACK_FLIP_Y_WEBGL',
      'TEXTURE0',
      'TEXTURE_2D',
      'TEXTURE_MIN_FILTER',
      'TEXTURE_MAG_FILTER',
      'TEXTURE_WRAP_S',
      'TEXTURE_WRAP_T',
      'LINEAR',
      'CLAMP_TO_EDGE',
      'RGBA',
      'UNSIGNED_BYTE',
      'TRIANGLE_STRIP',
      'SYNC_GPU_COMMANDS_COMPLETE',
      'ALREADY_SIGNALED',
      'CONDITION_SATISFIED',
      'TIMEOUT_EXPIRED',
      'WAIT_FAILED',
    ].map((name, index) => [name, index + 1]),
  );
  const gl = {
    ...constants,
    NO_ERROR: 0,
    createTexture: () => {
      const texture = {};
      calls.textures.push(texture);
      return texture;
    },
    deleteTexture: (value) => calls.deletedTextures.push(value),
    createShader: () => {
      const shader = {};
      calls.shaders.push(shader);
      return shader;
    },
    deleteShader: (value) => calls.deletedShaders.push(value),
    createProgram: () => {
      const program = {};
      calls.programs.push(program);
      return program;
    },
    deleteProgram: (value) => calls.deletedPrograms.push(value),
    createBuffer: () => {
      const buffer = {};
      calls.buffers.push(buffer);
      return buffer;
    },
    deleteBuffer: (value) => calls.deletedBuffers.push(value),
    getShaderParameter: () => compile,
    getShaderInfoLog: () => 'synthetic shader error',
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    getAttribLocation: () => 0,
    getUniformLocation: (_program, name) => name,
    uniform1i: (name, value) => {
      calls.uniforms[name] = value;
    },
    uniform1f: (name, value) => {
      calls.uniforms[name] = value;
    },
    uniform2f: (name, ...value) => {
      calls.uniforms[name] = value;
    },
    uniform4f: (name, ...value) => {
      calls.uniforms[name] = value;
    },
    texImage2D: (...args) => {
      calls.allocations.push(args.at(-1));
      calls.uploads.push(args.at(-1));
    },
    drawArrays: () => {
      calls.draws++;
    },
    getError: () => 0,
    fenceSync: (condition, flags) => {
      assert.equal(condition, constants.SYNC_GPU_COMMANDS_COMPLETE);
      assert.equal(flags, 0);
      const sync = {};
      calls.syncs.push(sync);
      return sync;
    },
    clientWaitSync: (...args) => {
      calls.waits.push(args);
      return gl.syncStatuses?.get(args[0]) ?? gl.waitStatus ?? constants.ALREADY_SIGNALED;
    },
    deleteSync: (sync) => calls.deletedSyncs.push(sync),
    flush: () => calls.flushes++,
    getExtension: () => ({
      loseContext: () => {
        calls.lost++;
      },
    }),
  };
  if (subImage)
    gl.texSubImage2D = (...args) => {
      calls.updates.push(args.at(-1));
      calls.uploads.push(args.at(-1));
    };
  for (const name of [
    'shaderSource',
    'compileShader',
    'attachShader',
    'linkProgram',
    'useProgram',
    'bindBuffer',
    'bufferData',
    'enableVertexAttribArray',
    'vertexAttribPointer',
    'pixelStorei',
    'activeTexture',
    'bindTexture',
    'texParameteri',
    'viewport',
  ])
    gl[name] = () => {};
  let outputStopped = 0;
  const outputTrack = {
    stop: () => {
      outputStopped++;
    },
  };
  class Canvas extends EventTarget {
    width = 0;
    height = 0;
    getContext(kind) {
      if (!glAvailable || (kind === 'webgl2' && !webgl2)) return null;
      return gl;
    }
    captureStream(fps) {
      this.fps = fps;
      return { getVideoTracks: () => [outputTrack], getTracks: () => [outputTrack] };
    }
  }
  const canvas = new Canvas();
  const gameStream = {},
    cameraStream = {};
  const makeSource = (width, height) => {
    let stopped = false;
    const state = {
      width,
      height,
      frame: { timestamp: 0, displayWidth: width, displayHeight: height },
      stops: 0,
      mode: 'track-processor',
    };
    state.getFrame = () => state.frame;
    state.getStats = () => ({ fps: 30, frames: 5, mediaTime: 0.1, maxGapMs: 35, mode: state.mode });
    state.stop = () => {
      if (!stopped) {
        stopped = true;
        state.stops++;
      }
    };
    return state;
  };
  const game = makeSource(2560, 1440),
    camera = makeSource(640, 480);
  let at = 0;
  let taskId = 0;
  const scheduled = new Map();
  const dependencies = {
    createCanvas: () => canvas,
    createFrameSource: async ({ stream }) => (stream === gameStream ? game : camera),
    now: () => at,
    schedule: (callback) => {
      const id = ++taskId;
      scheduled.set(id, callback);
      return id;
    },
    cancel: (id) => scheduled.delete(id),
  };
  return {
    calls,
    gl,
    canvas,
    game,
    camera,
    gameStream,
    cameraStream,
    dependencies,
    get outputStopped() {
      return outputStopped;
    },
    get pendingTimers() {
      return scheduled.size;
    },
    step: () => {
      const [id, callback] = scheduled.entries().next().value;
      scheduled.delete(id);
      at += 17;
      callback();
    },
  };
}

test('WebGL geometry shares the bounded 1080p layout and centered 16:9 camera crop', () => {
  const geometry = getWebGLGeometry({
    gameWidth: 2560,
    gameHeight: 1440,
    cameraWidth: 640,
    cameraHeight: 480,
    position: 'top-left',
    size: 22,
  });
  assert.equal(geometry.width, 1920);
  assert.equal(geometry.height, 1080);
  assert.equal(geometry.box.x, 24);
  assert.equal(geometry.box.y, 24);
  assert.equal(geometry.box.width / geometry.box.height, 16 / 9);
  assert.deepEqual(geometry.crop, [0, 0.125, 1, 0.75]);
});

test('only two textures are allocated and unchanged frames are not uploaded again', async () => {
  const state = fixture();
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream, fps: 60, mirror: true },
    state.dependencies,
  );
  try {
    assert.equal(state.calls.textures.length, 2);
    assert.equal(state.calls.uploads.length, 2);
    assert.equal(state.canvas.width, 1920);
    assert.equal(state.canvas.height, 1080);
    assert.equal(state.canvas.fps, 60);
    assert.equal(state.calls.uniforms.u_mirror, 1);
    assert.deepEqual(state.calls.uniforms.u_crop, [0, 0.125, 1, 0.75]);
    state.step();
    state.step();
    assert.equal(state.calls.uploads.length, 2);
    state.camera.frame = { timestamp: 33_333, displayWidth: 640, displayHeight: 480 };
    state.step();
    assert.equal(state.calls.uploads.length, 3);
    assert.equal(state.calls.allocations.length, 2);
    assert.equal(state.calls.updates.length, 1);
    assert.deepEqual(compositor.getStats().textureUploads, { game: 1, camera: 2 });
    assert.equal(state.calls.draws, 2);
    assert.equal(compositor.getStats().unchangedFrames, 2);
    assert.equal(compositor.getStats().compositor, 'webgl');
  } finally {
    compositor.stop();
  }
  compositor.stop();
  assert.equal(state.game.stops, 1);
  assert.equal(state.camera.stops, 1);
  assert.equal(state.outputStopped, 1);
  assert.equal(state.pendingTimers, 0);
  assert.equal(state.calls.deletedTextures.length, 2);
  assert.equal(state.calls.deletedBuffers.length, 1);
  assert.equal(state.calls.deletedPrograms.length, 1);
  assert.equal(state.calls.deletedShaders.length, 2);
  assert.equal(state.calls.lost, 1);
  assert.equal(state.calls.deletedSyncs.length, state.calls.syncs.length);
  assert.equal(state.canvas.width, 0);
});

test('720p output downsizes an oversized source and keeps the camera within the recorded image', async () => {
  const state = fixture();
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream, videoResolution: '720p' },
    state.dependencies,
  );
  try {
    assert.equal(state.canvas.width, 1280);
    assert.equal(state.canvas.height, 720);
    const [x, y, width, height] = state.calls.uniforms.u_box;
    assert.ok(x >= 0 && y >= 0 && x + width <= 1280 && y + height <= 720);
    assert.deepEqual(state.calls.uniforms.u_resolution, [1280, 720]);
    assert.equal(state.calls.uniforms.u_hasCamera, 1);
  } finally {
    compositor.stop();
  }
});

test('720p resizing without a camera opens only the game source and avoids repeated draws', async () => {
  const state = fixture();
  state.dependencies.createFrameSource = async ({ stream }) => {
    assert.equal(stream, state.gameStream);
    return state.game;
  };
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, videoResolution: '720p' },
    state.dependencies,
  );
  try {
    assert.equal(state.canvas.width, 1280);
    assert.equal(state.canvas.height, 720);
    assert.equal(state.calls.uniforms.u_hasCamera, 0);
    assert.equal(state.calls.draws, 1);
    state.step();
    assert.equal(state.calls.draws, 1);
    state.game.frame = { timestamp: 33_333 };
    state.step();
    assert.equal(state.calls.draws, 2);
    assert.equal(compositor.getStats().cameraFrames, 0);
    assert.equal(state.camera.stops, 0);
  } finally {
    compositor.stop();
  }
  assert.equal(state.game.stops, 1);
  assert.equal(state.camera.stops, 0);
});

test('texture storage is reallocated only when that source resolution changes', async () => {
  const state = fixture();
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream },
    state.dependencies,
  );
  try {
    state.camera.frame = { timestamp: 33_333, displayWidth: 640, displayHeight: 480 };
    state.step();
    assert.equal(state.calls.allocations.length, 2);
    assert.equal(state.calls.updates.length, 1);
    state.camera.width = 320;
    state.camera.height = 240;
    state.camera.frame = { timestamp: 66_666, displayWidth: 320, displayHeight: 240 };
    state.step();
    assert.equal(state.calls.allocations.length, 3);
    assert.equal(state.calls.updates.length, 1);
    assert.equal(state.calls.textures.length, 2);
    state.camera.frame = { timestamp: 99_999, displayWidth: 320, displayHeight: 240 };
    state.step();
    assert.equal(state.calls.allocations.length, 3);
    assert.equal(state.calls.updates.length, 2);
  } finally {
    compositor.stop();
  }
});

test('a 30 FPS source does not submit duplicate 1080p work on a 60 FPS recording timer', async () => {
  const state = fixture();
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream, fps: 60 },
    state.dependencies,
  );
  try {
    for (let tick = 1; tick <= 60; tick++) {
      if (tick % 2 === 0) state.game.frame = { timestamp: tick * 16_667 };
      state.step();
    }
    assert.equal(state.calls.draws, 31);
    assert.equal(state.calls.flushes, 31);
    assert.equal(state.calls.uploads.length, 32);
    assert.equal(compositor.getStats().unchangedFrames, 30);
    // Camera motion still updates the recording even while the game is paused.
    state.camera.frame = { timestamp: 1_033_333 };
    state.step();
    assert.equal(state.calls.draws, 32);
    assert.equal(state.calls.uploads.length, 33);
    assert.equal(state.calls.allocations.length, 2);
  } finally {
    compositor.stop();
  }
});

test('an implementation without texSubImage2D keeps two texture objects', async () => {
  const state = fixture({ subImage: false });
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream },
    state.dependencies,
  );
  try {
    state.camera.frame = { timestamp: 33_333, displayWidth: 640, displayHeight: 480 };
    state.step();
    assert.equal(state.calls.allocations.length, 3);
    assert.equal(state.calls.updates.length, 0);
    assert.equal(state.calls.textures.length, 2);
  } finally {
    compositor.stop();
  }
});

test('a video-element fallback refreshes a reused object when its media time changes', async () => {
  const state = fixture({ webgl2: false });
  delete state.camera.frame.timestamp;
  state.camera.frame.currentTime = 0;
  state.camera.mode = 'video-element';
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream, mirror: false },
    state.dependencies,
  );
  try {
    state.step();
    assert.equal(state.calls.uploads.length, 2);
    state.camera.frame.currentTime = 1 / 30;
    state.step();
    assert.equal(state.calls.uploads.length, 3);
    assert.equal(state.calls.uniforms.u_mirror, 0);
    assert.equal(compositor.getStats().frameTracking.camera, 'video-element');
    assert.equal(state.calls.syncs.length, 0);
    assert.equal(state.calls.flushes, state.calls.draws);
  } finally {
    compositor.stop();
  }
});

test('context loss releases both sources, its output, textures and timer and reports once', async () => {
  const state = fixture();
  const errors = [];
  const compositor = await createWebGLCompositor(
    {
      gameStream: state.gameStream,
      cameraStream: state.cameraStream,
      onError: (error) => errors.push(error.message),
    },
    state.dependencies,
  );
  state.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  state.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  assert.equal(errors.length, 1);
  assert.match(compositor.getStats().sourceError, /WebGL/);
  assert.equal(state.game.stops, 1);
  assert.equal(state.camera.stops, 1);
  assert.equal(state.outputStopped, 1);
  assert.equal(state.pendingTimers, 0);
  assert.equal(state.calls.deletedTextures.length, 2);
  assert.equal(state.calls.deletedSyncs.length, state.calls.syncs.length);
});

test('an occupied GPU keeps two frames pending and skips uploads without blocking the worker', async () => {
  const state = fixture();
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream },
    state.dependencies,
  );
  try {
    state.gl.waitStatus = state.gl.TIMEOUT_EXPIRED;
    for (let index = 1; index <= 100; index++) {
      state.game.frame = { timestamp: index * 16_667, displayWidth: 2560, displayHeight: 1440 };
      state.camera.frame = { timestamp: index * 16_667, displayWidth: 640, displayHeight: 480 };
      state.step();
    }
    assert.equal(state.calls.draws, 2);
    assert.equal(state.calls.uploads.length, 4);
    assert.equal(state.calls.syncs.length, 2);
    assert.equal(state.calls.flushes, 2);
    assert.equal(state.calls.deletedSyncs.length, 0);
    assert.equal(compositor.getStats().gpuBusyFrames, 99);
    assert.equal(compositor.getStats().gpuFencePending, true);
    assert.equal(compositor.getStats().gpuPendingFrames, 2);
    assert.ok(state.calls.waits.every((args) => args[1] === 0 && args[2] === 0));
    state.gl.waitStatus = state.gl.CONDITION_SATISFIED;
    state.step();
    assert.equal(state.calls.draws, 3);
    assert.equal(state.calls.uploads.length, 6);
    assert.equal(state.calls.syncs.length, 3);
    assert.equal(state.calls.deletedSyncs.length, 2);
    assert.equal(state.calls.flushes, 3);
    assert.equal(compositor.getStats().gpuPendingFrames, 1);
  } finally {
    compositor.stop();
  }
  assert.equal(state.calls.deletedSyncs.length, 3);
});

test('GPU fences drain in FIFO order and stopping releases both outstanding slots', async () => {
  const state = fixture();
  const compositor = await createWebGLCompositor(
    { gameStream: state.gameStream, cameraStream: state.cameraStream },
    state.dependencies,
  );
  state.gl.waitStatus = state.gl.TIMEOUT_EXPIRED;
  state.game.frame = { timestamp: 16_667 };
  state.step();
  const [first, second] = state.calls.syncs;
  state.gl.syncStatuses = new Map([
    [first, state.gl.TIMEOUT_EXPIRED],
    [second, state.gl.CONDITION_SATISFIED],
  ]);
  const checks = state.calls.waits.length;
  state.step();
  assert.equal(state.calls.waits.length, checks + 1);
  assert.equal(state.calls.waits.at(-1)[0], first);
  assert.equal(state.calls.deletedSyncs.length, 0);
  assert.equal(state.calls.draws, 2);
  state.gl.syncStatuses.set(first, state.gl.CONDITION_SATISFIED);
  state.gl.syncStatuses.set(second, state.gl.TIMEOUT_EXPIRED);
  state.game.frame = { timestamp: 33_334 };
  state.step();
  assert.deepEqual(state.calls.deletedSyncs, [first]);
  assert.equal(state.calls.draws, 3);
  assert.equal(compositor.getStats().gpuPendingFrames, 2);
  compositor.stop();
  assert.deepEqual(state.calls.deletedSyncs, state.calls.syncs);
  assert.equal(compositor.getStats().gpuPendingFrames, 0);
});

test('a failed GPU fence releases the session and reports an explicit recording error', async () => {
  const state = fixture();
  const errors = [];
  const compositor = await createWebGLCompositor(
    {
      gameStream: state.gameStream,
      cameraStream: state.cameraStream,
      onError: (error) => errors.push(error.message),
    },
    state.dependencies,
  );
  state.gl.waitStatus = state.gl.WAIT_FAILED;
  state.step();
  assert.equal(errors.length, 1);
  assert.match(errors[0], /GPU/);
  assert.match(compositor.getStats().sourceError, /GPU/);
  assert.equal(state.calls.draws, 1);
  assert.equal(state.calls.deletedSyncs.length, 1);
  assert.equal(state.game.stops, 1);
  assert.equal(state.camera.stops, 1);
  assert.equal(state.outputStopped, 1);
  assert.equal(state.pendingTimers, 0);
  compositor.stop();
  assert.equal(state.calls.deletedSyncs.length, 1);
});

test('a GPU fence allocation failure cleans prepared textures and sources during startup', async () => {
  const state = fixture();
  state.gl.fenceSync = () => null;
  await assert.rejects(
    createWebGLCompositor(
      { gameStream: state.gameStream, cameraStream: state.cameraStream },
      state.dependencies,
    ),
    /GPU/,
  );
  assert.equal(state.game.stops, 1);
  assert.equal(state.camera.stops, 1);
  assert.equal(state.calls.deletedTextures.length, 2);
  assert.equal(state.pendingTimers, 0);
});

test('shader or context setup failures release the already prepared cloned sources', async () => {
  for (const options of [{ compile: false }, { glAvailable: false }]) {
    const state = fixture(options);
    await assert.rejects(
      createWebGLCompositor(
        { gameStream: state.gameStream, cameraStream: state.cameraStream },
        state.dependencies,
      ),
      /shader|WebGL/,
    );
    assert.equal(state.game.stops, 1);
    assert.equal(state.camera.stops, 1);
    assert.equal(state.calls.deletedTextures.length, 0);
    assert.equal(state.pendingTimers, 0);
  }
});

test('a first-frame failure closes a second source that resolves after cancellation', async () => {
  const state = fixture();
  let resolveGame;
  state.dependencies.createFrameSource = ({ stream }) =>
    stream === state.gameStream
      ? new Promise((resolve) => {
          resolveGame = resolve;
        })
      : Promise.reject(new Error('camera produced no frame'));
  await assert.rejects(
    createWebGLCompositor(
      { gameStream: state.gameStream, cameraStream: state.cameraStream },
      state.dependencies,
    ),
    /no frame/,
  );
  resolveGame(state.game);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(state.game.stops, 1);
  assert.equal(state.calls.textures.length, 0);
  assert.equal(state.pendingTimers, 0);
});
