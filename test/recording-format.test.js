import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CAPTURE_CHUNK_BYTES,
  selectRecordingFormat,
  splitRecordingChunk,
} from '../src/core/recording-format.js';

test('recording prefers the validated H.264 MP4 format with AAC only when audio is present', () => {
  const audio = selectRecordingFormat({ hasAudio: true, isTypeSupported: () => true });
  assert.equal(audio.recordingFormat, 'mp4-h264');
  assert.equal(audio.mimeType, 'video/mp4;codecs=avc1.42002a,mp4a.40.2');
  assert.equal(audio.notice, '');
  assert.equal(
    selectRecordingFormat({ isTypeSupported: () => true }).mimeType,
    'video/mp4;codecs=avc1.42002a',
  );
});

test('unsupported MP4 or an explicit compatibility retry selects VP8 with a visible notice', () => {
  for (const preferWebm of [false, true]) {
    const plan = selectRecordingFormat({
      hasAudio: true,
      preferWebm,
      isTypeSupported: (mime) => preferWebm || mime.startsWith('video/webm'),
    });
    assert.equal(plan.recordingFormat, 'webm-vp8');
    assert.equal(plan.mimeType, 'video/webm;codecs=vp8,opus');
    assert.match(plan.notice, /VP8/);
  }
  assert.equal(
    selectRecordingFormat({ isTypeSupported: (mime) => mime === 'video/webm' }).mimeType,
    'video/webm',
  );
  assert.throws(() => selectRecordingFormat({ isTypeSupported: () => false }), /codificador/);
  assert.throws(() => selectRecordingFormat(), TypeError);
});

test('large MP4 chunks are delivered in order without losing headers, bytes or the final remainder', () => {
  const bytes = Uint8Array.from(
    { length: MAX_CAPTURE_CHUNK_BYTES * 2 + 37 },
    (_, index) => index % 251,
  );
  bytes.set([0, 0, 0, 36, 102, 116, 121, 112]);
  const slices = [...splitRecordingChunk(bytes)];
  assert.deepEqual(
    slices.map((slice) => slice.length),
    [MAX_CAPTURE_CHUNK_BYTES, MAX_CAPTURE_CHUNK_BYTES, 37],
  );
  assert.deepEqual(slices[0].subarray(0, 8), bytes.subarray(0, 8));
  const rebuilt = new Uint8Array(bytes.length);
  let offset = 0;
  for (const slice of slices) {
    rebuilt.set(slice, offset);
    offset += slice.length;
  }
  assert.deepEqual(rebuilt, bytes);
});

test('chunk splitting handles exact boundaries and empty buffers and rejects unbounded messages', () => {
  assert.deepEqual([...splitRecordingChunk(new Uint8Array())], []);
  assert.deepEqual(
    [...splitRecordingChunk(new Uint8Array(8), 4)].map((slice) => slice.length),
    [4, 4],
  );
  assert.throws(() => [...splitRecordingChunk('bytes')], TypeError);
  for (const size of [0, -1, NaN, 1.5, MAX_CAPTURE_CHUNK_BYTES + 1])
    assert.throws(() => [...splitRecordingChunk(new Uint8Array(1), size)], RangeError);
});
