import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCaptureDimensions,
  getCoverCrop,
  getWebcamLayout,
  WEBCAM_POSITIONS,
} from '../src/core/webcam-layout.js';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.000001);

test('game output fits 1080p with even dimensions and preserves the source aspect within two pixels', () => {
  for (const [width, height] of [
    [3840, 2160],
    [3440, 1440],
    [1080, 1920],
    [1365, 767],
  ]) {
    const result = getCaptureDimensions(width, height);
    assert.equal(result.width % 2, 0);
    assert.equal(result.height % 2, 0);
    assert.ok(result.width <= 1920 && result.height <= 1080);
    const scale = Math.min(1, 1920 / width, 1080 / height);
    assert.ok(Math.abs(result.width - width * scale) < 2);
    assert.ok(Math.abs(result.height - height * scale) < 2);
  }
  assert.deepEqual(getCaptureDimensions(1280, 720), { width: 1280, height: 720 });
});

test('camera uses a 16:9 rectangle in each requested corner with consistent margins', () => {
  const leftTop = getWebcamLayout(1920, 1080, { position: 'top-left', size: 22 });
  near(leftTop.width, 1920 * 0.22);
  near(leftTop.width / leftTop.height, 16 / 9);
  for (const position of WEBCAM_POSITIONS) {
    const box = getWebcamLayout(1920, 1080, { position, size: 22 });
    near(position.endsWith('left') ? box.x : 1920 - box.x - box.width, leftTop.x);
    near(position.startsWith('top') ? box.y : 1080 - box.y - box.height, leftTop.y);
    assert.ok(box.radius > 0 && box.radius <= box.height / 2);
  }
});

test('720p mode bounds large, ultrawide and portrait sources without upscaling small windows', () => {
  for (const [width, height] of [
    [3840, 2160],
    [3440, 1440],
    [1080, 1920],
    [1365, 767],
  ]) {
    const result = getCaptureDimensions(width, height, '720p');
    assert.equal(result.width % 2, 0);
    assert.equal(result.height % 2, 0);
    assert.ok(result.width <= 1280 && result.height <= 720);
    const scale = Math.min(1, 1280 / width, 720 / height);
    assert.ok(Math.abs(result.width - width * scale) < 2);
    assert.ok(Math.abs(result.height - height * scale) < 2);
  }
  assert.deepEqual(getCaptureDimensions(1920, 1080, '720p'), { width: 1280, height: 720 });
  assert.deepEqual(getCaptureDimensions(640, 480, '720p'), { width: 640, height: 480 });
  assert.deepEqual(getCaptureDimensions(3840, 2160, '1080p'), { width: 1920, height: 1080 });
});

test('camera always stays inside the game, including portrait and ultrawide game windows', () => {
  for (const [width, height] of [
    [1920, 1080],
    [608, 1080],
    [1920, 240],
    [2, 2],
  ]) {
    for (const position of WEBCAM_POSITIONS) {
      const box = getWebcamLayout(width, height, { position, size: 35 });
      assert.ok(box.x >= 0 && box.y >= 0);
      assert.ok(box.x + box.width <= width + 0.000001);
      assert.ok(box.y + box.height <= height + 0.000001);
      near(box.width / box.height, 16 / 9);
    }
  }
});

test('camera sizing is bounded and invalid values use safe defaults', () => {
  assert.deepEqual(
    getWebcamLayout(1920, 1080, { size: 0 }),
    getWebcamLayout(1920, 1080, { size: 10 }),
  );
  assert.deepEqual(
    getWebcamLayout(1920, 1080, { size: 100 }),
    getWebcamLayout(1920, 1080, { size: 35 }),
  );
  for (const size of [NaN, Infinity, '22', null])
    assert.deepEqual(getWebcamLayout(1920, 1080, { size }), getWebcamLayout(1920, 1080));
  assert.deepEqual(
    getWebcamLayout(1920, 1080, { position: 'middle' }),
    getWebcamLayout(1920, 1080),
  );
});

test('cover cropping centers a 4:3 webcam vertically and a wide webcam horizontally', () => {
  assert.deepEqual(getCoverCrop(640, 480, 320, 180), { sx: 0, sy: 60, sw: 640, sh: 360 });
  assert.deepEqual(getCoverCrop(2560, 1080, 320, 180), { sx: 320, sy: 0, sw: 1920, sh: 1080 });
  assert.deepEqual(getCoverCrop(1920, 1080, 320, 180), { sx: 0, sy: 0, sw: 1920, sh: 1080 });
});

test('portrait webcam crops preserve aspect and stay within the actual camera image', () => {
  const crop = getCoverCrop(720, 1280, 422.4, 237.6);
  near(crop.sw / crop.sh, 16 / 9);
  near(crop.sx * 2 + crop.sw, 720);
  near(crop.sy * 2 + crop.sh, 1280);
  assert.ok(crop.sx >= 0 && crop.sy >= 0 && crop.sw <= 720 && crop.sh <= 1280);
});

test('zero, negative and non-finite dimensions are rejected before capture or crop', () => {
  for (const invalid of [0, -1, NaN, Infinity, '1920']) {
    assert.throws(() => getCaptureDimensions(invalid, 1080), RangeError);
    assert.throws(() => getWebcamLayout(1920, invalid), RangeError);
    assert.throws(() => getCoverCrop(640, 480, invalid, 180), RangeError);
  }
});
