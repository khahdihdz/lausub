/// <reference lib="webworker" />
import { pipeline, env } from '@huggingface/transformers';

// Models are downloaded from the Hugging Face CDN on first use and cached by
// the browser (Cache Storage) afterwards. No local model files are bundled.
env.allowLocalModels = false;

export interface WhisperRequest {
  type: 'transcribe';
  repo: string;
  device: 'auto' | 'webgpu' | 'wasm';
  language: string; // 'auto' or ISO code like 'vi'
  task: 'transcribe' | 'translate';
  audio: Float32Array; // 16 kHz mono
}

export type WhisperResponse =
  | { type: 'model-progress'; loaded: number; total: number; file: string }
  | { type: 'model-ready'; deviceUsed: string }
  | { type: 'fallback'; message: string }
  | { type: 'result'; cues: { start: number; end: number; text: string }[]; deviceUsed: string }
  | { type: 'error'; message: string };

const LANGUAGE_NAMES: Record<string, string> = {
  vi: 'vietnamese',
  en: 'english',
  zh: 'chinese',
  ja: 'japanese',
  ko: 'korean',
  fr: 'french',
  de: 'german',
  es: 'spanish',
  th: 'thai',
};

function post(message: WhisperResponse): void {
  (self as DedicatedWorkerGlobalScope).postMessage(message);
}

interface AsrChunk {
  timestamp: [number, number | null];
  text: string;
}
interface AsrOutput {
  text: string;
  chunks?: AsrChunk[];
}

type AsrPipeline = (audio: Float32Array, options: Record<string, unknown>) => Promise<AsrOutput>;

async function createPipeline(repo: string, device: 'webgpu' | 'wasm'): Promise<AsrPipeline> {
  const progressByFile = new Map<string, { loaded: number; total: number }>();
  const transcriber = await pipeline('automatic-speech-recognition', repo, {
    device,
    // WebGPU: fp32 encoder + q4 decoder (the combination Transformers.js
    // recommends for Whisper). WASM/CPU: fully quantized q8 for size/speed.
    dtype:
      device === 'webgpu'
        ? { encoder_model: 'fp32', decoder_model_merged: 'q4' }
        : 'q8',
    progress_callback: (info: { status?: string; file?: string; loaded?: number; total?: number }) => {
      if (info.status === 'progress' && info.file && typeof info.loaded === 'number' && typeof info.total === 'number') {
        progressByFile.set(info.file, { loaded: info.loaded, total: info.total });
        let loaded = 0;
        let total = 0;
        for (const entry of progressByFile.values()) {
          loaded += entry.loaded;
          total += entry.total;
        }
        post({ type: 'model-progress', loaded, total, file: info.file });
      }
    },
  } as Parameters<typeof pipeline>[2]);
  return transcriber as unknown as AsrPipeline;
}

async function run(request: WhisperRequest): Promise<void> {
  const wantWebGpu = request.device === 'webgpu' || request.device === 'auto';
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;

  let deviceUsed: 'webgpu' | 'wasm' = 'wasm';
  let transcriber: AsrPipeline | null = null;

  if (wantWebGpu && hasWebGpu) {
    try {
      transcriber = await createPipeline(request.repo, 'webgpu');
      deviceUsed = 'webgpu';
    } catch (err) {
      post({
        type: 'fallback',
        message: `WebGPU không dùng được (${err instanceof Error ? err.message : String(err)}). Đang chuyển sang WASM/CPU, sẽ chậm hơn.`,
      });
      transcriber = null;
    }
  } else if (request.device === 'webgpu' && !hasWebGpu) {
    post({ type: 'fallback', message: 'Trình duyệt này không có WebGPU. Đang chuyển sang WASM/CPU, sẽ chậm hơn.' });
  }

  if (!transcriber) {
    transcriber = await createPipeline(request.repo, 'wasm');
    deviceUsed = 'wasm';
  }

  post({ type: 'model-ready', deviceUsed });

  const options: Record<string, unknown> = {
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: true,
    task: request.task,
  };
  if (request.language !== 'auto') {
    options.language = LANGUAGE_NAMES[request.language] ?? request.language;
  }

  const output = await transcriber(request.audio, options);
  const duration = request.audio.length / 16000;
  const chunks = output.chunks ?? [];
  const cues = chunks
    .map((chunk, i) => {
      const start = Math.max(0, chunk.timestamp[0] ?? 0);
      let end = chunk.timestamp[1];
      if (end === null || end === undefined || end <= start) {
        const nextStart = chunks[i + 1]?.timestamp[0];
        end = nextStart && nextStart > start ? nextStart : Math.min(duration, start + 3);
      }
      return { start, end, text: chunk.text.trim() };
    })
    .filter((cue) => cue.text.length > 0);

  if (cues.length === 0 && output.text.trim()) {
    cues.push({ start: 0, end: Math.max(1, duration), text: output.text.trim() });
  }

  post({ type: 'result', cues, deviceUsed });
}

self.onmessage = (event: MessageEvent<WhisperRequest>) => {
  if (event.data.type !== 'transcribe') return;
  run(event.data).catch((err: unknown) => {
    post({
      type: 'error',
      message:
        err instanceof Error
          ? err.message
          : 'Nhận diện giọng nói thất bại. Hãy thử model nhỏ hơn hoặc video ngắn hơn.',
    });
  });
};
