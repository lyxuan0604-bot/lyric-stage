// Word-by-word lyrics from the AMLL TTML database (https://amll.dev), an open, community-made
// collection where every word carries its own start and end time. With these, Folia lights each
// word exactly as it is sung instead of spreading a line's time evenly over its words.
// The database's public API allows browsers to call it directly.
import * as OpenCC from 'opencc-js';
import { fetchAmllDbLyrics, searchAmllDbSongs } from '../utils/lyrics/providers/amllDbProvider';
import type { AmllApiSongItem } from '../utils/lyrics/providers/amllApi';
import type { Line } from '../types';

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });

// Lower-case, Simplified Chinese, no spaces or punctuation: "好久不見 (Live)" ~ "好久不见".
const norm = (s: string) => toSimplified(s || '')
  .toLowerCase()
  .replace(/[（(【[].*?[)）】\]]/g, '')
  .replace(/[\s\-_'"“”‘’·・.,，。!！?？:：&、/]/g, '');

const scoreItem = (item: AmllApiSongItem, track: string, artist: string) => {
  const t = norm(track);
  const a = norm(artist);
  let s = 0;
  const names = item.musicNames.map(norm);
  if (names.some((n) => n === t)) s += 4;
  else if (names.some((n) => n && t && (n.includes(t) || t.includes(n)))) s += 1;
  else return -1;
  if (a) {
    const artists = item.artistNames.map(norm);
    if (artists.some((x) => x && (a.includes(x) || x.includes(a)))) s += 3;
    else s -= 2;
  }
  return s;
};

export const findWordLyrics = async (track: string, artist: string, durSec = 0): Promise<Line[] | null> => {
  if (!track.trim()) return null;
  const simpleTrack = toSimplified(track);
  const queries: { musicName: string; artistName?: string }[] = [];
  if (artist) queries.push({ musicName: simpleTrack, artistName: toSimplified(artist) });
  queries.push({ musicName: simpleTrack });
  if (simpleTrack !== track) queries.push({ musicName: track });

  const seen = new Map<number, AmllApiSongItem>();
  for (const q of queries) {
    const items = await searchAmllDbSongs(q, 10);
    items?.forEach((it) => seen.set(it.id, it));
    if (items && items.some((it) => scoreItem(it, track, artist) >= 6)) break;
  }
  const ranked = [...seen.values()]
    .map((it) => ({ it, s: scoreItem(it, track, artist) }))
    .filter((x) => x.s >= (artist ? 5 : 4))
    .sort((x, y) => y.s - x.s)
    .slice(0, 3);

  for (const { it } of ranked) {
    const data = (it.ncmMusicIds.length ? await fetchAmllDbLyrics('ncm', it.ncmMusicIds) : null)
      ?? (it.qqMusicIds.length ? await fetchAmllDbLyrics('qq', it.qqMusicIds) : null);
    if (!data?.lines?.length) continue;
    // The database has no song length to compare, so check the lyrics fit: lyrics that run on
    // past the end of the song playing belong to a longer version with different timings.
    const lastEnd = Math.max(...data.lines.map((l) => l.endTime || l.startTime));
    if (durSec > 0 && lastEnd > durSec + 3) continue;
    return data.lines;
  }
  return null;
};
