/** Minimal sine-based sound, quantised to a 72 BPM pulse (1 beat = 1 in-game hour). */
const SCALE = [0, 2, 4, 7, 9, 12, 14]; // major pentatonic-ish, one pitch per line
const BEAT = 60 / 72;
/**
 * Mix levels were measured by rendering each sound offline (scratch script, A-weighted 400 ms loudness):
 * peaks of about -9 dBFS for celebrations, -15 building, -20 horn, -26 coins and -37 button ticks,
 * all under the limiter; the breeze bed is about -39 dB RMS close up and -47 zoomed out, with birds
 * and crickets 14 dB or more under the cues.
 */
const MASTER = 0.22;

export class Audio {
  private ctx: BaseAudioContext | null = null;
  private master: GainNode | null = null;
  muted = false;
  private lastBlip = 0;

  /** Must be called from a user gesture. */
  unlock(): void {
    if (this.ctx) {
      if (this.live) void (this.ctx as AudioContext).resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    this.attach(new Ctor());
    this.live = true;
  }
  private live = false;

  /** Play into this context (an OfflineAudioContext when measuring levels). */
  attach(ctx: BaseAudioContext): void {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = MASTER * this.vol;
    // A gentle limiter, so sounds that land together never clip.
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -10;
    limit.knee.value = 6;
    limit.ratio.value = 8;
    limit.attack.value = 0.003;
    limit.release.value = 0.2;
    this.master.connect(limit).connect(ctx.destination);
  }

  private vol = 0.8;
  /** Player volume, 0 to 1 (settings). */
  set volume(v: number) {
    this.vol = Math.max(0, Math.min(1, v));
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(MASTER * this.vol, this.ctx.currentTime, 0.05);
  }

  private lastCoin = -1;

  private tone(freq: number, at: number, dur: number, gain: number, type: OscillatorType = 'sine'): void {
    if (!this.ctx || !this.master || this.muted) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(gain, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(this.master);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  /** Next eighth-beat boundary, so sounds fall into a gentle rhythm. */
  private quantised(): number {
    const t = this.ctx!.currentTime;
    const q = BEAT / 2;
    return Math.ceil(t / q) * q;
  }

  deliver(line: number): void {
    if (!this.ctx) return;
    const at = Math.max(this.quantised(), this.lastBlip + 0.06);
    this.lastBlip = at;
    const semis = SCALE[((line % SCALE.length) + SCALE.length) % SCALE.length];
    this.tone(523.25 * Math.pow(2, semis / 12), at, 0.35, 0.5);
  }

  station(): void {
    if (!this.ctx) return;
    const at = this.quantised();
    this.tone(392, at, 0.6, 0.35);
    this.tone(587.33, at + BEAT / 4, 0.6, 0.25);
  }

  weekEnd(): void {
    if (!this.ctx) return;
    const at = this.ctx.currentTime + 0.05;
    [261.63, 329.63, 392, 523.25].forEach((f, i) => this.tone(f, at + i * 0.04, 1.6, 0.17));
  }

  /** A short burst of filtered noise: a thump, a puff of steam. */
  private noise(at: number, dur: number, gain: number, freq: number): void {
    if (!this.ctx || !this.master || this.muted) return;
    const n = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(this.master);
    src.start(at);
  }

  /** A fare or freight payment: a light two-note coin, never more than a few a second. */
  coin(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (t - this.lastCoin < 0.12) return;
    this.lastCoin = t;
    this.tone(1318.5, t, 0.09, 0.3, 'triangle');
    this.tone(1975.5, t + 0.06, 0.22, 0.25, 'triangle');
  }

  /** Something was built: a soft thump and a rising pair. */
  build(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.02;
    this.noise(t, 0.18, 1.1, 500);
    this.tone(392, t + 0.05, 0.3, 0.55, 'triangle');
    this.tone(587.33, t + 0.13, 0.45, 0.5, 'triangle');
  }

  /** A goal reached: a quick major arpeggio ending on a held chord. */
  fanfare(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.03;
    [523.25, 659.25, 783.99].forEach((f, i) => this.tone(f, t + i * 0.09, 0.3, 0.42, 'triangle'));
    [523.25, 659.25, 783.99, 1046.5].forEach((f) => this.tone(f, t + 0.3, 1.4, 0.24, 'sine'));
    this.tone(1046.5, t + 0.3, 0.9, 0.15, 'triangle');
  }

  private lastClick = -1;
  /** A soft tick for buttons. */
  click(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (t - this.lastClick < 0.05) return;
    this.lastClick = t;
    this.tone(1760, t, 0.04, 0.2, 'triangle');
    this.noise(t, 0.025, 0.3, 2400);
  }

  private lastHorn = -1e9;
  /** A two-tone train horn as a train pulls in, at most every 25 seconds. */
  horn(): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastHorn < 25) return;
    this.lastHorn = t;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1400;
    f.connect(this.master);
    const blast = (at: number, dur: number) => {
      for (const hz of [311.13, 369.99]) {
        const o = this.ctx!.createOscillator();
        const g = this.ctx!.createGain();
        o.type = 'sawtooth';
        o.frequency.value = hz;
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(0.16, at + 0.06);
        g.gain.setValueAtTime(0.16, at + dur - 0.08);
        g.gain.linearRampToValueAtTime(0, at + dur);
        o.connect(g).connect(f);
        o.start(at);
        o.stop(at + dur + 0.05);
      }
    };
    blast(t + 0.02, 0.32);
    blast(t + 0.45, 0.7);
  }

  // ---------- ambience: wind and birds by day, crickets at night ----------
  private amb: GainNode | null = null;
  private nextCall = 0;
  /**
   * Keep the background bed going. `level` 0..1 is how close the camera is; `night` 0..1.
   * Call every frame; it is cheap when nothing needs to change.
   */
  ambience(level: number, night: number): void {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    if (!this.amb) {
      // Two seconds of brown noise, looped and low-passed: a soft breeze.
      const n = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < n; i++) {
        last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
        d[i] = last * 3.5;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 520;
      this.amb = ctx.createGain();
      this.amb.gain.value = 0;
      src.connect(f).connect(this.amb).connect(this.master);
      src.start();
    }
    const t = ctx.currentTime;
    const target = this.muted ? 0 : 0.07 + 0.13 * level;
    this.amb.gain.setTargetAtTime(target, t, 0.8);
    if (this.muted || t < this.nextCall) return;
    this.nextCall = t + 2.5 + Math.random() * 5;
    if (level < 0.25) return;
    const v = 0.035 * level;
    if (night > 0.6) {
      // Crickets: quick high pulses.
      for (let i = 0; i < 3; i++) this.tone(4400 + Math.random() * 200, t + i * 0.07, 0.04, v * 0.5);
    } else if (night < 0.3) {
      // A bird: a few quick rising chirps.
      const base = 2400 + Math.random() * 1200;
      const count = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < count; i++) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        const at = t + i * 0.13;
        o.frequency.setValueAtTime(base, at);
        o.frequency.exponentialRampToValueAtTime(base * 1.35, at + 0.07);
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(v, at + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.09);
        o.connect(g).connect(this.master);
        o.start(at);
        o.stop(at + 0.12);
      }
    }
  }

  gameOver(): void {
    if (!this.ctx) return;
    const at = this.ctx.currentTime + 0.05;
    [440, 415.3, 392].forEach((f, i) => this.tone(f, at + i * 0.35, 1.2, 0.3, 'triangle'));
  }
}
