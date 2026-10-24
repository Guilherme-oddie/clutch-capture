import { getCaptureDimensions, getCoverCrop, getWebcamLayout } from '../core/webcam-layout.js';
import { createVideoFrameSource } from './video-frame-source.js';

export function getWebGLGeometry({
  gameWidth,
  gameHeight,
  cameraWidth,
  cameraHeight,
  videoResolution = '1080p',
  position,
  size,
}) {
  const dimensions = getCaptureDimensions(gameWidth, gameHeight, videoResolution);
  const box = getWebcamLayout(dimensions.width, dimensions.height, { position, size });
  const cover =
    cameraWidth > 0 && cameraHeight > 0
      ? getCoverCrop(cameraWidth, cameraHeight, box.width, box.height)
      : null;
  return {
    ...dimensions,
    box,
    crop: cover
      ? [
          cover.sx / cameraWidth,
          cover.sy / cameraHeight,
          cover.sw / cameraWidth,
          cover.sh / cameraHeight,
        ]
      : [0, 0, 1, 1],
  };
}

function shaderSources(webgl2) {
  const version = webgl2 ? '#version 300 es\n' : '';
  return {
    vertex: `${version}${webgl2 ? 'in' : 'attribute'} vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`,
    fragment: `${version}precision highp float;
uniform sampler2D u_game;
uniform sampler2D u_camera;
uniform vec2 u_resolution;
uniform vec4 u_box;
uniform vec4 u_crop;
uniform float u_radius;
uniform float u_border;
uniform float u_mirror;
uniform float u_hasCamera;
${webgl2 ? 'out vec4 outColor;' : ''}
float roundedDistance(vec2 pixel) {
  vec2 q = abs(pixel - (u_box.xy + u_box.zw * 0.5)) - (u_box.zw * 0.5 - vec2(u_radius));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
}
void main() {
  vec2 pixel = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
  vec2 gameUV = vec2(pixel.x / u_resolution.x, 1.0 - pixel.y / u_resolution.y);
  vec4 color = ${webgl2 ? 'texture' : 'texture2D'}(u_game, gameUV);
  // The webcam occupies a small corner. Keep its crop, rounded border and
  // texture lookup out of the rest of the 1080p game image.
  float padding = u_border * 1.5 + 0.8;
  if (u_hasCamera > 0.5 &&
      all(greaterThanEqual(pixel, u_box.xy - vec2(padding))) &&
      all(lessThanEqual(pixel, u_box.xy + u_box.zw + vec2(padding)))) {
    float distance = roundedDistance(pixel);
    float shadow = 1.0 - smoothstep(u_border * 1.5 - 0.8, u_border * 1.5 + 0.8, abs(distance));
    color.rgb = mix(color.rgb, vec3(0.0), shadow * 0.6);
    if (distance < 0.8) {
      vec2 local = clamp((pixel - u_box.xy) / u_box.zw, 0.0, 1.0);
      if (u_mirror > 0.5) local.x = 1.0 - local.x;
      vec2 cameraUV = u_crop.xy + local * u_crop.zw;
      cameraUV.y = 1.0 - cameraUV.y;
      vec4 camera = ${webgl2 ? 'texture' : 'texture2D'}(u_camera, cameraUV);
      float mask = 1.0 - smoothstep(-0.8, 0.8, distance);
      color = mix(color, camera, mask);
    }
    float border = 1.0 - smoothstep(u_border * 0.5 - 0.8, u_border * 0.5 + 0.8, abs(distance));
    color.rgb = mix(color.rgb, vec3(1.0), border * 0.7);
  }
  ${webgl2 ? 'outColor' : 'gl_FragColor'} = vec4(color.rgb, 1.0);
}`,
  };
}

/** Standalone prototype. The optional dependency argument permits CPU-only tests. */
export async function createWebGLCompositor(
  {
    gameStream,
    cameraStream,
    fps = 60,
    videoResolution = '1080p',
    position = 'bottom-right',
    size = 22,
    mirror = true,
    onError,
  },
  {
    createFrameSource = createVideoFrameSource,
    createCanvas = () => document.createElement('canvas'),
    now = () => performance.now(),
    schedule = setTimeout,
    cancel = clearTimeout,
  } = {},
) {
  if (!Number.isFinite(fps) || fps <= 0 || fps > 60) {
    throw new RangeError('A composição deve usar entre 1 e 60 quadros por segundo.');
  }
  const canvas = createCanvas();
  const preparing = new AbortController();
  const textures = [];
  const shaders = [];
  const uploaded = [null, null];
  const uploadedTime = [undefined, undefined];
  const textureSizes = [null, null];
  const uploads = [0, 0];
  const outputTimes = new Float64Array(128);
  let outputCursor = 0,
    outputLength = 0,
    outputFrames = 0;
  let gl, program, vertices, gameSource, cameraSource, outputStream, outputTrack, timer;
  const gpuFences = [];
  let gpuBusyFrames = 0;
  let unchangedFrames = 0;
  let stopped = false,
    stoppedAt,
    errorMessage = '';
  let startedAt = now(),
    draws = 0,
    totalDrawMs = 0,
    maxDrawMs = 0;
  const uniforms = {};

  const getStats = () => {
    const at = stoppedAt ?? now();
    const game = gameSource?.getStats();
    const camera = cameraSource?.getStats();
    let recent = 0;
    for (let i = 0; i < outputLength; i++) if (outputTimes[i] > at - 1000) recent++;
    const elapsed = Math.min(1000, at - startedAt);
    return {
      cameraFPS: camera?.fps || 0,
      gameFPS: game?.fps || 0,
      outputFPS: elapsed >= 250 ? Math.round((recent * 10000) / elapsed) / 10 : 0,
      cameraFrames: camera?.frames || 0,
      gameFrames: game?.frames || 0,
      outputFrames,
      cameraMediaTime: camera?.mediaTime ?? null,
      gameMediaTime: game?.mediaTime ?? null,
      cameraMaxGapMs: camera?.maxGapMs || 0,
      gameMaxGapMs: game?.maxGapMs || 0,
      drawAverageMs: draws ? totalDrawMs / draws : 0,
      drawMaxMs: maxDrawMs,
      frameTracking: { camera: camera?.mode || 'unavailable', game: game?.mode || 'unavailable' },
      sourceError: errorMessage || game?.sourceError || camera?.sourceError || '',
      compositor: 'webgl',
      textureUploads: { game: uploads[0], camera: uploads[1] },
      gpuBusyFrames,
      unchangedFrames,
      gpuFencePending: gpuFences.length > 0,
      gpuPendingFrames: gpuFences.length,
    };
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stoppedAt = now();
    preparing.abort();
    cancel(timer);
    gameSource?.stop();
    cameraSource?.stop();
    outputStream?.getTracks().forEach((track) => track.stop());
    canvas.removeEventListener('webglcontextlost', lost);
    if (gl) {
      for (const fence of gpuFences.splice(0)) gl.deleteSync(fence);
      for (const texture of textures) gl.deleteTexture(texture);
      for (const shader of shaders) gl.deleteShader(shader);
      if (vertices) gl.deleteBuffer(vertices);
      if (program) gl.deleteProgram(program);
      // This context belongs only to this compositor. Do not retain its drawing
      // buffers after the output stream and sources have been released.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    uploaded.fill(null);
    canvas.width = canvas.height = 0;
  };
  const fail = (error) => {
    if (stopped) return;
    errorMessage = error?.message || String(error);
    stop();
    try {
      onError?.(error);
    } catch {
      /* Cleanup must survive consumer callbacks. */
    }
  };
  const lost = (event) => {
    event.preventDefault();
    fail(new Error('O contexto WebGL da composição foi interrompido.'));
  };
  const source = async (stream, label, assign) => {
    const frameSource = await createFrameSource({
      stream,
      label,
      signal: preparing.signal,
      onError: fail,
    });
    if (stopped) {
      frameSource.stop();
      throw new DOMException('A composição foi cancelada.', 'AbortError');
    }
    assign(frameSource);
  };
  const compile = (type, text) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Não foi possível preparar o shader WebGL.');
    shaders.push(shader);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(
        `O shader WebGL falhou: ${gl.getShaderInfoLog(shader) || 'erro desconhecido'}`,
      );
    }
    return shader;
  };

  try {
    await Promise.all([
      source(gameStream, 'jogo', (value) => {
        gameSource = value;
      }),
      cameraStream &&
        source(cameraStream, 'câmera', (value) => {
          cameraSource = value;
        }),
    ]);
    if (stopped) throw new Error(errorMessage || 'A composição foi cancelada.');
    const contextOptions = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      desynchronized: true,
    };
    gl = canvas.getContext('webgl2', contextOptions);
    const webgl2 = Boolean(gl);
    if (!gl) gl = canvas.getContext('webgl', contextOptions);
    if (!gl) throw new Error('WebGL não está disponível para compor o vídeo.');
    canvas.addEventListener('webglcontextlost', lost);
    const code = shaderSources(webgl2);
    program = gl.createProgram();
    if (!program) throw new Error('Não foi possível preparar o programa WebGL.');
    gl.attachShader(program, compile(gl.VERTEX_SHADER, code.vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, code.fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(
        `A composição WebGL falhou: ${gl.getProgramInfoLog(program) || 'erro desconhecido'}`,
      );
    }
    gl.useProgram(program);
    vertices = gl.createBuffer();
    if (!vertices) throw new Error('Não foi possível preparar os vértices WebGL.');
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const attribute = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);
    for (const name of [
      'game',
      'camera',
      'resolution',
      'box',
      'crop',
      'radius',
      'border',
      'mirror',
      'hasCamera',
    ]) {
      uniforms[name] = gl.getUniformLocation(program, `u_${name}`);
    }
    gl.uniform1i(uniforms.game, 0);
    gl.uniform1i(uniforms.camera, 1);
    gl.uniform1f(uniforms.mirror, mirror ? 1 : 0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    for (let index = 0; index < 2; index++) {
      const texture = gl.createTexture();
      if (!texture) throw new Error('Não foi possível preparar as texturas WebGL.');
      textures.push(texture);
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (index === 1 && !cameraSource) {
        // Keep the unused sampler complete when this compositor only resizes
        // the game. No camera device or frame source is opened.
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array([0, 0, 0, 255]),
        );
      }
    }
    const changed = (frame, index, width, height) => {
      const time = Number.isFinite(frame?.timestamp) ? frame.timestamp : frame?.currentTime;
      const allocated = textureSizes[index];
      return (
        frame !== uploaded[index] ||
        time !== uploadedTime[index] ||
        allocated?.width !== width ||
        allocated?.height !== height
      );
    };
    const upload = (frame, index, width, height) => {
      if (!frame) return false;
      if (changed(frame, index, width, height)) {
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D, textures[index]);
        const allocated = textureSizes[index];
        if (
          allocated?.width === width &&
          allocated.height === height &&
          typeof gl.texSubImage2D === 'function'
        ) {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame);
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
          textureSizes[index] = { width, height };
        }
        uploaded[index] = frame;
        uploadedTime[index] = Number.isFinite(frame.timestamp)
          ? frame.timestamp
          : frame.currentTime;
        uploads[index]++;
      }
      return true;
    };
    let gameWidth = 0,
      gameHeight = 0,
      cameraWidth = 0,
      cameraHeight = 0;
    const geometry = () => {
      if (
        gameWidth === gameSource.width &&
        gameHeight === gameSource.height &&
        cameraWidth === (cameraSource?.width || 0) &&
        cameraHeight === (cameraSource?.height || 0)
      )
        return;
      gameWidth = gameSource.width;
      gameHeight = gameSource.height;
      cameraWidth = cameraSource?.width || 0;
      cameraHeight = cameraSource?.height || 0;
      const value = getWebGLGeometry({
        gameWidth,
        gameHeight,
        cameraWidth,
        cameraHeight,
        videoResolution,
        position,
        size,
      });
      if (canvas.width !== value.width || canvas.height !== value.height) {
        canvas.width = value.width;
        canvas.height = value.height;
      }
      gl.viewport(0, 0, value.width, value.height);
      gl.uniform2f(uniforms.resolution, value.width, value.height);
      gl.uniform4f(uniforms.box, value.box.x, value.box.y, value.box.width, value.box.height);
      gl.uniform4f(uniforms.crop, ...value.crop);
      gl.uniform1f(uniforms.radius, value.box.radius);
      gl.uniform1f(uniforms.border, value.box.borderWidth);
    };
    const draw = () => {
      if (stopped) return;
      while (gpuFences.length) {
        // Poll the oldest submitted frame without waiting on the worker's JS
        // thread; release completed GPU work in submission order.
        const status = gl.clientWaitSync(gpuFences[0], 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) break;
        if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
          throw new Error('A GPU interrompeu a composição do vídeo.');
        gl.deleteSync(gpuFences.shift());
      }
      // Two frames overlap CPU submission and GPU work without growing a queue
      // when the game leaves little GPU time available.
      if (gpuFences.length >= 2) {
        gpuBusyFrames++;
        return;
      }
      const game = gameSource.getFrame();
      const camera = cameraSource?.getFrame();
      if (!game || !gameSource.width || !gameSource.height) return;
      // A slower/paused source should hold its last image. Re-submitting the
      // same game and camera needlessly competes with the game on the GPU.
      if (
        !changed(game, 0, gameSource.width, gameSource.height) &&
        (!cameraSource || !changed(camera, 1, cameraSource.width, cameraSource.height))
      ) {
        unchangedFrames++;
        return;
      }
      const before = now();
      geometry();
      upload(game, 0, gameSource.width, gameSource.height);
      gl.uniform1f(
        uniforms.hasCamera,
        camera && upload(camera, 1, cameraSource.width, cameraSource.height) ? 1 : 0,
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (!draws && gl.getError() !== gl.NO_ERROR)
        throw new Error('Não foi possível enviar os frames para WebGL.');
      if (webgl2) {
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (!fence) throw new Error('Não foi possível acompanhar a composição na GPU.');
        gpuFences.push(fence);
      }
      // This hidden renderer uses a timer instead of requestAnimationFrame;
      // explicitly submit commands, including the fence, on both WebGL versions.
      gl.flush();
      const after = now();
      draws++;
      totalDrawMs += after - before;
      maxDrawMs = Math.max(maxDrawMs, after - before);
      if (outputTrack) {
        outputTimes[outputCursor] = after;
        outputCursor = (outputCursor + 1) % outputTimes.length;
        outputLength = Math.min(outputLength + 1, outputTimes.length);
        outputFrames++;
      }
    };
    startedAt = now();
    draw();
    outputStream = canvas.captureStream(fps);
    outputTrack = outputStream.getVideoTracks()[0];
    if (!outputTrack) throw new Error('Não foi possível iniciar a saída WebGL.');
    const period = 1000 / fps;
    let nextAt = now() + period;
    const tick = () => {
      timer = undefined;
      if (stopped) return;
      try {
        draw();
      } catch (error) {
        fail(error);
        return;
      }
      nextAt += period;
      const at = now();
      if (nextAt <= at) nextAt += (Math.floor((at - nextAt) / period) + 1) * period;
      timer = schedule(tick, Math.max(1, Math.ceil(nextAt - now())));
    };
    timer = schedule(tick, Math.max(1, Math.ceil(nextAt - now())));
    return { stream: outputStream, stop, getStats };
  } catch (error) {
    stop();
    throw error;
  }
}
