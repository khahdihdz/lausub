// Subtitle cue model + parsers/serializers for SRT, WebVTT, ASS/SSA, TXT, JSON.
// Pure functions only — unit tested in subtitles.test.ts.

export interface Cue {
  id: string;
  start: number; // seconds
  end: number; // seconds
  text: string;
}

let idCounter = 0;
export function newCueId(): string {
  idCounter += 1;
  return `cue-${Date.now().toString(36)}-${idCounter}`;
}

export function makeCue(start: number, end: number, text: string): Cue {
  return { id: newCueId(), start, end, text };
}

/** "00:01:02,500" / "00:01:02.500" / "01:02.500" -> seconds. NaN if invalid. */
export function parseTimestamp(raw: string): number {
  const m = raw.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  const h = m[1] ? parseInt(m[1], 10) : 0;
  const min = parseInt(m[2], 10);
  const sec = parseInt(m[3], 10);
  const ms = m[4] ? parseInt(m[4].padEnd(3, '0'), 10) : 0;
  return h * 3600 + min * 60 + sec + ms / 1000;
}

function pad(n: number, len = 2): string {
  return String(n).padStart(len, '0');
}

/** seconds -> "HH:MM:SS,mmm" (SRT) or with '.' for VTT. */
export function formatTimestamp(seconds: number, sep: ',' | '.' = ','): string {
  const clamped = Math.max(0, seconds);
  const totalMs = Math.round(clamped * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms, 3)}`;
}

/** seconds -> ASS timestamp "H:MM:SS.cc" (centiseconds). */
export function formatAssTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const totalCs = Math.round(clamped * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`;
}

/** Short clock for the editor list: "01:23.4" */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${pad(m)}:${s.toFixed(1).padStart(4, '0')}`;
}

function stripTags(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .trim();
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

export function parseSrt(content: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = content.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '' || true);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const [startRaw, endRaw] = lines[timeIdx].split('-->');
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp((endRaw ?? '').trim().split(/\s+/)[0]);
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    const text = lines.slice(timeIdx + 1).join('\n').trim();
    if (!text) continue;
    cues.push(makeCue(start, end, stripTags(text)));
  }
  return sortCues(cues);
}

export function parseVtt(content: string): Cue[] {
  const cues: Cue[] = [];
  const normalized = content.replace(/\r\n?/g, '\n').replace(/^WEBVTT[^\n]*\n/, '');
  const blocks = normalized.split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue; // NOTE / STYLE / REGION blocks land here
    const [startRaw, endRaw] = lines[timeIdx].split('-->');
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp((endRaw ?? '').trim().split(/\s+/)[0]);
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    const text = lines.slice(timeIdx + 1).join('\n').trim();
    if (!text) continue;
    cues.push(makeCue(start, end, stripTags(text)));
  }
  return sortCues(cues);
}

export function parseAss(content: string): Cue[] {
  const cues: Cue[] = [];
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let format: string[] | null = null;
  let inEvents = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[Events\]$/i.test(trimmed)) {
      inEvents = true;
      continue;
    }
    if (/^\[.*\]$/.test(trimmed)) {
      inEvents = false;
      continue;
    }
    if (!inEvents) continue;
    if (/^Format:/i.test(trimmed)) {
      format = trimmed
        .slice('Format:'.length)
        .split(',')
        .map((f) => f.trim().toLowerCase());
      continue;
    }
    if (/^Dialogue:/i.test(trimmed)) {
      const body = trimmed.slice('Dialogue:'.length).trim();
      const fields = format ?? ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
      const textIdx = fields.indexOf('text');
      const startIdx = fields.indexOf('start');
      const endIdx = fields.indexOf('end');
      // Text is the last field and may contain commas.
      const parts = body.split(',');
      if (parts.length <= textIdx) continue;
      const start = parseTimestamp(parts[startIdx] ?? '');
      const end = parseTimestamp(parts[endIdx] ?? '');
      if (Number.isNaN(start) || Number.isNaN(end)) continue;
      const rawText = parts.slice(textIdx).join(',');
      const text = stripTags(rawText.replace(/\\N/g, '\n').replace(/\\h/g, ' '));
      if (!text) continue;
      cues.push(makeCue(start, end, text));
    }
  }
  return sortCues(cues);
}

export type SubtitleFormat = 'srt' | 'vtt' | 'ass' | 'txt' | 'json';

export function detectFormat(filename: string, content: string): 'srt' | 'vtt' | 'ass' | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.srt')) return 'srt';
  if (lower.endsWith('.vtt')) return 'vtt';
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'ass';
  if (/^WEBVTT/.test(content.trimStart())) return 'vtt';
  if (/\[Events\]/i.test(content) && /^Dialogue:/im.test(content)) return 'ass';
  if (/-->/.test(content)) return 'srt';
  return null;
}

export function parseSubtitles(filename: string, content: string): Cue[] {
  const format = detectFormat(filename, content);
  if (!format) {
    throw new Error('Không nhận diện được định dạng phụ đề. Chỉ hỗ trợ file .srt, .vtt, .ass/.ssa.');
  }
  const cues = format === 'srt' ? parseSrt(content) : format === 'vtt' ? parseVtt(content) : parseAss(content);
  if (cues.length === 0) {
    throw new Error('File phụ đề không có câu nào đọc được — file có thể bị lỗi hoặc trống.');
  }
  return cues;
}

// ---------------------------------------------------------------------------
// Serializers
// ---------------------------------------------------------------------------

export function sortCues(cues: Cue[]): Cue[] {
  return [...cues].sort((a, b) => a.start - b.start || a.end - b.end);
}

export function toSrt(cues: Cue[]): string {
  return (
    sortCues(cues)
      .map((cue, i) => `${i + 1}\n${formatTimestamp(cue.start, ',')} --> ${formatTimestamp(cue.end, ',')}\n${cue.text.trim()}`)
      .join('\n\n') + '\n'
  );
}

export function toVtt(cues: Cue[]): string {
  return (
    'WEBVTT\n\n' +
    sortCues(cues)
      .map((cue) => `${formatTimestamp(cue.start, '.')} --> ${formatTimestamp(cue.end, '.')}\n${cue.text.trim()}`)
      .join('\n\n') +
    '\n'
  );
}

export function toAss(cues: Cue[], title = 'Lẩu Sub'): string {
  const header = [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'PlayResX: 1920',
    'PlayResY: 1080',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,54,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2.5,0.5,2,40,40,48,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events = sortCues(cues).map(
    (cue) =>
      `Dialogue: 0,${formatAssTimestamp(cue.start)},${formatAssTimestamp(cue.end)},Default,,0,0,0,,${cue.text
        .trim()
        .replace(/\r?\n/g, '\\N')}`,
  );
  return [...header, ...events, ''].join('\n');
}

export function toTxt(cues: Cue[]): string {
  return sortCues(cues).map((cue) => cue.text.trim()).join('\n') + '\n';
}

export function toJson(cues: Cue[]): string {
  return (
    JSON.stringify(
      sortCues(cues).map((cue) => ({
        start: Math.round(cue.start * 1000) / 1000,
        end: Math.round(cue.end * 1000) / 1000,
        text: cue.text.trim(),
      })),
      null,
      2,
    ) + '\n'
  );
}

export function serialize(cues: Cue[], format: SubtitleFormat, title?: string): string {
  switch (format) {
    case 'srt':
      return toSrt(cues);
    case 'vtt':
      return toVtt(cues);
    case 'ass':
      return toAss(cues, title);
    case 'txt':
      return toTxt(cues);
    case 'json':
      return toJson(cues);
  }
}

// ---------------------------------------------------------------------------
// Editing operations (pure)
// ---------------------------------------------------------------------------

/** Shift every cue by deltaMs; cues are clamped so start never goes below 0. */
export function shiftCues(cues: Cue[], deltaMs: number): Cue[] {
  const delta = deltaMs / 1000;
  return cues.map((cue) => {
    const start = Math.max(0, cue.start + delta);
    const duration = Math.max(0.1, cue.end - cue.start);
    return { ...cue, start, end: start + duration };
  });
}

export function splitCue(cues: Cue[], id: string): Cue[] {
  const idx = cues.findIndex((c) => c.id === id);
  if (idx === -1) return cues;
  const cue = cues[idx];
  const mid = (cue.start + cue.end) / 2;
  const words = cue.text.trim().split(/\s+/);
  const half = Math.max(1, Math.floor(words.length / 2));
  const first = { ...cue, end: mid, text: words.slice(0, half).join(' ') || cue.text };
  const second = makeCue(mid, cue.end, words.slice(half).join(' ') || '…');
  return [...cues.slice(0, idx), first, second, ...cues.slice(idx + 1)];
}

export function mergeCueWithNext(cues: Cue[], id: string): Cue[] {
  const sorted = sortCues(cues);
  const idx = sorted.findIndex((c) => c.id === id);
  if (idx === -1 || idx >= sorted.length - 1) return cues;
  const a = sorted[idx];
  const b = sorted[idx + 1];
  const merged = { ...a, end: Math.max(a.end, b.end), text: `${a.text.trim()} ${b.text.trim()}`.trim() };
  return [...sorted.slice(0, idx), merged, ...sorted.slice(idx + 2)];
}

export function findReplace(cues: Cue[], find: string, replace: string): { cues: Cue[]; count: number } {
  if (!find) return { cues, count: 0 };
  let count = 0;
  const next = cues.map((cue) => {
    const parts = cue.text.split(find);
    if (parts.length === 1) return cue;
    count += parts.length - 1;
    return { ...cue, text: parts.join(replace) };
  });
  return { cues: next, count };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface CueWarning {
  cueId: string;
  message: string;
}

export function validateCues(cues: Cue[]): CueWarning[] {
  const warnings: CueWarning[] = [];
  const sorted = sortCues(cues);
  sorted.forEach((cue, i) => {
    if (cue.end <= cue.start) {
      warnings.push({ cueId: cue.id, message: `Câu ${i + 1}: thời gian kết thúc không lớn hơn thời gian bắt đầu.` });
    }
    if (cue.text.trim().length > 84) {
      warnings.push({ cueId: cue.id, message: `Câu ${i + 1}: quá dài (${cue.text.trim().length} ký tự) — nên tách thành 2 câu.` });
    }
    const duration = cue.end - cue.start;
    if (duration > 0 && cue.text.trim().length / duration > 25) {
      warnings.push({ cueId: cue.id, message: `Câu ${i + 1}: chữ chạy quá nhanh so với thời lượng hiển thị.` });
    }
    const next = sorted[i + 1];
    if (next && cue.end > next.start) {
      warnings.push({ cueId: cue.id, message: `Câu ${i + 1} chồng thời gian với câu ${i + 2}.` });
    }
  });
  return warnings;
}
