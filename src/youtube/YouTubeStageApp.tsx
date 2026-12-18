// Lyric Stage: plays YouTube / YouTube Music links and drives Folia's lyric visualizer with the
// player's clock. Modelled on Folia's OBS web source (src/components/obs/ObsWebSourceApp.tsx):
// same VisualizerRenderer pipeline, with the YouTube IFrame player as the time source.
// The page cannot hear the YouTube audio, so the audio energy inputs stay at 0.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import VisualizerRenderer from '../components/visualizer/VisualizerRenderer';
import { VISUALIZER_REGISTRY, getVisualizerModeLabel, hasVisualizerMode, DEFAULT_VISUALIZER_MODE } from '../components/visualizer/registry';
import { buildVisualizerTheme } from '../components/app/presentation/buildVisualizerTheme';
import { buildBuiltinDualTheme } from '../hooks/themeControllerState';
import { extractColors } from '../utils/colorExtractor';
import { findLatestActiveLineIndex } from '../utils/appPlaybackHelpers';
import { NO_LYRIC_LINES } from '../utils/lyrics/noLyricLines';
import { buildObsAppearanceFromShortcode } from '../utils/obsWebAppearance';
import type { DualTheme, Line, VisualizerMode } from '../types';
import { ERROR_TEXT, loadYouTubeApi, parseLink, playableList, thumbUrl, type ParsedLink } from './youtube';
import { autoFind, getLrc, guessTrack, searchLrc, toLines, type LrcRecord } from './lyrics';
import { ExpiredError, GOOGLE_CLIENT_ID, QuotaError, listMyPlaylists, listPlaylistSongs, loadGsi, searchSongs, type MyPlaylist, type Song } from './google';
import { FLAIR_LABEL, analyseSong, intensityFor, type Flair } from './songMood';
import FxOverlay from './FxOverlay';
import { prefetchLyricStyles } from './prefetchModes';
import { DesktopClock } from './desktopClock';
import { preciseProblem, readPrecise, sameSong } from './preciseTime';
import { findWordLyrics } from './wordLyrics';
import { findAnyWords } from './lyricSearch';
import { findOriginalName } from './originalName';
import { autoShift, shiftLines } from './alignLyrics';
import WallPage, { type WallTab } from './WallPage';
import { DESKTOP_DEFAULT_PORT, DesktopError, DesktopLink, type DesktopEvent, type DesktopSong, type PickSong } from './desktop';

const SOURCE_URL = 'https://github.com/lyxuan0604-bot/lyric-stage';

// Opened as a Wallpaper Engine wallpaper (/wallpaper, or ?wallpaper): no controls, follows the
// YouTube Music desktop app, and moves to the real sound Wallpaper Engine passes in.
const WALLPAPER = (() => {
  try {
    const u = new URL(window.location.href);
    return u.pathname.replace(/\/+$/, '') === '/wallpaper' || u.searchParams.has('wallpaper');
  } catch { return false; }
})();
const FOLIA_URL = 'https://github.com/chthollyphile/folia-major';
const SAMPLE = 'https://music.youtube.com/watch?v=YQHsXMglC9A';
const EMPTY_SPECTRUM = new Uint8Array(0);

const DEBUG = typeof location !== 'undefined' && /[?&]debug\b/.test(location.search);

const store = {
  get<T>(k: string, d: T): T {
    try { const v = localStorage.getItem(`ls:${k}`); return v == null ? d : (JSON.parse(v) as T); } catch { return d; }
  },
  set(k: string, v: unknown) {
    try { localStorage.setItem(`ls:${k}`, JSON.stringify(v)); } catch { /* storage blocked */ }
  },
};

const fmt = (s: number) => {
  const n = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};

type Panel = 'none' | 'pick' | 'connect' | 'modes' | 'lyrics';
type DesktopStatus = 'off' | 'connecting' | 'approve' | 'on' | 'error';
type PickTab = 'search' | 'lists' | 'link';
interface Recent { id: string; title: string; author: string }

const Icon: React.FC<{ d: string }> = ({ d }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>
);
const I = {
  play: 'M7 4v16l13-8z',
  pause: 'M6 4h4v16H6zm8 0h4v16h-4z',
  prev: 'M6 5h2v14H6zM20 5v14L9 12z',
  next: 'M16 5h2v14h-2zM4 5v14l11-7z',
  search: 'M10 3a7 7 0 0 1 5.6 11.2l4.6 4.6-1.4 1.4-4.6-4.6A7 7 0 1 1 10 3zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  link: 'M10.6 13.4a1 1 0 0 1 0-1.4l3.4-3.4a3 3 0 1 1 4.2 4.2l-2 2-1.4-1.4 2-2a1 1 0 1 0-1.4-1.4L12 13.4a1 1 0 0 1-1.4 0zM13.4 10.6a1 1 0 0 1 0 1.4L10 15.4a3 3 0 1 1-4.2-4.2l2-2 1.4 1.4-2 2a1 1 0 1 0 1.4 1.4L12 10.6a1 1 0 0 1 1.4 0z',
  modes: 'M4 5h16v2H4zm0 6h10v2H4zm0 6h16v2H4zm13-7l4 2-4 2z',
  library: 'M4 4h2v16H4zm4 0h2v16H8zm5.5.6l1.9-.6 4.6 15.4-1.9.6z',
  lyrics: 'M4 5h16v2H4zm0 4h16v2H4zm0 4h10v2H4zm0 4h7v2H4zm13-4v6.3a2.5 2.5 0 1 1-2-2.4V13z',
  full: 'M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z',
  desk: 'M3 4h18v12H3zm2 2v8h14V6zM8 18h8v2H8zm-1-9h7v2H7z',
  video: 'M3 6h13v12H3zm14 4 4-3v10l-4-3z',
  sync: 'M11 2h2v3h-2zM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4zM16.3 6.3l2.1-2.1 1.4 1.4-2.1 2.1zM12 8a6 6 0 1 1 0 12 6 6 0 0 1 0-12zm-1 2v4.6l3.6 2.1 1-1.7-2.6-1.5V10z',
};

// Each song's own timing correction is remembered; a song never corrected starts at 0.
const songOffset = (id: string) => store.get(`off:${id}`, 0);

const YouTubeStageApp: React.FC = () => {
  const { t } = useTranslation();

  // ---------- player / clock ----------
  const playerRef = useRef<any>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  playingRef.current = playing;
  const [videoId, setVideoId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const titleRef = useRef('');
  titleRef.current = title;
  const [author, setAuthor] = useState('');
  const [duration, setDuration] = useState(0);
  const [hasPlaylist, setHasPlaylist] = useState(false);
  const [msg, setMsg] = useState('');
  const [videoSmall, setVideoSmall] = useState(() => store.get('videoSmall', false));
  const pendingStartRef = useRef<string | null>(null);
  const pendingRememberRef = useRef<Recent | null>(null);
  const videoIdRef = useRef<string | null>(null);
  const clockRef = useRef({ apiTime: 0, at: 0, playing: false });

  const currentTime = useMotionValue(0);
  const audioPower = useMotionValue(0);
  const bass = useMotionValue(0);
  const lowMid = useMotionValue(0);
  const mid = useMotionValue(0);
  const vocal = useMotionValue(0);
  const treble = useMotionValue(0);
  const spectrum = useMotionValue(EMPTY_SPECTRUM);
  const audioBands = useMemo(() => ({ bass, lowMid, mid, vocal, treble, spectrum }), [bass, lowMid, mid, vocal, treble, spectrum]);

  // ---------- lyrics ----------
  const [lines, setLines] = useState<Line[]>([]);
  const [lyricNote, setLyricNote] = useState('');
  const [lyricKind, setLyricKind] = useState<'words' | 'lines' | 'estimated' | 'none'>('none');
  // Word-by-word lyrics checked against other lyric files: moved by how many seconds, and how
  // many files agreed (null: not checked / could not tell).
  const [aligned, setAligned] = useState<{ shift: number; refs: number } | null>(null);
  const [currentLineIndex, setCurrentLineIndex] = useState(-1);
  const linesRef = useRef<Line[]>([]);
  linesRef.current = lines;
  const lineIndexRef = useRef(-1);
  const [offset, setOffset] = useState(0);
  const offsetRef = useRef(0);
  offsetRef.current = offset;
  // Headphone delay: Bluetooth sound reaches the ears ~0.1-0.3s after the picture, so the
  // lyrics run early. One setting for every song, on top of each song's own offset.
  const [audioDelay, setAudioDelay] = useState(() => store.get('audioDelay', 0));
  const delayRef = useRef(0);
  delayRef.current = audioDelay;
  // The song's own time (before any correction), kept up to date every frame for 对时.
  const songTimeRef = useRef(0);
  // For checking the timing in tests (?debug only).
  if (DEBUG) (window as any).__lsSongTime = () => songTimeRef.current;
  const lyricTokenRef = useRef(0);
  const [finderTrack, setFinderTrack] = useState('');
  const [finderArtist, setFinderArtist] = useState('');
  const [finderResults, setFinderResults] = useState<LrcRecord[] | null>(null);
  const [finderState, setFinderState] = useState('');

  // ---------- look ----------
  const [mode, setMode] = useState<VisualizerMode>(() => {
    // Wallpaper Engine's built-in browser is weaker than Chrome and crashes on the heavier styles:
    // as a wallpaper, always the light classic style.
    if (WALLPAPER) return 'classic' as VisualizerMode;
    const saved = store.get<string>('foliaMode', DEFAULT_VISUALIZER_MODE);
    return hasVisualizerMode(saved) ? saved : DEFAULT_VISUALIZER_MODE;
  });
  const [builtinDualTheme, setBuiltinDualTheme] = useState<DualTheme>(() => buildBuiltinDualTheme());
  const [panel, setPanel] = useState<Panel>('none');
  const [linkText, setLinkText] = useState('');
  const [recent, setRecent] = useState<Recent[]>(() => store.get<Recent[]>('recent', []));
  const [chromeHidden, setChromeHidden] = useState(false);
  const idleTimerRef = useRef(0);

  // ---------- library ----------
  const tokenRef = useRef<string | null>(null);
  const tokenClientRef = useRef<any>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [playlists, setPlaylists] = useState<MyPlaylist[]>([]);
  const [libNote, setLibNote] = useState('登录后可以搜歌，也能打开你在 YouTube Music 里的歌单挑歌');
  const [pickTab, setPickTab] = useState<PickTab>('search');
  const [openList, setOpenList] = useState<{ pl: MyPlaylist; songs: Song[] } | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Song[] | null>(null);
  const [searchNote, setSearchNote] = useState('');
  const afterLoginRef = useRef<(() => void) | null>(null);

  // ---------- YouTube Music desktop app ----------
  const [source, setSource] = useState<'web' | 'desktop'>('web');
  const sourceRef = useRef<'web' | 'desktop'>('web');
  sourceRef.current = source;
  const linkRef = useRef<DesktopLink | null>(null);
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus>('off');
  const [desktopNote, setDesktopNote] = useState('');
  const [desktopPort, setDesktopPort] = useState(() => store.get('desktopPort', DESKTOP_DEFAULT_PORT));
  const [desktopQueue, setDesktopQueue] = useState<PickSong[]>([]);
  const [desktopCover, setDesktopCover] = useState<string | null>(null);
  const desktopClockRef = useRef(new DesktopClock());
  const webListRef = useRef<PickSong[]>([]);
  const liveAudioRef = useRef<{ bins: number[]; at: number } | null>(null);

  // ---------- flashiness ----------
  const [flair, setFlair] = useState<Flair>(() => store.get<Flair>('flair', 'showy'));
  const [effects, setEffects] = useState(() => store.get('effects', true));

  const remember = useCallback((r: Recent) => {
    if (!r.title) return;
    setRecent((prev) => {
      const next = [r, ...prev.filter((x) => x.id !== r.id)].slice(0, 8);
      store.set('recent', next);
      return next;
    });
  }, []);

  // ---------- lyric loading ----------
  const applyRecord = useCallback((rec: LrcRecord | null) => {
    const res = toLines(rec, (sourceRef.current === 'desktop' ? desktopClockRef.current.duration : playerRef.current?.getDuration?.()) || rec?.duration || 0);
    setLines(res.lines);
    setLyricKind(res.kind === 'synced' ? 'lines' : res.kind === 'estimated' ? 'estimated' : 'none');
    lineIndexRef.current = -1;
    setCurrentLineIndex(-1);
    setLyricNote(
      res.kind === 'synced' ? ''
        : res.kind === 'estimated' ? '这首歌只找到不带时间的歌词，已按歌曲长度估算每句的时间，可能对不准。可以在“歌词”里调快慢，或手动换一个'
          : res.kind === 'instrumental' ? '这是一首纯音乐，没有歌词'
            : res.kind === 'plain' ? '这首歌只找到了不带时间的歌词，没法跟着动。可以点“歌词”手动换一个'
              : '没找到这首歌的歌词。可以点“歌词”手动找',
    );
  }, []);

  const loadLyricsFor = useCallback(async (id: string, songTitle: string, songAuthor: string, dur: number) => {
    const token = ++lyricTokenRef.current;
    setLines([]);
    setAligned(null);
    setLyricNote('正在找歌词…');
    const saved = store.get<number | null>(`lrc:${id}`, null);
    if (saved) {
      const rec = await getLrc(saved).catch(() => null);
      if (token !== lyricTokenRef.current) return;
      if (rec) { applyRecord(rec); return; }
    }
    const guess = guessTrack(songTitle, songAuthor);
    setFinderTrack(guess.track);
    setFinderArtist(guess.artist);
    // Word-by-word lyrics first (each word timed to the singing); line-by-line ones otherwise.
    // KuGou first: it knows each version's length, so it does not hand out lyrics timed for a
    // different cut of the song. The AMLL database next.
    let words = await findAnyWords(guess.track, guess.artist, dur).catch(() => null);
    if (token !== lyricTokenRef.current) return;
    if (!words?.length) words = await findWordLyrics(guess.track, guess.artist, dur).catch(() => null);
    if (token !== lyricTokenRef.current) return;
    // A Chinese song shown under its English name: look up its original name and try again.
    let original: { track: string; artist: string } | null = null;
    if (!words?.length) {
      original = await findOriginalName(guess.track, guess.artist, dur).catch(() => null);
      if (token !== lyricTokenRef.current) return;
      if (original) {
        words = await findAnyWords(original.track, original.artist, dur).catch(() => null)
          || await findWordLyrics(original.track, original.artist, dur).catch(() => null);
        if (token !== lyricTokenRef.current) return;
      }
    }
    const names = original ? [guess, original] : [guess];
    // Show word-by-word lyrics at once, then check them against other lyric files made for this
    // version and move them if they are off (automatic, nothing to press).
    const showWords = (w: Line[], note: string) => {
      setLines(w);
      setLyricKind('words');
      lineIndexRef.current = -1;
      setCurrentLineIndex(-1);
      setLyricNote(note);
      void autoShift(w, names, dur).then((r) => {
        if (token !== lyricTokenRef.current || !r) return;
        setAligned(r);
        if (r.shift) setLines(shiftLines(w, r.shift));
        setLyricNote('');
      }).catch(() => {});
    };
    if (words?.length) { showWords(words, ''); return; }
    let rec = await autoFind(guess, dur);
    if (!rec && original) rec = await autoFind(original, dur);
    if (token !== lyricTokenRef.current) return;
    if (rec) { applyRecord(rec); return; }

    // Nothing made for this exact version (a music-video cut, a longer edit...): take the
    // closest one anyway rather than show no lyrics. Its timing may be off by a constant
    // amount, which 对时 fixes in two taps.
    const OTHER_VERSION = '这首歌只找到了其他版本的歌词，时间可能整体偏一点：点“对时”，跟着歌声点两下就能对齐';
    for (const n of names) {
      words = await findAnyWords(n.track, n.artist, dur, 40).catch(() => null)
        || await findWordLyrics(n.track, n.artist, 0).catch(() => null);
      if (token !== lyricTokenRef.current) return;
      if (words?.length) { showWords(words, OTHER_VERSION); return; }
    }
    for (const n of names) {
      rec = await autoFind(n, dur, false);
      if (token !== lyricTokenRef.current) return;
      if (rec) break;
    }
    applyRecord(rec);
    if (rec?.syncedLyrics) setLyricNote(OTHER_VERSION);
  }, [applyRecord]);

  const onNewVideo = useCallback(async (id: string) => {
    videoIdRef.current = id;
    setVideoId(id);
    setOffset(songOffset(id));
    syncTapsRef.current = [];
    setMsg('');
    const p = playerRef.current;
    let d: any = {};
    for (let i = 0; i < 12; i += 1) {
      d = p?.getVideoData?.() || {};
      if (d.video_id === id && d.title) break;
      await new Promise((r) => setTimeout(r, 250));
      if (videoIdRef.current !== id) return;
    }
    const songTitle = d.title || '';
    const songAuthor = d.author || '';
    setTitle(songTitle);
    setAuthor(songAuthor);
    document.title = songTitle ? `${songTitle} · 歌词舞台` : '歌词舞台';
    const entry = { id, title: songTitle, author: songAuthor };
    if (clockRef.current.playing) remember(entry); else pendingRememberRef.current = entry;
    const dur = p?.getDuration?.() || 0;
    void loadLyricsFor(id, songTitle, songAuthor, dur > 0 ? dur : 0);
  }, [loadLyricsFor, remember]);

  const checkVideoChange = useCallback(() => {
    if (sourceRef.current !== 'web') return;
    const d = playerRef.current?.getVideoData?.();
    if (d?.video_id && d.video_id !== videoIdRef.current) void onNewVideo(d.video_id);
  }, [onNewVideo]);

  // ---------- create the YouTube player ----------
  useEffect(() => {
    let cancelled = false;
    loadYouTubeApi().then((YT) => {
      if (cancelled || playerRef.current) return;
      playerRef.current = new YT.Player('ls-yt', {
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: window.location.origin },
        events: {
          onReady: () => {
            setReady(true);
            const first = store.get<Recent[]>('recent', [])[0]?.id || parseLink(SAMPLE)!.v!;
            playerRef.current.cueVideoById(first);
            setTimeout(checkVideoChange, 600);
          },
          onStateChange: (e: any) => {
            if (sourceRef.current !== 'web') return;
            const p = playerRef.current;
            const isPlaying = e.data === YT.PlayerState.PLAYING;
            clockRef.current = { apiTime: p.getCurrentTime?.() || 0, at: performance.now(), playing: isPlaying };
            setPlaying(isPlaying);
            setDuration(p.getDuration?.() || 0);
            if (isPlaying && pendingRememberRef.current && pendingRememberRef.current.id === videoIdRef.current) {
              remember(pendingRememberRef.current);
              pendingRememberRef.current = null;
            }
            const pl = p.getPlaylist?.();
            if (pendingStartRef.current && pl?.length) {
              const idx = pl.indexOf(pendingStartRef.current);
              pendingStartRef.current = null;
              if (idx > 0) { p.playVideoAt(idx); return; }
            }
            setHasPlaylist(!!(pl && pl.length > 1));
            checkVideoChange();
          },
          onError: (e: any) => setMsg(ERROR_TEXT[e.data] || '这首歌放不了，换一首试试'),
        },
      });
    }).catch(() => setMsg('YouTube 播放器加载不出来，检查一下网络（需要能打开 YouTube）'));
    return () => { cancelled = true; };
  }, [checkVideoChange, remember]);

  // ---------- clock: interpolate the player's coarse time every frame ----------
  useEffect(() => {
    let frame = 0;
    let lastCheck = 0;
    const tick = (now: number) => {
      const p = playerRef.current;
      if (sourceRef.current === 'desktop') {
        const time = desktopClockRef.current.now(now);
        songTimeRef.current = time;
        const lyricTime = time - offsetRef.current - delayRef.current;
        currentTime.set(lyricTime);
        const ls = linesRef.current;
        const idx = ls.length ? findLatestActiveLineIndex(ls, lyricTime) : -1;
        if (idx !== lineIndexRef.current) { lineIndexRef.current = idx; setCurrentLineIndex(idx); }
      } else if (p?.getCurrentTime) {
        const c = clockRef.current;
        const raw = p.getCurrentTime() || 0;
        if (raw !== c.apiTime) { c.apiTime = raw; c.at = now; }
        const rate = p.getPlaybackRate?.() || 1;
        const time = c.playing ? c.apiTime + Math.min(1, (now - c.at) / 1000) * rate : c.apiTime;
        songTimeRef.current = time;
        const lyricTime = time - offsetRef.current - delayRef.current;
        currentTime.set(lyricTime);
        const ls = linesRef.current;
        const idx = ls.length ? findLatestActiveLineIndex(ls, lyricTime) : -1;
        if (idx !== lineIndexRef.current) { lineIndexRef.current = idx; setCurrentLineIndex(idx); }
        if (now - lastCheck > 1000) { lastCheck = now; checkVideoChange(); }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [currentTime, checkVideoChange]);

  // ---------- theme from the cover colours, like Folia's builtin theme ----------
  const coverUrl = videoId ? thumbUrl(videoId) : null;
  useEffect(() => {
    let cancelled = false;
    if (!coverUrl) return () => { cancelled = true; };
    void extractColors(coverUrl, 5)
      .then((colors) => { if (!cancelled) setBuiltinDualTheme(buildBuiltinDualTheme({ coverColors: colors })); })
      .catch(() => { if (!cancelled) setBuiltinDualTheme(buildBuiltinDualTheme()); });
    return () => { cancelled = true; };
  }, [coverUrl]);

  const appearance = useMemo(
    () => buildObsAppearanceFromShortcode(null, { isDaylight: false, transparent: false, visualizerOverride: mode }),
    [mode],
  );
  const mood = useMemo(() => analyseSong(lines), [lines]);
  const theme = useMemo(() => ({
    ...builtinDualTheme.dark,
    animationIntensity: intensityFor(flair, mood.autoIntensity),
    wordColors: flair === 'calm' ? [] : mood.wordColors,
    lyricsIcons: mood.lyricsIcons,
  }), [builtinDualTheme, flair, mood]);
  // Built once per theme: a fresh object on every render makes Folia's views redraw their lyrics.
  const { visualizerTheme, visualizerSubtitleTheme } = useMemo(() => buildVisualizerTheme({
    appStyle: {},
    theme,
    lyricsFontStyle: theme.fontStyle,
    lyricsFontWeight: appearance.lyricsFontWeight,
    lyricsCustomFontFamily: null,
    lyricsFontFallbackFamilies: appearance.lyricsFontFallbackFamilies,
    subtitleFontInheritsLyrics: appearance.subtitleFontInheritsLyrics,
    subtitleFontStyle: appearance.subtitleFontStyle,
    subtitleFontWeight: appearance.subtitleFontWeight,
    subtitleFontFamily: appearance.subtitleFontFamily,
    subtitleFontFallbackFamilies: appearance.subtitleFontFallbackFamilies,
    visualizerMode: appearance.mode,
  }), [theme, appearance]);

  // ---------- actions ----------
  const playLink = useCallback((link: ParsedLink) => {
    const p = playerRef.current;
    if (!p?.loadVideoById) { setMsg('播放器还在加载，请稍等几秒再试'); return; }
    setMsg(link.list === 'LM' ? '“我喜欢的音乐”是私人歌单，别的网站读不到。登录后可以在“我的音乐库”里放“我点过喜欢的”' : '');
    const list = playableList(link);
    if (list) {
      pendingStartRef.current = link.v;
      p.loadPlaylist({ list, listType: 'playlist', index: 0 });
    } else if (link.v) {
      if (link.v === videoIdRef.current) p.playVideo(); else p.loadVideoById(link.v);
    } else {
      setMsg('这个链接里没有找到能播放的歌曲');
    }
  }, []);

  const submitLink = (e?: React.FormEvent) => {
    e?.preventDefault();
    const link = parseLink(linkText);
    if (!link) { setMsg('这不像是 YouTube 的链接。请在 YouTube Music 里点“分享 → 复制链接”再贴过来'); return; }
    playLink(link);
    setPanel('none');
  };

  const togglePlay = useCallback(() => {
    if (sourceRef.current === 'desktop') { void linkRef.current?.togglePlay().catch(() => {}); return; }
    const p = playerRef.current;
    if (!p?.getPlayerState) return;
    if (p.getPlayerState() === 1) p.pauseVideo(); else p.playVideo();
  }, []);

  const saveOffset = useCallback((n: number) => {
    setOffset(n);
    const id = videoIdRef.current;
    if (id) store.set(`off:${id}`, n);
  }, []);
  const bumpOffset = (d: number) => saveOffset(Math.round((offsetRef.current + d) * 100) / 100);

  // ---------- 对时: tap the moment a line starts being sung ----------
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState('');
  const syncingRef = useRef(false);
  syncingRef.current = syncing;
  const syncTapsRef = useRef<number[]>([]);
  const syncTimerRef = useRef(0);
  const endSync = useCallback(() => { setSyncing(false); window.clearTimeout(syncTimerRef.current); }, []);
  const startSync = useCallback(() => {
    syncTapsRef.current = [];
    setSyncNote('');
    setPanel('none');
    (document.activeElement as HTMLElement | null)?.blur?.();
    setSyncing(true);
    window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => setSyncing(false), 45000);
  }, []);
  const syncTap = useCallback(() => {
    window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => setSyncing(false), 45000);
    const ls = linesRef.current;
    if (!playingRef.current) { setSyncNote('歌暂停着，先播放，听到新的一句开始唱时再点'); return; }
    if (!ls.length) { setSyncNote('这首歌还没有歌词，没法对时'); return; }
    // When the tap lands, the line started a moment ago: people press a little after they hear it.
    const heard = songTimeRef.current - 0.12 - delayRef.current;
    const shown = heard - offsetRef.current; // where the lyrics think that moment is
    let best: Line | null = null;
    let bestGap = Infinity;
    for (const l of ls) {
      if (!l.fullText?.trim()) continue;
      const gap = Math.abs(l.startTime - shown);
      if (gap < bestGap) { bestGap = gap; best = l; }
    }
    if (!best || bestGap > 4) { setSyncNote('附近没有要唱的句子，等下一句开始唱时再点'); return; }
    const taps = [...syncTapsRef.current, heard - best.startTime].slice(-3);
    syncTapsRef.current = taps;
    const sorted = [...taps].sort((a, b) => a - b);
    const mid = sorted.length === 2 ? (sorted[0] + sorted[1]) / 2 : sorted[Math.floor(sorted.length / 2)];
    const n = Math.round(mid * 20) / 20;
    saveOffset(n);
    const how = Math.abs(n) < 0.05 ? '刚好对齐' : n > 0 ? `歌词往后推了 ${n.toFixed(2)} 秒` : `歌词提前了 ${(-n).toFixed(2)} 秒`;
    setSyncNote(`${how}（已记住）${taps.length < 3 ? '，再点一两句会更准' : ''}`);
  }, [saveOffset]);

  // Fade the lyrics out, swap the style while they are dark, fade back in.
  const [switching, setSwitching] = useState(false);
  const switchTimerRef = useRef(0);
  const changeDelay = useCallback((v: number) => {
    const n = Math.round(Math.max(-3, Math.min(3, v)) * 100) / 100;
    setAudioDelay(n);
    store.set('audioDelay', n);
  }, []);

  const chooseMode = (m: VisualizerMode) => {
    if (m === mode) return;
    store.set('foliaMode', m);
    window.clearTimeout(switchTimerRef.current);
    setSwitching(true);
    switchTimerRef.current = window.setTimeout(() => {
      setMode(m);
      switchTimerRef.current = window.setTimeout(() => setSwitching(false), 220);
    }, 200);
  };
  useEffect(() => { if (!WALLPAPER) prefetchLyricStyles(); }, []);

  const onLyricLineSeek = useCallback((lyricTimeSec: number) => {
    if (sourceRef.current === 'desktop') { void linkRef.current?.seekTo(lyricTimeSec + offsetRef.current + delayRef.current).catch(() => {}); return; }
    const p = playerRef.current;
    if (!p?.seekTo) return;
    p.seekTo(Math.max(0, lyricTimeSec + offsetRef.current + delayRef.current), true);
    p.playVideo();
  }, []);

  const runFinder = async (e: React.FormEvent) => {
    e.preventDefault();
    const track = finderTrack.trim();
    const artist = finderArtist.trim();
    if (!track) { setFinderState('先填一下歌名'); return; }
    setFinderState('搜索中…');
    setFinderResults(null);
    let list = await searchLrc(artist ? { track_name: track, artist_name: artist } : { q: track }).catch(() => null);
    if (list && !list.length && artist) list = await searchLrc({ q: `${artist} ${track}` }).catch(() => null);
    if (list == null) { setFinderState('歌词库连不上，检查一下网络再试'); return; }
    setFinderState(list.length ? '' : '没搜到。试试只填歌名，或者换成英文 / 原文歌名');
    setFinderResults(list.slice(0, 12));
  };

  const useRecord = (r: LrcRecord) => {
    if (videoIdRef.current) store.set(`lrc:${videoIdRef.current}`, r.id);
    lyricTokenRef.current += 1;
    applyRecord(r);
    setPanel('none');
  };

  // ---------- Google library ----------
  const loadLibrary = useCallback(async () => {
    const token = tokenRef.current;
    if (!token) return;
    setLibNote('正在读取你的歌单…');
    try {
      const all = await listMyPlaylists(token);
      setPlaylists(all);
      setLibNote('点一个歌单开始放');
    } catch (err) {
      if (err instanceof ExpiredError) { tokenRef.current = null; setSignedIn(false); setLibNote('登录过期了，再点一次登录'); }
      else setLibNote('读取歌单失败。如果你从没用这个谷歌账号开过 YouTube 频道，可能读不到');
    }
  }, []);

  const signIn = async () => {
    try {
      await loadGsi();
    } catch {
      setLibNote('连不上谷歌登录服务，检查一下网络');
      return;
    }
    if (!tokenClientRef.current) {
      tokenClientRef.current = window.google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: 'https://www.googleapis.com/auth/youtube.readonly',
        callback: (resp: any) => {
          if (resp.error || !resp.access_token) { setLibNote('没有登录成功，可以再点一次试试'); return; }
          tokenRef.current = resp.access_token;
          setSignedIn(true);
          void loadLibrary();
          const next = afterLoginRef.current;
          afterLoginRef.current = null;
          next?.();
        },
        error_callback: (err: any) => setLibNote(err?.type === 'popup_closed'
          ? '登录窗口被关掉了，再点一次就行'
          : '登录窗口打不开，检查一下浏览器是不是拦截了弹窗'),
      });
    }
    tokenClientRef.current.requestAccessToken({ prompt: tokenRef.current ? '' : 'select_account' });
  };

  const signOut = () => {
    if (tokenRef.current) window.google?.accounts?.oauth2?.revoke(tokenRef.current, () => {});
    tokenRef.current = null;
    setSignedIn(false);
    setPlaylists([]);
    setOpenList(null);
    setResults(null);
    setLibNote('已退出。登录后可以搜歌，也能打开你在 YouTube Music 里的歌单挑歌');
  };

  const expired = () => {
    tokenRef.current = null;
    setSignedIn(false);
    setLibNote('登录过期了，再点一次登录');
    setSearchNote('登录过期了，再点一次登录');
  };

  const openPlaylist = async (pl: MyPlaylist) => {
    const token = tokenRef.current;
    if (!token) return;
    setLibNote(`正在读取「${pl.title}」…`);
    try {
      const songs = await listPlaylistSongs(token, pl.id);
      if (!songs.length) { setLibNote(`「${pl.title}」里没有能播放的歌`); return; }
      setOpenList({ pl, songs });
      setLibNote('');
    } catch (err) {
      if (err instanceof ExpiredError) expired();
      else setLibNote('读取歌单失败，稍后再试');
    }
  };

  // Play a list of songs starting at one of them; the rest follow as the queue.
  const playSongs = (songs: Song[], index: number) => {
    webListRef.current = songs;
    const p = playerRef.current;
    if (!p?.loadPlaylist) { setMsg('播放器还在加载，请稍等几秒再试'); return; }
    setMsg('');
    p.loadPlaylist(songs.map((x) => x.id), index);
    setPanel('none');
  };

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q) return;
    if (!tokenRef.current) {
      afterLoginRef.current = () => { void runSearch(); };
      setSearchNote('先登录 Google 账号才能搜歌（谷歌规定的），登录后会自动搜');
      void signIn();
      return;
    }
    setSearchNote('搜索中…');
    try {
      const list = await searchSongs(tokenRef.current, q);
      setResults(list);
      setSearchNote(list.length ? '' : '没搜到，换个说法试试，比如“歌手 + 歌名”');
    } catch (err) {
      if (err instanceof ExpiredError) expired();
      else if (err instanceof QuotaError) setSearchNote('今天的免费搜索次数用完了，明天会自动恢复。现在可以用“我的歌单”或者贴链接');
      else setSearchNote('搜索失败，检查一下网络再试');
    }
  };

  const chooseFlair = (f: Flair) => { setFlair(f); store.set('flair', f); };
  const toggleEffects = () => { setEffects((v) => { store.set('effects', !v); return !v; }); };

  const songRow = (song: Song, key: string, onPick: () => void) => (
    <li key={key}>
      <button type="button" onClick={onPick} aria-current={song.id === videoId ? 'true' : undefined}>
        {song.thumb ? <img src={song.thumb} alt="" loading="lazy" /> : <span className="ls-ph">♪</span>}
        <span className="ls-t"><b>{song.title}</b><small>{song.channel}</small></span>
        {song.id === videoId && <span className="ls-now">正在放</span>}
      </button>
    </li>
  );

  // ---------- YouTube Music desktop app: connect, follow, control ----------
  const onDesktopSong = useCallback((song: DesktopSong) => {
    if (!song?.videoId) return;
    desktopClockRef.current.duration = song.songDuration || 0;
    setDuration(song.songDuration || 0);
    setDesktopCover(song.imageSrc && /^https:\/\//.test(song.imageSrc) ? song.imageSrc : null);
    if (song.videoId === videoIdRef.current) return;
    videoIdRef.current = song.videoId;
    setVideoId(song.videoId);
    setOffset(songOffset(song.videoId));
    syncTapsRef.current = [];
    setTitle(song.title || '');
    setAuthor(song.artist || '');
    document.title = song.title ? `${song.title} · 歌词舞台` : '歌词舞台';
    // (Songs read from Windows have no YouTube id: nothing to list among recent songs.)
    if (!song.videoId.startsWith('win:')) remember({ id: song.videoId, title: song.title || '', author: song.artist || '' });
    // The app gives the song name and the singer separately. Passed as a "Topic" channel, the
    // lyric search keeps the title whole (no "artist - title" splitting) and the singer as is.
    void loadLyricsFor(song.videoId, song.title || '', song.artist ? `${song.artist} - Topic` : '', song.songDuration || 0);
  }, [loadLyricsFor, remember]);

  // When the app last said "playing" / "paused" itself. A reading asked for before that is older
  // news and must not undo it (pause, and a reading that left just before says "playing").
  const stateEventAtRef = useRef(0);
  // 连接诊断: the last messages from the desktop app, to show what the page heard.
  const diagRef = useRef<{ at: number; text: string }[]>([]);
  const diag = useCallback((text: string) => {
    diagRef.current = [...diagRef.current.slice(-11), { at: performance.now(), text }];
  }, []);
  const onDesktopEvent = useCallback((e: DesktopEvent) => {
    const c = desktopClockRef.current;
    const now = performance.now();
    const kind = e.type === 'PLAYER_STATE_CHANGED' ? '播放/暂停消息' : e.type === 'POSITION_CHANGED' ? '进度消息'
      : e.type === 'VIDEO_CHANGED' ? '换歌消息' : e.type === 'PLAYER_INFO' ? '连上时的状态' : String(e.type);
    diag(`${kind}${typeof e.isPlaying === 'boolean' ? (e.isPlaying ? ' 播放' : ' 暂停') : ''}${typeof e.position === 'number' ? ` ${e.position.toFixed(1)}秒` : ''}`);
    if (e.song) onDesktopSong(e.song);
    if (typeof e.isPlaying === 'boolean') stateEventAtRef.current = now;
    if (typeof e.isPlaying === 'boolean' && e.isPlaying !== c.playing) { c.setPlaying(e.isPlaying, now); setPlaying(e.isPlaying); }
    if (typeof e.position === 'number') {
      if (e.type === 'VIDEO_CHANGED') c.set(e.position, now);
      else c.report(e.position, now, e.type === 'POSITION_CHANGED');
    }
    if (e.type === 'VIDEO_CHANGED') { void linkRef.current?.queue().then(setDesktopQueue).catch(() => {}); }
  }, [onDesktopSong, diag]);

  const desktopFailed = useCallback((err: unknown) => {
    const kind = err instanceof DesktopError ? err.kind : 'failed';
    setDesktopStatus('error');
    setDesktopNote(
      kind === 'offline' ? '连不上电脑版 YouTube Music 的 API Server 插件。最简单的办法：打开“桌面歌词”程序再点“连接”，就不需要这个插件。或者确认插件已经打开；浏览器问“是否允许访问本地网络设备”时要点允许'
        : kind === 'denied' ? '你在电脑版里点了“拒绝”。再点一次“连接”，弹窗里选“允许”'
          : kind === 'unauthorized' ? '电脑版不认这次的连接了，请再点一次“连接”'
            : '连接出错了，再试一次',
    );
  }, []);

  const goWeb = useCallback(() => {
    linkRef.current?.close();
    sourceRef.current = 'web';
    setSource('web');
    setDesktopQueue([]);
    setDesktopCover(null);
    videoIdRef.current = null;
    store.set('desktopOn', false);
    setTimeout(() => {
      const d = playerRef.current?.getVideoData?.();
      if (d?.video_id) void onNewVideo(d.video_id);
    }, 50);
  }, [onNewVideo]);

  // Windows 模式: no API Server needed. The 桌面歌词 program reads the song, its position and
  // play/pause from Windows' media controls (as Melos does) and this page shows its lyrics. Songs
  // cannot be picked or skipped from here in this mode: YouTube Music itself does that.
  const winModeRef = useRef(false);
  const startWindowsMode = useCallback(async () => {
    const smp = await readPrecise();
    if (!smp) return false;
    linkRef.current?.close();
    linkRef.current = null;
    playerRef.current?.pauseVideo?.();
    winModeRef.current = true;
    sourceRef.current = 'desktop';
    setSource('desktop');
    videoIdRef.current = null;
    store.set('desktopOn', true);
    setDesktopStatus('on');
    setDesktopNote('通过“桌面歌词”程序从 Windows 读取（不需要 API Server 插件）。这种方式下只看歌词，切歌、暂停请在 YouTube Music 里操作。');
    setMsg('');
    return true;
  }, []);

  const connectDesktop = useCallback(async (silent = false) => {
    winModeRef.current = false;
    linkRef.current?.close();
    const link = new DesktopLink(desktopPort);
    linkRef.current = link;
    setDesktopStatus('connecting');
    setDesktopNote('');
    try {
      if (link.hasToken) {
        try { await link.check(); } catch (err) { if (!(err instanceof DesktopError && err.kind === 'unauthorized')) throw err; }
      }
      if (!link.hasToken) {
        if (silent) { setDesktopStatus('off'); return; }
        setDesktopStatus('approve');
        setDesktopNote('请切到电脑版 YouTube Music，在弹出的窗口里点“允许”');
        await link.authorize();
      }
      playerRef.current?.pauseVideo?.();
      sourceRef.current = 'desktop';
      setSource('desktop');
      videoIdRef.current = null;
      store.set('desktopOn', true);
      store.set('desktopPort', desktopPort);
      setDesktopStatus('on');
      setDesktopNote('');
      setMsg('');
      link.listen(onDesktopEvent, () => {
        if (linkRef.current !== link) return;
        setDesktopStatus('error');
        setDesktopNote('和电脑版 YouTube Music 的连接断了（可能被关掉了）。打开它后点“连接”');
      });
      void link.queue().then(setDesktopQueue).catch(() => {});
    } catch (err) {
      // The API Server is not there: read from Windows instead, if the 桌面歌词 program runs.
      if (await startWindowsMode()) return;
      if (silent) { setDesktopStatus('off'); return; }
      desktopFailed(err);
    }
  }, [desktopPort, onDesktopEvent, desktopFailed, startWindowsMode]);

  // Reconnect on load if it was connected last time (no prompt: only with a saved permission).
  useEffect(() => {
    if (WALLPAPER) { void connectDesktop(false); return; }
    if (store.get('desktopOn', false)) void connectDesktop(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The app does not always send its position as the song plays, so read it every few seconds:
  // the clock runs on by itself in between and is put right on each reading.
  useEffect(() => {
    if (source !== 'desktop') return undefined;
    let busy = false;
    let lastCount: number | null = null;
    const id = window.setInterval(() => {
      const link = linkRef.current;
      if (!link || busy) return;
      busy = true;
      const asked = performance.now();
      link.song().then((song) => {
        if (!song) return;
        const c = desktopClockRef.current;
        if (typeof song.elapsedSeconds === 'number') {
          // The app's count can stop moving while the song plays on (then only a pause and play
          // wakes it). A count that has not moved since the last reading is stale: keep our own
          // clock. One that moved is live: correct ours when it is clearly off (a seek).
          const moved = lastCount !== null && song.elapsedSeconds !== lastCount;
          lastCount = song.elapsedSeconds;
          // A reading asked for before the app's last play/pause message is out of date.
          // A slow answer is too vague about when it was true, so only quick ones are used.
          const quick = performance.now() - asked < 600;
          if ((moved || !c.playing) && quick && asked > stateEventAtRef.current + 300) c.report(song.elapsedSeconds, asked, false);
        }
        const isPlaying = !song.isPaused;
        const took = Math.round(performance.now() - asked);
        diag(`读取：${song.isPaused === true ? '暂停' : song.isPaused === false ? '播放' : '没说'} ${song.elapsedSeconds ?? '?'}秒（${took}毫秒）${asked > stateEventAtRef.current + 300 ? '' : ' 太旧没用'}`);
        if (isPlaying !== c.playing && asked > stateEventAtRef.current + 300) { c.setPlaying(isPlaying, asked); setPlaying(isPlaying); }
        onDesktopSong(song);
      }).catch((err) => { diag(`读取失败：${String(err?.message || err).slice(0, 40)}`); }).finally(() => { busy = false; });
    }, 3000);
    return () => window.clearInterval(id);
  }, [source, onDesktopSong, diag]);

  // 精准对时: while the 桌面歌词 program runs, take the exact position it reads from Windows.
  const [precise, setPrecise] = useState(false);
  useEffect(() => {
    if (source !== 'desktop') { setPrecise(false); return undefined; }
    let busy = false;
    let misses = 0;
    let wasOn = false;
    let lastProblem = '';
    const id = window.setInterval(() => {
      if (busy) return;
      busy = true;
      void readPrecise().then((smp) => {
        if (smp && winModeRef.current && smp.title) {
          let h = 0;
          for (const ch of `${smp.title}\n${smp.artist}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
          onDesktopSong({ videoId: `win:${h.toString(36)}`, title: smp.title, artist: smp.artist, songDuration: Math.round(smp.duration), imageSrc: null } as unknown as DesktopSong);
        }
        const ok = !!smp && (winModeRef.current || sameSong(smp.title, titleRef.current));
        const problem = smp && !ok ? `时间助手读到的歌是《${smp.title}》，和电脑版说的《${titleRef.current}》对不上（Windows 里可能还有别的播放器在放）` : preciseProblem;
        if (problem !== lastProblem) { lastProblem = problem; if (problem) diag(`精准对时没开：${problem}`); }
        if (smp && ok) {
          misses = 0;
          const c = desktopClockRef.current;
          const t = performance.now();
          c.exact(smp.position + (smp.playing ? (t - smp.at) / 1000 : 0), t, smp.playing);
          if (smp.playing !== playingRef.current) setPlaying(smp.playing);
          if (!wasOn) { wasOn = true; setPrecise(true); diag('精准对时：已连上桌面歌词程序'); }
        } else if (++misses >= 4 && wasOn) {
          wasOn = false; setPrecise(false); diag('精准对时：断开了，改回普通对时');
          if (winModeRef.current) { setDesktopStatus('error'); setDesktopNote('“桌面歌词”程序关掉了，读不到 Windows 里的歌。打开它后点“连接”。'); }
        }
      }).finally(() => { busy = false; });
    }, 500);
    return () => window.clearInterval(id);
  }, [source, diag, onDesktopSong]);

  // As a wallpaper there is nobody to press "连接": keep trying while the app is closed.
  useEffect(() => {
    if (!WALLPAPER || desktopStatus === 'on' || desktopStatus === 'connecting' || desktopStatus === 'approve') return undefined;
    const id = window.setTimeout(() => { void connectDesktop(false); }, 10000);
    return () => window.clearTimeout(id);
  }, [desktopStatus, connectDesktop]);

  // The wallpaper wrapper page forwards Wallpaper Engine's sound levels here.
  useEffect(() => {
    if (!WALLPAPER) return undefined;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: unknown; bins?: unknown; ms?: unknown };
      if (d && d.type === 'ls-delay' && typeof d.ms === 'number' && Number.isFinite(d.ms)) { changeDelay(d.ms / 1000); return; }
      if (!d || d.type !== 'ls-audio' || !Array.isArray(d.bins) || d.bins.length < 128) return;
      const bins = d.bins.slice(0, 128).map((v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0));
      liveAudioRef.current = { bins, at: performance.now() };
    };
    window.addEventListener('message', onMessage);
    // Opened by Wallpaper Engine directly (not inside the wrapper page): take its sound levels
    // and the "歌词延后" setting straight from it.
    const w = window as any;
    w.wallpaperPropertyListener = {
      applyUserProperties: (props: any) => {
        const v = Number(props?.lyricdelay?.value);
        if (props?.lyricdelay && Number.isFinite(v)) changeDelay(v / 1000);
      },
    };
    let hooked = false;
    const hook = () => {
      if (hooked || typeof w.wallpaperRegisterAudioListener !== 'function') return;
      hooked = true;
      w.wallpaperRegisterAudioListener((levels: ArrayLike<number>) => {
        const bins = Array.prototype.slice.call(levels, 0, 128).map((v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0));
        if (bins.length >= 128) liveAudioRef.current = { bins, at: performance.now() };
      });
    };
    hook();
    const retry = window.setInterval(hook, 1000);
    const stop = window.setTimeout(() => window.clearInterval(retry), 15000);
    return () => { window.removeEventListener('message', onMessage); window.clearInterval(retry); window.clearTimeout(stop); };
  }, [changeDelay]);

  const prevSong = useCallback(() => {
    if (sourceRef.current === 'desktop') void linkRef.current?.previous().catch(desktopFailed);
    else playerRef.current?.previousVideo();
  }, [desktopFailed]);
  const nextSong = useCallback(() => {
    if (sourceRef.current === 'desktop') void linkRef.current?.next().catch(desktopFailed);
    else playerRef.current?.nextVideo();
  }, [desktopFailed]);
  const seekAbs = useCallback((t: number) => {
    if (sourceRef.current === 'desktop') {
      desktopClockRef.current.seekTo(t, performance.now());
      setShownTime(t);
      void linkRef.current?.seekTo(t).catch(desktopFailed);
    } else playerRef.current?.seekTo(t, true);
  }, [desktopFailed]);

  // ---------- 点歌墙 data ----------
  const playFrom = useCallback((list: PickSong[], index: number, from: WallTab = 'playlist') => {
    if (sourceRef.current === 'desktop') {
      // In the app's own queue, jump; from search, play just that song; from a list, play it and the next ones.
      if (from === 'queue') { void linkRef.current?.setQueueIndex(index).catch(desktopFailed); return; }
      const ids = from === 'search' ? [list[index].id] : list.slice(index, index + 25).map((x) => x.id);
      void linkRef.current?.playNow(ids)
        .then(() => linkRef.current?.queue().then(setDesktopQueue))
        .catch(desktopFailed);
      return;
    }
    playSongs(list as Song[], index);
  }, [desktopFailed]); // eslint-disable-line react-hooks/exhaustive-deps

  const wallSearch = useCallback(async (q: string): Promise<PickSong[]> => {
    if (sourceRef.current === 'desktop' && linkRef.current) {
      try { return await linkRef.current.search(q); } catch (err) { desktopFailed(err); throw new Error('电脑版没有返回搜索结果，检查一下它是否还开着'); }
    }
    if (!tokenRef.current) {
      void signIn();
      throw new Error('网页播放器搜歌要先登录 Google 账号（谷歌规定的）。登录后再点一次搜索。连上电脑版 YouTube Music 就不用登录');
    }
    try { return await searchSongs(tokenRef.current, q); } catch (err) {
      if (err instanceof ExpiredError) { expired(); throw new Error('登录过期了，再登录一次'); }
      if (err instanceof QuotaError) throw new Error('今天的免费搜索次数用完了，明天会自动恢复。连上电脑版 YouTube Music 搜歌没有次数限制');
      throw new Error('搜索失败，检查一下网络再试');
    }
  }, [desktopFailed]); // eslint-disable-line react-hooks/exhaustive-deps

  const wallLoadPlaylist = useCallback(async (pl: MyPlaylist): Promise<PickSong[]> => {
    if (!tokenRef.current) throw new Error('先登录 Google 账号');
    try { return await listPlaylistSongs(tokenRef.current, pl.id); } catch (err) {
      if (err instanceof ExpiredError) { expired(); throw new Error('登录过期了，再登录一次'); }
      throw new Error('读取歌单失败，稍后再试');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshQueue = useCallback(() => {
    if (sourceRef.current === 'desktop') void linkRef.current?.queue().then(setDesktopQueue).catch(() => {});
  }, []);

  // Kept the same objects until something in them changes: the page refreshes its time readout
  // four times a second, and new-but-equal objects made the cover wall redraw (flicker).
  const nowSong = useMemo<PickSong | null>(() => (videoId
    ? { id: videoId, title: title || '正在播放', channel: (author || '').replace(/\s*-\s*Topic$/i, ''), thumb: desktopCover }
    : null), [videoId, title, author, desktopCover]);
  const webList = webListRef.current;
  const wallQueue = useMemo(() => (source === 'desktop' ? desktopQueue : (webList.length ? webList : nowSong ? [nowSong] : [])),
    [source, desktopQueue, webList, nowSong]);
  const wallRecent = useMemo(() => recent.map((r) => ({ id: r.id, title: r.title, channel: r.author.replace(/\s*-\s*Topic$/i, ''), thumb: null })), [recent]);
  const wallSignIn = useCallback(() => { void signIn(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const closePanel = useCallback(() => setPanel('none'), []);
  const openConnect = useCallback(() => setPanel('connect'), []);

  // ---------- 桌面歌词: start the desktop lyrics program (it registers lyricstage://) ----------
  const openDeskLyrics = useCallback(() => {
    window.location.href = 'lyricstage://open';
    setMsg('正在打开桌面歌词：浏览器问“要打开桌面歌词吗”时点“打开”。如果没有任何反应，说明还没装：先双击一次压缩包里的“桌面歌词.exe”。');
    window.setTimeout(() => setMsg((m) => (m.startsWith('正在打开桌面歌词') ? '' : m)), 9000);
  }, []);

  // ---------- keyboard, fullscreen, auto-hide controls ----------
  const toggleFullscreen = useCallback(() => {
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    } catch { /* not supported */ }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.key === 'Escape') { setPanel('none'); return; }
      if (target.closest('input, button, textarea')) return;
      if (syncingRef.current && e.key === 'Enter') { e.preventDefault(); syncTap(); return; }
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, toggleFullscreen, syncTap]);

  useEffect(() => {
    const wake = () => {
      setChromeHidden(false);
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(() => setChromeHidden(true), 3500);
    };
    wake();
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
      window.clearTimeout(idleTimerRef.current);
    };
  }, []);

  // ---------- 连接诊断 overlay ----------
  const [showDiag, setShowDiag] = useState(false);
  const [, setDiagTick] = useState(0);
  useEffect(() => {
    if (!showDiag) return undefined;
    const id = window.setInterval(() => setDiagTick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [showDiag]);

  // ---------- progress bar ----------
  const [seekValue, setSeekValue] = useState<number | null>(null);
  const [shownTime, setShownTime] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (sourceRef.current === 'desktop') {
        setShownTime(desktopClockRef.current.now(performance.now()));
        return;
      }
      const p = playerRef.current;
      if (p?.getCurrentTime) { setShownTime(p.getCurrentTime() || 0); setDuration(p.getDuration?.() || 0); }
    }, 250);
    return () => window.clearInterval(id);
  }, []);

  const hideChrome = chromeHidden && panel === 'none' && playing;
  const shownLines = lines.length ? lines : NO_LYRIC_LINES;

  return (
    <div className={`ls-root${hideChrome ? ' ls-idle' : ''}${WALLPAPER ? ' ls-wallpaper' : ''}`} style={{ backgroundColor: theme.backgroundColor, color: theme.primaryColor }}>
      <div className={`ls-vis${switching ? ' switching' : ''}`}>
        <VisualizerRenderer
          mode={mode}
          visualizerTunings={appearance.visualizerTunings}
          currentTime={currentTime}
          currentLineIndex={currentLineIndex}
          lines={shownLines}
          theme={visualizerTheme}
          subtitleTheme={visualizerSubtitleTheme}
          isDaylight={false}
          audioPower={audioPower}
          audioBands={audioBands}
          songTitle={title || null}
          songArtist={author || null}
          coverUrl={coverUrl}
          showText={true}
          seed={videoId || 'lyric-stage'}
          paused={!playing}
          staticMode={WALLPAPER || appearance.staticMode}
          visualizerOpacity={appearance.visualizerOpacity}
          background={appearance.background}
          lyricsFontScale={(appearance.lyricsFontScale ?? 1) * (flair === 'wild' ? 0.82 : 1)}
          subtitleFontScale={appearance.subtitleFontScale}
          subtitleOverlayBackground={appearance.subtitleOverlayBackground}
          subtitleUpcomingLyricsBlur={appearance.subtitleUpcomingLyricsBlur}
          subtitleOverlayOpacity={appearance.subtitleOverlayOpacity}
          showHarmonySubtitle={appearance.showHarmonySubtitle}
          harmonySubtitleBackground={appearance.harmonySubtitleBackground}
          hideTranslationSubtitle={appearance.hideTranslationSubtitle}
          showSubtitleTranslation={appearance.showSubtitleTranslation}
          subtitleContentMode={appearance.subtitleContentMode}
          isPlayerChromeHidden={true}
          onLyricLineSeek={onLyricLineSeek}
        />
      </div>

      <FxOverlay
        currentTime={currentTime}
        lines={lines}
        playing={playing}
        flair={flair}
        effects={effects}
        accent={theme.accentColor}
        secondary={theme.secondaryColor}
        audioPower={audioPower}
        audioBands={audioBands}
        liveAudio={liveAudioRef}
      />

      {WALLPAPER && desktopStatus !== 'on' && (
        <div className="ls-wp-hint" role="status">
          {desktopStatus === 'approve' ? '请在电脑版 YouTube Music 的弹窗里点“允许”'
            : '歌词舞台壁纸：打开电脑版 YouTube Music，并开启它的 API Server 插件，这里会自动连上'}
        </div>
      )}

      {lyricNote && !WALLPAPER && <div className="ls-note" role="status">{lyricNote}</div>}

      <div className={`ls-video${videoSmall ? ' small' : ''}${source === 'desktop' ? ' gone' : ''}`}>
        <div id="ls-yt" />
      </div>

      {panel !== 'none' && <div className="ls-scrim" onClick={() => setPanel('none')} />}

      {panel === 'pick' && (
        <WallPage
          source={source}
          current={nowSong}
          playing={playing}
          duration={duration}
          currentTime={currentTime}
          lyricLines={shownLines}
          lyricIndex={currentLineIndex}
          theme={visualizerTheme}
          subtitleTheme={visualizerSubtitleTheme}
          queue={wallQueue}
          recent={wallRecent}
          playlists={playlists}
          signedIn={signedIn}
          onSignIn={wallSignIn}
          onRefreshQueue={refreshQueue}
          onSearch={wallSearch}
          onLoadPlaylist={wallLoadPlaylist}
          onPlayFrom={playFrom}
          onToggle={togglePlay}
          onPrev={prevSong}
          onNext={nextSong}
          onSeek={seekAbs}
          onClose={closePanel}
          onOpenSettings={openConnect}
        />
      )}

      {showDiag && !WALLPAPER && (() => {
        const now = performance.now();
        const c = desktopClockRef.current;
        return (
          <div className="ls-diag" role="status">
            <b>连接诊断</b>（截图发给 Claude）
            <div>网页认为：{source !== 'desktop' ? '没连电脑版' : c.playing ? '正在播放' : '已暂停'} · {c.now(now).toFixed(1)}秒 · 连接{desktopStatus === 'on' ? '正常' : `：${desktopStatus}`}</div>
            {diagRef.current.length === 0 && <div>还没收到电脑版的任何消息</div>}
            {[...diagRef.current].reverse().map((d, i) => (
              <div key={i}>{((now - d.at) / 1000).toFixed(1)}秒前　{d.text}</div>
            ))}
            <button type="button" className="ls-chip" onClick={() => setShowDiag(false)}>关闭</button>
          </div>
        );
      })()}

      {panel === 'connect' && (
        <section className="ls-panel" aria-label="连接">
          <h2>用电脑版 YouTube Music 放歌</h2>
          <div className={`ls-conn ls-conn-${desktopStatus}`}>
            <b>{desktopStatus === 'on' ? '已连接：现在由电脑版 YouTube Music 放歌'
              : desktopStatus === 'connecting' ? '正在连接…'
                : desktopStatus === 'approve' ? '等你在电脑版里点“允许”…'
                  : desktopStatus === 'error' ? '没有连上' : '还没连接（现在用网页播放器）'}</b>
            {desktopNote && <span>{desktopNote}</span>}
          </div>
          {desktopStatus === 'on' ? (
            <div className="ls-row">
              <button type="button" className="ls-chip" onClick={goWeb}>断开，改回网页播放器</button>
              <button type="button" className="ls-chip" onClick={() => { setShowDiag((v) => !v); setPanel('none'); }}>{showDiag ? '关闭连接诊断' : '显示连接诊断'}</button>
            </div>
          ) : (
            <>
              <ol className="ls-steps">
                <li>打开电脑上的 YouTube Music（th-ch 版），登录你的账号。</li>
                <li>点它窗口最上面的菜单 <b>插件 / Plugins</b>，找到 <b>API Server</b>，打开它。</li>
                <li>回到这里点“连接”。电脑版会弹出一个窗口，点 <b>允许 / Allow</b>。</li>
                <li>如果浏览器问“是否允许这个网站访问本地网络上的设备”，点 <b>允许</b>。</li>
              </ol>
              <div className="ls-row">
                <label className="ls-port">端口
                  <input id="ls-port" type="number" min={1} max={65535} value={desktopPort} onChange={(e) => setDesktopPort(Number(e.target.value) || DESKTOP_DEFAULT_PORT)} />
                </label>
                <button type="button" className="ls-primary" onClick={() => void connectDesktop(false)} disabled={desktopStatus === 'connecting' || desktopStatus === 'approve'}>连接</button>
              </div>
              <p>连上以后：用你自己的账号放歌（会员不受广告影响），搜歌没有次数限制，网页播放器放不了的歌也能放。</p>
            </>
          )}
          <h3>贴链接播放（网页播放器）</h3>
          <form className="ls-row" onSubmit={submitLink}>
            <input
              id="ls-link"
              value={linkText}
              onChange={(e) => setLinkText(e.target.value)}
              placeholder={SAMPLE}
              aria-label="歌曲或歌单链接"
            />
            <button type="submit" className="ls-primary">播放</button>
          </form>
          <h3>Google 账号</h3>
          {signedIn
            ? <div className="ls-row"><span className="ls-muted">已登录，可以在点歌墙里看“我的歌单”</span><button type="button" className="ls-chip" onClick={signOut}>退出登录</button></div>
            : <div className="ls-row"><button type="button" className="ls-chip" onClick={() => void signIn()}>登录，读取我的歌单</button></div>}
          {libNote && <p>{libNote}</p>}
        </section>
      )}

      {panel === 'modes' && (
        <section className="ls-panel" aria-label="歌词动画">
          <h2>华丽程度</h2>
          <div className="ls-flair">
            {(['calm', 'showy', 'wild'] as Flair[]).map((f) => (
              <button key={f} type="button" aria-pressed={flair === f} onClick={() => chooseFlair(f)}>{FLAIR_LABEL[f]}</button>
            ))}
          </div>
          <label className="ls-switch">
            <input type="checkbox" checked={effects} onChange={toggleEffects} />
            <span>火花、光环和光束特效</span>
          </label>
          <p>“华丽”和“狂野”会让字摆得更散、动得更猛，唱到“爱”“星”“雨”这类词会变色，背景还会飘出相应的小图标。</p>
          <h2>动画样式</h2>
          <p>这些动画来自开源项目 Folia。</p>
          <div className="ls-modes">
            {VISUALIZER_REGISTRY.map((entry) => (
              <button
                key={entry.mode}
                type="button"
                aria-pressed={entry.mode === mode}
                onClick={() => chooseMode(entry.mode)}
              >
                {getVisualizerModeLabel(entry.mode, t)}
              </button>
            ))}
          </div>
        </section>
      )}

      {syncing && !WALLPAPER && (
        <div className="ls-sync" role="dialog" aria-label="对时">
          <p>{syncNote || '听到新的一句刚开始唱的瞬间，点“现在”（或按回车）。点两三句会更准。'}</p>
          <div className="ls-sync-row">
            <button type="button" className="ls-sync-tap" onClick={(e) => { syncTap(); e.currentTarget.blur(); }}>现在</button>
            <button type="button" className="ls-chip" onClick={() => { syncTapsRef.current = []; saveOffset(0); setSyncNote('已恢复为 0（这首歌不做调整）'); }}>恢复</button>
            <button type="button" className="ls-chip" onClick={() => {
              // This song's correction becomes the correction for every song.
              const total = Math.round((delayRef.current + offsetRef.current) * 100) / 100;
              changeDelay(total);
              syncTapsRef.current = [];
              saveOffset(0);
              setSyncNote(`已用到所有歌：整体校准 ${total > 0 ? '+' : ''}${total.toFixed(2)} 秒`);
            }}>用到所有歌</button>
            <button type="button" className="ls-chip" onClick={endSync}>完成</button>
          </div>
        </div>
      )}

      {panel === 'lyrics' && (
        <section className="ls-panel" aria-label="歌词">
          <h2>歌词</h2>
          <p className="ls-kind">{source === 'desktop' && (precise
            ? '⏱ 精准对时：开启（桌面歌词程序正在提供精确到毫秒的进度）'
            : '⏱ 精准对时：未开启。打开“桌面歌词”程序，歌词就能跟得像 Melos 一样准')}</p>
          <p className="ls-kind">
            {lyricKind === 'words' && aligned ? `✦ 逐字歌词，已和其他 ${aligned.refs} 份歌词自动核对${aligned.shift ? `，整体挪了 ${aligned.shift > 0 ? '+' : ''}${aligned.shift.toFixed(2)} 秒` : '，时间一致'}`
              : lyricKind === 'words' ? '✦ 这首歌用的是逐字歌词：每个字都跟着歌声亮起'
              : lyricKind === 'lines' ? '这首歌只找到了逐句歌词：每句的开始是准的，句子里每个字的节奏是估算的'
                : lyricKind === 'estimated' ? '这首歌只找到了不带时间的歌词，时间是按歌曲长度估算的'
                  : '这首歌还没有歌词'}
          </p>
          <div className="ls-row">
            <button type="button" className="ls-primary" onClick={startSync}>对时：跟着歌声点一下</button>
          </div>
          <p>字早了或晚了，就点“对时”，然后在听到新的一句刚开始唱时点“现在”。只调这一首歌，会记住；点歪了就按“恢复为 0”。</p>
          <div className="ls-offset">
            <span>这首歌</span>
            <button type="button" className="ls-chip" onClick={() => bumpOffset(-0.5)} aria-label="歌词提早 0.5 秒">−0.5</button>
            <button type="button" className="ls-chip" onClick={() => bumpOffset(-0.1)} aria-label="歌词提早 0.1 秒">−0.1</button>
            <b>{offset > 0 ? '+' : ''}{offset.toFixed(2)} 秒</b>
            <button type="button" className="ls-chip" onClick={() => bumpOffset(0.1)} aria-label="歌词推迟 0.1 秒">+0.1</button>
            <button type="button" className="ls-chip" onClick={() => bumpOffset(0.5)} aria-label="歌词推迟 0.5 秒">+0.5</button>
            <button type="button" className="ls-chip" onClick={() => { syncTapsRef.current = []; saveOffset(0); }}>恢复为 0</button>
          </div>
          <p>“+”让歌词晚一点出现，“−”早一点。只对这首歌生效，会记住。</p>
          <h3>整体校准（所有歌）</h3>
          <div className="ls-delay">
            <input
              id="ls-delay"
              type="range"
              min={-3}
              max={3}
              step={0.02}
              value={audioDelay}
              onChange={(e) => changeDelay(Number(e.target.value))}
              aria-label="耳机延迟"
            />
            <b>{audioDelay > 0 ? '+' : ''}{audioDelay.toFixed(2)} 秒</b>
          </div>
          <div className="ls-row">
            <button type="button" className="ls-chip" onClick={() => changeDelay(0)}>有线耳机 / 外放（0）</button>
            <button type="button" className="ls-chip" onClick={() => changeDelay(0.2)}>蓝牙耳机（约 0.2 秒）</button>
            <button type="button" className="ls-chip" onClick={() => changeDelay(audioDelay - 0.02)}>−0.02</button>
            <button type="button" className="ls-chip" onClick={() => changeDelay(audioDelay + 0.02)}>+0.02</button>
          </div>
          <p>几乎每首歌都早一点或晚一点时，在这里调一次，所有歌都生效（比如戴蓝牙耳机时声音会晚一点，歌词像在“抢拍”，往右拉）。也可以在“对时”里点“用到所有歌”。往右是歌词变晚，往左是变早。</p>
          <h3>手动找歌词</h3>
          <p>改一下歌名或歌手再搜。点一个结果就会用它，下次放这首歌会记住。</p>
          <form className="ls-row" onSubmit={(e) => void runFinder(e)}>
            <input id="ls-ftrack" value={finderTrack} onChange={(e) => setFinderTrack(e.target.value)} placeholder="歌名" aria-label="歌名" />
            <input id="ls-fartist" value={finderArtist} onChange={(e) => setFinderArtist(e.target.value)} placeholder="歌手（可不填）" aria-label="歌手" />
            <button type="submit" className="ls-primary">搜索</button>
          </form>
          {finderState && <p>{finderState}</p>}
          {finderResults && finderResults.length > 0 && (
            <ul className="ls-results">
              {finderResults.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => useRecord(r)}>
                    <span>{r.trackName} — {r.artistName}{r.syncedLyrics ? <em>会跟着走</em> : null}</span>
                    <small>{fmt(r.duration)}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <footer className="ls-bar">
        {msg && <div className="ls-msg" role="alert">{msg}</div>}
        <div className="ls-bar-inner">
          <div className="ls-song">
            {(desktopCover || coverUrl) && <img src={desktopCover || coverUrl!} alt="" />}
            <div className="ls-t">
              <b>{title || (ready ? '还没有歌曲' : '正在加载播放器…')}</b>
              <small>{author ? author.replace(/\s*-\s*Topic$/i, '') : (title ? '' : '点“点歌”搜一首，或者贴一个 YouTube Music 链接')}</small>
            </div>
          </div>
          <div className="ls-transport">
            <button type="button" className="ls-icon" onClick={prevSong} disabled={source === 'web' && !hasPlaylist} aria-label="上一首"><Icon d={I.prev} /></button>
            <button type="button" className="ls-icon ls-big" onClick={togglePlay} aria-label={playing ? '暂停' : '播放'}><Icon d={playing ? I.pause : I.play} /></button>
            <button type="button" className="ls-icon" onClick={nextSong} disabled={source === 'web' && !hasPlaylist} aria-label="下一首"><Icon d={I.next} /></button>
            <div className="ls-seek">
              <span>{fmt(seekValue ?? shownTime)}</span>
              <input
                id="ls-seek"
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={seekValue ?? shownTime}
                onChange={(e) => setSeekValue(Number(e.target.value))}
                onPointerUp={() => { if (seekValue != null) { seekAbs(seekValue); setSeekValue(null); } }}
                onKeyUp={() => { if (seekValue != null) { seekAbs(seekValue); setSeekValue(null); } }}
                aria-label="播放进度"
              />
              <span>{fmt(duration)}</span>
            </div>
          </div>
          <nav className="ls-tools">
            <button type="button" className={`ls-tool${panel === 'pick' ? ' on' : ''}`} onClick={() => setPanel(panel === 'pick' ? 'none' : 'pick')}><Icon d={I.search} /><span>点歌</span></button>
            <button type="button" className={`ls-tool${panel === 'connect' ? ' on' : ''}${source === 'desktop' ? ' live' : ''}`} onClick={() => setPanel(panel === 'connect' ? 'none' : 'connect')}><Icon d={I.link} /><span>{source === 'desktop' ? '电脑版' : '连接'}</span></button>
            <button type="button" className={`ls-tool${panel === 'modes' ? ' on' : ''}`} onClick={() => setPanel(panel === 'modes' ? 'none' : 'modes')}><Icon d={I.modes} /><span>动画</span></button>
            <button type="button" className={`ls-tool${panel === 'lyrics' ? ' on' : ''}`} onClick={() => setPanel(panel === 'lyrics' ? 'none' : 'lyrics')}><Icon d={I.lyrics} /><span>歌词</span></button>
            <button type="button" className={`ls-tool${syncing ? ' on' : ''}`} onClick={() => (syncing ? endSync() : startSync())}><Icon d={I.sync} /><span>对时</span></button>
{source === 'web' && (
            <button type="button" className="ls-tool" onClick={() => { const v = !videoSmall; setVideoSmall(v); store.set('videoSmall', v); }}><Icon d={I.video} /><span>{videoSmall ? '大视频' : '小视频'}</span></button>
            )}
            <button type="button" className="ls-tool" onClick={openDeskLyrics}><Icon d={I.desk} /><span>桌面歌词</span></button>
            <button type="button" className="ls-tool" onClick={toggleFullscreen}><Icon d={I.full} /><span>全屏</span></button>
          </nav>
        </div>
        <div className="ls-credit">
          动画来自开源项目 <a href={FOLIA_URL} target="_blank" rel="noreferrer">Folia</a>，按 AGPL-3.0 许可修改使用 · <a href={SOURCE_URL} target="_blank" rel="noreferrer">本站源代码</a>
        </div>
      </footer>
    </div>
  );
};

export default YouTubeStageApp;
