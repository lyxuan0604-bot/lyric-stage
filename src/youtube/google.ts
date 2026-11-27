// "My library": Google sign-in (read-only YouTube scope) to list the user's playlists.
// The access token lives in memory only.

export const GOOGLE_CLIENT_ID = '65308532488-1qtv1ccde6lng8fja6i0h24tjfnrk1it.apps.googleusercontent.com';
const YT_API = 'https://www.googleapis.com/youtube/v3';

declare global {
  interface Window { google?: any }
}

let gsiPromise: Promise<void> | null = null;
export const loadGsi = () => {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gsiPromise) return gsiPromise;
  gsiPromise = new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { gsiPromise = null; reject(new Error('gsi')); };
    document.head.appendChild(s);
  });
  return gsiPromise;
};

export class ExpiredError extends Error {}

const ytGet = async (token: string, path: string, params: Record<string, string>) => {
  const r = await fetch(`${YT_API}/${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (r.status === 401) throw new ExpiredError('expired');
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
};

export interface MyPlaylist { id: string; title: string; count: number | null; thumb: string | null }

export const listMyPlaylists = async (token: string): Promise<MyPlaylist[]> => {
  const all: MyPlaylist[] = [{ id: 'LL', title: '我点过喜欢的', count: null, thumb: null }];
  let page = '';
  for (let i = 0; i < 4; i += 1) {
    const d = await ytGet(token, 'playlists', {
      part: 'snippet,contentDetails', mine: 'true', maxResults: '50', ...(page ? { pageToken: page } : {}),
    });
    for (const p of d.items || []) {
      const thumb = p.snippet?.thumbnails?.default?.url;
      all.push({
        id: p.id,
        title: p.snippet?.title || '未命名歌单',
        count: p.contentDetails?.itemCount ?? null,
        thumb: typeof thumb === 'string' && /^https:\/\/i\d*\.ytimg\.com\//.test(thumb) ? thumb : null,
      });
    }
    page = d.nextPageToken;
    if (!page) break;
  }
  return all;
};

export interface Song { id: string; title: string; channel: string; thumb: string | null }

const safeThumb = (url: unknown) => (typeof url === 'string' && /^https:\/\/i\d*\.ytimg\.com\//.test(url) ? url : null);
const cleanChannel = (c: unknown) => (typeof c === 'string' ? c.replace(/\s*-\s*Topic$/i, '') : '');

// The songs of one playlist, in order (first 200), skipping private / deleted ones.
export const listPlaylistSongs = async (token: string, playlistId: string): Promise<Song[]> => {
  const songs: Song[] = [];
  let page = '';
  for (let i = 0; i < 4 && songs.length < 200; i += 1) {
    const d = await ytGet(token, 'playlistItems', {
      part: 'snippet,contentDetails,status', playlistId, maxResults: '50', ...(page ? { pageToken: page } : {}),
    });
    for (const it of d.items || []) {
      const v = it.contentDetails?.videoId;
      if (!v || !/^[\w-]{11}$/.test(v) || it.status?.privacyStatus === 'private') continue;
      const title = it.snippet?.title;
      if (title === 'Deleted video' || title === 'Private video') continue;
      songs.push({
        id: v,
        title: title || '未命名',
        channel: cleanChannel(it.snippet?.videoOwnerChannelTitle),
        thumb: safeThumb(it.snippet?.thumbnails?.default?.url),
      });
    }
    page = d.nextPageToken;
    if (!page) break;
  }
  return songs.slice(0, 200);
};

// YouTube search, music videos only. Each search uses about 1% of the project's free daily quota.
export class QuotaError extends Error {}
export const searchSongs = async (token: string, q: string): Promise<Song[]> => {
  let d: any;
  try {
    d = await ytGet(token, 'search', { part: 'snippet', type: 'video', videoCategoryId: '10', maxResults: '25', q });
  } catch (err) {
    if (err instanceof Error && err.message === '403') throw new QuotaError('quota');
    throw err;
  }
  return (d.items || [])
    .filter((it: any) => /^[\w-]{11}$/.test(it.id?.videoId || ''))
    .map((it: any) => ({
      id: it.id.videoId,
      title: decodeEntities(it.snippet?.title || ''),
      channel: cleanChannel(decodeEntities(it.snippet?.channelTitle || '')),
      thumb: safeThumb(it.snippet?.thumbnails?.default?.url),
    }));
};

// The search API returns titles with HTML entities (&amp;, &#39;). Decode without touching the DOM.
const decodeEntities = (s: string) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
