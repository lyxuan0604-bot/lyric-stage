// Word-by-word lyrics from QQ Music (QRC), using Folia's own QQ lyric code (search, download and
// decryption) through this site's relay. Like KuGou, a candidate must have the same title, the
// same singer (unless title and length both match exactly), and a length close to the song
// playing: the lyrics of a different recording are timed for that recording.
import * as OpenCC from 'opencc-js';
import { fetchQQLyrics, searchQQSongs } from '../services/onlineMusic/qq/qqLyricProvider';
import type { Line } from '../types';

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const norm = (s: string) => toSimplified(s || '')
  .toLowerCase()
  .replace(/[（(【[].*?[)）】\]]/g, '')
  .replace(/[\s\-_'"“”‘’·・.,，。!！?？:：&、/]/g, '');

export const findQQWordLyrics = async (track: string, artist: string, durSec: number, maxOff = 6): Promise<Line[] | null> => {
  if (!track.trim()) return null;
  const songs = await searchQQSongs(toSimplified(artist ? `${artist} ${track}` : track), 1, 10);
  const t = norm(track);
  const a = norm(artist);
  const ranked = songs
    .map((song) => {
      const name = norm(song.name);
      if (!name || !(name === t || name.includes(t) || t.includes(name))) return null;
      const off = durSec > 0 && song.durationMs ? Math.abs(song.durationMs / 1000 - durSec) : 0;
      if (off > maxOff) return null;
      const singers = (song.artists || []).map((x) => norm(x.name)).filter(Boolean);
      const sameSinger = !a || singers.some((x) => x.includes(a) || a.includes(x)) || norm(singers.join('')).includes(a);
      if (!sameSinger && !(name === t && off <= 1.5)) return null;
      return { song, s: (name === t ? 4 : 2) + (sameSinger ? 3 : 0) - off / 2 };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((x, y) => y.s - x.s);
  for (const { song } of ranked.slice(0, 2)) {
    const parsed = await fetchQQLyrics(song).catch(() => null);
    // Only real word-by-word lyrics (QRC) count here; line lyrics are found elsewhere.
    if (parsed?.isWordByWord && parsed.lines?.length) return parsed.lines as Line[];
  }
  return null;
};
