// YouTube Music's own lyrics for one song (GET /api/ytm-lyrics?v=<videoId>).
// Many songs on YouTube Music have time-synced lyrics made for that exact recording. The page
// uses them as the reference clock: other lyrics (KuGou's word-by-word ones) are shifted to line
// up with them. This reads the same unofficial endpoints the YouTube Music desktop app's
// "synced lyrics" plugin uses; nothing about the visitor is sent, only the video id.
const BASE = 'https://music.youtube.com/youtubei/v1/';
const WEB = { clientName: 'WEB_REMIX', clientVersion: '1.20241106.01.00', hl: 'en', gl: 'US' };
// The timed lyrics only come back to the phone apps' clients; tried in turn.
const PHONE = [
  { relay: true, clientName: '26', clientVersion: '7.01.05' },
  { clientName: '26', clientVersion: '7.01.05', hl: 'en', gl: 'US' },
  { clientName: 'ANDROID_MUSIC', clientVersion: '7.27.52', androidSdkVersion: 30, hl: 'en', gl: 'US' },
  { clientName: 'IOS_MUSIC', clientVersion: '7.27.0', hl: 'en', gl: 'US' },
  { clientName: 'ANDROID_MUSIC', clientVersion: '8.47.54', androidSdkVersion: 34, hl: 'en', gl: 'US' },
  { clientName: 'WEB_REMIX', clientVersion: '1.20241106.01.00', hl: 'en', gl: 'US' },
];
const timedOf = (page) => page?.contents?.elementRenderer?.newElement?.type?.componentType?.model
  ?.timedLyricsModel?.lyricsData?.timedLyricsData;

// The YouTube Music desktop app's lyrics plugin asks for the lyrics page through this relay
// (YouTube only times the lyrics for requests it accepts from its phone apps).
const PLUGIN_RELAY = 'https://ytmbrowseproxy.zvz.be/';

const call = async (path, client, body, visitorData, base = BASE) => {
  const r = await fetch(`${base}${path}?prettyPrint=false`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      Origin: 'https://music.youtube.com',
    },
    body: JSON.stringify({ ...body, context: { client: visitorData ? { ...client, visitorData } : client } }),
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error(`${path} ${r.status}`);
  return r.json();
};

const lyricsBrowseId = (next) => {
  const tabs = next?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
    ?.watchNextTabbedResultsRenderer?.tabs;
  if (!Array.isArray(tabs)) return null;
  for (const t of tabs) {
    const ep = t?.tabRenderer?.endpoint?.browseEndpoint;
    const type = ep?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
    if (type === 'MUSIC_PAGE_TYPE_TRACK_LYRICS' && ep.browseId) return ep.browseId;
  }
  return null;
};

export default async function handler(req, res) {
  if (req.method !== 'GET') { res.status(405).end(); return; }
  const v = String(req.query.v || '');
  if (!/^[\w-]{11}$/.test(v)) { res.status(400).end(); return; }
  const send = (status, data, cache) => {
    res.status(status);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', cache);
    res.send(JSON.stringify(data));
  };
  try {
    const next = await call('next', WEB, { videoId: v, isAudioOnly: true });
    const visitorData = next?.responseContext?.visitorData;
    const browseId = lyricsBrowseId(next);
    if (!browseId) { send(200, { lines: null, reason: 'no-lyrics-tab' }, 'public, max-age=3600, s-maxage=86400'); return; }
    let timed = null;
    const seen = [];
    for (const client of PHONE) {
      try {
        const { relay, ...c } = client;
        const page = relay
          ? await call('browse', c, { browseId }, undefined, PLUGIN_RELAY)
          : await call('browse', c, { browseId }, visitorData);
        if (req.query.debug === '1') {
          const t = timedOf(page);
          seen.push(`${client.clientName} vd=${!!visitorData} n=${t?.length} first=${JSON.stringify(t?.[0] || null).slice(0, 160)}`);
          continue;
        }
        const t = timedOf(page);
        seen.push(`${client.clientName}:${Object.keys(page?.contents || {}).join('+') || 'none'}`);
        if (Array.isArray(t) && t.length && t[0]?.cueRange) { timed = t; break; }
      } catch (e) {
        seen.push(`${client.clientName}:${String(e?.message || e).slice(0, 40)}`);
      }
    }
    if (!timed) {
      send(200, { lines: null, reason: 'not-synced', seen }, 'public, max-age=3600, s-maxage=86400');
      return;
    }
    const lines = timed.map((it) => ({
      start: Number(it.cueRange.startTimeMilliseconds) / 1000,
      end: Number(it.cueRange.endTimeMilliseconds) / 1000,
      text: String(it.lyricLine || '').trim() === '♪' ? '' : String(it.lyricLine || '').trim(),
    })).filter((l) => Number.isFinite(l.start));
    send(200, { lines }, 'public, max-age=3600, s-maxage=604800');
  } catch (e) {
    send(502, { lines: null, reason: String(e?.message || e).slice(0, 80) }, 'no-store');
  }
}
