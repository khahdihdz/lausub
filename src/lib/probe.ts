// Parse FFmpeg's `ffmpeg -i file` log output into stream information.
// Pure function — unit tested in probe.test.ts.

export type StreamKind = 'video' | 'audio' | 'subtitle' | 'other';

export interface StreamInfo {
  index: number;
  kind: StreamKind;
  codec: string;
  language?: string;
  title?: string;
  isDefault: boolean;
  isForced: boolean;
  detail: string; // remainder of the stream line (resolution, sample rate, ...)
  width?: number;
  height?: number;
}

export interface ProbeInfo {
  durationSec: number | null;
  streams: StreamInfo[];
}

/** Subtitle codecs that are images, not text — cannot be converted to SRT directly. */
export const IMAGE_SUBTITLE_CODECS = new Set([
  'hdmv_pgs_subtitle',
  'dvd_subtitle',
  'dvb_subtitle',
  'xsub',
]);

export function isImageSubtitle(codec: string): boolean {
  return IMAGE_SUBTITLE_CODECS.has(codec.toLowerCase());
}

// MKV logs look like "Stream #0:3(vie): Subtitle: subrip" while MP4 logs look
// like "Stream #0:0[0x1](und): Video: h264" — accept the [id] and (lang)
// parts in either order.
const STREAM_RE =
  /Stream #\d+:(\d+)(?:\[[^\]]*\])?(?:\(([^)]*)\))?(?:\[[^\]]*\])?:\s*(Video|Audio|Subtitle|Data|Attachment):\s*([A-Za-z0-9_]+)(.*)$/;

export function parseProbeLog(log: string): ProbeInfo {
  let durationSec: number | null = null;
  const durationMatch = log.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (durationMatch) {
    durationSec =
      parseInt(durationMatch[1], 10) * 3600 + parseInt(durationMatch[2], 10) * 60 + parseFloat(durationMatch[3]);
  }

  const streams: StreamInfo[] = [];
  const lines = log.split('\n');
  let current: StreamInfo | null = null;
  let inMetadata = false;

  for (const line of lines) {
    const m = line.match(STREAM_RE);
    if (m) {
      const kindRaw = m[3].toLowerCase();
      const kind: StreamKind =
        kindRaw === 'video' ? 'video' : kindRaw === 'audio' ? 'audio' : kindRaw === 'subtitle' ? 'subtitle' : 'other';
      const detail = (m[5] ?? '').replace(/^,\s*/, '').trim();
      current = {
        index: parseInt(m[1], 10),
        kind,
        codec: m[4],
        language: m[2] && m[2] !== 'und' ? m[2] : undefined,
        isDefault: /\(default\)/.test(detail),
        isForced: /\(forced\)/.test(detail),
        detail,
      };
      const dim = detail.match(/(\d{2,5})x(\d{2,5})/);
      if (kind === 'video' && dim) {
        current.width = parseInt(dim[1], 10);
        current.height = parseInt(dim[2], 10);
      }
      streams.push(current);
      inMetadata = false;
      continue;
    }
    if (/^\s*Metadata:/.test(line)) {
      inMetadata = true;
      continue;
    }
    if (current && inMetadata) {
      const titleMatch = line.match(/^\s*title\s*:\s*(.+)$/i);
      if (titleMatch) current.title = titleMatch[1].trim();
      const langMatch = line.match(/^\s*language\s*:\s*(.+)$/i);
      if (langMatch && !current.language) {
        const lang = langMatch[1].trim();
        if (lang !== 'und') current.language = lang;
      }
    }
  }

  return { durationSec, streams };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1000;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1000; i += 1) {
    value /= 1000;
    unit = units[i];
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

export function formatDuration(totalSec: number | null): string {
  if (totalSec === null || !Number.isFinite(totalSec)) return 'không rõ';
  const sec = Math.round(totalSec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
