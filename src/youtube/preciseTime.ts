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
  artist: string;
  duration: number; // seconds, 0 when Windows does not know yet
}

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const norm = (s: string) => toSimplified(s || '').toLowerCase().replace(/[（(【[].*?[)）】\]]/g, '').replace(/[^\p{L}\p{N}]/gu, '');

// Whether the song Windows reports is the one the YouTube Music app says is playing.
export const sameSong = (a: string, b: string) => {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return true;
  return x === y || x.includes(y) || y.includes(x);
};

// Why the last reading could not be used, in plain words (for 连接诊断).
export let preciseProblem = '';

export const readPrecise = async (): Promise<PreciseSample | null> => {
  const asked = performance.now();
  let d: any;
  try {
    const r = await fetch(URL_NOW, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(800) });
    if (!r.ok) { preciseProblem = `时间助手回答了，但拒绝了这个网页（${r.status}）`; return null; }
    d = await r.json();
  } catch {
    preciseProblem = '找不到时间助手：桌面歌词程序没开，或者浏览器不让网页连它（地址栏左边的图标里看“本地网络访问”是否允许）';
    return null;
  }
  const got = performance.now();
  if (d?.error) { preciseProblem = `时间助手读不到 Windows 媒体控制：${String(d.error).slice(0, 80)}`; return null; }
  if (d?.none) { preciseProblem = '时间助手开着，但 Windows 里没有正在播放的媒体（YouTube Music 在放歌吗？）'; return null; }
  if (!d || typeof d.pos !== 'number' || typeof d.updated !== 'number' || typeof d.now !== 'number') { preciseProblem = '时间助手的回答看不懂'; return null; }
  // The reading is stale if the helper's reader has stopped.
  // (A reading a moment old is still good: `age` brings it up to now below.)
  if (typeof d.age === 'number' && d.age > 15000) { preciseProblem = '时间助手的读取卡住了（超过 15 秒没更新）'; return null; }
  preciseProblem = '';
  const playing = String(d.status) === 'Playing';
  // Windows keeps the position as of `updated`; while playing it has moved on since then.
  // (`age`: how long ago the helper took this reading.)
  const since = playing ? Math.max(0, (d.now - d.updated + (typeof d.age === 'number' ? d.age : 0)) / 1000) : 0;
  // The helper works the position out as it answers (`age` brings its reading up to then), and
  // the answer arrives a moment later: take it as true when it arrived.
  void asked;
  const duration = typeof d.end === 'number' ? Math.max(0, d.end - (d.start || 0)) : 0;
  return { position: d.pos - (d.start || 0) + since, at: got, playing, title: String(d.title || ''), artist: String(d.artist || ''), duration };
};
