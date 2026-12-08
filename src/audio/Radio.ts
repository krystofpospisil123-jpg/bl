// Car radio: three stations of synthesized music (Web Audio, no recordings, no licences):
//  Blansko FM – cheerful pop (I–V–vi–IV), Rádio Kras – rock with power chords,
//  Noční Jazz – laid-back swing with seventh chords and brushes. B switches stations.
// Plays only while you sit in a car; the volume drops a little at high revs.

export const STATIONS = ['Vypnuto', 'Blansko FM', 'Rádio Kras', 'Noční Jazz'] as const;

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

interface Style {
  bpm: number;
  swing: number;
  /** Chords as MIDI root + intervals, one per bar. */
  chords: number[][];
  bass: (bar: number, step: number, root: number) => number | null;
  lead: (bar: number, step: number, chord: number[]) => number | null;
  kick: (step: number) => boolean;
  snare: (step: number) => boolean;
  hat: (step: number) => number;
  pad: OscillatorType;
  leadWave: OscillatorType;
  dist: boolean;
}

const STYLES: Record<number, Style> = {
  1: {
    bpm: 112, swing: 0, pad: 'triangle', leadWave: 'square', dist: false,
    chords: [[60, 64, 67], [55, 59, 62], [57, 60, 64], [53, 57, 60]],
    bass: (_b, s, r) => (s % 4 === 0 || s === 6 || s === 14 ? r - 24 : null),
    lead: (b, s, c) => (s % 2 === 0 && ((b * 7 + s * 3) % 5) < 3 ? c[(s / 2 + b) % 3] + 12 : null),
    kick: (s) => s % 4 === 0,
    snare: (s) => s % 8 === 4,
    hat: (s) => (s % 2 === 0 ? 0.05 : 0.025),
  },
  2: {
    bpm: 132, swing: 0, pad: 'sawtooth', leadWave: 'sawtooth', dist: true,
    chords: [[52, 59, 64], [52, 59, 64], [55, 62, 67], [57, 64, 69]],
    bass: (_b, s, r) => (s % 2 === 0 ? r - 12 : null),
    lead: (b, s, c) => (b % 2 === 1 && s % 4 === 2 ? c[(s / 4) % 3] + 12 : null),
    kick: (s) => s === 0 || s === 6 || s === 8 || s === 10,
    snare: (s) => s % 8 === 4,
    hat: (s) => (s % 2 === 0 ? 0.06 : 0.03),
  },
  3: {
    bpm: 92, swing: 0.33, pad: 'sine', leadWave: 'triangle', dist: false,
    chords: [[62, 65, 69, 72], [55, 59, 62, 65], [60, 64, 67, 71], [57, 60, 64, 67]],
    bass: (_b, s, r) => (s % 4 === 0 ? r - 24 + [0, 7, 12, 7][s / 4] : null),
    lead: (b, s, c) => (s % 3 === 0 && ((b * 5 + s) % 4) !== 0 ? c[(s + b) % c.length] + 12 : null),
    kick: (s) => s === 0 || s === 10,
    snare: () => false,
    hat: (s) => (s % 4 === 0 ? 0.04 : s % 4 === 3 ? 0.025 : 0),
  },
};

export class Radio {
  station = 0;
  private timer = 0;
  private step = 0;
  private out?: GainNode;
  private shaper?: WaveShaperNode;
  private on = false;

  constructor(private ctx: () => AudioContext | undefined, private master: () => AudioNode | undefined, private noise: () => AudioBuffer | undefined) {}

  get name() {
    return STATIONS[this.station];
  }

  next(): string {
    this.station = (this.station + 1) % STATIONS.length;
    this.step = 0;
    return this.name;
  }

  /** Called every frame: plays while `inCar` and a station is tuned. */
  update(inCar: boolean, muted: boolean) {
    const want = inCar && this.station > 0 && !muted;
    if (want && !this.on) {
      this.on = true;
      this.timer = window.setInterval(() => this.tick(), 60);
    } else if (!want && this.on) {
      this.on = false;
      clearInterval(this.timer);
    }
  }

  private nextTime = 0;

  /** Schedules the 16th notes of the next ~150 ms (lookahead sequencer). */
  private tick() {
    const ctx = this.ctx(), master = this.master();
    if (!ctx || !master) return;
    const st = STYLES[this.station];
    if (!st) return;
    if (!this.out) {
      this.out = ctx.createGain();
      this.out.gain.value = 0.55;
      // A small low-pass so it sounds like it comes from car speakers.
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 6500;
      this.out.connect(lp).connect(master);
      this.shaper = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) { const x = (i / 128) - 1; curve[i] = Math.tanh(x * 4); }
      this.shaper.curve = curve;
      this.shaper.connect(this.out);
    }
    const sixteenth = 60 / st.bpm / 4;
    if (this.nextTime < ctx.currentTime) this.nextTime = ctx.currentTime + 0.05;
    while (this.nextTime < ctx.currentTime + 0.15) {
      const s = this.step % 16, bar = Math.floor(this.step / 16) % st.chords.length;
      const t = this.nextTime + (s % 2 === 1 ? st.swing * sixteenth : 0);
      this.note(ctx, st, bar, s, t, sixteenth);
      this.step++;
      this.nextTime += sixteenth;
    }
  }

  private note(ctx: AudioContext, st: Style, bar: number, s: number, t: number, len: number) {
    const out = this.out!;
    const env = (g: GainNode, v: number, d: number, attack = 0.005) => {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(v, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0005, t + d);
    };
    const tone = (type: OscillatorType, freq: number, v: number, d: number, dest: AudioNode = out, attack = 0.005) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type;
      o.frequency.value = freq;
      env(g, v, d, attack);
      o.connect(g).connect(dest);
      o.start(t);
      o.stop(t + d + 0.05);
    };
    const noiseHit = (type: BiquadFilterType, f: number, v: number, d: number) => {
      const n = this.noise();
      if (!n) return;
      const src = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
      src.buffer = n;
      fl.type = type;
      fl.frequency.value = f;
      env(g, v, d, 0.002);
      src.connect(fl).connect(g).connect(out);
      src.start(t, Math.random());
      src.stop(t + d + 0.05);
    };
    const chord = st.chords[bar];
    // Drums
    if (st.kick(s)) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.setValueAtTime(130, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      env(g, 0.42, 0.2, 0.002);
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + 0.25);
    }
    if (st.snare(s)) noiseHit('bandpass', 1800, 0.18, 0.16);
    const hat = st.hat(s);
    if (hat) noiseHit('highpass', 8000, hat, 0.05);
    // Pad chord at the start of each bar (and half bar for rock).
    if (s === 0 || (st.dist && s === 8)) {
      for (const n of chord) tone(st.pad, midi(n), st.dist ? 0.03 : 0.022, len * (st.dist ? 7 : 15), st.dist ? this.shaper! : out, 0.03);
    }
    const b = st.bass(bar, s, chord[0]);
    if (b !== null) tone(st.dist ? 'square' : 'triangle', midi(b), 0.12, len * 1.6);
    const l = st.lead(bar, s, chord);
    if (l !== null) tone(st.leadWave, midi(l), st.dist ? 0.02 : 0.035, len * 1.8, st.dist ? this.shaper! : out);
  }
}
