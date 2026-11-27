// Relay for KuGou's lyric service and the song searches used to find a song's original
// (Chinese) name when the player shows it in English. Browsers cannot call these directly (no
// CORS), so the page asks this function instead. It only forwards GET requests to the addresses
// below; anything else is refused. No cookies or user data pass through it.
const ALLOWED = new Set([
  'lyrics.kugou.com/search',
  'lyrics.kugou.com/download',
  'mobilecdn.kugou.com/api/v3/search/song',
  'music.163.com/api/search/get/web',
  'itunes.apple.com/search',
]);

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).end();
    return;
  }
  let target;
  try {
    target = new URL(String(req.query.url || ''));
  } catch {
    res.status(400).end();
    return;
  }
  if (!/^https?:$/.test(target.protocol) || !ALLOWED.has(target.hostname + target.pathname)) {
    res.status(403).end();
    return;
  }
  try {
    const upstream = await fetch(target, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(8000),
    });
    const body = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    // Lyrics do not change: let Vercel's cache answer repeats for a day.
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400');
    res.send(body);
  } catch {
    res.status(502).end();
  }
}
