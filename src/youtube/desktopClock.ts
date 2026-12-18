// The song clock while the YouTube Music desktop app plays.
//
// The app reports its position in whole seconds (37 while 37.6 has played), roughly once a
// second, and now and then not at all. The clock runs on its own between reports and uses them
// only to stay in line:
// - The moment a report ticks over to the next second, the true time is just past that number,
//   so that tick pins the clock to within a few hundredths of a second.
// - Differences are made up by running a little faster or slower for a moment, never by
//   jumping: Folia's lyric views wipe and re-fade their lyrics whenever time jumps (back at all,
//   or forward by more than about 0.75s), which shows as flicker.
// - Only a large difference (a seek, a new song) is taken at once.
const SEEK = 2.5; // seconds off before it counts as a seek

export class DesktopClock {
  base = 0;
  at = 0;
  rate = 1;
  playing = false;
  duration = 0;
  private lastReport: number | null = null;
  private holdUntil = 0;
  private slewUntil = 0;

  // Never past the song's end: when a song finishes and nothing follows, the clock stops there.
  now(t: number) {
    const v = this.run(t);
    return this.duration > 0 ? Math.min(v, this.duration) : v;
  }

  private run(t: number) {
    if (!this.playing) return this.base;
    // A catch-up speed only lasts until the next report is due; after that, normal speed.
    if (this.rate !== 1 && t > this.slewUntil) {
      return this.base + Math.max(0, (this.slewUntil - this.at) / 1000) * this.rate + (t - Math.max(this.at, this.slewUntil)) / 1000;
    }
    return this.base + Math.max(0, (t - this.at) / 1000) * this.rate;
  }

  private rebase(t: number) { this.base = this.now(t); this.at = Math.max(this.at, t); }

  // A seek or a new song.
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

  // Run faster (behind) or slower (ahead) for the next 1.5s to close `error` seconds.
  private steer(error: number, t: number) {
    this.rebase(t);
    if (!this.playing) { this.base += error; return; } // paused: nothing is moving, just put it right
    this.rate = Math.abs(error) < 0.03 ? 1 : Math.min(1.8, Math.max(0.5, 1 + error * 0.8));
    this.slewUntil = t + 1500;
  }

  // `live`: the report comes from the app's running time updates (not a one-off reading).
  // An exact position from the 精准时间助手 (Windows' media controls, to the millisecond). While
  // these keep coming, the app's whole-second reports are not needed and are ignored.
  private preciseUntil = 0;
  get precise() { return performance.now() < this.preciseUntil; }
  // Windows' readings wobble a little from one to the next, so they are not chased one by one
  // (that made the lyrics speed up and slow down all the time): the clock follows the middle of
  // the last few, leaves small differences alone, and closes bigger ones by running at most 10%
  // faster or slower, which the eye does not notice.
  private recent: number[] = [];
  exact(position: number, t: number, playing: boolean) {
    this.preciseUntil = t + 2500;
    if (playing !== this.playing) { this.setPlaying(playing, t); this.recent = []; }
    const error = position - this.now(t);
    if (Math.abs(error) > 1.5) { this.set(position, t); this.recent = []; return; }
    this.recent = [...this.recent.slice(-4), error];
    if (this.recent.length < 3) return;
    const sorted = [...this.recent].sort((a, b) => a - b);
    const mid = sorted[Math.floor(sorted.length / 2)];
    if (Math.abs(mid) < 0.06 || t < this.slewUntil) return;
    if (!this.playing) { this.rebase(t); this.base += mid; this.recent = []; return; }
    this.rebase(t);
    const dev = Math.sign(mid) * Math.min(0.1, Math.max(0.03, Math.abs(mid) * 0.5));
    this.rate = 1 + dev;
    this.slewUntil = t + Math.min(4000, (Math.abs(mid) / Math.abs(dev)) * 1000);
    this.recent = [];
  }

  report(position: number, t: number, live: boolean) {
    if (t < this.preciseUntil) return;
    const whole = Number.isInteger(position);
    const ticked = live && whole && this.lastReport !== null && position === this.lastReport + 1;
    this.lastReport = whole ? position : null;
    const current = this.now(t);
    if (t < this.holdUntil && Math.abs(current - position) > 1.25) return;

    if (!whole) {
      // A precise position (the app sends these after a seek).
      if (Math.abs(current - position) > SEEK) this.set(position, t);
      else if (Math.abs(current - position) > 0.05) this.steer(position - current, t);
      return;
    }
    if (!ticked) {
      // Somewhere inside second `position`.
      const middle = position + 0.5;
      if (Math.abs(current - middle) > SEEK) this.set(middle, t);
      else if (current < position - 0.25 || current > position + 1.25) this.steer(middle - current, t);
      return;
    }
    const target = position + 0.05;
    if (Math.abs(target - current) > SEEK) { this.set(target, t); return; }
    this.steer(target - current, t);
  }
}
