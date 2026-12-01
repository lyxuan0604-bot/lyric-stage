// 桌面歌词: the lyric bar shown by the small desktop program (a transparent window that stays on
// top). It connects to the YouTube Music desktop app itself, finds the lyrics the same way the
// main page does, and lights each word as it is sung. Hidden while nothing is playing.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Line } from '../types';
import { DesktopClock } from './desktopClock';
import { DESKTOP_DEFAULT_PORT, DesktopError, DesktopLink, type DesktopEvent, type DesktopSong } from './desktop';
import { findSongLyrics } from './lyricSearch';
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

const HI = '#ffe08a';
const BASE = 'rgba(255,255,255,0.92)';

const lineIndexAt = (lines: Line[], t: number) => {
  let idx = -1;
  for (let i = 0; i < lines.length; i += 1) { if (lines[i].startTime <= t) idx = i; else break; }
  return idx;
};

const DeskLyrics: React.FC = () => {
  const [status, setStatus] = useState<'connecting' | 'approve' | 'on' | 'offline' | 'denied'>('connecting');
  const [title, setTitle] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [searching, setSearching] = useState(false);
  const [lineIdx, setLineIdx] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [hover, setHover] = useState(false);
  const [locked, setLocked] = useState(false);
  const [size, setSize] = useState(() => store.get('size', 34));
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
      link.listen(onEvent, () => { if (linkRef.current === link) setStatus('offline'); });
    } catch (err) {
      setStatus(err instanceof DesktopError && err.kind === 'denied' ? 'denied' : 'offline');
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
          el.style.backgroundImage = `linear-gradient(90deg, ${HI} ${p * 100}%, ${BASE} ${p * 100}%)`;
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const changeSize = (d: number) => setSize((s: number) => { const n = Math.max(20, Math.min(64, s + d)); store.set('size', n); return n; });

  const line = lines[lineIdx];
  // A line of only dots or dashes marks an instrumental break in some lyric files.
  const sung = (l?: Line) => !!l && /[\p{L}\p{N}]/u.test(l.fullText);
  const next = lines.slice(lineIdx + 1).find((l) => sung(l));
  const words = line?.words?.length ? line.words : line ? [{ text: line.fullText, startTime: line.startTime, endTime: line.endTime }] : [];
  wordRefs.current = [];

  const message = status === 'approve' ? '请切到 YouTube Music，在弹出的窗口里点“允许”'
    : status === 'denied' ? '你在 YouTube Music 里点了“拒绝”。关掉桌面歌词再打开，然后点“允许”'
      : status !== 'on' ? '等待 YouTube Music…（打开它，并开启 API Server 插件）'
        : searching ? `正在找《${title}》的歌词…`
          : !lines.length && title ? `《${title}》没有找到歌词` : '';
  const showLyrics = status === 'on' && playing && sung(line);
  const visible = hover || showLyrics || (status !== 'on' && status !== 'connecting');

  return (
    <div
      className={`desk${hover && !locked ? ' hover' : ''}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ opacity: visible ? 1 : 0 }}
    >
      {!bridge && <div className="desk-msg">这个页面是给“桌面歌词”小程序用的。请在歌词舞台网页上点“桌面歌词”。</div>}
      {hover && !locked && (
        <div className="desk-bar">
          <span className="desk-grip">⠿ 拖这里移动</span>
          <button type="button" onClick={() => changeSize(-3)} title="字小一点">A−</button>
          <button type="button" onClick={() => changeSize(3)} title="字大一点">A+</button>
          <button type="button" onClick={() => bridge?.lock()} title="锁定后鼠标可以穿过歌词；要解锁，右键右下角的图标">锁定</button>
          <button type="button" onClick={() => bridge?.quit()} title="关闭桌面歌词">✕</button>
        </div>
      )}
      {showLyrics ? (
        <>
          <div className="desk-line" style={{ fontSize: size }}>
            {words.map((w, i) => (
              <span key={`${lineIdx}-${i}`} ref={(el) => { wordRefs.current[i] = el; }} className="desk-word">{w.text}</span>
            ))}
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
