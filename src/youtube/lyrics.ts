// Finds synced lyrics on LRCLIB (free, no key) and turns them into Folia's lyric lines.
import * as OpenCC from 'opencc-js';
import { parseLRC } from '../utils/lyrics/parserCore';

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const toTraditional = OpenCC.Converter({ from: 'cn', to: 'tw' });
import type { Line } from '../types';

const LRC_API = 'https://lrclib.net/api';

export interface LrcRecord {
  id: number;
  trackName: string;
  artistName: string;
  duration: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

const getJSON = async <T,>(url: string): Promise<T> => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(String(r.status));
  return r.json() as Promise<T>;
};

export const searchLrc = async (params: Record<string, string>): Promise<LrcRecord[]> => {
  const r = await getJSON<unknown>(`${LRC_API}/search?${new URLSearchParams(params)}`);
  return Array.isArray(r) ? (r as LrcRecord[]) : [];
};

export const getLrc = (id: number) => getJSON<LrcRecord>(`${LRC_API}/get/${id}`);

// Guess "track + artist" from a YouTube title like "Artist - Song (Official MV)".
export const guessTrack = (rawTitle: string, rawAuthor: string) => {
  let title = rawTitle || '';
  let artist = (rawAuthor || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '')
    .replace(/\s*(官方频道|Official( YouTube)?( Channel)?)$/i, '').trim();
  const isTopic = /-\s*Topic$/i.test(rawAuthor || '');
  const junk = /official|lyric|audio|video|\bmv\b|m\/v|\bhd\b|4k|visualizer|live|karaoke|remaster|歌词|歌詞|官方|動態|动态|完整版|高音质|高音質|字幕|music video/i;
  title = title.replace(/[([【（「『《][^)\]】）」』》]*[)\]】）」』》]/g, (m) => (junk.test(m) ? ' ' : m));
  const quoted = title.match(/[【《「『]([^】》」』]+)[】》」』]/);
  if (!isTopic) {
    const parts = title.split(/\s+[-–—|｜]\s+|\s*[｜|]\s*/);
    if (parts.length >= 2) {
      artist = parts[0].trim() || artist;
      title = parts.slice(1).join(' ');
    }
  }
  if (quoted) title = quoted[1];
  title = title
    .replace(/[([（][^)\]）]*\b(feat|ft)\.?\s[^)\]）]*[)\]）]/gi, ' ')
    .replace(/\s(feat|ft)\.?\s.*$/i, ' ')
    .replace(/\b(official (music )?video|official audio|lyrics?( video)?|audio)\b/gi, ' ')
    .replace(/[【】《》「」『』"“”]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return { track: title, artist };
};

const cjkOnly = (s: string) => (s.match(/[぀-ヿ㐀-鿿가-힯]+/g) || []).join(' ');

// Same singer? Lower-case, one script, no spaces or punctuation; either name may contain the
// other ("JOLIN蔡依林" / "蔡依林", "Rex Orange County" / "rex orange county").
const artistKey = (s: string) => toSimplified(s || '').toLowerCase().replace(/[\s\-_'"“”‘’·・.,，。!！?？:：&、/()（）]/g, '');
const sameArtist = (a: string, b: string) => {
  const x = artistKey(a);
  const y = artistKey(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
};

// Some lyric files only look timed: every line is the same few seconds apart from 0:00 (made by a
// tool, not by listening). Their timing has nothing to do with the singing.
export const fakeTiming = (lrc: string | null | undefined) => {
  const times = (lrc || '').split(/\r?\n/)
    .map((l) => l.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*\S/))
    .filter(Boolean)
    .map((m) => Number(m![1]) * 60 + Number(m![2]));
  if (times.length < 8 || times[0] > 0.05) return false;
  // Starts at exactly 0:00 and every line sits on a round 0.2-second mark: typed in, not timed
  // by ear (real timings land on any hundredth).
  const first = times.slice(0, 16);
  const onGrid = first.filter((t) => Math.abs(t * 5 - Math.round(t * 5)) < 0.02).length;
  return onGrid >= first.length * 0.9;
};

const pickBest = (list: LrcRecord[], dur: number, strict: boolean, artist = '') => {
  list = list.filter((r) => !fakeTiming(r.syncedLyrics));
  // A song with the same name by someone else is a different song.
  if (artist) list = list.filter((r) => sameArtist(r.artistName, artist));
  // A lyric file made for a version of a different length is timed for that version.
  if (dur && strict) list = list.filter((r) => !r.duration || Math.abs(r.duration - dur) <= 6);
  if (!list.length) return null;
  const score = (r: LrcRecord) => {
    let s = 0;
    if (r.syncedLyrics) s += 100;
    if (r.instrumental) s -= 200;
    if (dur && r.duration) s -= Math.min(60, Math.abs(r.duration - dur)) * 2;
    return s;
  };
  return [...list].sort((a, b) => score(b) - score(a))[0];
};

// `strict`: only lyrics made for a version of about the same length as the song playing.
export const autoFind = async (g: { track: string; artist: string }, dur: number, strict = true) => {
  const tries: Record<string, string>[] = [];
  if (g.track && g.artist) tries.push({ track_name: g.track, artist_name: g.artist });
  if (g.track) tries.push({ q: [g.artist, g.track].filter(Boolean).join(' ') });
  if (g.track) tries.push({ q: g.track });
  const c = cjkOnly(g.track);
  if (c && c !== g.track) tries.push({ q: c });
  // Chinese songs: YouTube often has the Traditional title, the lyric site the Simplified one
  // (or the other way round), so try the other script too.
  if (/[\u3400-\u9fff]/.test(g.track)) {
    for (const conv of [toSimplified, toTraditional]) {
      const t = conv(g.track); const a = conv(g.artist || '');
      if (t === g.track && a === g.artist) continue;
      if (a) tries.push({ track_name: t, artist_name: a });
      tries.push({ q: [a, t].filter(Boolean).join(' ') });
      tries.push({ q: t });
    }
  }
  let fallback: LrcRecord | null = null;
  for (const params of tries) {
    const list = await searchLrc(params).catch(() => []);
    const best = pickBest(list, dur, strict, g.artist);
    if (best?.syncedLyrics) return best;
    if (best && !fallback) fallback = best;
  }
  return fallback;
};

// LRCLIB often stores a translation as a second line with the same timestamp. Split those out
// so Folia shows them as its translation subtitle instead of as separate lyric lines.
const splitTranslation = (lrc: string) => {
  const main: string[] = [];
  const trans: string[] = [];
  const seen = new Set<string>();
  for (const raw of lrc.split(/\r?\n/)) {
    const m = raw.match(/^((?:\[\d+:\d+(?:[.:]\d+)?\])+)(.*)$/);
    if (!m) { main.push(raw); continue; }
    const key = m[1];
    if (seen.has(key) && m[2].trim()) trans.push(raw);
    else { seen.add(key); main.push(raw); }
  }
  return { main: main.join('\n'), trans: trans.join('\n') };
};

export type LyricResult =
  | { kind: 'synced' | 'estimated'; lines: Line[] }
  | { kind: 'plain' | 'instrumental' | 'none'; lines: Line[] };

const fmtTag = (t: number) => {
  const m = Math.floor(t / 60);
  const sec = t - m * 60;
  return `[${String(m).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}]`;
};

// Only untimed lyrics: spread the lines over the song so the animation still runs. Longer lines
// get more time; the intro and outro get a little room. Rough, so the offset control matters.
const estimateTimes = (plain: string, dur: number) => {
  const rows = plain.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(作词|作曲|编曲|作詞|編曲|lyrics?|composer|词|曲)\s*[:：]/i.test(l));
  if (!rows.length || dur < 20) return '';
  const start = Math.min(18, dur * 0.08);
  const end = dur * 0.95;
  const weight = (l: string) => 2 + [...l].length;
  const total = rows.reduce((a, l) => a + weight(l), 0);
  let acc = 0;
  return rows.map((l) => {
    const t = start + (acc / total) * (end - start);
    acc += weight(l);
    return `${fmtTag(t)}${l}`;
  }).join('\n');
};

export const toLines = (rec: LrcRecord | null, dur = 0): LyricResult => {
  if (rec?.syncedLyrics) {
    const { main, trans } = splitTranslation(rec.syncedLyrics);
    return { kind: 'synced', lines: parseLRC(main, trans).lines };
  }
  if (rec?.instrumental) return { kind: 'instrumental', lines: [] };
  if (rec?.plainLyrics) {
    const lrc = estimateTimes(rec.plainLyrics, dur);
    if (lrc) return { kind: 'estimated', lines: parseLRC(lrc).lines };
    return { kind: 'plain', lines: [] };
  }
  return { kind: 'none', lines: [] };
};
