// When YouTube Music shows a Chinese song under its English name ("Compromise" by "JOLIN"),
// the Chinese lyric services cannot find it. Apple's iTunes store in Taiwan / Hong Kong lists
// these songs under their original names and still finds them by the English ones, so it is
// asked (through this site's relay) for the original title and singer.
const relay = (url: string) => `/api/lyric-proxy?url=${encodeURIComponent(url)}`;

const hasCjk = (s: string) => /[぀-ヿ㐀-鿿가-힯]/.test(s);
const latin = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

interface ItunesSong { trackName?: string; artistName?: string }

export interface OriginalName { track: string; artist: string }

export const findOriginalName = async (track: string, artist: string): Promise<OriginalName | null> => {
  const a = latin(artist);
  if (!track.trim() || hasCjk(track) || !a) return null;
  for (const country of ['tw', 'hk']) {
    const params = new URLSearchParams({ term: `${artist} ${track}`.trim(), entity: 'song', country, limit: '10' });
    let list: ItunesSong[] = [];
    try {
      const r = await fetch(relay(`https://itunes.apple.com/search?${params}`), { credentials: 'omit', signal: AbortSignal.timeout(9000) });
      if (!r.ok) continue;
      list = (await r.json())?.results || [];
    } catch {
      continue;
    }
    // Only a Chinese/Japanese/Korean-titled song by the same singer counts; an English song
    // keeps its own name.
    const scored = list
      .filter((s) => s.trackName && hasCjk(s.trackName) && s.artistName)
      .filter((s) => {
        const singer = latin(s.artistName!);
        return !!singer && (singer.includes(a) || a.includes(singer));
      });
    // iTunes lists the best match first. Whether it is really the same song is checked later,
    // by the song length on KuGou's side.
    const best = scored[0];
    if (!best) continue;
    const cjkArtist = (best.artistName!.match(/[぀-ヿ㐀-鿿가-힯]+/g) || []).join(' ');
    return {
      track: best.trackName!.replace(/\s*[([（].*?[)\]）]\s*/g, ' ').trim(),
      artist: cjkArtist || best.artistName!,
    };
  }
  return null;
};
