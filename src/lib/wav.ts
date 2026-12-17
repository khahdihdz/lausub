/** Decode a 16-bit PCM WAV (as produced above) into normalized Float32 samples. */
export function wavPcm16ToFloat32(data: Uint8Array): Float32Array {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // Find the "data" chunk (header layout can vary with extra chunks).
  let offset = 12;
  let dataStart = -1;
  let dataLength = 0;
  while (offset + 8 <= data.byteLength) {
    const chunkId = String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3]);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 'data') {
      dataStart = offset + 8;
      dataLength = Math.min(chunkSize, data.byteLength - dataStart);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (dataStart === -1) throw new Error('File audio trích xuất bị lỗi (không tìm thấy dữ liệu PCM).');
  const sampleCount = Math.floor(dataLength / 2);
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = view.getInt16(dataStart + i * 2, true) / 32768;
  }
  return samples;
}
