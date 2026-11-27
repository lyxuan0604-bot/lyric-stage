// The song clock while the YouTube Music desktop app plays.
//
// The app reports its position in whole seconds (37 while 37.6 has played), roughly once a
// second, and now and then not at all. The clock runs on its own between reports and uses them
// only to stay in line:
// - The moment a report ticks over to the next second, the true time is just past that number,
//   so that tick pins the clock to within a few hundredths of a second.
// - Small differences are made up by running a little faster or slower for a moment, never by
//   jumping back: a backward jump makes Folia redraw its lyrics from scratch (a visible flicker).
// - Large differences are a seek, and are taken at once.
export class DesktopClock {
  base = 0;
  at = 0;
  rate = 1;
  playing = false;
  duration = 0;
  private lastReport: number | null = null;
  private holdUntil = 0;
  private slewUntil = 0;

  now(t: number) {
    if (!this.playing) return this.base;
    // A catch-up speed only lasts until the next report is due; after that, normal speed.
    if (this.rate !== 1 && t > this.slewUntil) {
      return this.base + Math.max(0, (this.slewUntil - this.at) / 1000) * this.rate + (t - Math.max(this.at, this.slewUntil)) / 1000;
    }
    return this.base + Math.max(0, (t - this.at) / 1000) * this.rate;
  }

  private rebase(t: number) { this.base = this.now(t); this.at = t; }

  // A seek, a new song, or the user dragging the bar.
  set(position: number, t: number) {
    this.base = Math.max(0, position); this.at = t; this.rate = 1; this.lastReport = null;
  }

  // The user moved the bar here: for a moment the app may still report where it was before.
  seekTo(position: number, t: number) {
    this.set(position, t);
    this.holdUntil = t + 1800;
  }

  setPlaying(playing: boolean, t: number) {
    if (playing === this.playing) return;
    this.rebase(t);
    this.playing = playing;
    this.rate = 1;
  }

  // `live`: the report comes from the app's running time updates (not a one-off reading).
  report(position: number, t: number, live: boolean) {
    const whole = Number.isInteger(position);
    const ticked = live && whole && this.lastReport !== null && position === this.lastReport + 1;
    this.lastReport = whole ? position : null;
    const current = this.now(t);
    if (t < this.holdUntil && Math.abs(current - position) > 1.25) return;

    if (!whole) {
      // A precise position (the app sends these after a seek).
      if (Math.abs(current - position) > 0.3) this.set(position, t);
      return;
    }
    if (!ticked) {
      // Somewhere inside second `position`: only act when clearly outside it.
      if (current < position - 0.25 || current > position + 1.25) this.set(position + (this.playing ? 0.5 : 0), t);
      return;
    }
    const target = position + 0.05;
    const error = target - current;
    if (Math.abs(error) > 1.6) { this.set(target, t); return; }
    this.rebase(t);
    if (error > 0.35) { this.base = target; this.rate = 1; return; } // behind: a small step forward is fine
    // Close: drift into line over the next second or two.
    this.rate = Math.abs(error) < 0.04 ? 1 : Math.min(1.15, Math.max(0.85, 1 + error * 0.6));
    this.slewUntil = t + 1500;
  }
}
