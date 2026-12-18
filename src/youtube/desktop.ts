// Link to the YouTube Music desktop app (th-ch/youtube-music) through its "API Server" plugin.
// The plugin listens on this computer (default port 26538), allows web pages to call it, and
// asks the user once, inside the app, whether this page may control it. After that the page
// gets a token, follows the app's song and position over a WebSocket, and sends commands.
// The app plays with the user's own account, so ads, Premium, likes and blocked embeds all
// behave as in YouTube Music itself.

export const DESKTOP_DEFAULT_PORT = 26538;

export interface DesktopSong {
  title: string;
  artist: string;
  videoId: string;
  songDuration: number;
  elapsedSeconds?: number;
  isPaused?: boolean;
  imageSrc?: string | null;
  album?: string | null;
}

export interface PickSong { id: string; title: string; channel: string; thumb: string | null; length?: string }

export interface DesktopEvent {
  type: 'PLAYER_INFO' | 'VIDEO_CHANGED' | 'PLAYER_STATE_CHANGED' | 'POSITION_CHANGED' | string;
  song?: DesktopSong;
  isPlaying?: boolean;
  position?: number;
}

export class DesktopError extends Error {
  constructor(public kind: 'offline' | 'denied' | 'unauthorized' | 'failed', message: string = kind) { super(message); }
}

const store = {
  get(k: string) { try { return localStorage.getItem(`ls:${k}`); } catch { return null; } },
  set(k: string, v: string | null) {
    try { if (v == null) localStorage.removeItem(`ls:${k}`); else localStorage.setItem(`ls:${k}`, v); } catch { /* blocked */ }
  },
};

const clientId = () => {
  let id = store.get('desktopClient');
  if (!id) {
    id = `lyric-stage-${Math.random().toString(36).slice(2, 10)}`;
    store.set('desktopClient', id);
  }
  return id;
};

const safeUrl = (u: unknown) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);
const textOf = (o: any): string => (o?.runs ? o.runs.map((r: any) => r.text).join('') : o?.simpleText ?? '');
const lastThumb = (arr: any) => (Array.isArray(arr) && arr.length ? safeUrl(arr[arr.length - 1]?.url) : null);
const TYPE_WORDS = /^(song|songs|video|videos|歌曲|视频|影片|單曲|曲目|episode|单曲)$/i;

const findVideoId = (node: any, depth = 0): string | null => {
  if (!node || typeof node !== 'object' || depth > 9) return null;
  if (node.watchEndpoint?.videoId && /^[\w-]{11}$/.test(node.watchEndpoint.videoId)) return node.watchEndpoint.videoId;
  for (const v of Object.values(node)) {
    const found = findVideoId(v, depth + 1);
    if (found) return found;
  }
  return null;
};

// Pull playable songs out of a raw YouTube Music search response (songs, videos, the top card).
export const parseSearch = (raw: unknown): PickSong[] => {
  const out: PickSong[] = [];
  const seen = new Set<string>();
  const add = (s: PickSong | null) => { if (s && !seen.has(s.id)) { seen.add(s.id); out.push(s); } };
  const splitSub = (sub: string) => {
    const parts = sub.split(/\s*[•·]\s*/).filter(Boolean);
    if (parts.length && TYPE_WORDS.test(parts[0])) parts.shift();
    const length = parts.length && /^\d+:\d{2}(:\d{2})?$/.test(parts[parts.length - 1]) ? parts.pop() : undefined;
    const views = /(views|次观看|次觀看|播放)/i;
    return { channel: parts.filter((p) => !views.test(p)).slice(0, 2).join(' · '), length };
  };
  const walk = (node: any, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
    const item = node.musicResponsiveListItemRenderer;
    if (item) {
      const cols = (item.flexColumns || []).map((c: any) => c?.musicResponsiveListItemFlexColumnRenderer?.text);
      const id = item.playlistItemData?.videoId || findVideoId(item.overlay) || findVideoId(cols[0]);
      if (id && /^[\w-]{11}$/.test(id)) {
        const { channel, length } = splitSub(textOf(cols[1]));
        add({ id, title: textOf(cols[0]) || '未命名', channel, length, thumb: lastThumb(item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails) });
      }
      return;
    }
    const card = node.musicCardShelfRenderer;
    if (card) {
      const id = findVideoId(card.title) || findVideoId(card.onTap) || findVideoId(card.buttons);
      if (id) {
        const { channel, length } = splitSub(textOf(card.subtitle));
        add({ id, title: textOf(card.title) || '未命名', channel, length, thumb: lastThumb(card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails) });
      }
      walk(card.contents, depth + 1);
      return;
    }
    Object.values(node).forEach((v) => walk(v, depth + 1));
  };
  walk(raw, 0);
  return out;
};

export interface QueueSong extends PickSong { selected: boolean }

export const parseQueue = (raw: any): QueueSong[] => (raw?.items || []).map((item: any) => {
  const r = item.playlistPanelVideoRenderer || item.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
  if (!r?.videoId) return null;
  return {
    id: r.videoId,
    title: textOf(r.title) || '未命名',
    channel: textOf(r.shortBylineText) || textOf(r.longBylineText).split(' • ')[0] || '',
    thumb: lastThumb(r.thumbnail?.thumbnails),
    length: textOf(r.lengthText) || undefined,
    selected: !!r.selected,
  };
}).filter(Boolean) as QueueSong[];

export class DesktopLink {
  readonly base: string;
  private token: string | null;
  private ws: WebSocket | null = null;
  private closedByUs = false;

  constructor(readonly port: number) {
    this.base = `http://127.0.0.1:${port}`;
    this.token = store.get(`desktopToken:${port}`);
  }

  get hasToken() { return !!this.token; }

  private async raw(method: string, path: string, body?: unknown, auth = true) {
    let r: Response;
    try {
      r = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(auth && this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new DesktopError('offline', String((err as Error)?.message || err));
    }
    if (r.status === 401) {
      if (auth) { this.token = null; store.set(`desktopToken:${this.port}`, null); }
      throw new DesktopError('unauthorized');
    }
    if (r.status === 403) throw new DesktopError('denied');
    if (!r.ok) throw new DesktopError('failed', String(r.status));
    if (r.status === 204) return null;
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  }

  // Asks the app for permission. The app shows a dialog; this waits until the user answers.
  async authorize() {
    const res = await this.raw('POST', `/auth/${encodeURIComponent(clientId())}`, undefined, false);
    if (!res?.accessToken) throw new DesktopError('failed');
    this.token = res.accessToken;
    store.set(`desktopToken:${this.port}`, this.token);
  }

  // Checks the token still works (and the app is running).
  async check() { await this.raw('GET', '/api/v1/volume'); }

  listen(onEvent: (e: DesktopEvent) => void, onClose: () => void) {
    this.closedByUs = false;
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}/api/v1/ws?token=${encodeURIComponent(this.token || '')}`);
    ws.onmessage = (m) => { try { onEvent(JSON.parse(String(m.data))); } catch { /* ignore */ } };
    ws.onclose = () => { if (!this.closedByUs) onClose(); };
    this.ws = ws;
  }

  close() { this.closedByUs = true; this.ws?.close(); this.ws = null; }

  forget() { this.close(); this.token = null; store.set(`desktopToken:${this.port}`, null); }

  async song(): Promise<DesktopSong | null> { return (await this.raw('GET', '/api/v1/song')) as DesktopSong | null; }
  togglePlay() { return this.raw('POST', '/api/v1/toggle-play'); }
  next() { return this.raw('POST', '/api/v1/next'); }
  previous() { return this.raw('POST', '/api/v1/previous'); }
  seekTo(seconds: number) { return this.raw('POST', '/api/v1/seek-to', { seconds: Math.max(0, seconds) }); }
  async queue() { return parseQueue(await this.raw('GET', '/api/v1/queue')); }
  setQueueIndex(index: number) { return this.raw('PATCH', '/api/v1/queue', { index }); }
  addNext(videoId: string) { return this.raw('POST', '/api/v1/queue', { videoId, insertPosition: 'INSERT_AFTER_CURRENT_VIDEO' }); }
  async search(query: string) { return parseSearch(await this.raw('POST', '/api/v1/search', { query })); }

  // Play these songs now, in order, right after whatever is playing; the rest of the queue stays.
  async playNow(ids: string[]) {
    const list = ids.slice(0, 50);
    if (!list.length) return;
    for (let i = list.length - 1; i >= 0; i -= 1) await this.addNext(list[i]);
    await new Promise((r) => setTimeout(r, 400));
    const q = await this.queue().catch(() => [] as QueueSong[]);
    const cur = q.findIndex((s) => s.selected);
    const target = q.findIndex((s, i) => i > cur && s.id === list[0]);
    if (target >= 0) await this.setQueueIndex(target);
    else await this.next();
  }
}
