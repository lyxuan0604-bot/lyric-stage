// Word-by-word lyrics from KuGou (酷狗), which has them for almost every Chinese-language song.
// KuGou does not open this to other websites: the requests go through this site's own relay
// (/api/lyric-proxy), the same way Folia's web version does. The lyrics come in KuGou's KRC
// format, which Folia's code decrypts and reads.
import * as OpenCC from 'opencc-js';
import { krcDecrypt } from '../services/onlineMusic/kugou/krcDecrypt';
import { parseLyricsByFormat } from '../utils/lyrics/parserCore';
import type { Line } from '../types';

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const norm = (s: string) => toSimplified(s || '')
  .toLowerCase()
  .replace(/[（(【[].*?[)）】\]]/g, '')
  .replace(/[\s\-_'"“”‘’·・.,，。!！?？:：&、/]/g, '');

const relay = (url: string) => `/api/lyric-proxy?url=${encodeURIComponent(url)}`;

interface Candidate { id: string | number; accesskey: string; song?: string; singer?: string; duration?: number; score?: number }

const getJSON = async (url: string) => {
  const r = await fetch(relay(url), { credentials: 'omit', signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
};

// `maxOff`: how many seconds longer or shorter than the song playing a version may be.
export const findKugouWordLyrics = async (track: string, artist: string, durSec: number, maxOff = 6): Promise<Line[] | null> => {
  if (!track.trim()) return null;
  // KuGou's index is in Simplified Chinese and wants the song length; without them it finds nothing.
  const keyword = toSimplified(artist ? `${artist} - ${track}` : track);
  const params = new URLSearchParams({ ver: '1', man: 'yes', client: 'pc', keyword, hash: '' });
  if (durSec > 0) params.set('duration', String(Math.round(durSec * 1000)));
  const found = await getJSON(`https://lyrics.kugou.com/search?${params}`);
  const candidates: Candidate[] = Array.isArray(found?.candidates) ? found.candidates : [];
  const t = norm(track);
  const a = norm(artist);
  // Only a candidate with the same title counts, and its length must be close to the song
  // playing: a different recording (a live or music-video cut) has different timings. It must be
  // by the same singer too, unless title and length both match exactly (the singer's name may be
  // written in another language: "Jay Chou" / 周杰伦).
  const scored = candidates
    .map((c) => {
      const name = norm(c.song || '');
      if (!name || !(name === t || name.includes(t) || t.includes(name))) return null;
      const off = durSec > 0 && c.duration ? Math.abs(c.duration / 1000 - durSec) : 0;
      if (off > maxOff) return null;
      const singer = norm(c.singer || '');
      const sameSinger = !a || (!!singer && (singer.includes(a) || a.includes(singer)));
      if (!sameSinger && !(name === t && off <= 3)) return null;
      return { c, s: (name === t ? 4 : 2) + (sameSinger ? 3 : 0) - off / 2 };
    })
    .filter((x): x is { c: Candidate; s: number } => !!x)
    .sort((x, y) => y.s - x.s);
  for (const { c } of scored.slice(0, 2)) {
    const dl = await getJSON(`https://lyrics.kugou.com/download?${new URLSearchParams({
      ver: '1', client: 'pc', id: String(c.id), accesskey: c.accesskey, fmt: 'krc', charset: 'utf8',
    })}`);
    if (!dl?.content) continue;
    const bin = atob(dl.content);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const text = await krcDecrypt(bytes);
    const parsed = parseLyricsByFormat('krc', text, '');
    if (parsed?.lines?.length) return parsed.lines;
  }
  return null;
};
