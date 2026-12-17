import { useEffect, useRef, useState } from 'react';
import {
  findReplace,
  formatClock,
  makeCue,
  mergeCueWithNext,
  shiftCues,
  sortCues,
  splitCue,
  type Cue,
  type CueWarning,
} from '../lib/subtitles';

interface Props {
  cues: Cue[];
  onChange: (cues: Cue[]) => void;
  activeCueId: string | null;
  onSeek: (seconds: number) => void;
  warnings: CueWarning[];
  disabled: boolean;
}

export default function CueEditor({ cues, onChange, activeCueId, onSeek, warnings, disabled }: Props) {
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [shiftMs, setShiftMs] = useState(0);
  const [autoScroll, setAutoScroll] = useState(true);
  const [toolMessage, setToolMessage] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const sorted = sortCues(cues);
  const warningByCue = new Map<string, string[]>();
  for (const w of warnings) {
    const list = warningByCue.get(w.cueId) ?? [];
    list.push(w.message);
    warningByCue.set(w.cueId, list);
  }

  useEffect(() => {
    if (!autoScroll || !activeCueId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-cue-id="${activeCueId}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activeCueId, autoScroll]);

  const updateCue = (id: string, patch: Partial<Cue>) => {
    onChange(cues.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const addCueAfter = (cue: Cue | null) => {
    const start = cue ? cue.end : 0;
    const created = makeCue(start, start + 2, 'Câu phụ đề mới');
    onChange(sortCues([...cues, created]));
  };

  const applyFindReplace = () => {
    const result = findReplace(cues, find, replace);
    onChange(result.cues);
    setToolMessage(
      result.count > 0 ? `Đã thay thế ${result.count} chỗ.` : 'Không tìm thấy nội dung cần thay.',
    );
  };

  const applyShift = () => {
    if (!shiftMs) {
      setToolMessage('Hãy nhập số mili giây cần dịch chuyển (âm = sớm hơn, dương = trễ hơn).');
      return;
    }
    onChange(shiftCues(cues, shiftMs));
    setToolMessage(`Đã dịch chuyển toàn bộ phụ đề ${shiftMs > 0 ? '+' : ''}${shiftMs} ms.`);
  };

  return (
    <section aria-label="Biên tập phụ đề" className="rounded-2xl border border-orange-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-orange-100 px-4 py-3">
        <h3 className="text-base font-bold text-stone-900">
          Biên tập phụ đề <span className="font-normal text-stone-500">({cues.length} câu)</span>
        </h3>
        <label className="ml-auto flex items-center gap-2 text-sm text-stone-600">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
            className="h-4 w-4 accent-orange-600"
          />
          Tự cuộn theo video
        </label>
        <button
          type="button"
          disabled={disabled}
          onClick={() => addCueAfter(sorted[sorted.length - 1] ?? null)}
          className="rounded-lg bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          + Thêm câu
        </button>
      </div>

      <div className="grid gap-3 border-b border-orange-100 px-4 py-3 sm:grid-cols-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder="Tìm…"
            aria-label="Nội dung cần tìm"
            className="min-w-0 flex-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-sm"
          />
          <input
            value={replace}
            onChange={(e) => setReplace(e.target.value)}
            placeholder="Thay bằng…"
            aria-label="Nội dung thay thế"
            className="min-w-0 flex-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-sm"
          />
          <button
            type="button"
            disabled={disabled || !find}
            onClick={applyFindReplace}
            className="rounded-lg border border-orange-300 px-3 py-1.5 text-sm font-semibold text-orange-800 hover:bg-orange-50 disabled:opacity-50"
          >
            Thay tất cả
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm text-stone-600" htmlFor="shift-ms">
            Dịch chuyển (ms):
          </label>
          <input
            id="shift-ms"
            type="number"
            step={100}
            value={shiftMs}
            onChange={(e) => setShiftMs(Number(e.target.value))}
            className="w-28 rounded-lg border border-stone-300 px-2.5 py-1.5 text-sm"
          />
          <button
            type="button"
            disabled={disabled}
            onClick={applyShift}
            className="rounded-lg border border-orange-300 px-3 py-1.5 text-sm font-semibold text-orange-800 hover:bg-orange-50 disabled:opacity-50"
          >
            Áp dụng
          </button>
          <span className="text-xs text-stone-500">Âm = sớm hơn, dương = trễ hơn</span>
        </div>
        {toolMessage && (
          <p className="text-sm text-emerald-700 sm:col-span-2" role="status">
            {toolMessage}
          </p>
        )}
        {warnings.length > 0 && (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:col-span-2" role="alert">
            <p className="font-semibold">Có {warnings.length} cảnh báo cần kiểm tra:</p>
            <ul className="mt-1 list-inside list-disc">
              {warnings.slice(0, 6).map((w, i) => (
                <li key={i}>{w.message}</li>
              ))}
              {warnings.length > 6 && <li>…và {warnings.length - 6} cảnh báo nữa (xem tại từng câu bên dưới).</li>}
            </ul>
          </div>
        )}
      </div>

      <div ref={listRef} className="cue-scroll max-h-[560px] overflow-y-auto px-3 py-2">
        {sorted.length === 0 && (
          <p className="px-2 py-8 text-center text-sm text-stone-500">
            Chưa có câu phụ đề nào. Hãy tạo tự động, tách từ video, nhập file phụ đề, hoặc bấm “+ Thêm câu”.
          </p>
        )}
        {sorted.map((cue, index) => {
          const isActive = cue.id === activeCueId;
          const cueWarnings = warningByCue.get(cue.id) ?? [];
          return (
            <article
              key={cue.id}
              data-cue-id={cue.id}
              className={`mb-2 rounded-xl border px-3 py-2.5 ${
                isActive ? 'border-orange-500 bg-orange-50 shadow-sm' : 'border-stone-200 bg-white'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSeek(cue.start)}
                  title="Nhảy video tới câu này"
                  className="rounded-md bg-stone-900 px-2 py-1 font-mono text-xs font-semibold text-white hover:bg-stone-700"
                >
                  ▶ {formatClock(cue.start)}
                </button>
                <span className="text-xs font-semibold text-stone-500">Câu {index + 1}</span>
                <label className="flex items-center gap-1 text-xs text-stone-500">
                  Bắt đầu (giây)
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    value={Number(cue.start.toFixed(2))}
                    disabled={disabled}
                    onChange={(e) => updateCue(cue.id, { start: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-20 rounded-md border border-stone-300 px-1.5 py-1 text-xs"
                  />
                </label>
                <label className="flex items-center gap-1 text-xs text-stone-500">
                  Kết thúc (giây)
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    value={Number(cue.end.toFixed(2))}
                    disabled={disabled}
                    onChange={(e) => updateCue(cue.id, { end: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-20 rounded-md border border-stone-300 px-1.5 py-1 text-xs"
                  />
                </label>
                <div className="ml-auto flex gap-1">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onChange(splitCue(cues, cue.id))}
                    title="Tách câu này thành hai"
                    className="rounded-md border border-stone-300 px-2 py-1 text-xs font-medium hover:bg-stone-50 disabled:opacity-50"
                  >
                    Tách
                  </button>
                  <button
                    type="button"
                    disabled={disabled || index >= sorted.length - 1}
                    onClick={() => onChange(mergeCueWithNext(cues, cue.id))}
                    title="Gộp với câu tiếp theo"
                    className="rounded-md border border-stone-300 px-2 py-1 text-xs font-medium hover:bg-stone-50 disabled:opacity-50"
                  >
                    Gộp ↓
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => addCueAfter(cue)}
                    title="Thêm câu sau câu này"
                    className="rounded-md border border-stone-300 px-2 py-1 text-xs font-medium hover:bg-stone-50 disabled:opacity-50"
                  >
                    + Sau
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onChange(cues.filter((c) => c.id !== cue.id))}
                    title="Xóa câu này"
                    className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Xóa
                  </button>
                </div>
              </div>
              <textarea
                value={cue.text}
                disabled={disabled}
                rows={Math.min(3, Math.max(1, cue.text.split('\n').length))}
                onChange={(e) => updateCue(cue.id, { text: e.target.value })}
                aria-label={`Nội dung câu ${index + 1}`}
                className="mt-2 w-full resize-y rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-[15px] leading-relaxed focus:border-orange-400 focus:bg-white focus:outline-none"
              />
              {cueWarnings.map((message, i) => (
                <p key={i} className="mt-1 text-xs font-medium text-amber-700">
                  ⚠ {message}
                </p>
              ))}
            </article>
          );
        })}
      </div>
    </section>
  );
}
