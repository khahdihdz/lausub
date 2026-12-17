# Lẩu Sub — Tự động tạo sub và tách sub cho video

Trang web tĩnh chạy hoàn toàn trong trình duyệt:

- **Tạo sub tự động** từ giọng nói bằng Whisper (Transformers.js, Web Worker, ưu tiên WebGPU, tự chuyển WASM/CPU).
- **Tách sub nhúng** trong MKV/MP4/WebM bằng FFmpeg.wasm, chuyển đổi SRT / WebVTT / ASS / TXT / JSON.
- **Biên tập phụ đề**: xem kèm video, sửa chữ và thời gian, tách/gộp câu, tìm-thay thế, dịch chuyển thời gian, cảnh báo chồng giờ.
- **Đóng gói phụ đề mềm vào MKV** không nén lại hình/tiếng.
- Video **không bị upload** lên server, không cần tài khoản, không cần API key cho tính năng cốt lõi.

## Công nghệ

- Vite + React + TypeScript + Tailwind CSS (bản tĩnh, không backend, không database).
- `@ffmpeg/ffmpeg` (FFmpeg.wasm): core tải từ jsDelivr (dự phòng unpkg) ở lần dùng đầu (file `.wasm` khoảng 32 MB, trình duyệt cache lại), bản đa luồng khi trang chạy `crossOriginIsolated`, ngược lại bản đơn luồng. Không tự host core trên Cloudflare Pages được vì file wasm vượt giới hạn 25 MiB/file của Pages.
- `@huggingface/transformers`: model Whisper `onnx-community/whisper-tiny|base|small` tải từ Hugging Face CDN ở lần dùng đầu, cache bằng Cache Storage. Runtime ONNX (`onnxruntime-web`, file wasm khoảng 27 MB) cũng tải từ jsDelivr ở lần dùng đầu vì vượt giới hạn 25 MiB/file của Cloudflare Pages nếu đóng gói vào `dist` — cấu hình `onnxruntime-web-use-extern-wasm` trong `vite.config.ts` đảm bảo `dist` không chứa file wasm lớn này.
- Bản nháp phụ đề lưu trong IndexedDB (chỉ lưu phụ đề, **không** lưu file video).

### Dung lượng model (số thật)

Dung lượng bản WASM q8 = `encoder_model_quantized.onnx` + `decoder_model_merged_quantized.onnx` + `tokenizer.json`
trong repo model trên Hugging Face, kiểm tra ngày 2026-12-17:

| Model | Encoder | Decoder | Tokenizer | Tổng xấp xỉ |
| --- | ---: | ---: | ---: | ---: |
| Tiny | 10.124.990 B | 30.719.241 B | 2.480.466 B | 43,3 MB |
| Base | 23.201.314 B | 53.693.315 B | 2.480.466 B | 79,4 MB |
| Small | 92.326.160 B | 156.750.845 B | 2.480.466 B | 251,6 MB |

Khi chạy WebGPU, encoder tải bản fp32 và decoder bản q4 nên dung lượng lần đầu khác bảng trên;
thanh tiến trình trong trang luôn hiện số byte thật đang tải.

## Giới hạn thật

- Lần đầu cần internet để tải FFmpeg core và model Whisper; các lần sau dùng bản cache của trình duyệt.
- Toàn bộ file phải nạp vào RAM của trình duyệt. File trên khoảng 200 MB đã nặng, trên 500 MB rất dễ hết bộ nhớ trên điện thoại/máy yếu. Video dài thì nhận diện càng lâu, có thể lâu hơn thời lượng video trên máy yếu.
- Model Small (khoảng 251,6 MB bản q8) không khuyến nghị trên điện thoại.
- Phụ đề dạng ảnh (PGS `hdmv_pgs_subtitle`, VobSub `dvd_subtitle`, DVB) **không** chuyển trực tiếp thành chữ được; trang chỉ cho tải luồng gốc giữ nguyên trong file `.mkv`. Phụ đề cháy cứng (hardsub) chưa tách được — bản này không có OCR và không giả vờ có.
- Không có burn-in (cháy cứng) phụ đề vào hình vì quá chậm trong trình duyệt; chỉ đóng gói phụ đề mềm vào MKV.
- Whisper có thể nghe sai tên riêng, số liệu, câu nói nhanh hoặc chồng tiếng. Luôn rà soát phụ đề trước khi dùng.
- File có DRM hoặc bị hỏng sẽ không đọc được. Trình duyệt không có WebGPU sẽ chạy WASM/CPU chậm hơn.

## Chạy local

Yêu cầu Node.js 20+.

```bash
npm install
npm run dev      # mở địa chỉ Vite in ra, mặc định http://localhost:5173
npm test         # unit test parser/converter phụ đề + probe
npm run build    # build production vào dist/
npm run preview  # xem thử bản build (đã kèm header COOP/COEP)
```

Lưu ý: repo có `.npmrc` với `ignore-scripts=true`. Lý do: `@huggingface/transformers` kéo theo
`onnxruntime-node`, mà postinstall của nó tải binary CUDA native rất nặng — app này chạy Whisper
trong trình duyệt bằng `onnxruntime-web` nên không cần. Bỏ qua install script giúp build local,
Cloudflare Pages và Vercel nhanh và ổn định hơn.

## Deploy Cloudflare Pages (ưu tiên)

1. Đẩy code lên repo GitHub (dự kiến `khahdihdz/lausub`, nhánh `main`).
2. Vào Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**, chọn repo.
3. Cấu hình build:
   - Production branch: `main`
   - Framework preset: `Vite` (hoặc None)
   - Build command: `npm run build`
   - Build output directory: `dist`
4. Bấm **Save and Deploy**. Mỗi lần push lên `main`, Cloudflare tự build và deploy lại.

File `public/_headers` và `public/_redirects` đã chuẩn bị sẵn: header COOP/COEP cho
`crossOriginIsolated` (FFmpeg đa luồng) và fallback SPA về `index.html`.

### Vì sao COEP là `credentialless` thay vì `require-corp`?

Spec ban đầu ghi `Cross-Origin-Embedder-Policy: require-corp`. Trang này tải tài nguyên
cross-origin ở lần dùng đầu: model Whisper từ Hugging Face CDN, FFmpeg core và ONNX Runtime
từ jsDelivr. Kiểm tra header thật ngày 2026-12-17: jsDelivr gửi
`Cross-Origin-Resource-Policy: cross-origin` + `Access-Control-Allow-Origin: *` (qua được
`require-corp`), nhưng Hugging Face **không** gửi CORP (chỉ có CORS: phản chiếu Origin cho
file JSON, `*` cho file model sau redirect). `require-corp` vì vậy có nguy cơ chặn file model
tùy cách trình duyệt xử lý chuỗi redirect. `credentialless` vẫn bật được
`crossOriginIsolated` + SharedArrayBuffer trên Chromium (điều kiện cho FFmpeg đa luồng,
đã kiểm chứng `crossOriginIsolated === true` ở bản preview local), nhưng cho phép tải tài
nguyên cross-origin không kèm cookie/credential. Nếu một trình duyệt không hỗ trợ
`credentialless`/SharedArrayBuffer, app tự dùng FFmpeg đơn luồng và Whisper WASM, vẫn chạy
được nhưng chậm hơn.

## Deploy Vercel (thay thế)

1. Vào Vercel → **Add New Project** → Import repo GitHub.
2. Framework preset: `Vite`, Build command: `npm run build`, Output directory: `dist`.
3. Deploy. File `vercel.json` đã khai báo sẵn header COOP/COEP và rewrite SPA tương đương bản Cloudflare.

## Kiểm chứng sau khi deploy

- Trang mở công khai, không lỗi console.
- Response header có `Cross-Origin-Opener-Policy: same-origin` và `Cross-Origin-Embedder-Policy: credentialless`; `crossOriginIsolated === true` trên Chrome/Edge.
- Chọn một video MKV ngắn có phụ đề nhúng: tách sub thành công và xuất được `.srt`.
- Chọn một video ngắn có thoại: tạo sub tự động bằng model Tiny thành công trên bản live.

## Cấu trúc thư mục

```
public/            _headers, _redirects, logo/favicon/og-image (SVG)
src/App.tsx        giao diện chính và luồng xử lý
src/components/    trình biên tập phụ đề
src/lib/           parser/converter phụ đề, probe FFmpeg, model, lưu nháp
src/workers/       Web Worker chạy Whisper
src/lib/*.test.ts  unit test (vitest)
```
