import type { WhisperRequest, WhisperResponse } from '../workers/whisper.worker';
import { makeCue, type Cue } from './subtitles';

export interface WhisperCallbacks {
  onModelProgress: (loaded: number, total: number) => void;
  onModelReady: (deviceUsed: string) => void;
  onFallback: (message: string) => void;
}

export interface WhisperJob {
  promise: Promise<{ cues: Cue[]; deviceUsed: string }>;
  cancel: () => void;
}

/**
 * Run Whisper in a dedicated Web Worker. Cancelling terminates the worker
 * outright — the only reliable way to stop ONNX inference mid-run.
 */
export function transcribeWithWhisper(
  request: Omit<WhisperRequest, 'type'>,
  callbacks: WhisperCallbacks,
): WhisperJob {
  const worker = new Worker(new URL('../workers/whisper.worker.ts', import.meta.url), {
    type: 'module',
  });
  let settled = false;
  let rejectJob: ((err: Error) => void) | null = null;

  const promise = new Promise<{ cues: Cue[]; deviceUsed: string }>((resolve, reject) => {
    rejectJob = reject;
    worker.onmessage = (event: MessageEvent<WhisperResponse>) => {
      const msg = event.data;
      switch (msg.type) {
        case 'model-progress':
          callbacks.onModelProgress(msg.loaded, msg.total);
          break;
        case 'model-ready':
          callbacks.onModelReady(msg.deviceUsed);
          break;
        case 'fallback':
          callbacks.onFallback(msg.message);
          break;
        case 'result':
          settled = true;
          worker.terminate();
          resolve({
            cues: msg.cues.map((c) => makeCue(c.start, c.end, c.text)),
            deviceUsed: msg.deviceUsed,
          });
          break;
        case 'error':
          settled = true;
          worker.terminate();
          reject(new Error(msg.message));
          break;
      }
    };
    worker.onerror = (event) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(
        new Error(
          `Worker nhận diện giọng nói gặp lỗi: ${event.message || 'không rõ nguyên nhân'}. ` +
            'Hãy thử model Tiny hoặc trình duyệt Chrome/Edge mới nhất.',
        ),
      );
    };
    const message: WhisperRequest = { type: 'transcribe', ...request };
    // Transfer the audio buffer instead of copying it.
    worker.postMessage(message, [request.audio.buffer]);
  });

  return {
    promise,
    cancel: () => {
      if (!settled) {
        settled = true;
        worker.terminate();
        rejectJob?.(new Error('__cancelled__'));
      }
    },
  };
}
