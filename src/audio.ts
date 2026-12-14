/** Minimal sine-based sound, quantised to a 72 BPM pulse (1 beat = 1 in-game hour). */
const SCALE = [0, 2, 4, 7, 9, 12, 14]; // major pentatonic-ish, one pitch per line
const BEAT = 60 / 72;

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  muted = false;
  private lastBlip = 0;

  /** Must be called from a user gesture. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.18;
    this.master.connect(this.ctx.destination);
  }

  private lastCoin = 0;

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
    [261.63, 329.63, 392, 523.25].forEach((f, i) => this.tone(f, at + i * 0.04, 1.6, 0.3));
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
    this.tone(1318.5, t, 0.09, 0.12, 'triangle');
    this.tone(1975.5, t + 0.06, 0.22, 0.1, 'triangle');
  }

  /** Something was built: a soft thump and a rising pair. */
  build(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.02;
    this.noise(t, 0.18, 0.5, 500);
    this.tone(392, t + 0.05, 0.3, 0.25, 'triangle');
    this.tone(587.33, t + 0.13, 0.45, 0.22, 'triangle');
  }

  /** A goal reached: a quick major arpeggio ending on a held chord. */
  fanfare(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.03;
    [523.25, 659.25, 783.99].forEach((f, i) => this.tone(f, t + i * 0.09, 0.3, 0.28, 'triangle'));
    [523.25, 659.25, 783.99, 1046.5].forEach((f) => this.tone(f, t + 0.3, 1.4, 0.16, 'sine'));
    this.tone(1046.5, t + 0.3, 0.9, 0.1, 'triangle');
  }

  gameOver(): void {
    if (!this.ctx) return;
    const at = this.ctx.currentTime + 0.05;
    [220, 207.65, 196].forEach((f, i) => this.tone(f, at + i * 0.35, 1.2, 0.35));
  }
}
