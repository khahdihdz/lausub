import { describe, expect, it } from 'vitest';
import {
  findReplace,
  formatAssTimestamp,
  formatTimestamp,
  makeCue,
  mergeCueWithNext,
  parseAss,
  parseSrt,
  parseSubtitles,
  parseTimestamp,
  parseVtt,
  shiftCues,
  splitCue,
  toAss,
  toJson,
  toSrt,
  toTxt,
  toVtt,
  validateCues,
} from './subtitles';

const SRT = `1
00:00:01,000 --> 00:00:03,500
Xin chào các bạn

2
00:00:04,000 --> 00:00:06,250
Hôm nay trời đẹp quá
phải không?

3
01:02:03,750 --> 01:02:05,000
Câu cuối cùng
`;

describe('parseTimestamp / formatTimestamp', () => {
  it('parses SRT and VTT timestamps', () => {
    expect(parseTimestamp('00:00:01,500')).toBeCloseTo(1.5);
    expect(parseTimestamp('01:02:03.750')).toBeCloseTo(3723.75);
    expect(parseTimestamp('02:03.25')).toBeCloseTo(123.25);
    expect(Number.isNaN(parseTimestamp('không phải giờ'))).toBe(true);
  });

  it('formats timestamps round-trip', () => {
    expect(formatTimestamp(3723.75, ',')).toBe('01:02:03,750');
    expect(formatTimestamp(1.5, '.')).toBe('00:00:01.500');
    expect(formatTimestamp(-5, ',')).toBe('00:00:00,000');
    expect(formatAssTimestamp(3723.75)).toBe('1:02:03.75');
  });
});

describe('parseSrt', () => {
  it('parses cues with multi-line text', () => {
    const cues = parseSrt(SRT);
    expect(cues).toHaveLength(3);
    expect(cues[0].text).toBe('Xin chào các bạn');
    expect(cues[1].text).toContain('phải không?');
    expect(cues[2].start).toBeCloseTo(3723.75);
  });

  it('strips HTML tags', () => {
    const cues = parseSrt('1\n00:00:01,000 --> 00:00:02,000\n<i>Chữ nghiêng</i>\n');
    expect(cues[0].text).toBe('Chữ nghiêng');
  });

  it('returns empty array for garbage', () => {
    expect(parseSrt('không phải phụ đề')).toHaveLength(0);
  });
});

describe('parseVtt', () => {
  it('parses WEBVTT with cue ids and settings', () => {
    const vtt = `WEBVTT

NOTE đây là ghi chú

cue-1
00:00:01.000 --> 00:00:03.500 align:center
Xin chào

00:00:04.000 --> 00:00:05.000
Tạm biệt
`;
    const cues = parseVtt(vtt);
    expect(cues).toHaveLength(2);
    expect(cues[0].text).toBe('Xin chào');
    expect(cues[1].start).toBe(4);
  });
});

describe('parseAss', () => {
  it('parses Dialogue lines and strips override tags', () => {
    const ass = `[Script Info]
Title: Test

[V4+ Styles]
Format: Name, Fontname, Fontsize
Style: Default,Arial,54

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\an8}Xin chào, các bạn
Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Dòng một\\NDòng hai
Comment: 0,0:00:07.00,0:00:08.00,Default,,0,0,0,,Không lấy dòng này
`;
    const cues = parseAss(ass);
    expect(cues).toHaveLength(2);
    expect(cues[0].text).toBe('Xin chào, các bạn');
    expect(cues[1].text).toBe('Dòng một\nDòng hai');
    expect(cues[0].end).toBeCloseTo(3.5);
  });
});

describe('serializers round-trip', () => {
  const cues = parseSrt(SRT);

  it('SRT -> SRT keeps cues', () => {
    const again = parseSrt(toSrt(cues));
    expect(again.map((c) => c.text)).toEqual(cues.map((c) => c.text));
    expect(again[2].start).toBeCloseTo(cues[2].start, 3);
  });

  it('SRT -> VTT -> cues', () => {
    const vtt = toVtt(cues);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(parseVtt(vtt)).toHaveLength(3);
  });

  it('SRT -> ASS -> cues', () => {
    const ass = toAss(cues);
    expect(ass).toContain('[Events]');
    const again = parseAss(ass);
    expect(again).toHaveLength(3);
    expect(again[0].text).toBe('Xin chào các bạn');
  });

  it('TXT and JSON export', () => {
    expect(toTxt(cues)).toContain('Xin chào các bạn');
    const json = JSON.parse(toJson(cues)) as { start: number; text: string }[];
    expect(json).toHaveLength(3);
    expect(json[0].start).toBe(1);
  });
});

describe('parseSubtitles errors', () => {
  it('throws for unknown format', () => {
    expect(() => parseSubtitles('file.xyz', 'nội dung lạ')).toThrow(/Không nhận diện được/);
  });

  it('throws for empty subtitle file', () => {
    expect(() => parseSubtitles('rong.srt', '   \n\n')).toThrow(/không có câu nào/);
  });

  it('detects format from content when extension is wrong', () => {
    const cues = parseSubtitles('phude.txt', 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nChào\n');
    expect(cues).toHaveLength(1);
  });
});

describe('editing operations', () => {
  it('shiftCues moves cues and clamps at zero', () => {
    const cues = [makeCue(1, 3, 'Một'), makeCue(5, 7, 'Hai')];
    const shifted = shiftCues(cues, 500);
    expect(shifted[0].start).toBeCloseTo(1.5);
    expect(shifted[0].end).toBeCloseTo(3.5);
    const back = shiftCues(cues, -2000);
    expect(back[0].start).toBe(0);
    expect(back[0].end).toBeCloseTo(2); // duration preserved
  });

  it('splitCue halves time and words', () => {
    const cues = [makeCue(0, 4, 'một hai ba bốn')];
    const split = splitCue(cues, cues[0].id);
    expect(split).toHaveLength(2);
    expect(split[0].end).toBe(2);
    expect(split[1].start).toBe(2);
    expect(split[0].text).toBe('một hai');
    expect(split[1].text).toBe('ba bốn');
  });

  it('mergeCueWithNext joins text and time', () => {
    const cues = [makeCue(0, 2, 'Xin'), makeCue(2, 4, 'chào'), makeCue(5, 6, 'bạn')];
    const merged = mergeCueWithNext(cues, cues[0].id);
    expect(merged).toHaveLength(2);
    expect(merged[0].text).toBe('Xin chào');
    expect(merged[0].end).toBe(4);
  });

  it('findReplace counts replacements', () => {
    const cues = [makeCue(0, 2, 'mèo và mèo'), makeCue(2, 4, 'chó')];
    const { cues: next, count } = findReplace(cues, 'mèo', 'MÈO');
    expect(count).toBe(2);
    expect(next[0].text).toBe('MÈO và MÈO');
  });
});

describe('validateCues', () => {
  it('flags overlap, bad range and long cues', () => {
    const cues = [
      makeCue(0, 5, 'Câu một'),
      makeCue(4, 6, 'Câu hai chồng giờ'),
      makeCue(7, 6, 'Câu ba sai giờ'),
      makeCue(10, 20, 'x'.repeat(100)),
    ];
    const warnings = validateCues(cues);
    const messages = warnings.map((w) => w.message).join(' | ');
    expect(messages).toMatch(/chồng thời gian/);
    expect(messages).toMatch(/kết thúc không lớn hơn/);
    expect(messages).toMatch(/quá dài/);
  });

  it('accepts clean cues', () => {
    expect(validateCues(parseSrt(SRT))).toHaveLength(0);
  });
});
