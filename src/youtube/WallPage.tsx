// 点歌墙: Folia's poster wall (Lattice) filled with YouTube Music songs. The wall shows one list at
// a time (the play queue, search results, one of your playlists, or recent plays) with the song
// that is playing blown up in the middle; clicking a poster plays the list from there.
import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { MotionValue } from 'framer-motion';
import { PlayerState, type Line, type SongResult, type Theme } from '../types';
import type { LatticePlaybackActions } from '../components/app/lattice/LatticePlaybackProvider';
import type { LatticeLyricSource } from '../components/app/lattice/lyrics/types';
import type { MyPlaylist } from './google';
import type { PickSong } from './desktop';
import { useAppViewStore } from '../stores/useAppViewStore';

const Lattice = lazy(() => import('../components/app/lattice/Lattice'));

export type WallTab = 'queue' | 'search' | 'playlist' | 'recent';

interface Props {
  source: 'web' | 'desktop';
  current: PickSong | null;
  playing: boolean;
  duration: number;
  currentTime: MotionValue<number>;
  lyricLines: Line[];
  lyricIndex: number;
  theme: Theme;
  subtitleTheme?: Theme;
  queue: PickSong[];
  recent: PickSong[];
  playlists: MyPlaylist[];
  signedIn: boolean;
  onSignIn: () => void;
  onRefreshQueue: () => void;
  onSearch: (q: string) => Promise<PickSong[]>;
  onLoadPlaylist: (pl: MyPlaylist) => Promise<PickSong[]>;
  onPlayFrom: (list: PickSong[], index: number, from: WallTab) => void;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (t: number) => void;
  onClose: () => void;
  onOpenSettings: () => void;
}

// Bigger art where the address allows it: YouTube Music art (lh3) takes a size suffix.
export const bigArt = (s: PickSong) => {
  if (s.thumb && /googleusercontent\.com/.test(s.thumb)) return s.thumb.replace(/=w\d+-h\d+[^&]*$/, '=w544-h544-l90-rj');
  if (s.thumb && !/ytimg\.com\/vi\/[^/]+\/default\.jpg/.test(s.thumb)) return s.thumb;
  return `https://i.ytimg.com/vi/${s.id}/mqdefault.jpg`;
};

const lengthMs = (len?: string) => {
  if (!len) return 0;
  const p = len.split(':').map(Number);
  return p.some(Number.isNaN) ? 0 : p.reduce((a, n) => a * 60 + n, 0) * 1000;
};

export const toSongResult = (s: PickSong): SongResult => ({
  id: s.id,
  name: s.title,
  artists: [{ id: s.channel || 'youtube', name: s.channel || '' }],
  album: { id: s.id, name: '', coverUrl: bigArt(s) },
  durationMs: lengthMs(s.length),
  sourceRef: { kind: 'stage', mediaId: s.id },
});

const WallPage: React.FC<Props> = (p) => {
  const [tab, setTab] = useState<WallTab>(p.source === 'desktop' ? 'queue' : p.recent.length ? 'recent' : 'search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PickSong[]>([]);
  const [plSongs, setPlSongs] = useState<PickSong[]>([]);
  const [plOpen, setPlOpen] = useState<MyPlaylist | null>(null);
  const [note, setNote] = useState('');
  const pressRef = useRef<{ poster: Element | null; at: number } | null>(null);

  useEffect(() => { if (tab === 'queue') p.onRefreshQueue(); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Folia's wall only plays a song while its app believes the wall is the page on screen.
  useEffect(() => {
    const store = useAppViewStore.getState();
    store.setLatticeSource('queue');
    store.setView('lattice');
    return () => { useAppViewStore.getState().setView('player'); };
  }, []);

  const list = tab === 'queue' ? p.queue : tab === 'search' ? results : tab === 'playlist' ? plSongs : p.recent;
  const songs = useMemo(() => list.map(toSongResult), [list]);
  const currentSong = useMemo(() => (p.current ? toSongResult(p.current) : null), [p.current]);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setTab('search');
    setNote('搜索中…');
    try {
      const r = await p.onSearch(q);
      setResults(r);
      setNote(r.length ? '' : '没搜到，换个说法试试，比如“歌手 + 歌名”');
    } catch (err) {
      setNote(err instanceof Error ? err.message : '搜索失败');
    }
  };

  const openPlaylist = async (pl: MyPlaylist) => {
    setTab('playlist');
    setPlOpen(pl);
    setNote(`正在读取「${pl.title}」…`);
    try {
      const s = await p.onLoadPlaylist(pl);
      setPlSongs(s);
      setNote(s.length ? '' : '这个歌单里没有能播放的歌');
    } catch (err) {
      setNote(err instanceof Error ? err.message : '读取歌单失败');
    }
  };

  const controls: LatticePlaybackActions = useMemo(() => ({
    playback: {
      prev: p.onPrev,
      next: p.onNext,
      toggleLoop: () => {},
      shuffleQueue: () => {},
      toggleSongLike: () => {},
      isSongLiked: () => false,
      isFmMode: false,
    },
    loopMode: 'off',
    invokeCommandById: () => {},
    canInvokeCommandById: () => false,
  }) as unknown as LatticePlaybackActions, [p.onPrev, p.onNext]);

  const lyricSource = useMemo<LatticeLyricSource>(() => ({
    currentTime: p.currentTime,
    currentLineIndex: p.lyricIndex,
    lines: p.lyricLines,
    theme: p.theme,
    subtitleTheme: p.subtitleTheme,
    paused: !p.playing,
  }), [p.currentTime, p.lyricIndex, p.lyricLines, p.theme, p.subtitleTheme, p.playing]);
  const lyrics = useMemo(() => ({ lines: p.lyricLines }), [p.lyricLines]);

  const emptyText = tab === 'queue'
    ? (p.source === 'desktop' ? '电脑版 YouTube Music 的播放队列是空的，先搜一首歌吧' : '现在没有播放队列。搜一首歌，或打开你的歌单')
    : tab === 'search' ? '在上面输入歌名或歌手，搜到的歌会铺满这面墙'
      : tab === 'playlist' ? (p.signedIn ? '在上面选一个歌单' : '登录 Google 账号后，这里会列出你的歌单')
        : '还没有最近播放的歌';

  return (
    <div className="ls-wall" role="dialog" aria-label="点歌">
      <div
        className="ls-wall-stage"
        onPointerDownCapture={(e) => {
          // The first click of a double-click grows the cover and moves the wall, so the second
          // can land on another one: remember the cover the first press was on.
          const poster = (e.target as Element).closest('.lattice-poster');
          if (!pressRef.current || performance.now() - pressRef.current.at > 450) pressRef.current = { poster, at: performance.now() };
        }}
        onDoubleClick={(e) => {
          const first = pressRef.current;
          pressRef.current = null;
          const poster = first && performance.now() - first.at < 700 ? first.poster : (e.target as Element).closest('.lattice-poster');
          // Find the cover's song by its picture, or else by the title written on it.
          const src = poster?.querySelector('img')?.getAttribute('src') || '';
          let i = src ? list.findIndex((s) => bigArt(s) === src || src.includes(s.id)) : -1;
          if (i < 0 && poster) {
            const text = poster.textContent || '';
            let best = 0;
            list.forEach((s, k) => { if (s.title && text.includes(s.title) && s.title.length > best) { best = s.title.length; i = k; } });
          }
          if (i >= 0 && list[i].id !== p.current?.id) p.onPlayFrom(list, i, tab);
          p.onClose();
        }}
      >
        {songs.length > 0 ? (
          <Suspense fallback={<div className="ls-wall-empty">正在铺封面墙…</div>}>
            <Lattice
              key={`${tab}:${plOpen?.id ?? ''}`}
              controls={controls}
              lyrics={lyrics}
              lyricSource={lyricSource}
              lyricKeywordColoringEnabled={true}
              currentSong={currentSong}
              playerState={p.playing ? PlayerState.PLAYING : PlayerState.PAUSED}
              currentTime={p.currentTime}
              playbackDuration={p.duration}
              canTogglePlayback={true}
              queue={songs}
              isDaylight={false}
              onBack={p.onClose}
              onOpenPlayer={p.onClose}
              onPlaySong={(song) => {
                const i = list.findIndex((s) => s.id === String(song.id));
                p.onPlayFrom(list, Math.max(0, i), tab);
              }}
              onTogglePlayback={p.onToggle}
              onSeek={p.onSeek}
            />
          </Suspense>
        ) : (
          <div className="ls-wall-empty">{note || emptyText}</div>
        )}
      </div>

      <header className="ls-wall-top">
        <form className="ls-wall-search" onSubmit={(e) => void search(e)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 3a7 7 0 0 1 5.6 11.2l4.6 4.6-1.4 1.4-4.6-4.6A7 7 0 1 1 10 3zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z" /></svg>
          <input id="ls-wall-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜你想听的" aria-label="搜歌" />
          <button type="submit">搜索</button>
        </form>
        <nav className="ls-wall-tabs" aria-label="墙上显示">
          <button type="button" aria-pressed={tab === 'queue'} onClick={() => setTab('queue')}>播放队列</button>
          <button type="button" aria-pressed={tab === 'search'} onClick={() => setTab('search')}>搜索结果</button>
          <button type="button" aria-pressed={tab === 'playlist'} onClick={() => setTab('playlist')}>我的歌单</button>
          <button type="button" aria-pressed={tab === 'recent'} onClick={() => setTab('recent')}>最近播放</button>
          <button type="button" className="ls-wall-src" onClick={p.onOpenSettings}>
            {p.source === 'desktop' ? '● 电脑版 YouTube Music' : '○ 网页播放器'}
          </button>
          <button type="button" className="ls-wall-close" onClick={p.onClose} aria-label="关闭点歌墙">✕</button>
        </nav>
        {tab === 'playlist' && (
          <div className="ls-wall-pls">
            {!p.signedIn && <button type="button" className="ls-wall-chip strong" onClick={p.onSignIn}>用 Google 账号登录，读取我的歌单</button>}
            {p.playlists.map((pl) => (
              <button key={pl.id} type="button" className="ls-wall-chip" aria-pressed={plOpen?.id === pl.id} onClick={() => void openPlaylist(pl)}>
                {pl.title}{pl.count != null ? ` · ${pl.count}` : ''}
              </button>
            ))}
          </div>
        )}
        {note && songs.length > 0 && <p className="ls-wall-note">{note}</p>}
      </header>
    </div>
  );
};

export default React.memo(WallPage);
