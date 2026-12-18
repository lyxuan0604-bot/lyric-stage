// When YouTube Music shows a Chinese song under its English name ("Compromise" by "JOLIN"),
// the Chinese lyric services cannot find it. Apple's iTunes store in Taiwan / Hong Kong lists
// these songs under their original names and still finds them by the English ones, so it is
// asked (through this site's relay) for the original title and singer.
const relay = (url: string) => `/api/lyric-proxy?url=${encodeURIComponent(url)}`;

const hasCjk = (s: string) => /[぀-ヿ㐀-鿿가-힯]/.test(s);
const latin = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

interface ItunesSong { trackName?: string; artistName?: string; trackTimeMillis?: number }

export interface OriginalName { track: string; artist: string }

// `durSec`: the length of the song playing. A song of the same length counts even when the
// singer's English name looks nothing like the Chinese one ("GGteens" is 公館青少年).
export const findOriginalName = async (track: string, artist: string, durSec = 0): Promise<OriginalName | null> => {
  const a = latin(artist);
  if (!track.trim() || hasCjk(track) || !a) return null;
  const sameLength = (s: ItunesSong) => durSec > 0 && !!s.trackTimeMillis && Math.abs(s.trackTimeMillis / 1000 - durSec) <= 1.5;
  const sameSinger = (s: ItunesSong) => { const x = latin(s.artistName || ''); return !!x && (x.includes(a) || a.includes(x)); };
  // First "singer + song"; then the singer alone (the English song name may not be listed at all),
  // where only a song of the same length counts.
  const searches = [{ term: `${artist} ${track}`.trim(), lengthOnly: false }, { term: artist, lengthOnly: true }];
  for (const { term, lengthOnly } of searches) {
    if (lengthOnly && !durSec) continue;
    for (const country of ['tw', 'hk']) {
      const params = new URLSearchParams({ term, entity: 'song', country, limit: lengthOnly ? '50' : '10' });
      let list: ItunesSong[] = [];
      try {
        const r = await fetch(relay(`https://itunes.apple.com/search?${params}`), { credentials: 'omit', signal: AbortSignal.timeout(9000) });
        if (!r.ok) continue;
        list = (await r.json())?.results || [];
      } catch {
        continue;
      }
      // Only a Chinese/Japanese/Korean-titled song counts (an English song keeps its own name):
      // by the same singer, or of the same length. Both together is best; iTunes lists the best
      // match first otherwise.
      const cjk = list.filter((x) => x.trackName && hasCjk(x.trackName) && x.artistName);
      const best = cjk.find((x) => sameSinger(x) && sameLength(x))
        || cjk.find((x) => sameLength(x))
        || (lengthOnly ? undefined : cjk.find((x) => sameSinger(x)));
      if (!best) continue;
      const cjkArtist = (best.artistName!.match(/[぀-ヿ㐀-鿿가-힯]+/g) || []).join(' ');
      return {
        track: best.trackName!.replace(/\s*[([（].*?[)\]）]\s*/g, ' ').trim(),
        artist: cjkArtist || best.artistName!,
      };
    }
  }
  return null;
};
