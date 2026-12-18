// 桌面歌词: the lyric bar shown by the small desktop program (a transparent window that stays on
// top). It connects to the YouTube Music desktop app itself, finds the lyrics the same way the
// main page does, and lights each word as it is sung. Hidden while nothing is playing.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Line } from '../types';
import { DesktopClock } from './desktopClock';
import { findSongLyrics } from './lyricSearch';
import { preciseProblem, readPrecise } from './preciseTime';
import './desk.css';

interface Bridge {
  localFetch?: (req: { url: string; method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status?: number; text?: string; error?: string }>;
  setClickThrough: (v: boolean) => void;
  quit: () => void;
  lock: () => void;
  onLocked: (cb: (v: boolean) => void) => void;
}
const bridge = (window as unknown as { lyricDesk?: Bridge }).lyricDesk;

// Inside the desktop program, requests to programs on this computer go through the program
// itself (no browser rule can block them there).
if (bridge?.localFetch) {
  const viaProgram = bridge.localFetch;
  const browserFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/127\.0\.0\.1:/.test(url)) return browserFetch(input, init);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
    const res = await viaProgram({ url, method: init?.method || 'GET', headers, body: typeof init?.body === 'string' ? init.body : undefined });
    if (res.error) throw new TypeError(res.error);
    const status = res.status || 200;
    return new Response(status === 204 || status === 304 ? null : (res.text ?? ''), { status });
  };
}

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(`desk:${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(`desk:${k}`, JSON.stringify(v)); } catch { /* ignore */ } },
};

type DeskStyle = 'neon' | 'karaoke' | 'cover';
const STYLE_NAMES: Record<DeskStyle, string> = { neon: '霓虹', karaoke: '卡拉OK', cover: '封面渐变' };
const STYLE_ORDER: DeskStyle[] = ['neon', 'karaoke', 'cover'];
// Colour pairs for songs whose cover cannot be read: picked by the song's name.
const PALETTES: [string, string][] = [
  ['#ff6fd8', '#7f7bff'], ['#43e8d8', '#3a7bff'], ['#ffd36e', '#ff6a5c'], ['#9cff8f', '#2fd4ff'],
  ['#ff9a8b', '#ff6a88'], ['#c58bff', '#62e0ff'], ['#ffe08a', '#ff8a3d'],
];
const hashPalette = (s: string) => PALETTES[[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % PALETTES.length];

const lineIndexAt = (lines: Line[], t: number) => {
  let idx = -1;
  for (let i = 0; i < lines.length; i += 1) { if (lines[i].startTime <= t) idx = i; else break; }
  return idx;
};

const DeskLyrics: React.FC = () => {
  const [status, setStatus] = useState<'connecting' | 'on' | 'offline'>('connecting');
  const [why, setWhy] = useState('');
  const [title, setTitle] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [searching, setSearching] = useState(false);
  const [lineIdx, setLineIdx] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [hover, setHover] = useState(false);
  const [locked, setLocked] = useState(false);
  const [size, setSize] = useState(() => store.get('size', 34));
  // 整体校准: how many seconds later (+) or earlier (−) the lyrics show, for every song.
  const [shift, setShift] = useState<number>(() => store.get('shift', 0));
  const shiftRef = useRef(0);
  shiftRef.current = shift;
  const changeShift = (d: number) => setShift((v) => { const n = Math.round(Math.max(-3, Math.min(3, v + d)) * 10) / 10; store.set('shift', n); return n; });
  const [look, setLook] = useState<DeskStyle>(() => store.get<DeskStyle>('style', 'neon'));
  const [colors, setColors] = useState<[string, string]>(PALETTES[0]);
  // The line that just finished, floating away while the new one comes in.
  const [leaving, setLeaving] = useState<{ key: number; text: string } | null>(null);
  const clock = useRef(new DesktopClock());
  const linesRef = useRef<Line[]>([]);
  linesRef.current = lines;
  const wordRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const tokenRef = useRef(0);

  useEffect(() => { document.documentElement.style.background = 'transparent'; document.body.style.background = 'transparent'; document.title = '桌面歌词'; }, []);
  useEffect(() => { bridge?.onLocked((v) => setLocked(v)); }, []);

  // Mouse over the bar: catch clicks (to drag it or use the buttons); otherwise let them through.
  useEffect(() => { bridge?.setClickThrough(!hover || locked); }, [hover, locked]);

  // Everything comes from Windows' media controls, read by this program (the way Melos does it):
  // the song's name and singer, where it is (to the millisecond) and whether it plays. No
  // connection to YouTube Music's API Server is needed.
  const songKeyRef = useRef('');
  const onSong = useCallback((songTitle: string, artist: string, duration: number) => {
    const key = `${songTitle}\n${artist}`;
    if (key === songKeyRef.current) return;
    songKeyRef.current = key;
    clock.current.duration = duration;
    setTitle(songTitle);
    setColors(hashPalette(`${songTitle}${artist}`));
    setLines([]);
    setLineIdx(-1);
    setSearching(true);
    const token = ++tokenRef.current;
    void findSongLyrics(songTitle, artist, duration).then((found) => {
      if (token !== tokenRef.current) return;
      setLines(found.lines);
      setSearching(false);
    });
  }, []);

  useEffect(() => {
    let busy = false;
    let misses = 0;
    // A new song's length can come a moment after its name: wait for it (up to 2 seconds) so the
    // right version's lyrics are found.
    let pending: { key: string; since: number } | null = null;
    const id = window.setInterval(() => {
      if (busy) return;
      busy = true;
      void readPrecise().then((smp) => {
        if (!smp) {
          // A missed reading now and then is normal: only about 3 seconds without one counts.
          if (++misses >= 10) { setStatus('offline'); setWhy(preciseProblem); }
          return;
        }
        misses = 0;
        setStatus('on');
        setWhy('');
        const t = performance.now();
        clock.current.exact(smp.position + (smp.playing ? (t - smp.at) / 1000 : 0), t, smp.playing);
        setPlaying(smp.playing);
        if (!smp.title) return;
        const key = `${smp.title}\n${smp.artist}`;
        if (key !== songKeyRef.current) {
          if (!pending || pending.key !== key) pending = { key, since: t };
          if (smp.duration > 0 || t - pending.since > 2000) { pending = null; onSong(smp.title, smp.artist, smp.duration); }
        } else if (smp.duration > 0) {
          clock.current.duration = smp.duration;
        }
      }).finally(() => { busy = false; });
    }, 300);
    return () => window.clearInterval(id);
  }, [onSong]);

  // Every frame: which line, and how far each of its words has been sung.
  useEffect(() => {
    const tick = () => {
      const t = clock.current.now(performance.now()) - shiftRef.current;
      const ls = linesRef.current;
      const idx = lineIndexAt(ls, t);
      setLineIdx((old) => (old === idx ? old : idx));
      const line = ls[idx];
      if (line) {
        line.words.forEach((w, i) => {
          const el = wordRefs.current[i];
          if (!el) return;
          const p = w.endTime > w.startTime ? Math.max(0, Math.min(1, (t - w.startTime) / (w.endTime - w.startTime))) : (t >= w.startTime ? 1 : 0);
          el.style.setProperty('--p', `${(p * 100).toFixed(1)}%`);
          const state = p >= 1 ? 'done' : p > 0 ? 'on' : 'wait';
          if (el.dataset.state !== state) el.dataset.state = state;
        });
      }
    };
    // A plain timer, about 30 times a second: Windows can pause a transparent window's
    // animation frames when it thinks the window is covered, which froze the words.
    tick();
    const id = window.setInterval(tick, 33);
    return () => window.clearInterval(id);
  }, []);

  // When the line changes, let the old one float away.
  const shownRef = useRef<{ idx: number; text: string }>({ idx: -1, text: '' });
  useEffect(() => {
    const old = shownRef.current;
    const now = lines[lineIdx];
    if (old.idx !== lineIdx && old.text) {
      setLeaving({ key: old.idx, text: old.text });
      const id = window.setTimeout(() => setLeaving((l) => (l && l.key === old.idx ? null : l)), 500);
      shownRef.current = { idx: lineIdx, text: now?.fullText || '' };
      return () => window.clearTimeout(id);
    }
    shownRef.current = { idx: lineIdx, text: now?.fullText || '' };
    return undefined;
  }, [lineIdx, lines]);

  const nextLook = () => setLook((l) => { const n = STYLE_ORDER[(STYLE_ORDER.indexOf(l) + 1) % STYLE_ORDER.length]; store.set('style', n); return n; });
  const changeSize = (d: number) => setSize((s: number) => { const n = Math.max(20, Math.min(64, s + d)); store.set('size', n); return n; });

  const line = lines[lineIdx];
  // A line of only dots or dashes marks an instrumental break in some lyric files.
  const sung = (l?: Line) => !!l && /[\p{L}\p{N}]/u.test(l.fullText);
  const next = lines.slice(lineIdx + 1).find((l) => sung(l));
  const words = line?.words?.length ? line.words : line ? [{ text: line.fullText, startTime: line.startTime, endTime: line.endTime }] : [];
  wordRefs.current = [];

  const message = status !== 'on' ? `等待 YouTube Music 放歌…${why ? `　· ${why}` : ''}`
        : searching ? `正在找《${title}》的歌词…`
          : !lines.length && title ? `《${title}》没有找到歌词` : '';
  const showLyrics = status === 'on' && playing && sung(line);
  const visible = hover || showLyrics || (status !== 'on' && status !== 'connecting');

  return (
    <div
      className={`desk desk-${look}${hover && !locked ? ' hover' : ''}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ opacity: visible ? 1 : 0, ['--hi1' as string]: colors[0], ['--hi2' as string]: colors[1] } as React.CSSProperties}
    >
      {!bridge && <div className="desk-msg">这个页面是给“桌面歌词”小程序用的。请在歌词舞台网页上点“桌面歌词”。</div>}
      {hover && !locked && (
        <div className="desk-bar">
          <span className="desk-grip">⠿ 拖这里移动</span>
          <button type="button" onClick={nextLook} title="换一种样式">样式：{STYLE_NAMES[look]}</button>
          <button type="button" onClick={() => changeShift(-0.1)} title="所有歌的歌词都提早 0.1 秒">早</button>
          <span className="desk-shift" title="整体校准：所有歌的歌词提早（−）或推迟（+）多少秒">{shift > 0 ? '+' : ''}{shift.toFixed(1)}秒</span>
          <button type="button" onClick={() => changeShift(0.1)} title="所有歌的歌词都推迟 0.1 秒">晚</button>
          <button type="button" onClick={() => changeSize(-3)} title="字小一点">A−</button>
          <button type="button" onClick={() => changeSize(3)} title="字大一点">A+</button>
          <button type="button" onClick={() => bridge?.lock()} title="锁定后鼠标可以穿过歌词；要解锁，右键右下角的图标">锁定</button>
          <button type="button" onClick={() => bridge?.quit()} title="关闭桌面歌词">✕</button>
        </div>
      )}
      {showLyrics ? (
        <>
          <div className="desk-stage" style={{ fontSize: size }}>
            {leaving && <div key={`out-${leaving.key}`} className="desk-line desk-leaving">{leaving.text}</div>}
            <div key={`in-${lineIdx}`} className="desk-line desk-entering">
              {words.map((w, i) => (
                <span key={i} ref={(el) => { wordRefs.current[i] = el; }} className="desk-word" data-state="wait">{w.text}</span>
              ))}
            </div>
          </div>
          {next && <div className="desk-next" style={{ fontSize: Math.round(size * 0.62) }}>{next.fullText}</div>}
        </>
      ) : (
        <div className="desk-msg">{message || (hover ? (playing ? '（间奏）' : '（暂停中）') : '')}</div>
      )}
    </div>
  );
};

export default DeskLyrics;
