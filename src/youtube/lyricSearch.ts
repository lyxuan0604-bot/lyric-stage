// The whole "find lyrics for this song" search in one function, without any screen updates.
// Same order as the main page: word-by-word lyrics for this version (KuGou, then AMLL), the
// song's original name if it is shown in English, line-by-line lyrics (LRCLIB), and only then
// lyrics made for another version of the song. Word-by-word lyrics are checked against other
// lyric files and moved when they are off.
import type { Line } from '../types';
import { autoFind, guessTrack, toLines } from './lyrics';
import { findWordLyrics } from './wordLyrics';
import { findKugouWordLyrics } from './kugouLyrics';
import { findOriginalName } from './originalName';
import { autoShift, shiftLines } from './alignLyrics';

export interface FoundLyrics {
  lines: Line[];
  kind: 'words' | 'lines' | 'none';
  otherVersion: boolean;
}

export const findSongLyrics = async (title: string, artist: string, dur: number): Promise<FoundLyrics> => {
  const guess = guessTrack(title, artist ? `${artist} - Topic` : '');
  const tryWords = async (n: { track: string; artist: string }, maxOff: number, amllDur: number) =>
    await findKugouWordLyrics(n.track, n.artist, dur, maxOff).catch(() => null)
      || await findWordLyrics(n.track, n.artist, amllDur).catch(() => null);

  const names: { track: string; artist: string }[] = [guess];
  let words = await tryWords(guess, 6, dur);
  if (!words?.length) {
    const original = await findOriginalName(guess.track, guess.artist).catch(() => null);
    if (original) {
      names.push(original);
      words = await tryWords(original, 6, dur);
    }
  }
  const aligned = async (w: Line[]) => {
    const r = await autoShift(w, names, dur).catch(() => null);
    return r?.shift ? shiftLines(w, r.shift) : w;
  };
  if (words?.length) return { lines: await aligned(words), kind: 'words', otherVersion: false };

  for (const n of names) {
    const rec = await autoFind(n, dur).catch(() => null);
    const res = toLines(rec, dur);
    if (res.kind === 'synced' && res.lines.length) return { lines: res.lines, kind: 'lines', otherVersion: false };
  }
  for (const n of names) {
    const w = await tryWords(n, 40, 0);
    if (w?.length) return { lines: await aligned(w), kind: 'words', otherVersion: true };
  }
  for (const n of names) {
    const rec = await autoFind(n, dur, false).catch(() => null);
    const res = toLines(rec, dur);
    if (res.kind === 'synced' && res.lines.length) return { lines: res.lines, kind: 'lines', otherVersion: true };
  }
  return { lines: [], kind: 'none', otherVersion: false };
};
