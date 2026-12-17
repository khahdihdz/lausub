import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import { parseProbeLog, type ProbeInfo } from './probe';
import { parseSubtitles, type Cue } from './subtitles';
import { wavPcm16ToFloat32 } from './wav';

// FFmpeg core assets are loaded from jsDelivr at runtime (pinned version) so
// the GitHub repo stays all-text and small. First use needs internet; the
// browser caches the assets afterwards.
const CORE_VERSION = '0.12.10';

export type ProgressFn = (ratio: number) => void;

let ffmpegInstance: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;
let logBuffer: string[] = [];

export function isMultiThreadAvailable(): boolean {
  return typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
}

export async function loadFFmpeg(onStage?: (message: string) => void): Promise<FFmpeg> {
  if (ffmpegInstance) return ffmpegInstance;
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const ffmpeg = new FFmpeg();
    ffmpeg.on('log', ({ message }) => {
      logBuffer.push(message);
      if (logBuffer.length > 4000) logBuffer = logBuffer.slice(-2000);
    });
    const mt = isMultiThreadAvailable();
    const pkg = mt ? '@ffmpeg/core-mt' : '@ffmpeg/core';
    onStage?.(
      mt
        ? 'Đang tải bộ xử lý FFmpeg đa luồng (lần đầu cần internet)…'
        : 'Đang tải bộ xử lý FFmpeg đơn luồng (lần đầu cần internet)…',
    );
    // The core .wasm is ~32 MB, above Cloudflare Pages' 25 MiB per-file
    // limit, so it cannot be self-hosted there; load it from a CDN with a
    // fallback mirror.
    const bases = [
      `https://cdn.jsdelivr.net/npm/${pkg}@${CORE_VERSION}/dist/esm`,
      `https://unpkg.com/${pkg}@${CORE_VERSION}/dist/esm`,
    ];
    let lastError: unknown = null;
    let loaded = false;
    for (const base of bases) {
      try {
        const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript');
        const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm');
        const workerURL = mt ? await toBlobURL(`${base}/ffmpeg-core.worker.js`, 'text/javascript') : undefined;
        await ffmpeg.load({ coreURL, wasmURL, workerURL });
        loaded = true;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    if (!loaded) throw lastError instanceof Error ? lastError : new Error(String(lastError));
    ffmpegInstance = ffmpeg;
    return ffmpeg;
  })();
  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    throw new Error(
      'Không tải được bộ xử lý FFmpeg. Hãy kiểm tra kết nối internet (lần đầu cần tải khoảng 32 MB) rồi thử lại. ' +
        `Chi tiết: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Terminate the running FFmpeg worker (cancel). Next use reloads the core. */
export function terminateFFmpeg(): void {
  try {
    ffmpegInstance?.terminate();
  } catch {
    // already gone
  }
  ffmpegInstance = null;
  loadPromise = null;
}

function safeName(file: File): string {
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : 'bin';
  return `input.${ext.replace(/[^a-z0-9]/g, '') || 'bin'}`;
}

async function writeInput(ffmpeg: FFmpeg, file: File): Promise<string> {
  const name = safeName(file);
  await ffmpeg.writeFile(name, await fetchFile(file));
  return name;
}

async function cleanup(ffmpeg: FFmpeg, names: string[]): Promise<void> {
  for (const name of names) {
    try {
      await ffmpeg.deleteFile(name);
    } catch {
      // file may not exist after a failed run
    }
  }
}

/** Probe streams by running `ffmpeg -i` and parsing its log. */
export async function probeFile(file: File, onStage?: (m: string) => void): Promise<ProbeInfo> {
  const ffmpeg = await loadFFmpeg(onStage);
  const input = await writeInput(ffmpeg, file);
  logBuffer = [];
  try {
    await ffmpeg.exec(['-hide_banner', '-i', input]);
  } catch {
    // `ffmpeg -i` without output exits with an error code; the log is what we need.
  }
  const info = parseProbeLog(logBuffer.join('\n'));
  await cleanup(ffmpeg, [input]);
  if (info.streams.length === 0) {
    throw new Error(
      'Không đọc được thông tin luồng trong file này. File có thể bị hỏng, bị mã hóa DRM, hoặc định dạng không được hỗ trợ.',
    );
  }
  return info;
}

/**
 * Extract one audio stream as 16 kHz mono PCM and return Float32 samples
 * ready for Whisper.
 */
export async function extractAudioSamples(
  file: File,
  audioStreamIndex: number | null,
  onProgress?: ProgressFn,
  onStage?: (m: string) => void,
): Promise<Float32Array> {
  const ffmpeg = await loadFFmpeg(onStage);
  const input = await writeInput(ffmpeg, file);
  const output = 'audio16k.wav';
  const progressHandler = ({ progress }: { progress: number }) => {
    if (progress >= 0 && progress <= 1) onProgress?.(progress);
  };
  ffmpeg.on('progress', progressHandler);
  try {
    const args = ['-hide_banner', '-y', '-i', input];
    if (audioStreamIndex !== null) args.push('-map', `0:${audioStreamIndex}`);
    else args.push('-vn');
    args.push('-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output);
    const code = await ffmpeg.exec(args);
    if (code !== 0) {
      throw new Error('Trích xuất audio thất bại. Video có thể không có luồng tiếng, hoặc codec audio không được hỗ trợ.');
    }
    const data = (await ffmpeg.readFile(output)) as Uint8Array;
    return wavPcm16ToFloat32(data);
  } finally {
    ffmpeg.off('progress', progressHandler);
    await cleanup(ffmpeg, [input, output]);
  }
}


/**
 * Extract one embedded text subtitle stream and parse it into cues.
 * Conversion goes through SRT internally so every text codec FFmpeg knows
 * (subrip, ass, mov_text, webvtt, ...) becomes editable cues.
 */
export async function extractSubtitleCues(
  file: File,
  streamIndex: number,
  onStage?: (m: string) => void,
): Promise<Cue[]> {
  const ffmpeg = await loadFFmpeg(onStage);
  const input = await writeInput(ffmpeg, file);
  const output = 'extracted.srt';
  try {
    const code = await ffmpeg.exec([
      '-hide_banner', '-y', '-i', input,
      '-map', `0:${streamIndex}`,
      '-c:s', 'srt',
      output,
    ]);
    if (code !== 0) {
      throw new Error(
        'Không tách được luồng phụ đề này. Nếu đây là phụ đề dạng ảnh (PGS/VobSub) thì không chuyển trực tiếp thành chữ được.',
      );
    }
    const data = (await ffmpeg.readFile(output)) as Uint8Array;
    const text = new TextDecoder('utf-8').decode(data);
    return parseSubtitles('extracted.srt', text);
  } finally {
    await cleanup(ffmpeg, [input, output]);
  }
}

/**
 * Extract an image-based subtitle stream untouched, wrapped in an MKV that
 * contains only that stream. The user keeps the original bitmap subtitles;
 * no OCR is performed or implied.
 */
export async function extractRawSubtitleMkv(
  file: File,
  streamIndex: number,
  onStage?: (m: string) => void,
): Promise<Uint8Array> {
  const ffmpeg = await loadFFmpeg(onStage);
  const input = await writeInput(ffmpeg, file);
  const output = 'subtitle-stream.mkv';
  try {
    const code = await ffmpeg.exec([
      '-hide_banner', '-y', '-i', input,
      '-map', `0:${streamIndex}`,
      '-c', 'copy',
      output,
    ]);
    if (code !== 0) throw new Error('Không tách được luồng phụ đề gốc này.');
    return (await ffmpeg.readFile(output)) as Uint8Array;
  } finally {
    await cleanup(ffmpeg, [input, output]);
  }
}

/**
 * Mux the edited subtitles into the original video as a soft subtitle track
 * in an MKV container. Streams are copied, not re-encoded, so this is fast
 * and lossless for video/audio — but the whole file must fit in browser RAM.
 */
export async function muxSoftSubtitles(
  file: File,
  srtContent: string,
  onProgress?: ProgressFn,
  onStage?: (m: string) => void,
): Promise<Uint8Array> {
  const ffmpeg = await loadFFmpeg(onStage);
  const input = await writeInput(ffmpeg, file);
  const subName = 'subs.srt';
  const output = 'output.mkv';
  await ffmpeg.writeFile(subName, new TextEncoder().encode(srtContent));
  const progressHandler = ({ progress }: { progress: number }) => {
    if (progress >= 0 && progress <= 1) onProgress?.(progress);
  };
  ffmpeg.on('progress', progressHandler);
  try {
    const code = await ffmpeg.exec([
      '-hide_banner', '-y',
      '-i', input,
      '-i', subName,
      '-map', '0',
      '-map', '1:0',
      '-c', 'copy',
      '-c:s', 'srt',
      '-metadata:s:s:0', 'language=vie',
      '-metadata:s:s:0', 'title=Lẩu Sub',
      output,
    ]);
    if (code !== 0) {
      throw new Error('Đóng gói MKV thất bại. Hãy xuất file .srt riêng và ghép bằng phần mềm trên máy tính.');
    }
    return (await ffmpeg.readFile(output)) as Uint8Array;
  } finally {
    ffmpeg.off('progress', progressHandler);
    await cleanup(ffmpeg, [input, subName, output]);
  }
}
