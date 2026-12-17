// Whisper model choices. Download sizes below are the real byte sizes of the
// quantized (q8) ONNX files + tokenizer in each onnx-community repo on
// Hugging Face, checked 2026-12-17:
//   whisper-tiny : encoder_model_quantized.onnx 10,124,990 B
//                  decoder_model_merged_quantized.onnx 30,719,241 B
//                  tokenizer.json 2,480,466 B  (+ small JSON configs)
//   whisper-base : encoder 23,201,314 B, decoder 53,693,315 B, tokenizer 2,480,466 B
//   whisper-small: encoder 92,326,160 B, decoder 156,750,845 B, tokenizer 2,480,466 B
// When WebGPU is used, the encoder is loaded in fp32 and the decoder in q4,
// so the first download differs from the q8 size shown; the progress bar
// always shows the real bytes being downloaded.

export interface WhisperModel {
  id: string;
  label: string;
  repo: string;
  q8Bytes: number;
  speedNote: string;
  accuracyNote: string;
  recommendedFor: string;
}

export const WHISPER_MODELS: WhisperModel[] = [
  {
    id: 'tiny',
    label: 'Tiny',
    repo: 'onnx-community/whisper-tiny',
    q8Bytes: 10_124_990 + 30_719_241 + 2_480_466,
    speedNote: 'Nhanh nhất',
    accuracyNote: 'Độ chính xác thấp nhất, dễ sai tên riêng và câu dài',
    recommendedFor: 'Thử nhanh, điện thoại yếu, video ngắn',
  },
  {
    id: 'base',
    label: 'Base',
    repo: 'onnx-community/whisper-base',
    q8Bytes: 23_201_314 + 53_693_315 + 2_480_466,
    speedNote: 'Chậm hơn Tiny khoảng 2–3 lần',
    accuracyNote: 'Cân bằng tốc độ và độ chính xác cho tiếng Việt',
    recommendedFor: 'Lựa chọn mặc định cho hầu hết video',
  },
  {
    id: 'small',
    label: 'Small',
    repo: 'onnx-community/whisper-small',
    q8Bytes: 92_326_160 + 156_750_845 + 2_480_466,
    speedNote: 'Chậm nhất, tốn RAM nhất',
    accuracyNote: 'Chính xác nhất trong 3 model, nhất là tiếng Việt',
    recommendedFor: 'Máy tính khỏe; không khuyến nghị trên điện thoại',
  },
];

export const LANGUAGES: { value: string; label: string }[] = [
  { value: 'auto', label: 'Tự động nhận diện' },
  { value: 'vi', label: 'Tiếng Việt' },
  { value: 'en', label: 'Tiếng Anh' },
  { value: 'zh', label: 'Tiếng Trung' },
  { value: 'ja', label: 'Tiếng Nhật' },
  { value: 'ko', label: 'Tiếng Hàn' },
  { value: 'fr', label: 'Tiếng Pháp' },
  { value: 'de', label: 'Tiếng Đức' },
  { value: 'es', label: 'Tiếng Tây Ban Nha' },
  { value: 'th', label: 'Tiếng Thái' },
];
