// Automatic lining-up of word-by-word lyrics, without listening to the song.
//
// KuGou's word-by-word lyrics are timed for KuGou's own copy of a song, which can start a little
// earlier or later than the release YouTube Music plays. The line-by-line lyrics on LRCLIB are
// mostly timed for the official release (the one streaming services carry), and only those made
// for a version of the same length are used. When they agree with each other and KuGou's lyrics
// are off from them, the word-by-word lyrics are moved onto them.
import * as OpenCC from 'opencc-js';
import type { Line } from '../types';
import { fakeTiming, searchLrc, type LrcRecord } from './lyrics';

interface RefLine { start: number; text: string }

const LINE_LEAD = 0.3;

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const norm = (s: string) => toSimplified(s || '')
  .toLowerCase()
  .replace(/[（(【[].*?[)）】\]]/g, '')
  .replace(/[^\p{L}\p{N}]/gu, '');

const parseLrc = (lrc: string): RefLine[] => {
  const out: RefLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const m = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
    if (m && m[3].trim()) out.push({ start: Number(m[1]) * 60 + Number(m[2]), text: m[3].trim() });
  }
  return out;
};

// How alike two lines are (shared pairs of neighbouring letters; 1 = the same).
const pairs = (s: string) => {
  const out = new Map<string, number>();
  const chars = [...s];
  for (let i = 0; i < chars.length - 1; i += 1) {
    const p = chars[i] + chars[i + 1];
    out.set(p, (out.get(p) || 0) + 1);
  }
  return out;
};
const alike = (a: string, b: string) => {
  if (a === b) return 1;
  const pa = pairs(a); const pb = pairs(b);
  let shared = 0; let total = 0;
  pa.forEach((n, k) => { total += n; shared += Math.min(n, pb.get(k) || 0); });
  pb.forEach((n) => { total += n; });
  return total ? (2 * shared) / total : 0;
};

// Seconds to add to `lines` so they line up with `ref`; null when it cannot be told with
// confidence (different lyrics, too few lines in common, no clear agreement).
export const findShift = (lines: Line[], ref: RefLine[]): number | null => {
  const refs = ref.map((r) => ({ start: r.start, key: norm(r.text) })).filter((r) => r.key.length >= 2);
  const diffs: number[] = [];
  let matched = 0;
  for (const l of lines) {
    const key = norm(l.fullText);
    if (key.length < 2) continue;
    let any = false;
    for (const r of refs) {
      const d = r.start - l.startTime;
      if (Math.abs(d) <= 20 && alike(key, r.key) >= 0.75) { diffs.push(d); any = true; }
    }
    if (any) matched += 1;
  }
  if (matched < 4) return null;
  // A repeated line (a chorus) matches several places; the true difference is the one most
  // lines agree on.
  diffs.sort((a, b) => a - b);
  let best: number[] = [];
  for (let i = 0, j = 0; i < diffs.length; i += 1) {
    while (diffs[i] - diffs[j] > 0.3) j += 1;
    if (i - j + 1 > best.length) best = diffs.slice(j, i + 1);
  }
  if (best.length < 4 || best.length < matched * 0.5) return null;
  return best[Math.floor(best.length / 2)];
};

const TIME_KEYS = new Set(['startTime', 'endTime', 'renderEndTime']);
const shiftDeep = <T,>(v: T, by: number): T => {
  if (Array.isArray(v)) return v.map((x) => shiftDeep(x, by)) as T;
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = TIME_KEYS.has(k) && typeof x === 'number' ? x + by : shiftDeep(x, by);
    }
    return out as T;
  }
  return v;
};
export const shiftLines = (lines: Line[], by: number): Line[] => shiftDeep(lines, by);

const artistKey = (s: string) => toSimplified(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const sameArtist = (a: string, b: string) => {
  const x = artistKey(a); const y = artistKey(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
};

// How far (seconds) the word-by-word lyrics should move, judged from up to three LRCLIB lyric
// files made for a version of the same length (within 2s), by the same singer. Null: leave them.
export const autoShift = async (
  words: Line[],
  names: { track: string; artist: string }[],
  dur: number,
): Promise<{ shift: number; refs: number } | null> => {
  if (!dur) return null;
  const found = new Map<number, LrcRecord>();
  for (const n of names) {
    if (!n.track) continue;
    const tries: Record<string, string>[] = [];
    if (n.artist) tries.push({ track_name: n.track, artist_name: n.artist });
    tries.push({ q: [n.artist, n.track].filter(Boolean).join(' ') });
    for (const p of tries) {
      const list = await searchLrc(p).catch(() => [] as LrcRecord[]);
      for (const r of list) {
        if (!r.syncedLyrics || fakeTiming(r.syncedLyrics) || !r.duration || Math.abs(r.duration - dur) > 2) continue;
        if (n.artist && !sameArtist(r.artistName, n.artist)) continue;
        found.set(r.id, r);
      }
      if (found.size >= 3) break;
    }
    if (found.size >= 3) break;
  }
  // Each lyric file's own opinion; files copied from one another count once.
  const shifts: number[] = [];
  const seenText = new Set<string>();
  for (const r of [...found.values()].slice(0, 6)) {
    const key = norm(r.syncedLyrics || '').slice(0, 400) + Math.round(parseLrc(r.syncedLyrics || '')[0]?.start * 10);
    if (seenText.has(key)) continue;
    seenText.add(key);
    const s = findShift(words, parseLrc(r.syncedLyrics || ''));
    if (s !== null) shifts.push(s);
  }
  if (!shifts.length) return null;
  shifts.sort((a, b) => a - b);
  const mid = shifts[Math.floor(shifts.length / 2)];
  // With several files, most of them must agree (within 0.4s).
  const agree = shifts.filter((s) => Math.abs(s - mid) <= 0.4);
  if (shifts.length >= 2 && agree.length < Math.ceil(shifts.length / 2) + (shifts.length === 2 ? 1 : 0)) return null;
  // Line-by-line lyric files are hand-timed and usually mark a line a moment (about 0.3s) before
  // it is sung; word-by-word ones mark the first word itself. Take that lead off, and leave
  // differences under half a second alone: they are within how exactly people time lyrics.
  const shift = agree.reduce((a, b) => a + b, 0) / agree.length + LINE_LEAD;
  if (Math.abs(shift) < 0.5) return { shift: 0, refs: agree.length };
  return { shift, refs: agree.length };
};
