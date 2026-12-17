import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CueEditor from './components/CueEditor';
import { baseName, downloadBlob } from './lib/download';
import {
  extractAudioSamples,
  extractRawSubtitleMkv,
  extractSubtitleCues,
  isMultiThreadAvailable,
  muxSoftSubtitles,
  probeFile,
  terminateFFmpeg,
} from './lib/ffmpeg';
import { LANGUAGES, WHISPER_MODELS } from './lib/models';
import { formatBytes, formatDuration, isImageSubtitle, type ProbeInfo, type StreamInfo } from './lib/probe';
import { deleteDraft, loadDraft, saveDraft, type Draft } from './lib/storage';
import {
  parseSubtitles,
  serialize,
  sortCues,
  toSrt,
  validateCues,
  type Cue,
  type SubtitleFormat,
} from './lib/subtitles';
import { transcribeWithWhisper, type WhisperJob } from './lib/whisperClient';

interface BusyState {
  stage: string;
  /** 0..1, or null for indeterminate */
  progress: number | null;
  startedAt: number;
}

interface SubStyle {
  fontSize: number;
  color: string;
  bgOpacity: number;
  position: 'bottom' | 'middle' | 'top';
}

const MEDIA_EXTENSIONS = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'ogg', 'flac'];
const EXPORT_FORMATS: { format: SubtitleFormat; label: string; mime: string }[] = [
  { format: 'srt', label: 'SRT', mime: 'application/x-subrip' },
  { format: 'vtt', label: 'WebVTT', mime: 'text/vtt' },
  { format: 'ass', label: 'ASS', mime: 'text/x-ssa' },
  { format: 'txt', label: 'TXT (chỉ chữ)', mime: 'text/plain' },
  { format: 'json', label: 'JSON', mime: 'application/json' },
];

function streamLabel(stream: StreamInfo): string {
  const parts = [`#${stream.index}`, stream.codec];
  if (stream.language) parts.push(stream.language);
  if (stream.title) parts.push(`“${stream.title}”`);
  if (stream.isDefault) parts.push('mặc định');
  if (stream.isForced) parts.push('forced');
  return parts.join(' · ');
}

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeInfo | null>(null);
  const [cues, setCues] = useState<Cue[]>([]);
  const [cueSource, setCueSource] = useState('');
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [elapsed, setElapsed] = useState(0);

  const [audioStreamIndex, setAudioStreamIndex] = useState<number | null>(null);
  const [modelId, setModelId] = useState('base');
  const [language, setLanguage] = useState('auto');
  const [task, setTask] = useState<'transcribe' | 'translate'>('transcribe');
  const [device, setDevice] = useState<'auto' | 'webgpu' | 'wasm'>('auto');
  const [selectedSubStreams, setSelectedSubStreams] = useState<Set<number>>(new Set());
  const [style, setStyle] = useState<SubStyle>({ fontSize: 22, color: '#ffffff', bgOpacity: 0.65, position: 'bottom' });

  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);
  const runIdRef = useRef(0);
  const whisperJobRef = useRef<WhisperJob | null>(null);

  const audioStreams = useMemo(() => probe?.streams.filter((s) => s.kind === 'audio') ?? [], [probe]);
  const subtitleStreams = useMemo(() => probe?.streams.filter((s) => s.kind === 'subtitle') ?? [], [probe]);
  const videoStream = useMemo(() => probe?.streams.find((s) => s.kind === 'video'), [probe]);
  const warnings = useMemo(() => validateCues(cues), [cues]);
  const sortedCues = useMemo(() => sortCues(cues), [cues]);
  const activeCue = useMemo(
    () => sortedCues.find((c) => currentTime >= c.start && currentTime < c.end) ?? null,
    [sortedCues, currentTime],
  );
  const selectedModel = WHISPER_MODELS.find((m) => m.id === modelId) ?? WHISPER_MODELS[1];
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;

  // --- draft load / save -----------------------------------------------------
  useEffect(() => {
    loadDraft().then((found) => {
      if (found) setDraft(found);
    });
  }, []);

  useEffect(() => {
    if (cues.length === 0) return;
    const timer = setTimeout(() => {
      void saveDraft({ cues, sourceName: cueSource || file?.name || 'phụ đề', savedAt: Date.now() });
    }, 800);
    return () => clearTimeout(timer);
  }, [cues, cueSource, file]);

  // --- busy elapsed timer ----------------------------------------------------
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - busy.startedAt) / 1000)), 500);
    return () => clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    return () => {
      if (fileUrl) URL.revokeObjectURL(fileUrl);
    };
  }, [fileUrl]);

  const beginRun = (stage: string): number => {
    runIdRef.current += 1;
    setError('');
    setNotice('');
    setElapsed(0);
    setBusy({ stage, progress: null, startedAt: Date.now() });
    return runIdRef.current;
  };

  const updateBusy = (runId: number, patch: Partial<BusyState>) => {
    if (runIdRef.current !== runId) return;
    setBusy((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const endRun = (runId: number) => {
    if (runIdRef.current === runId) setBusy(null);
  };

  const cancelRun = () => {
    runIdRef.current += 1;
    whisperJobRef.current?.cancel();
    whisperJobRef.current = null;
    terminateFFmpeg();
    setBusy(null);
    setNotice('Đã hủy tác vụ. Bạn có thể chạy lại ngay mà không cần tải lại trang.');
  };

  // --- file handling ---------------------------------------------------------
  const handleMediaFile = useCallback(async (selected: File) => {
    const ext = selected.name.split('.').pop()?.toLowerCase() ?? '';
    if (!MEDIA_EXTENSIONS.includes(ext) && !selected.type.startsWith('video/') && !selected.type.startsWith('audio/')) {
      setError(
        `Định dạng “.${ext || '?'}” chưa được hỗ trợ. Hãy chọn video/audio: ${MEDIA_EXTENSIONS.join(', ').toUpperCase()}.`,
      );
      return;
    }
    setFile(selected);
    setProbe(null);
    setAudioStreamIndex(null);
    setSelectedSubStreams(new Set());
    setCurrentTime(0);
    setFileUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(selected);
    });

    const runId = beginRun('Đang đọc thông tin file và các luồng…');
    try {
      const info = await probeFile(selected, (message) => updateBusy(runId, { stage: message }));
      if (runIdRef.current !== runId) return;
      setProbe(info);
      const firstAudio = info.streams.find((s) => s.kind === 'audio');
      setAudioStreamIndex(firstAudio ? firstAudio.index : null);
      setSelectedSubStreams(
        new Set(info.streams.filter((s) => s.kind === 'subtitle' && !isImageSubtitle(s.codec)).map((s) => s.index)),
      );
      const subCount = info.streams.filter((s) => s.kind === 'subtitle').length;
      setNotice(
        subCount > 0
          ? `Đã đọc xong file: tìm thấy ${subCount} luồng phụ đề nhúng. Bạn có thể tách sub hoặc tạo sub tự động bên dưới.`
          : 'Đã đọc xong file: không có phụ đề nhúng. Bạn có thể tạo sub tự động từ giọng nói bên dưới.',
      );
    } catch (err) {
      if (runIdRef.current === runId) {
        setError(err instanceof Error ? err.message : 'Không đọc được file này.');
      }
    } finally {
      endRun(runId);
    }
    // beginRun/updateBusy/endRun are stable enough for this flow
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubtitleFile = async (selected: File) => {
    setError('');
    try {
      const text = await selected.text();
      const parsed = parseSubtitles(selected.name, text);
      setCues(parsed);
      setCueSource(selected.name);
      setNotice(`Đã nhập ${parsed.length} câu phụ đề từ “${selected.name}”. Bạn có thể sửa và xuất lại ở định dạng khác.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không đọc được file phụ đề này.');
    }
  };

  // --- auto subtitles --------------------------------------------------------
  const runAutoSubtitles = async () => {
    if (!file || busy) return;
    const runId = beginRun('Đang trích xuất audio 16 kHz từ video…');
    try {
      const samples = await extractAudioSamples(
        file,
        audioStreamIndex,
        (ratio) => updateBusy(runId, { progress: ratio * 0.2 }),
        (message) => updateBusy(runId, { stage: message }),
      );
      if (runIdRef.current !== runId) return;
      if (samples.length < 16000) {
        throw new Error('Audio trích xuất quá ngắn (dưới 1 giây) nên không nhận diện được.');
      }
      updateBusy(runId, {
        stage: `Đang tải model Whisper ${selectedModel.label} (lần đầu cần internet, sau đó dùng bản đã cache)…`,
        progress: 0.2,
      });
      const job = transcribeWithWhisper(
        { repo: selectedModel.repo, device, language, task, audio: samples },
        {
          onModelProgress: (loaded, total) => {
            updateBusy(runId, {
              stage: `Đang tải model Whisper ${selectedModel.label}: ${formatBytes(loaded)} / ${formatBytes(total)}…`,
              progress: total > 0 ? 0.2 + (loaded / total) * 0.3 : null,
            });
          },
          onModelReady: (deviceUsed) => {
            updateBusy(runId, {
              stage: `Đang nhận diện giọng nói bằng ${deviceUsed === 'webgpu' ? 'WebGPU' : 'WASM/CPU'} — video dài sẽ mất vài phút, đừng đóng tab…`,
              progress: null,
            });
          },
          onFallback: (message) => setNotice(message),
        },
      );
      whisperJobRef.current = job;
      const result = await job.promise;
      if (runIdRef.current !== runId) return;
      if (result.cues.length === 0) {
        throw new Error(
          'Whisper không nghe thấy lời thoại nào trong audio này. Hãy kiểm tra lại luồng audio đã chọn, hoặc thử model lớn hơn.',
        );
      }
      setCues(result.cues);
      setCueSource(file.name);
      setNotice(
        `Đã tạo ${result.cues.length} câu phụ đề bằng model ${selectedModel.label} (${result.deviceUsed === 'webgpu' ? 'WebGPU' : 'WASM/CPU'}). Hãy rà soát lại ở phần biên tập trước khi xuất file.`,
      );
    } catch (err) {
      if (runIdRef.current === runId && !(err instanceof Error && err.message === '__cancelled__')) {
        setError(err instanceof Error ? err.message : 'Tạo phụ đề tự động thất bại.');
      }
    } finally {
      whisperJobRef.current = null;
      endRun(runId);
    }
  };

  // --- extract embedded subtitles -------------------------------------------
  const extractOneToEditor = async (stream: StreamInfo) => {
    if (!file || busy) return;
    const runId = beginRun(`Đang tách luồng phụ đề ${streamLabel(stream)}…`);
    try {
      const extracted = await extractSubtitleCues(file, stream.index, (message) =>
        updateBusy(runId, { stage: message }),
      );
      if (runIdRef.current !== runId) return;
      setCues(extracted);
      setCueSource(file.name);
      setNotice(`Đã tách ${extracted.length} câu từ luồng ${streamLabel(stream)} vào trình biên tập.`);
    } catch (err) {
      if (runIdRef.current === runId) setError(err instanceof Error ? err.message : 'Tách phụ đề thất bại.');
    } finally {
      endRun(runId);
    }
  };

  const extractSelectedAsFiles = async () => {
    if (!file || busy || selectedSubStreams.size === 0) return;
    const runId = beginRun('Đang tách các luồng phụ đề đã chọn…');
    try {
      let done = 0;
      for (const stream of subtitleStreams.filter((s) => selectedSubStreams.has(s.index))) {
        updateBusy(runId, { stage: `Đang tách luồng ${streamLabel(stream)} (${done + 1}/${selectedSubStreams.size})…` });
        const extracted = await extractSubtitleCues(file, stream.index);
        if (runIdRef.current !== runId) return;
        const lang = stream.language ?? `stream${stream.index}`;
        downloadBlob(toSrt(extracted), `${baseName(file.name)}.${lang}.srt`, 'application/x-subrip');
        done += 1;
      }
      setNotice(`Đã tách và tải xuống ${done} file .srt. Nếu trình duyệt chặn tải nhiều file, hãy cho phép tải xuống rồi thử lại.`);
    } catch (err) {
      if (runIdRef.current === runId) setError(err instanceof Error ? err.message : 'Tách phụ đề thất bại.');
    } finally {
      endRun(runId);
    }
  };

  const extractRaw = async (stream: StreamInfo) => {
    if (!file || busy) return;
    const runId = beginRun(`Đang tách luồng phụ đề gốc ${streamLabel(stream)}…`);
    try {
      const data = await extractRawSubtitleMkv(file, stream.index, (message) =>
        updateBusy(runId, { stage: message }),
      );
      if (runIdRef.current !== runId) return;
      downloadBlob(data, `${baseName(file.name)}.${stream.language ?? `stream${stream.index}`}.subtitle.mkv`, 'video/x-matroska');
      setNotice('Đã tải luồng phụ đề gốc (dạng ảnh, giữ nguyên không OCR) trong file .mkv chỉ chứa luồng phụ đề.');
    } catch (err) {
      if (runIdRef.current === runId) setError(err instanceof Error ? err.message : 'Tách luồng gốc thất bại.');
    } finally {
      endRun(runId);
    }
  };

  // --- export ----------------------------------------------------------------
  const exportCues = (format: SubtitleFormat, mime: string) => {
    if (cues.length === 0) return;
    const name = `${baseName(cueSource || file?.name || 'phu-de')}.${format}`;
    downloadBlob(serialize(cues, format, baseName(cueSource || 'Lẩu Sub')), name, mime);
    setNotice(`Đã xuất ${cues.length} câu ra file ${name}.`);
  };

  const muxToMkv = async () => {
    if (!file || cues.length === 0 || busy) return;
    const runId = beginRun('Đang đóng gói phụ đề mềm vào MKV (không nén lại hình/tiếng)…');
    try {
      const data = await muxSoftSubtitles(file, toSrt(cues), (ratio) => updateBusy(runId, { progress: ratio }));
      if (runIdRef.current !== runId) return;
      downloadBlob(data, `${baseName(file.name)}.vi-sub.mkv`, 'video/x-matroska');
      setNotice('Đã đóng gói xong: file MKV mới chứa video gốc kèm luồng phụ đề mềm có thể bật/tắt khi xem.');
    } catch (err) {
      if (runIdRef.current === runId) setError(err instanceof Error ? err.message : 'Đóng gói MKV thất bại.');
    } finally {
      endRun(runId);
    }
  };

  const seekTo = (seconds: number) => {
    const media = mediaRef.current;
    if (!media) return;
    media.currentTime = seconds;
    void media.play().catch(() => undefined);
  };

  const restoreDraft = () => {
    if (!draft) return;
    setCues(draft.cues);
    setCueSource(draft.sourceName);
    setNotice(
      `Đã khôi phục bản nháp ${draft.cues.length} câu từ “${draft.sourceName}”. Lưu ý: file video không được lưu, hãy chọn lại video nếu muốn xem kèm hình.`,
    );
    setDraft(null);
  };

  const discardDraft = async () => {
    await deleteDraft();
    setDraft(null);
    setNotice('Đã xóa bản nháp phụ đề đã lưu trên trình duyệt này.');
  };

  // --- honest limit warnings --------------------------------------------------
  const fileWarnings: string[] = [];
  if (file && file.size > 500 * 1024 * 1024) {
    fileWarnings.push(
      `File nặng ${formatBytes(file.size)}: toàn bộ file phải nạp vào RAM của trình duyệt. Máy yếu hoặc điện thoại rất dễ hết bộ nhớ và treo tab — hãy cân nhắc cắt ngắn video trước.`,
    );
  } else if (file && file.size > 200 * 1024 * 1024) {
    fileWarnings.push(
      `File nặng ${formatBytes(file.size)}: xử lý trong trình duyệt sẽ tốn nhiều RAM. Đóng bớt tab khác trước khi chạy.`,
    );
  }
  if (probe?.durationSec && probe.durationSec > 1800) {
    fileWarnings.push(
      `Video dài ${formatDuration(probe.durationSec)}: nhận diện giọng nói trong trình duyệt có thể mất rất lâu (tùy máy, có thể lâu hơn thời lượng video).`,
    );
  }
  if (modelId === 'small') {
    fileWarnings.push(
      `Model Small tải lần đầu khoảng ${formatBytes(selectedModel.q8Bytes)} (bản WASM q8) và tốn RAM nhất — không khuyến nghị trên điện thoại${deviceMemory ? ` (thiết bị báo RAM khoảng ${deviceMemory} GB)` : ''}.`,
    );
  }
  const noAudio = probe !== null && audioStreams.length === 0;

  return (
    <div className="min-h-screen">
      <header className="border-b border-orange-200 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-3">
          <img src="/logo.svg" alt="Logo Lẩu Sub" className="h-11 w-11" />
          <div>
            <p className="text-xl font-extrabold leading-tight text-stone-900">Lẩu Sub</p>
            <p className="text-sm leading-tight text-stone-500">Tự động tạo sub · Tách sub từ video</p>
          </div>
          <span className="ml-auto rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">
            Riêng tư: video không rời khỏi thiết bị
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-16">
        <section className="py-8 text-center">
          <h1 className="text-3xl font-extrabold text-stone-900 sm:text-4xl">
            Tạo phụ đề tự động và tách sub cho video
          </h1>
          <p className="mx-auto mt-3 max-w-2xl text-base text-stone-600">
            Nhận diện giọng nói bằng Whisper và tách phụ đề nhúng trong MKV/MP4 bằng FFmpeg — tất cả chạy ngay trong
            trình duyệt của bạn. Không upload video, không tài khoản, không API key.
          </p>
        </section>

        {draft && cues.length === 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3" role="status">
            <p className="text-sm text-amber-900">
              Có bản nháp <strong>{draft.cues.length} câu</strong> từ “{draft.sourceName}” lưu lúc{' '}
              {new Date(draft.savedAt).toLocaleString('vi-VN')}. Chỉ phụ đề được lưu — file video không được lưu trên
              trình duyệt.
            </p>
            <div className="ml-auto flex gap-2">
              <button type="button" onClick={restoreDraft} className="rounded-lg bg-amber-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-amber-700">
                Khôi phục nháp
              </button>
              <button type="button" onClick={() => void discardDraft()} className="rounded-lg border border-amber-400 px-3 py-1.5 text-sm font-semibold text-amber-900 hover:bg-amber-100">
                Xóa nháp
              </button>
            </div>
          </div>
        )}

        {/* Dropzone */}
        <section
          aria-label="Chọn file video"
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const dropped = e.dataTransfer.files[0];
            if (dropped) void handleMediaFile(dropped);
          }}
          className={`rounded-3xl border-2 border-dashed px-4 py-10 text-center transition-colors ${
            dragOver ? 'border-orange-500 bg-orange-100' : 'border-orange-300 bg-white'
          }`}
        >
          <p className="text-lg font-bold text-stone-900">Kéo-thả video vào đây</p>
          <p className="mt-1 text-sm text-stone-500">
            Hỗ trợ MP4, MKV, WebM, MOV, AVI và audio MP3, WAV, M4A, OGG, FLAC. Lần đầu dùng cần internet để tải bộ xử
            lý FFmpeg (khoảng 32 MB) và model Whisper; các lần sau trình duyệt dùng bản đã cache.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-xl bg-orange-600 px-5 py-2.5 font-semibold text-white shadow-sm hover:bg-orange-700"
            >
              Chọn video / audio
            </button>
            <button
              type="button"
              onClick={() => subInputRef.current?.click()}
              className="rounded-xl border border-orange-400 bg-white px-5 py-2.5 font-semibold text-orange-800 hover:bg-orange-50"
            >
              Nhập file phụ đề SRT / VTT / ASS
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,audio/*,.mkv,.avi,.mov,.m4v,.flac"
            className="hidden"
            aria-label="Chọn file video hoặc audio"
            onChange={(e) => {
              const selected = e.target.files?.[0];
              if (selected) void handleMediaFile(selected);
              e.target.value = '';
            }}
          />
          <input
            ref={subInputRef}
            type="file"
            accept=".srt,.vtt,.ass,.ssa"
            className="hidden"
            aria-label="Chọn file phụ đề"
            onChange={(e) => {
              const selected = e.target.files?.[0];
              if (selected) void handleSubtitleFile(selected);
              e.target.value = '';
            }}
          />
        </section>

        {/* Status / progress / alerts */}
        {busy && (
          <div className="mt-4 rounded-2xl border border-orange-200 bg-white px-4 py-4 shadow-sm" role="status" aria-live="polite">
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-semibold text-stone-900">{busy.stage}</p>
              <span className="text-sm text-stone-500">Đã chạy {elapsed} giây</span>
              <button
                type="button"
                onClick={cancelRun}
                className="ml-auto rounded-lg border border-red-300 px-3 py-1.5 text-sm font-semibold text-red-700 hover:bg-red-50"
              >
                Hủy tác vụ
              </button>
            </div>
            <div className="mt-3 h-3 overflow-hidden rounded-full bg-orange-100">
              {busy.progress !== null ? (
                <div
                  className="h-full rounded-full bg-orange-600 transition-all"
                  style={{ width: `${Math.round(busy.progress * 100)}%` }}
                />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-orange-500" />
              )}
            </div>
            {busy.progress !== null && <p className="mt-1 text-right text-xs text-stone-500">{Math.round(busy.progress * 100)}%</p>}
          </div>
        )}
        {error && (
          <div className="mt-4 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-red-900" role="alert">
            <strong>Có lỗi:</strong> {error}
          </div>
        )}
        {notice && !busy && (
          <div className="mt-4 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-emerald-900" role="status">
            {notice}
          </div>
        )}

        {/* File info */}
        {file && (
          <section aria-label="Thông tin file" className="mt-6 rounded-2xl border border-orange-200 bg-white px-4 py-4 shadow-sm">
            <h2 className="break-all text-base font-bold text-stone-900">{file.name}</h2>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-stone-600 sm:grid-cols-4">
              <div>
                <dt className="font-semibold text-stone-500">Dung lượng</dt>
                <dd>{formatBytes(file.size)}</dd>
              </div>
              <div>
                <dt className="font-semibold text-stone-500">Thời lượng</dt>
                <dd>{formatDuration(probe?.durationSec ?? null)}</dd>
              </div>
              <div>
                <dt className="font-semibold text-stone-500">Độ phân giải</dt>
                <dd>{videoStream?.width ? `${videoStream.width}×${videoStream.height}` : 'không có hình'}</dd>
              </div>
              <div>
                <dt className="font-semibold text-stone-500">Luồng</dt>
                <dd>
                  {probe
                    ? `${audioStreams.length} audio · ${subtitleStreams.length} phụ đề`
                    : 'đang đọc…'}
                </dd>
              </div>
            </dl>
            {probe && (
              <ul className="mt-3 space-y-1 text-sm text-stone-600">
                {probe.streams.map((stream) => (
                  <li key={stream.index} className="break-words">
                    <span className="font-semibold capitalize text-stone-800">
                      {stream.kind === 'video' ? 'Hình' : stream.kind === 'audio' ? 'Tiếng' : stream.kind === 'subtitle' ? 'Phụ đề' : 'Khác'}:
                    </span>{' '}
                    {streamLabel(stream)}
                    {stream.detail ? <span className="text-stone-400"> — {stream.detail}</span> : null}
                  </li>
                ))}
              </ul>
            )}
            {fileWarnings.map((warning, i) => (
              <p key={i} className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900" role="alert">
                ⚠ {warning}
              </p>
            ))}
          </section>
        )}

        {/* Two main actions */}
        {file && (
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <section aria-label="Tạo sub tự động" className="rounded-2xl border border-orange-200 bg-white px-4 py-4 shadow-sm">
              <h2 className="text-lg font-extrabold text-stone-900">1 · Tạo sub tự động từ giọng nói</h2>
              <p className="mt-1 text-sm text-stone-600">
                Whisper nghe audio và viết phụ đề kèm mốc thời gian. Độ chính xác phụ thuộc model và độ rõ của tiếng.
              </p>

              <label className="mt-4 block text-sm font-semibold text-stone-800" htmlFor="audio-stream">
                Luồng tiếng
              </label>
              {audioStreams.length > 0 ? (
                <select
                  id="audio-stream"
                  value={audioStreamIndex ?? ''}
                  onChange={(e) => setAudioStreamIndex(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                >
                  {audioStreams.map((stream) => (
                    <option key={stream.index} value={stream.index}>
                      {streamLabel(stream)}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="mt-1 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
                  {probe ? 'File này không có luồng tiếng nên không tạo sub tự động được.' : 'Đang đọc danh sách luồng…'}
                </p>
              )}

              <fieldset className="mt-4">
                <legend className="text-sm font-semibold text-stone-800">Model Whisper (tải lần đầu, sau đó dùng bản cache)</legend>
                <div className="mt-2 space-y-2">
                  {WHISPER_MODELS.map((model) => (
                    <label
                      key={model.id}
                      className={`flex cursor-pointer gap-3 rounded-xl border px-3 py-2.5 ${
                        modelId === model.id ? 'border-orange-500 bg-orange-50' : 'border-stone-200 hover:bg-stone-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="whisper-model"
                        value={model.id}
                        checked={modelId === model.id}
                        onChange={() => setModelId(model.id)}
                        className="mt-1 h-4 w-4 accent-orange-600"
                      />
                      <span className="text-sm">
                        <span className="font-bold text-stone-900">
                          {model.label} · khoảng {formatBytes(model.q8Bytes)}
                        </span>
                        <span className="block text-stone-600">
                          {model.speedNote}. {model.accuracyNote}.
                        </span>
                        <span className="block text-stone-500">{model.recommendedFor}.</span>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="mt-1 text-xs text-stone-500">
                  Dung lượng trên là bản WASM q8 (encoder + decoder + tokenizer, số liệu từ repo model trên Hugging
                  Face). Khi chạy WebGPU, model tải bản fp32/q4 nên dung lượng lần đầu sẽ khác — thanh tiến trình luôn
                  hiện số byte thật đang tải.
                </p>
              </fieldset>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-semibold text-stone-800" htmlFor="language">
                    Ngôn ngữ thoại
                  </label>
                  <select
                    id="language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-2 py-2 text-sm"
                  >
                    {LANGUAGES.map((lang) => (
                      <option key={lang.value} value={lang.value}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-stone-800" htmlFor="task">
                    Kết quả
                  </label>
                  <select
                    id="task"
                    value={task}
                    onChange={(e) => setTask(e.target.value as 'transcribe' | 'translate')}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-2 py-2 text-sm"
                  >
                    <option value="transcribe">Giữ nguyên ngôn ngữ</option>
                    <option value="translate">Dịch sang tiếng Anh</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-semibold text-stone-800" htmlFor="device">
                    Bộ xử lý
                  </label>
                  <select
                    id="device"
                    value={device}
                    onChange={(e) => setDevice(e.target.value as 'auto' | 'webgpu' | 'wasm')}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-2 py-2 text-sm"
                  >
                    <option value="auto">Tự động (WebGPU nếu có)</option>
                    <option value="webgpu">WebGPU (GPU)</option>
                    <option value="wasm">WASM (CPU)</option>
                  </select>
                  <p className="mt-1 text-xs text-stone-500">
                    {hasWebGpu
                      ? 'Trình duyệt này có WebGPU.'
                      : 'Trình duyệt này không có WebGPU — sẽ chạy WASM/CPU, chậm hơn.'}{' '}
                    FFmpeg: {isMultiThreadAvailable() ? 'đa luồng' : 'đơn luồng'}.
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={!file || busy !== null || noAudio || audioStreamIndex === null}
                onClick={() => void runAutoSubtitles()}
                className="mt-5 w-full rounded-xl bg-orange-600 px-5 py-3 font-bold text-white shadow-sm hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? 'Đang xử lý…' : `Tạo phụ đề bằng model ${selectedModel.label}`}
              </button>
              {noAudio && <p className="mt-2 text-sm text-red-700">Không chạy được vì file không có luồng tiếng.</p>}
            </section>

            <section aria-label="Tách sub từ video" className="rounded-2xl border border-orange-200 bg-white px-4 py-4 shadow-sm">
              <h2 className="text-lg font-extrabold text-stone-900">2 · Tách sub có sẵn trong video</h2>
              <p className="mt-1 text-sm text-stone-600">
                Lấy phụ đề nhúng trong MKV/MP4/WebM ra file riêng, hoặc đưa vào trình biên tập để sửa rồi xuất SRT/VTT/ASS.
              </p>

              {!probe && <p className="mt-4 text-sm text-stone-500">Đang đọc danh sách luồng phụ đề…</p>}
              {probe && subtitleStreams.length === 0 && (
                <p className="mt-4 rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
                  Video này không có phụ đề nhúng. Nếu chữ đã cháy cứng vào hình (hardsub) thì bản này chưa tách được —
                  hãy dùng “Tạo sub tự động” ở bên trái.
                </p>
              )}

              <ul className="mt-4 space-y-3">
                {subtitleStreams.map((stream) => {
                  const imageBased = isImageSubtitle(stream.codec);
                  return (
                    <li key={stream.index} className="rounded-xl border border-stone-200 px-3 py-3">
                      <div className="flex flex-wrap items-start gap-2">
                        {!imageBased && (
                          <input
                            type="checkbox"
                            aria-label={`Chọn luồng phụ đề ${streamLabel(stream)} để tách hàng loạt`}
                            checked={selectedSubStreams.has(stream.index)}
                            onChange={(e) => {
                              setSelectedSubStreams((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(stream.index);
                                else next.delete(stream.index);
                                return next;
                              });
                            }}
                            className="mt-1 h-4 w-4 accent-orange-600"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm font-bold text-stone-900">{streamLabel(stream)}</p>
                          {imageBased ? (
                            <p className="mt-0.5 text-sm text-amber-800">
                              Phụ đề dạng ảnh ({stream.codec}) — không chuyển trực tiếp thành chữ được và Lẩu Sub không
                              giả vờ OCR. Bạn chỉ tải được luồng gốc giữ nguyên.
                            </p>
                          ) : (
                            <p className="mt-0.5 text-sm text-stone-500">Phụ đề dạng chữ — tách và chuyển định dạng được.</p>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {!imageBased && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void extractOneToEditor(stream)}
                            className="rounded-lg bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                          >
                            Tách vào trình biên tập
                          </button>
                        )}
                        {imageBased && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void extractRaw(stream)}
                            className="rounded-lg border border-amber-400 px-3 py-1.5 text-sm font-semibold text-amber-900 hover:bg-amber-50 disabled:opacity-50"
                          >
                            Tải luồng gốc (.mkv)
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>

              {subtitleStreams.some((s) => !isImageSubtitle(s.codec)) && (
                <button
                  type="button"
                  disabled={busy !== null || selectedSubStreams.size === 0}
                  onClick={() => void extractSelectedAsFiles()}
                  className="mt-4 w-full rounded-xl border border-orange-400 px-5 py-2.5 font-bold text-orange-800 hover:bg-orange-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Tách {selectedSubStreams.size} luồng đã chọn thành file .srt
                </button>
              )}
            </section>
          </div>
        )}

        {/* Player + editor */}
        {(file || cues.length > 0) && (
          <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
            <section aria-label="Trình phát và xuất file" className="rounded-2xl border border-orange-200 bg-white px-4 py-4 shadow-sm lg:sticky lg:top-4">
              <h2 className="text-lg font-extrabold text-stone-900">Xem thử và xuất file</h2>
              {file && fileUrl ? (
                <div className="relative mt-3 overflow-hidden rounded-xl bg-black">
                  {videoStream || file.type.startsWith('video/') ? (
                    <video
                      ref={(el) => {
                        mediaRef.current = el;
                      }}
                      src={fileUrl}
                      controls
                      playsInline
                      className="max-h-[420px] w-full"
                      onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                      onSeeked={(e) => setCurrentTime(e.currentTarget.currentTime)}
                    />
                  ) : (
                    <div className="px-4 py-10">
                      <audio
                        ref={(el) => {
                          mediaRef.current = el;
                        }}
                        src={fileUrl}
                        controls
                        className="w-full"
                        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                        onSeeked={(e) => setCurrentTime(e.currentTarget.currentTime)}
                      />
                    </div>
                  )}
                  {activeCue && (
                    <div
                      className={`pointer-events-none absolute inset-x-0 flex justify-center px-4 ${
                        style.position === 'bottom' ? 'bottom-12' : style.position === 'top' ? 'top-4' : 'top-1/2 -translate-y-1/2'
                      }`}
                    >
                      <p
                        className="max-w-full whitespace-pre-line rounded-md px-3 py-1 text-center font-semibold leading-snug"
                        style={{
                          fontSize: style.fontSize,
                          color: style.color,
                          backgroundColor: `rgba(0,0,0,${style.bgOpacity})`,
                          textShadow: '0 1px 2px rgba(0,0,0,0.9)',
                        }}
                      >
                        {activeCue.text}
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <p className="mt-3 rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
                  Chưa có video để xem thử. Chọn video ở trên để phụ đề hiển thị chồng lên hình đúng thời gian; bản nháp
                  phụ đề vẫn sửa và xuất file được.
                </p>
              )}

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-semibold text-stone-800">
                  Cỡ chữ phụ đề: {style.fontSize}px
                  <input
                    type="range"
                    min={14}
                    max={40}
                    step={1}
                    value={style.fontSize}
                    onChange={(e) => setStyle((s) => ({ ...s, fontSize: Number(e.target.value) }))}
                    className="mt-1 w-full accent-orange-600"
                  />
                </label>
                <label className="text-sm font-semibold text-stone-800">
                  Độ đậm nền chữ: {Math.round(style.bgOpacity * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={style.bgOpacity}
                    onChange={(e) => setStyle((s) => ({ ...s, bgOpacity: Number(e.target.value) }))}
                    className="mt-1 w-full accent-orange-600"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm font-semibold text-stone-800">
                  Màu chữ
                  <input
                    type="color"
                    value={style.color}
                    onChange={(e) => setStyle((s) => ({ ...s, color: e.target.value }))}
                    className="h-9 w-14 cursor-pointer rounded border border-stone-300"
                  />
                </label>
                <label className="text-sm font-semibold text-stone-800">
                  Vị trí
                  <select
                    value={style.position}
                    onChange={(e) => setStyle((s) => ({ ...s, position: e.target.value as SubStyle['position'] }))}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-2 py-2 text-sm font-normal"
                  >
                    <option value="bottom">Dưới</option>
                    <option value="middle">Giữa</option>
                    <option value="top">Trên</option>
                  </select>
                </label>
              </div>

              <h3 className="mt-5 text-sm font-bold text-stone-900">
                Xuất phụ đề {cues.length > 0 ? `(${cues.length} câu)` : ''}
              </h3>
              {cues.length === 0 ? (
                <p className="mt-1 text-sm text-stone-500">
                  Chưa có phụ đề để xuất. Hãy tạo tự động, tách từ video hoặc nhập file phụ đề trước.
                </p>
              ) : (
                <>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {EXPORT_FORMATS.map(({ format, label, mime }) => (
                      <button
                        key={format}
                        type="button"
                        onClick={() => exportCues(format, mime)}
                        className="rounded-lg bg-stone-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-stone-700"
                      >
                        Tải .{format} · {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={!file || busy !== null}
                    onClick={() => void muxToMkv()}
                    className="mt-3 w-full rounded-xl border border-orange-400 px-4 py-2.5 font-bold text-orange-800 hover:bg-orange-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Đóng gói phụ đề mềm vào MKV (giữ nguyên hình/tiếng)
                  </button>
                  <p className="mt-1 text-xs text-stone-500">
                    {file
                      ? `File MKV xuất ra nặng xấp xỉ file gốc (${formatBytes(file.size)}) và toàn bộ phải qua RAM trình duyệt. Lẩu Sub không burn-in (cháy cứng) phụ đề vào hình vì quá chậm trong trình duyệt.`
                      : 'Cần chọn file video trước khi đóng gói MKV.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void discardDraft()}
                    className="mt-3 text-sm font-medium text-red-700 underline-offset-2 hover:underline"
                  >
                    Xóa bản nháp đã lưu trên trình duyệt
                  </button>
                  <p className="mt-1 text-xs text-stone-500">
                    Bản nháp tự lưu phụ đề đang sửa vào trình duyệt này để tải lại trang không mất. File video không bao
                    giờ được lưu.
                  </p>
                </>
              )}
            </section>

            <CueEditor
              cues={cues}
              onChange={setCues}
              activeCueId={activeCue?.id ?? null}
              onSeek={seekTo}
              warnings={warnings}
              disabled={busy !== null}
            />
          </div>
        )}

        {/* How it works + honest limits */}
        <section aria-label="Cách hoạt động và giới hạn" className="mt-10 grid gap-6 md:grid-cols-2">
          <div className="rounded-2xl border border-orange-200 bg-white px-5 py-5 shadow-sm">
            <h2 className="text-lg font-extrabold text-stone-900">Cách hoạt động</h2>
            <ol className="mt-2 list-inside list-decimal space-y-1.5 text-sm leading-relaxed text-stone-700">
              <li>Chọn video — FFmpeg.wasm đọc danh sách luồng hình, tiếng và phụ đề ngay trên máy bạn.</li>
              <li>Tạo sub tự động: trích audio 16 kHz rồi Whisper nhận diện trong Web Worker, ưu tiên WebGPU.</li>
              <li>Hoặc tách sub nhúng: lấy luồng phụ đề dạng chữ ra, sửa trong trình biên tập.</li>
              <li>Xuất SRT/VTT/ASS/TXT/JSON, hoặc đóng gói phụ đề mềm vào MKV.</li>
            </ol>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-5">
            <h2 className="text-lg font-extrabold text-stone-900">Giới hạn thật, nói trước</h2>
            <ul className="mt-2 list-inside list-disc space-y-1.5 text-sm leading-relaxed text-stone-700">
              <li>Lần đầu cần internet để tải FFmpeg (khoảng 32 MB) và model Whisper; sau đó dùng bản cache.</li>
              <li>File càng nặng/dài càng tốn RAM và thời gian. Điện thoại yếu nên dùng model Tiny và video ngắn.</li>
              <li>Phụ đề dạng ảnh (PGS/VobSub) và hardsub cháy cứng không chuyển thành chữ được ở bản này — không có OCR.</li>
              <li>Whisper có thể nghe sai tên riêng, số liệu và câu nói nhanh/chồng tiếng; luôn rà soát trước khi dùng.</li>
              <li>Video có DRM hoặc file hỏng sẽ không đọc được. Bản nháp chỉ lưu phụ đề, không lưu video.</li>
            </ul>
          </div>
        </section>

        <footer className="mt-10 border-t border-orange-200 pt-4 text-center text-sm text-stone-500">
          Lẩu Sub — phụ đề nấu ngay trong trình duyệt, video không rời khỏi máy bạn.
        </footer>
      </main>
    </div>
  );
}
