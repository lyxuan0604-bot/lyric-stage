// Extra show on top of Folia's visualizer, and a stand-in for the audio it cannot hear.
//
// A web page cannot read the sound of an embedded YouTube player, so Folia's audio-reactive
// parts (pulsing shapes, spectrum, glow) would sit still. Instead this keeps a "pulse" that
// kicks on every sung word and harder on every new line, feeds it into Folia's audio inputs,
// and draws sparks, shockwave rings, light sweeps and drifting glow on a canvas above it.
import React, { useEffect, useRef } from 'react';
import type { MotionValue } from 'framer-motion';
import type { AudioBands, Line } from '../types';
import type { Flair } from './songMood';


interface Props {
  currentTime: MotionValue<number>;
  lines: Line[];
  playing: boolean;
  flair: Flair;
  effects: boolean;
  accent: string;
  secondary: string;
  audioPower: MotionValue<number>;
  audioBands: AudioBands;
  // Real sound, when the page runs as a Wallpaper Engine wallpaper (128 levels: 64 left, 64 right).
  liveAudio?: React.MutableRefObject<{ bins: number[]; at: number } | null>;
}

interface Spark { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string }
interface Ring { x: number; y: number; life: number; max: number; r: number; color: string }
interface Streak { y: number; life: number; max: number; tilt: number; color: string }
interface Mote { x: number; y: number; r: number; v: number; p: number }

const FLAIR = {
  calm: { motes: 18, wordSparks: 0, lineSparks: 14, kickWord: 35, kickLine: 70, streaks: false },
  showy: { motes: 46, wordSparks: 7, lineSparks: 38, kickWord: 70, kickLine: 140, streaks: true },
  wild: { motes: 90, wordSparks: 14, lineSparks: 80, kickWord: 110, kickLine: 210, streaks: true },
} as const;

const FxOverlay: React.FC<Props> = (props) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0;
    let H = 0;
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    let sparks: Spark[] = [];
    let rings: Ring[] = [];
    let streaks: Streak[] = [];
    const motes: Mote[] = [];
    let energy = 0;
    let lastT = -1;
    let lastLine = -2;
    let linesSeen: Line[] | null = null;
    let wordStarts: number[] = [];
    let lineStarts: number[] = [];
    let wordPtr = 0;
    let frame = 0;
    let last = performance.now();
    const spectrum = new Uint8Array(64);
    let prevBass = 0;
    let bassAvg = 0;

    const burst = (x: number, y: number, n: number, color: string, speed: number) => {
      for (let i = 0; i < n; i += 1) {
        const a = Math.random() * Math.PI * 2;
        const sp = speed * (0.35 + Math.random());
        sparks.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - speed * 0.3, life: 0, max: 0.6 + Math.random() * 0.9, size: 1 + Math.random() * 2.6, color });
      }
    };

    const rebuild = (lines: Line[]) => {
      linesSeen = lines;
      lineStarts = lines.map((l) => l.startTime);
      wordStarts = lines.flatMap((l) => (l.fullText.trim() ? l.words.filter((w) => w.text.trim()).map((w) => w.startTime) : []))
        .sort((a, b) => a - b);
      wordPtr = 0;
      lastLine = -2;
    };

    const lineIndexAt = (t: number) => {
      let lo = 0; let hi = lineStarts.length - 1; let ans = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (lineStarts[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
      return ans;
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const p = propsRef.current;
      const cfg = FLAIR[p.flair];
      if (p.lines !== linesSeen) rebuild(p.lines);
      const t = p.currentTime.get();
      const on = p.effects && !reduce;

      // Jumped (seek / new song): line the pointers up again without firing everything in between.
      if (lastT < 0 || t < lastT - 0.3 || t > lastT + 1.5) {
        wordPtr = 0;
        while (wordPtr < wordStarts.length && wordStarts[wordPtr] <= t) wordPtr += 1;
        lastLine = lineIndexAt(t);
      } else if (p.playing) {
        while (wordPtr < wordStarts.length && wordStarts[wordPtr] <= t) {
          wordPtr += 1;
          energy += cfg.kickWord;
          if (on && cfg.wordSparks) burst(W * (0.25 + Math.random() * 0.5), H * (0.3 + Math.random() * 0.35), cfg.wordSparks, Math.random() < 0.6 ? p.accent : p.secondary, 160);
        }
        const li = lineIndexAt(t);
        if (li !== lastLine) {
          lastLine = li;
          const line = p.lines[li];
          if (line?.fullText.trim()) {
            energy += cfg.kickLine;
            if (on) {
              const x = W * (0.35 + Math.random() * 0.3); const y = H * (0.4 + Math.random() * 0.15);
              burst(x, y, cfg.lineSparks, p.accent, 320);
              rings.push({ x, y, life: 0, max: 1.1, r: Math.min(W, H) * 0.05, color: p.accent });
              if (p.flair === 'wild') rings.push({ x, y, life: -0.12, max: 1.3, r: Math.min(W, H) * 0.03, color: p.secondary });
              if (cfg.streaks) streaks.push({ y: H * (0.2 + Math.random() * 0.6), life: 0, max: 0.9, tilt: (Math.random() - 0.5) * 0.4, color: p.secondary });
            }
          }
        }
      }
      lastT = t;

      // Real sound from Wallpaper Engine, when there is some: it drives Folia's audio inputs
      // directly, and a sudden rise in the bass is a beat (a kick and a burst of sparks).
      const live = p.liveAudio?.current;
      if (live && now - live.at < 600 && live.bins.length >= 128) {
        const b = live.bins;
        const band = (from: number, to: number) => {
          let sum = 0;
          for (let i = from; i < to; i += 1) sum += (b[i] || 0) + (b[i + 64] || 0);
          return Math.min(1.5, sum / ((to - from) * 2));
        };
        const bass = band(0, 6); const lowMid = band(6, 14); const mid = band(14, 28); const vocal = band(20, 40); const treble = band(40, 64);
        bassAvg = bassAvg * 0.95 + bass * 0.05;
        if (bass - prevBass > 0.12 && bass > bassAvg * 1.25 && p.playing) {
          energy += cfg.kickLine * 0.6;
          if (on && cfg.wordSparks) burst(W * (0.2 + Math.random() * 0.6), H * (0.25 + Math.random() * 0.5), cfg.wordSparks * 2, Math.random() < 0.5 ? p.accent : p.secondary, 240);
        }
        prevBass = bass;
        energy = Math.min(255, energy) * Math.exp(-dt * 4.2);
        const to255 = (v: number, boost: number) => Math.min(255, Math.pow(Math.min(1, v), boost) * 255);
        p.audioPower.set(Math.min(255, to255((bass + lowMid) / 2, 1.6) + energy * 0.3));
        p.audioBands.bass.set(to255(bass, 1.4));
        p.audioBands.lowMid.set(to255(lowMid, 1.5));
        p.audioBands.mid.set(to255(mid, 1.5));
        p.audioBands.vocal.set(to255(vocal, 1.3));
        p.audioBands.treble.set(to255(treble, 1.5));
        for (let i = 0; i < spectrum.length; i += 1) spectrum[i] = Math.min(255, ((b[i] || 0) + (b[i + 64] || 0)) * 0.5 * 255);
        p.audioBands.spectrum?.set(new Uint8Array(spectrum));
        draw(now, dt, cfg, on, p);
        frame = requestAnimationFrame(tick);
        return;
      }

      // Pulse -> Folia's audio inputs (0..255, like its analyser output).
      energy = Math.min(255, energy) * Math.exp(-dt * 4.2);
      const breath = p.playing ? 38 + Math.sin(now / 700) * 10 : 12 + Math.sin(now / 2000) * 8;
      const level = Math.min(255, breath + energy);
      p.audioPower.set(level);
      p.audioBands.bass.set(Math.min(255, level * 1.1));
      p.audioBands.lowMid.set(level * 0.9);
      p.audioBands.mid.set(level * 0.75 + Math.sin(now / 310) * 8);
      p.audioBands.vocal.set(Math.min(255, level * 0.95 + energy * 0.2));
      p.audioBands.treble.set(level * 0.55 + Math.sin(now / 190) * 10);
      for (let i = 0; i < spectrum.length; i += 1) {
        const k = i / (spectrum.length - 1);
        const wave = Math.sin(now / 260 + k * 9) * 0.12 + Math.sin(now / 130 + k * 23) * 0.06;
        spectrum[i] = Math.max(0, Math.min(255, level * (Math.exp(-k * 2.2) + 0.15 + wave) * (0.8 + Math.random() * 0.25)));
      }
      p.audioBands.spectrum?.set(new Uint8Array(spectrum));
      draw(now, dt, cfg, on, p);
      frame = requestAnimationFrame(tick);
    };

    const draw = (now: number, dt: number, cfg: (typeof FLAIR)[Flair], on: boolean, p: Props) => {
      ctx.clearRect(0, 0, W, H);
      if (on) {
        while (motes.length < cfg.motes) motes.push({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 2, v: 0.008 + Math.random() * 0.03, p: Math.random() * 6 });
        motes.length = Math.min(motes.length, cfg.motes);
        ctx.globalCompositeOperation = 'lighter';
        const lift = 1 + energy / 60;
        for (const m of motes) {
          m.y -= m.v * dt * lift; m.p += dt * 1.6;
          if (m.y < -0.02) { m.y = 1.02; m.x = Math.random(); }
          ctx.globalAlpha = (0.12 + 0.22 * (0.5 + 0.5 * Math.sin(m.p))) * Math.min(1.6, 0.8 + energy / 160);
          ctx.fillStyle = p.accent;
          ctx.beginPath(); ctx.arc(m.x * W, m.y * H, m.r, 0, Math.PI * 2); ctx.fill();
        }
        streaks = streaks.filter((s) => (s.life += dt) < s.max);
        for (const s of streaks) {
          const k = s.life / s.max;
          const g = ctx.createLinearGradient(0, 0, W, 0);
          g.addColorStop(Math.max(0, k - 0.25), 'rgba(0,0,0,0)');
          g.addColorStop(k, s.color);
          g.addColorStop(Math.min(1, k + 0.02), 'rgba(0,0,0,0)');
          ctx.globalAlpha = 0.45 * (1 - k);
          ctx.strokeStyle = g; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(0, s.y - s.tilt * W / 2); ctx.lineTo(W, s.y + s.tilt * W / 2); ctx.stroke();
        }
        rings = rings.filter((r) => (r.life += dt) < r.max);
        for (const r of rings) {
          if (r.life < 0) continue;
          const k = r.life / r.max;
          ctx.globalAlpha = 0.55 * (1 - k);
          ctx.strokeStyle = r.color; ctx.lineWidth = 2 * (1 - k) + 0.5;
          ctx.beginPath(); ctx.arc(r.x, r.y, r.r + k * Math.min(W, H) * 0.35, 0, Math.PI * 2); ctx.stroke();
        }
        sparks = sparks.filter((s) => (s.life += dt) < s.max);
        for (const s of sparks) {
          s.vy += 260 * dt; s.vx *= 0.985; s.x += s.vx * dt; s.y += s.vy * dt;
          const k = 1 - s.life / s.max;
          ctx.globalAlpha = k;
          ctx.fillStyle = s.color;
          ctx.beginPath(); ctx.arc(s.x, s.y, s.size * (0.4 + k), 0, Math.PI * 2); ctx.fill();
        }
        // Edge glow that breathes with the pulse.
        const glow = Math.min(0.35, energy / 600);
        if (glow > 0.01) {
          const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
          vg.addColorStop(0, 'rgba(0,0,0,0)');
          vg.addColorStop(1, p.accent);
          ctx.globalAlpha = glow;
          ctx.fillStyle = vg;
          ctx.fillRect(0, 0, W, H);
        }
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      } else {
        sparks = []; rings = []; streaks = [];
      }
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', resize); };
  }, []);

  return <canvas ref={canvasRef} className="ls-fx" aria-hidden="true" />;
};

export default FxOverlay;
