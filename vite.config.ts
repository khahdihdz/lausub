import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// COOP/COEP headers are required for crossOriginIsolated (SharedArrayBuffer),
// which enables the multi-threaded FFmpeg.wasm core. COEP uses "credentialless"
// instead of "require-corp" so that cross-origin model files (Hugging Face CDN)
// and FFmpeg core assets (jsDelivr) are not blocked; see README for details.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  worker: { format: 'es' },
  resolve: {
    // Use the extern-wasm build of onnxruntime-web: the ORT .wasm binary is
    // ~27 MB, above Cloudflare Pages' 25 MiB per-file limit, so it must not
    // be bundled into dist. Transformers.js loads it from the jsDelivr CDN
    // at runtime (and the browser caches it), like the FFmpeg core.
    conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'],
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers', '@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  build: {
    chunkSizeWarningLimit: 1600,
  },
});
