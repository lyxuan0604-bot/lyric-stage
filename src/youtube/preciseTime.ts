// 精准对时: the exact playing position from the 精准时间助手 inside the 桌面歌词 program.
// The program reads it from Windows' media controls (to the millisecond, with the moment it was
// taken), the way Melos does; the YouTube Music app's own reports are only whole seconds.
// The program answers on this computer only (127.0.0.1); when it is not running, nothing changes.
import * as OpenCC from 'opencc-js';

const URL_NOW = 'http://127.0.0.1:26539/now';

export interface PreciseSample {
  position: number; // seconds, as of `at`
  at: number; // performance.now() when it was true
  playing: boolean;
  title: string;
}

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const norm = (s: string) => toSimplified(s || '').toLowerCase().replace(/[（(【[].*?[)）】\]]/g, '').replace(/[^\p{L}\p{N}]/gu, '');

// Whether the song Windows reports is the one the YouTube Music app says is playing.
export const sameSong = (a: string, b: string) => {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return true;
  return x === y || x.includes(y) || y.includes(x);
};

export const readPrecise = async (): Promise<PreciseSample | null> => {
  const asked = performance.now();
  let d: any;
  try {
    const r = await fetch(URL_NOW, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(800) });
    if (!r.ok) return null;
    d = await r.json();
  } catch {
    return null;
  }
  const got = performance.now();
  if (!d || d.error || d.none || typeof d.pos !== 'number' || typeof d.updated !== 'number' || typeof d.now !== 'number') return null;
  // The reading is stale if the helper's reader has stopped.
  if (typeof d.age === 'number' && d.age > 2000) return null;
  const playing = String(d.status) === 'Playing';
  // Windows keeps the position as of `updated`; while playing it has moved on since then.
  // (`age`: how long ago the helper took this reading.)
  const since = playing ? Math.max(0, (d.now - d.updated + (typeof d.age === 'number' ? d.age : 0)) / 1000) : 0;
  // The helper works the position out as it answers (`age` brings its reading up to then), and
  // the answer arrives a moment later: take it as true when it arrived.
  void asked;
  return { position: d.pos - (d.start || 0) + since, at: got, playing, title: String(d.title || '') };
};
