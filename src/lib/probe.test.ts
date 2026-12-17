import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration, isImageSubtitle, parseProbeLog } from './probe';
import { wavPcm16ToFloat32 } from './wav';

const MKV_LOG = `Input #0, matroska,webm, from 'input.mkv':
  Metadata:
    encoder         : Lavf62.3.100
  Duration: 00:01:30.50, start: 0.000000, bitrate: 1200 kb/s
  Stream #0:0: Video: h264 (High), yuv420p, 1280x720, 25 fps, 25 tbr, 1k tbn (default)
    Metadata:
      title           : Hình ảnh chính
  Stream #0:1(vie): Audio: aac (LC), 48000 Hz, stereo, fltp, 128 kb/s (default)
  Stream #0:2(eng): Audio: ac3, 48000 Hz, 5.1, fltp, 384 kb/s
  Stream #0:3(vie): Subtitle: subrip (default)
    Metadata:
      title           : Tiếng Việt
  Stream #0:4(eng): Subtitle: ass (forced)
  Stream #0:5(chi): Subtitle: hdmv_pgs_subtitle
At least one output file must be specified`;

describe('parseProbeLog', () => {
  it('parses duration and all streams', () => {
    const info = parseProbeLog(MKV_LOG);
    expect(info.durationSec).toBeCloseTo(90.5);
    expect(info.streams).toHaveLength(6);
  });

  it('parses video dimensions and default flag', () => {
    const video = parseProbeLog(MKV_LOG).streams[0];
    expect(video.kind).toBe('video');
    expect(video.codec).toBe('h264');
    expect(video.width).toBe(1280);
    expect(video.height).toBe(720);
    expect(video.isDefault).toBe(true);
    expect(video.title).toBe('Hình ảnh chính');
  });

  it('parses audio/subtitle language, title and forced flag', () => {
    const streams = parseProbeLog(MKV_LOG).streams;
    expect(streams[1].language).toBe('vie');
    expect(streams[2].codec).toBe('ac3');
    expect(streams[3].kind).toBe('subtitle');
    expect(streams[3].codec).toBe('subrip');
    expect(streams[3].title).toBe('Tiếng Việt');
    expect(streams[4].isForced).toBe(true);
    expect(streams[5].codec).toBe('hdmv_pgs_subtitle');
  });

  it('parses MP4 stream lines with [id](lang) order', () => {
    const mp4Log = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input.mp4':
  Duration: 00:00:05.00, start: 0.000000, bitrate: 164 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080, 25 fps (default)
  Stream #0:1[0x2](vie): Audio: aac (LC), 48000 Hz, stereo (default)
  Stream #0:2[0x3](vie): Subtitle: mov_text (tx3g / 0x67337874), 0 kb/s (default)`;
    const info = parseProbeLog(mp4Log);
    expect(info.streams).toHaveLength(3);
    expect(info.streams[0].width).toBe(1920);
    expect(info.streams[1].language).toBe('vie');
    expect(info.streams[2].codec).toBe('mov_text');
    expect(info.streams[2].kind).toBe('subtitle');
  });

  it('returns no streams for invalid input', () => {
    const info = parseProbeLog('Invalid data found when processing input');
    expect(info.streams).toHaveLength(0);
    expect(info.durationSec).toBeNull();
  });
});

describe('isImageSubtitle', () => {
  it('flags bitmap subtitle codecs only', () => {
    expect(isImageSubtitle('hdmv_pgs_subtitle')).toBe(true);
    expect(isImageSubtitle('dvd_subtitle')).toBe(true);
    expect(isImageSubtitle('subrip')).toBe(false);
    expect(isImageSubtitle('mov_text')).toBe(false);
    expect(isImageSubtitle('ass')).toBe(false);
  });
});

describe('formatters', () => {
  it('formatBytes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(43_324_713)).toBe('43.3 MB');
  });

  it('formatDuration', () => {
    expect(formatDuration(90)).toBe('1:30');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(null)).toBe('không rõ');
  });
});

describe('wavPcm16ToFloat32', () => {
  it('decodes PCM16 samples', () => {
    // Minimal WAV: fmt chunk + data chunk with samples [0, 16384, -32768]
    const samples = [0, 16384, -32768];
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeStr = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true);
    view.setUint32(28, 32000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    samples.forEach((s, i) => view.setInt16(44 + i * 2, s, true));

    const floats = wavPcm16ToFloat32(new Uint8Array(buffer));
    expect(floats).toHaveLength(3);
    expect(floats[0]).toBe(0);
    expect(floats[1]).toBeCloseTo(0.5);
    expect(floats[2]).toBeCloseTo(-1);
  });

  it('throws on non-WAV data', () => {
    expect(() => wavPcm16ToFloat32(new Uint8Array([1, 2, 3]))).toThrow();
  });
});
