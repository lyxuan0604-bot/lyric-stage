// Free, offline stand-in for Folia's AI theme: read the lyrics for a few motifs (love, stars,
// rain, ...) and turn them into the theme fields Folia already understands: keyword colours
// (wordColors), floating background icons (lyricsIcons) and how wild the layout gets
// (animationIntensity), judged from how fast the lines come.
import type { Line, Theme } from '../types';

export type Flair = 'calm' | 'showy' | 'wild';

interface Motif { icon: string; color: string; cjk: string[]; en: string[] }

const MOTIFS: Motif[] = [
  { icon: 'Heart', color: '#ff6f91', cjk: ['爱', '愛', '恋', '戀', '喜欢', '喜歡', '好き', '사랑', '心'], en: ['love', 'heart', 'kiss', 'baby'] },
  { icon: 'Star', color: '#ffe27a', cjk: ['星', '별'], en: ['star', 'stars', 'starlight'] },
  { icon: 'Moon', color: '#c9d4ff', cjk: ['月', '夜', '밤', '달'], en: ['moon', 'night', 'midnight', 'tonight'] },
  { icon: 'CloudRain', color: '#7cc4ff', cjk: ['雨', '泪', '淚', '涙', '哭', '눈물', '비'], en: ['rain', 'tears', 'tear', 'cry', 'crying'] },
  { icon: 'Flame', color: '#ff8a3d', cjk: ['火', '燃', '烧', '燒', '炎', '불'], en: ['fire', 'burn', 'burning', 'flame'] },
  { icon: 'Waves', color: '#4ff0d2', cjk: ['海', '浪', '波', '潮', '바다'], en: ['sea', 'ocean', 'wave', 'waves'] },
  { icon: 'Flower2', color: '#ff9fc8', cjk: ['花', '桜', '樱', '櫻', '꽃'], en: ['flower', 'flowers', 'bloom', 'rose'] },
  { icon: 'Sun', color: '#ffc94d', cjk: ['光', '阳', '陽', '太阳', '太陽', '햇', '빛'], en: ['sun', 'light', 'shine', 'sunshine'] },
  { icon: 'Cloud', color: '#dfe9ff', cjk: ['天空', '空', '云', '雲', '飞', '飛', '翼', '하늘'], en: ['sky', 'fly', 'wings', 'cloud', 'clouds'] },
  { icon: 'Sparkles', color: '#e8b4ff', cjk: ['梦', '夢', '魔法', '奇迹', '奇跡', '꿈'], en: ['dream', 'dreams', 'magic', 'miracle'] },
];

const isCjkWord = (w: string) => /[぀-ヿ㐀-鿿가-힯]/.test(w);

export interface SongMood {
  wordColors: { word: string; color: string }[];
  lyricsIcons: string[];
  autoIntensity: Theme['animationIntensity'];
}

export const analyseSong = (lines: Line[]): SongMood => {
  const text = lines.map((l) => l.fullText).join('\n');
  const lower = text.toLowerCase();
  const enWords = new Set(lower.match(/[a-z']+/g) || []);
  const scored: { motif: Motif; hits: number; found: string[] }[] = [];
  for (const motif of MOTIFS) {
    const found: string[] = [];
    let hits = 0;
    for (const w of motif.cjk) {
      const n = text.split(w).length - 1;
      if (n > 0) { hits += n; found.push(w); }
    }
    for (const w of motif.en) {
      if (enWords.has(w)) { hits += (lower.match(new RegExp(`\\b${w}\\b`, 'g')) || []).length; found.push(w); }
    }
    if (hits) scored.push({ motif, hits, found });
  }
  scored.sort((a, b) => b.hits - a.hits);

  const wordColors = scored.flatMap(({ motif, found }) => found.map((word) => ({ word, color: motif.color })));
  const icons = scored.slice(0, 3).map((s) => s.motif.icon);
  for (const extra of ['Music', 'Sparkles', 'Star']) if (icons.length < 4 && !icons.includes(extra)) icons.push(extra);

  // Lines that come quickly read as an energetic song.
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const g = lines[i].startTime - lines[i - 1].startTime;
    if (g > 0.3 && g < 20 && lines[i - 1].fullText.trim()) gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 4;
  const autoIntensity: Theme['animationIntensity'] = median < 2.8 ? 'chaotic' : median > 4.8 ? 'calm' : 'normal';

  return { wordColors, lyricsIcons: icons, autoIntensity };
};

export const intensityFor = (flair: Flair, auto: Theme['animationIntensity']): Theme['animationIntensity'] => {
  if (flair === 'calm') return 'calm';
  if (flair === 'wild') return 'chaotic';
  // 华丽 stays at normal: Folia's chaotic layouts blow single words up past the screen edge.
  return 'normal';
};

export const FLAIR_LABEL: Record<Flair, string> = { calm: '安静', showy: '华丽', wild: '狂野' };
