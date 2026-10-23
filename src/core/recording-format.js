export const MAX_CAPTURE_CHUNK_BYTES = 1024 * 1024;

export function selectRecordingFormat({
  hasAudio = false,
  isTypeSupported,
  preferWebm = false,
} = {}) {
  if (typeof isTypeSupported !== 'function')
    throw new TypeError('Falta verificar o codificador de vídeo.');
  const mp4 = hasAudio ? 'video/mp4;codecs=avc1.42002a,mp4a.40.2' : 'video/mp4;codecs=avc1.42002a';
  if (!preferWebm && isTypeSupported(mp4))
    return { recordingFormat: 'mp4-h264', mimeType: mp4, notice: '' };
  const candidates = hasAudio
    ? ['video/webm;codecs=vp8,opus', 'video/webm']
    : ['video/webm;codecs=vp8', 'video/webm'];
  const mimeType = candidates.find((type) => isTypeSupported(type));
  if (!mimeType) throw new Error('Este sistema não oferece um codificador de captura compatível.');
  return {
    recordingFormat: 'webm-vp8',
    mimeType,
    notice: 'A captura está usando VP8 por compatibilidade e pode consumir mais processamento.',
  };
}

/** Preserve every byte, including the container header, while bounding each IPC message. */
export function* splitRecordingChunk(bytes, maxBytes = MAX_CAPTURE_CHUNK_BYTES) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('O bloco de vídeo deve conter bytes.');
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_CAPTURE_CHUNK_BYTES)
    throw new RangeError('O tamanho de cada bloco deve ficar entre 1 byte e 1 MiB.');
  for (let offset = 0; offset < bytes.byteLength; offset += maxBytes)
    yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + maxBytes));
}
