// Relay for KuGou's lyric service and the song searches used to find a song's original
// (Chinese) name when the player shows it in English. Browsers cannot call these directly (no
// CORS), so the page asks this function instead. It only forwards GET requests to the addresses
// below, and POST requests (a small JSON body) to QQ Music's lyric service; anything else is
// refused. No cookies or user data pass through it.
const ALLOWED = new Set([
  'lyrics.kugou.com/search',
  'lyrics.kugou.com/download',
  'mobilecdn.kugou.com/api/v3/search/song',
  'music.163.com/api/search/get/web',
  'itunes.apple.com/search',
]);

// QQ Music's lyric and search service takes POSTed JSON (the requests Folia's QQ lyric code makes).
const POST_ALLOWED = new Set(['u.y.qq.com/cgi-bin/musicu.fcg']);

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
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
  const where = target.hostname + target.pathname;
  const isPost = req.method === 'POST';
  if (!/^https?:$/.test(target.protocol) || !(isPost ? POST_ALLOWED : ALLOWED).has(where)) {
    res.status(403).end();
    return;
  }
  let body;
  if (isPost) {
    body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    if (body.length > 16384) { res.status(413).end(); return; }
  }
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers: isPost
        ? { 'Content-Type': 'application/json', Cookie: 'tmeLoginType=-1;', 'User-Agent': 'okhttp/3.14.9' }
        : { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      body,
      signal: AbortSignal.timeout(8000),
    });
    const answer = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    // Lyrics do not change: let Vercel's cache answer repeats for a day (POSTs are not cached).
    res.setHeader('Cache-Control', isPost ? 'no-store' : 'public, max-age=3600, s-maxage=86400');
    res.send(answer);
  } catch {
    res.status(502).end();
  }
}
