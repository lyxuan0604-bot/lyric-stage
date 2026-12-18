// 桌面歌词: the lyric bar shown by the small desktop program (a transparent window that stays on
// top). It connects to the YouTube Music desktop app itself, finds the lyrics the same way the
// main page does, and lights each word as it is sung. Hidden while nothing is playing.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Line } from '../types';
import { DesktopClock } from './desktopClock';
import { DESKTOP_DEFAULT_PORT, DesktopError, DesktopLink, type DesktopEvent, type DesktopSong } from './desktop';
import { findSongLyrics } from './lyricSearch';
import { readPrecise, sameSong } from './preciseTime';
import { extractColors } from '../utils/colorExtractor';
import './desk.css';

interface Bridge {
  setClickThrough: (v: boolean) => void;
  quit: () => void;
  lock: () => void;
  onLocked: (cb: (v: boolean) => void) => void;
}
const bridge = (window as unknown as { lyricDesk?: Bridge }).lyricDesk;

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
// Lighten a cover colour so it reads well as glowing text.
const brighten = (hex: string) => {
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return hex;
  const c = [m[1], m[2], m[3]].map((x) => parseInt(x, 16));
  const lum = (0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]) / 255;
  const k = lum < 0.6 ? 0.6 - lum : 0;
  return `rgb(${c.map((v) => Math.round(v + (255 - v) * k)).join(',')})`;
};

const lineIndexAt = (lines: Line[], t: number) => {
  let idx = -1;
  for (let i = 0; i < lines.length; i += 1) { if (lines[i].startTime <= t) idx = i; else break; }
  return idx;
};

const DeskLyrics: React.FC = () => {
  const [status, setStatus] = useState<'connecting' | 'approve' | 'on' | 'offline' | 'denied'>('connecting');
  const [why, setWhy] = useState('');
  const tries = useRef(0);
  const [title, setTitle] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [searching, setSearching] = useState(false);
  const [lineIdx, setLineIdx] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [hover, setHover] = useState(false);
  const [locked, setLocked] = useState(false);
  const [size, setSize] = useState(() => store.get('size', 34));
  const [look, setLook] = useState<DeskStyle>(() => store.get<DeskStyle>('style', 'neon'));
  const [colors, setColors] = useState<[string, string]>(PALETTES[0]);
  // The line that just finished, floating away while the new one comes in.
  const [leaving, setLeaving] = useState<{ key: number; text: string } | null>(null);
  const clock = useRef(new DesktopClock());
  const linkRef = useRef<DesktopLink | null>(null);
  const songIdRef = useRef<string | null>(null);
  const linesRef = useRef<Line[]>([]);
  linesRef.current = lines;
  const wordRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const tokenRef = useRef(0);

  useEffect(() => { document.documentElement.style.background = 'transparent'; document.body.style.background = 'transparent'; document.title = '桌面歌词'; }, []);
  useEffect(() => { bridge?.onLocked((v) => setLocked(v)); }, []);

  // Mouse over the bar: catch clicks (to drag it or use the buttons); otherwise let them through.
  useEffect(() => { bridge?.setClickThrough(!hover || locked); }, [hover, locked]);

  const onSong = useCallback((song: DesktopSong) => {
    if (!song?.videoId) return;
    clock.current.duration = song.songDuration || 0;
    if (song.videoId === songIdRef.current) return;
    songIdRef.current = song.videoId;
    setTitle(song.title || '');
    const fallback = hashPalette(`${song.title}${song.artist}`);
    setColors(fallback);
    const cover = song.imageSrc && /^https:\/\//.test(song.imageSrc) ? song.imageSrc : '';
    const songId = song.videoId;
    if (cover) {
      void extractColors(cover, 5).then((cs) => {
        if (songIdRef.current !== songId || !cs?.length) return;
        const vivid = cs.filter((c) => /^#/.test(c));
        if (vivid.length >= 2) setColors([brighten(vivid[0]), brighten(vivid[1])]);
      }).catch(() => {});
    }
    setLines([]);
    setLineIdx(-1);
    setSearching(true);
    const token = ++tokenRef.current;
    void findSongLyrics(song.title || '', song.artist || '', song.songDuration || 0).then((found) => {
      if (token !== tokenRef.current) return;
      setLines(found.lines);
      setSearching(false);
    });
  }, []);

  const stateAt = useRef(0);
  const onEvent = useCallback((e: DesktopEvent) => {
    const c = clock.current;
    const now = performance.now();
    if (e.song) onSong(e.song);
    if (typeof e.isPlaying === 'boolean') { stateAt.current = now; if (e.isPlaying !== c.playing) { c.setPlaying(e.isPlaying, now); setPlaying(e.isPlaying); } }
    if (typeof e.position === 'number') {
      if (e.type === 'VIDEO_CHANGED') c.set(e.position, now);
      else c.report(e.position, now, e.type === 'POSITION_CHANGED');
    }
  }, [onSong]);

  const connect = useCallback(async () => {
    linkRef.current?.close();
    const link = new DesktopLink(DESKTOP_DEFAULT_PORT);
    linkRef.current = link;
    try {
      if (link.hasToken) {
        try { await link.check(); } catch (err) { if (!(err instanceof DesktopError && err.kind === 'unauthorized')) throw err; }
      }
      if (!link.hasToken) { setStatus('approve'); await link.authorize(); }
      setStatus('on');
      setWhy('');
      tries.current = 0;
      link.listen(onEvent, () => { if (linkRef.current === link) { setWhy('连接断了'); setStatus('offline'); } });
    } catch (err) {
      tries.current += 1;
      const kind = err instanceof DesktopError ? err.kind : 'failed';
      setWhy(kind === 'offline' ? `连不上本机的 YouTube Music（第 ${tries.current} 次尝试）`
        : kind === 'unauthorized' ? 'YouTube Music 不认这次连接'
          : `出错了：${String((err as Error)?.message || err).slice(0, 60)}`);
      setStatus(kind === 'denied' ? 'denied' : 'offline');
    }
  }, [onEvent]);

  useEffect(() => { void connect(); }, [connect]);
  // Not connected: try again every 5 seconds (YouTube Music may simply not be open yet).
  useEffect(() => {
    if (status !== 'offline') return undefined;
    const id = window.setTimeout(() => { void connect(); }, 5000);
    return () => window.clearTimeout(id);
  }, [status, connect]);

  // Read the app's state every 3 seconds as well (its messages are not always sent).
  useEffect(() => {
    if (status !== 'on') return undefined;
    let busy = false;
    let last: number | null = null;
    const id = window.setInterval(() => {
      const link = linkRef.current;
      if (!link || busy) return;
      busy = true;
      const asked = performance.now();
      link.song().then((song) => {
        if (!song) return;
        const c = clock.current;
        const fresh = asked > stateAt.current + 300;
        if (typeof song.elapsedSeconds === 'number') {
          const moved = last !== null && song.elapsedSeconds !== last;
          last = song.elapsedSeconds;
          if ((moved || !c.playing) && fresh && performance.now() - asked < 600) c.report(song.elapsedSeconds, asked, false);
        }
        const isPlaying = !song.isPaused;
        if (fresh && isPlaying !== c.playing) { c.setPlaying(isPlaying, asked); setPlaying(isPlaying); }
        onSong(song);
      }).catch(() => {}).finally(() => { busy = false; });
    }, 3000);
    return () => window.clearInterval(id);
  }, [status, onSong]);

  // 精准对时 from this same program's time helper (Windows' media controls, to the millisecond).
  const titleRef = useRef('');
  titleRef.current = title;
  useEffect(() => {
    if (status !== 'on') return undefined;
    let busy = false;
    const id = window.setInterval(() => {
      if (busy) return;
      busy = true;
      void readPrecise().then((smp) => {
        if (!smp || !sameSong(smp.title, titleRef.current)) return;
        const t = performance.now();
        clock.current.exact(smp.position + (smp.playing ? (t - smp.at) / 1000 : 0), t, smp.playing);
        setPlaying(smp.playing);
      }).finally(() => { busy = false; });
    }, 500);
    return () => window.clearInterval(id);
  }, [status]);

  // Every frame: which line, and how far each of its words has been sung.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const t = clock.current.now(performance.now());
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
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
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

  const message = status === 'approve' ? '请切到 YouTube Music，在弹出的窗口里点“允许”'
    : status === 'denied' ? '你在 YouTube Music 里点了“拒绝”。关掉桌面歌词再打开，然后点“允许”'
      : status !== 'on' ? `等待 YouTube Music…（打开它，并开启 API Server 插件）${why ? `　· ${why}` : ''}`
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
