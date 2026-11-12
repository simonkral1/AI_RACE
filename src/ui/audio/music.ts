/**
 * Generative ambient score for the situation room, built on the Web Audio API.
 * No samples: pads, sparse melodic fragments, a sub pulse and filtered noise are
 * synthesised and scheduled ahead on the audio clock (look-ahead scheduler).
 * The timer below only pumps the scheduler; it never times a note.
 */

export type Mood = 'calm' | 'tension' | 'crisis' | 'launch' | 'victory' | 'defeat';

export interface Music {
  start(): void;
  stop(): void;
  setMood(mood: Mood): void;
  setIntensity(v: number): void;
  setVolume(v: number): void;
  dispose(): void;
}

interface MoodSpec {
  root: number; // MIDI note of the tonic (pad register)
  scale: number[]; // semitones for melody
  chords: number[][]; // pad voicings in semitones above root
  chordLen: [number, number]; // seconds
  padGain: number;
  cutoff: number;
  pulseGain: number;
  pulseBpm: number;
  noiseGain: number;
  melGain: number;
  melGap: [number, number]; // seconds between phrases
  feedback: number;
}

const MOODS: Record<Mood, MoodSpec> = {
  calm: {
    root: 45, scale: [0, 2, 3, 7, 9, 12],
    chords: [[0, 7, 14, 15], [-4, 3, 10, 14], [-2, 5, 12, 16], [0, 7, 12, 19]],
    chordLen: [11, 16], padGain: 0.5, cutoff: 900, pulseGain: 0, pulseBpm: 48,
    noiseGain: 0.03, melGain: 0.35, melGap: [5, 11], feedback: 0.5,
  },
  tension: {
    root: 43, scale: [0, 1, 3, 5, 7, 8, 10], // phrygian
    chords: [[0, 7, 13, 15], [0, 6, 12, 15], [-2, 5, 12, 13], [0, 7, 10, 13]],
    chordLen: [8, 12], padGain: 0.5, cutoff: 650, pulseGain: 0.5, pulseBpm: 56,
    noiseGain: 0.05, melGain: 0.28, melGap: [4, 8], feedback: 0.55,
  },
  crisis: {
    root: 41, scale: [0, 1, 3, 6, 7, 10], // locrian-ish, tritone
    chords: [[0, 6, 12, 13], [0, 1, 7, 13], [0, 6, 7, 18], [-1, 6, 13, 18]],
    chordLen: [5, 8], padGain: 0.55, cutoff: 1300, pulseGain: 0.85, pulseBpm: 84,
    noiseGain: 0.1, melGain: 0.3, melGap: [2.5, 5], feedback: 0.6,
  },
  launch: {
    root: 45, scale: [0, 2, 7, 9, 12, 14, 19], // open fifths, rising
    chords: [[0, 7, 12, 17], [0, 7, 12, 19], [2, 7, 14, 19]], // sus4 / sus2
    chordLen: [9, 12], padGain: 0.6, cutoff: 1600, pulseGain: 0.4, pulseBpm: 60,
    noiseGain: 0.06, melGain: 0.3, melGap: [3.5, 6], feedback: 0.6,
  },
  victory: {
    root: 48, scale: [0, 2, 4, 7, 9, 12], // major
    chords: [[0, 7, 12, 16], [5, 12, 17, 21], [7, 14, 19, 23], [0, 7, 16, 19]],
    chordLen: [5, 6], padGain: 0.6, cutoff: 1800, pulseGain: 0, pulseBpm: 60,
    noiseGain: 0.02, melGain: 0.45, melGap: [1.5, 2.5], feedback: 0.55,
  },
  defeat: {
    root: 38, scale: [0, 3, 5, 6, 10], // minor with flat five, unresolved
    chords: [[0, 7, 10, 15], [-2, 5, 13, 15], [0, 6, 10, 13]],
    chordLen: [7, 9], padGain: 0.5, cutoff: 420, pulseGain: 0.2, pulseBpm: 40,
    noiseGain: 0.05, melGain: 0.25, melGap: [4, 7], feedback: 0.6,
  },
};

const PHRASES: number[][] = [ // scale degree indices, -1 = rest
  [0, 2, 1], [3, 2, 0], [1, 3, 4, 3], [4, -1, 2], [0, 1, 2, 4], [5, 3, 2], [2, 0, -1, 1],
];

const LOOKAHEAD = 4; // seconds scheduled ahead
const PUMP_MS = 200;
const FADE_TC = 2.5; // cross-fade time constant, ~7s to settle
const CODA_LEN = 16;

const mtof = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

export const createMusic = (ctx: AudioContext, destination: AudioNode): Music => {
  let seed = (Math.floor(Math.random() * 0x7fffffff) ^ 0x9e3779b9) >>> 0;
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (a: number, b: number): number => a + (b - a) * rnd();
  const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length) % a.length];

  let master!: GainNode, padBus!: GainNode, melBus!: GainNode, pulseBus!: GainNode, noiseBus!: GainNode;
  let padFilter!: BiquadFilterNode, noiseFilter!: BiquadFilterNode, fbGain!: GainNode;
  let noiseBuf!: AudioBuffer;
  let built = false;
  let running = false;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let mood: Mood = 'calm';
  let intensity = 0;
  let volume = 0.6;
  let tChord = 0, tMel = 0, tPulse = 0, tNoise = 0;
  let chordIdx = 0;
  let codaEnd = 0;
  let codaAfter: 'calm' | 'stop' | null = null;
  let held: AudioScheduledSourceNode[] = [];

  const safe = (fn: () => void): void => { try { fn(); } catch { /* audio must never break the game */ } };

  const build = (): void => {
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(destination);
    padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.Q.value = 0.7;
    padBus = ctx.createGain();
    melBus = ctx.createGain();
    pulseBus = ctx.createGain();
    noiseBus = ctx.createGain();
    padBus.connect(padFilter);
    padFilter.connect(master);
    melBus.connect(master);
    pulseBus.connect(master);
    noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.value = 700;
    noiseFilter.Q.value = 0.6;
    noiseBus.connect(noiseFilter);
    noiseFilter.connect(master);
    // feedback delay space
    const send = ctx.createGain();
    send.gain.value = 0.5;
    const delay = ctx.createDelay(4);
    delay.delayTime.value = 0.62;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1800;
    fbGain = ctx.createGain();
    fbGain.gain.value = 0.5;
    const wet = ctx.createGain();
    wet.gain.value = 0.7;
    padFilter.connect(send);
    melBus.connect(send);
    send.connect(delay);
    delay.connect(damp);
    damp.connect(fbGain);
    fbGain.connect(delay);
    damp.connect(wet);
    wet.connect(master);
    // noise buffer
    const len = Math.max(1, Math.floor((ctx.sampleRate || 44100) * 2));
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate || 44100);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1;
    built = true;
  };

  const spec = (): MoodSpec => MOODS[mood];

  /** Ramp the standing levels toward the current mood; this is the cross-fade. */
  const applyLevels = (): void => {
    if (!built) return;
    const s = spec();
    const now = ctx.currentTime;
    const k = 0.75 + 0.5 * intensity;
    padBus.gain.setTargetAtTime(s.padGain, now, FADE_TC);
    padFilter.frequency.setTargetAtTime(s.cutoff * k, now, FADE_TC);
    melBus.gain.setTargetAtTime(s.melGain, now, FADE_TC);
    pulseBus.gain.setTargetAtTime(s.pulseGain * (0.6 + 0.8 * intensity), now, FADE_TC);
    noiseBus.gain.setTargetAtTime(s.noiseGain * (0.6 + 0.8 * intensity), now, FADE_TC);
    fbGain.gain.setTargetAtTime(s.feedback, now, FADE_TC);
  };

  const applyVolume = (): void => {
    if (!built) return;
    master.gain.setTargetAtTime(running ? volume * 0.5 : 0, ctx.currentTime, running ? 1.5 : 0.8);
  };

  const track = (n: AudioScheduledSourceNode): void => {
    held.push(n);
    n.onended = () => { held = held.filter((x) => x !== n); };
  };

  const padVoice = (t: number, midi: number, dur: number): void => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.16, t + dur * 0.35);
    g.gain.linearRampToValueAtTime(0.0001, t + dur + 5);
    g.connect(padBus);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = between(0.05, 0.14);
    const lg = ctx.createGain();
    lg.gain.value = 4; // cents of slow drift
    lfo.connect(lg);
    for (const det of [-9, 8]) {
      const o = ctx.createOscillator();
      o.type = rnd() > 0.5 ? 'sawtooth' : 'triangle';
      o.frequency.value = mtof(midi);
      o.detune.value = det;
      lg.connect(o.detune);
      o.connect(g);
      o.start(t);
      o.stop(t + dur + 5.2);
      track(o);
    }
    lfo.start(t);
    lfo.stop(t + dur + 5.2);
    track(lfo);
  };

  const pluck = (t: number, midi: number, vel: number): void => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    g.connect(melBus);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = mtof(midi);
    const o2 = ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.value = mtof(midi + 12);
    const g2 = ctx.createGain();
    g2.gain.value = 0.15;
    o2.connect(g2);
    g2.connect(g);
    o.connect(g);
    for (const x of [o, o2]) { x.start(t); x.stop(t + 3.3); track(x); }
  };

  const thump = (t: number, midi: number, vel: number): void => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    g.connect(pulseBus);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(mtof(midi) * 1.5, t);
    o.frequency.exponentialRampToValueAtTime(mtof(midi), t + 0.12);
    o.connect(g);
    o.start(t);
    o.stop(t + 1);
    track(o);
  };

  const noiseSwell = (t: number, dur: number): void => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(1, t + dur * 0.5);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    g.connect(noiseBus);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    src.connect(g);
    noiseFilter.frequency.setTargetAtTime(between(300, 1600) * (0.7 + intensity), t, 1);
    src.start(t);
    src.stop(t + dur + 0.1);
    track(src);
  };

  const scheduleChord = (t: number): number => {
    const s = spec();
    chordIdx = (chordIdx + 1 + Math.floor(rnd() * (s.chords.length - 1))) % s.chords.length;
    const dur = between(s.chordLen[0], s.chordLen[1]);
    for (const iv of s.chords[chordIdx]) padVoice(t + between(0, 1.2), s.root + iv, dur);
    padVoice(t, s.root - 12, dur); // root anchor
    return t + dur * 0.85;
  };

  const schedulePhrase = (t: number): number => {
    const s = spec();
    const phrase = pick(PHRASES);
    const oct = rnd() > 0.7 ? 24 : 12;
    const step = between(0.9, 1.7) * (mood === 'crisis' ? 0.6 : 1);
    let at = t;
    for (const deg of phrase) {
      if (deg >= 0) pluck(at, s.root + oct + s.scale[deg % s.scale.length], between(0.08, 0.16));
      at += step;
    }
    return at + between(s.melGap[0], s.melGap[1]);
  };

  const stop = (): void => {
    if (!running) return;
    running = false;
    safe(() => {
      if (timer !== null) clearInterval(timer);
      timer = null;
      applyVolume();
      const old = held;
      held = [];
      const t = ctx.currentTime + 4;
      for (const n of old) safe(() => n.stop(t));
    });
  };

  const setMood = (m: Mood): void => {
    if (!MOODS[m]) return;
    safe(() => {
      if (m === mood && !codaAfter) return;
      mood = m;
      chordIdx = 0;
      codaAfter = null;
      if (m === 'victory' || m === 'defeat') {
        codaEnd = ctx.currentTime + CODA_LEN;
        codaAfter = m === 'victory' ? 'calm' : 'stop';
      }
      if (built) {
        // new harmony arrives soon; ringing notes are never cut
        tChord = Math.min(tChord, ctx.currentTime + 2);
        tMel = Math.max(tMel, ctx.currentTime + 1.5);
        applyLevels();
      }
    });
  };

  const pump = (): void => {
    if (!running || disposed) return;
    safe(() => {
      const now = ctx.currentTime;
      const horizon = now + LOOKAHEAD;
      if (codaAfter && now >= codaEnd) {
        const next = codaAfter;
        codaAfter = null;
        if (next === 'stop') { stop(); return; }
        setMood('calm');
      }
      const s = spec();
      if (tChord < now) tChord = now + 0.1;
      while (tChord < horizon) tChord = scheduleChord(tChord);
      if (tMel < now) tMel = now + between(1, 3);
      while (tMel < horizon) tMel = schedulePhrase(tMel);
      if (tNoise < now) tNoise = now + 1;
      while (tNoise < horizon) {
        const d = between(5, 10);
        noiseSwell(tNoise, d);
        tNoise += d * 0.7;
      }
      if (s.pulseGain > 0) {
        const beat = 60 / (s.pulseBpm * (0.9 + 0.3 * intensity));
        if (tPulse < now) tPulse = now + 0.2;
        while (tPulse < horizon) {
          thump(tPulse, s.root - 12, 0.5);
          if (mood === 'crisis') thump(tPulse + beat * 0.75, s.root - 11, 0.25);
          tPulse += beat * (mood === 'crisis' ? 1 : 2);
        }
      } else {
        tPulse = horizon;
      }
    });
  };

  const start = (): void => {
    if (running || disposed) return;
    safe(() => {
      if (!built) build();
      running = true;
      tChord = tMel = tPulse = tNoise = 0;
      applyLevels();
      applyVolume();
      if (ctx.state === 'suspended') void ctx.resume?.()?.catch?.(() => undefined);
      pump();
      timer = setInterval(pump, PUMP_MS);
    });
  };

  return {
    start,
    stop,
    setMood,
    setIntensity(v: number): void {
      intensity = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
      safe(applyLevels);
    },
    setVolume(v: number): void {
      volume = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
      safe(applyVolume);
    },
    dispose(): void {
      stop();
      disposed = true;
      safe(() => master?.disconnect());
    },
  };
};
