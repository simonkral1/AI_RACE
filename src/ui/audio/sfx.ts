// Sound palette. Everything is synthesised: sine/triangle voices, low-passed noise, short envelopes and a small
// feedback-delay "room". Style: restrained, low, slightly tense situation-room UI. No harsh highs.
import { getAudioContext, getSfxBus, isAudioEnabled } from './core.js';

export type CueName =
  | 'click' | 'tab' | 'orderSent' | 'replyReceived' | 'advance' | 'quarterResolved' | 'factionMessage'
  | 'agreementAccepted' | 'agreementDeclined' | 'researchChosen' | 'researchComplete' | 'milestone'
  | 'trainingStart' | 'event' | 'warning' | 'launchWindow' | 'launchSuccess' | 'containedFailure'
  | 'catastrophe' | 'victory' | 'defeat' | 'error' | 'save' | 'load';

interface ToneOpts {
  freq: number;
  to?: number;            // glide target
  type?: OscillatorType;
  at?: number;            // offset from cue start, seconds
  dur: number;
  gain?: number;
  attack?: number;
  cutoff?: number;        // low-pass, keeps highs soft
  send?: number;          // reverb send 0..1
}

const MAX_CUTOFF = 3200;
const FREQ_CEIL = 2400;

interface Room { input: GainNode }
const rooms = new WeakMap<AudioContext, Room>();
const noises = new WeakMap<AudioContext, AudioBuffer>();

/** Small reverb stand-in: two filtered feedback delays into the sfx bus. No convolution, no impulse files. */
const getRoom = (ctx: AudioContext, bus: AudioNode): Room => {
  let room = rooms.get(ctx);
  if (room) return room;
  const input = ctx.createGain();
  input.gain.value = 1;
  for (const [time, fb] of [[0.083, 0.38], [0.137, 0.3]] as const) {
    const delay = ctx.createDelay(0.5);
    delay.delayTime.value = time;
    const feedback = ctx.createGain();
    feedback.gain.value = fb;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1400;
    const wet = ctx.createGain();
    wet.gain.value = 0.32;
    input.connect(delay);
    delay.connect(damp);
    damp.connect(feedback);
    feedback.connect(delay);
    damp.connect(wet);
    wet.connect(bus);
  }
  room = { input };
  rooms.set(ctx, room);
  return room;
};

const getNoise = (ctx: AudioContext): AudioBuffer => {
  let buf = noises.get(ctx);
  if (buf) return buf;
  const len = Math.max(1, Math.floor(ctx.sampleRate * 1.5));
  buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) { // brown-ish noise: warm, no hiss
    last = (last + (Math.random() * 2 - 1) * 0.08) / 1.02;
    data[i] = last * 3;
  }
  noises.set(ctx, buf);
  return buf;
};

interface Out { ctx: AudioContext; bus: AudioNode; room: Room; t: number }

const tone = (o: Out, p: ToneOpts): void => {
  const { ctx, bus, room } = o;
  const start = o.t + (p.at ?? 0);
  const peak = p.gain ?? 0.2;
  const attack = p.attack ?? 0.008;
  const osc = ctx.createOscillator();
  osc.type = p.type ?? 'sine';
  osc.frequency.setValueAtTime(Math.min(p.freq, FREQ_CEIL), start);
  if (p.to !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, Math.min(p.to, FREQ_CEIL)), start + p.dur);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(p.cutoff ?? 1800, MAX_CUTOFF);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, start);
  env.gain.linearRampToValueAtTime(peak, start + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, start + p.dur);
  osc.connect(lp);
  lp.connect(env);
  env.connect(bus);
  if (p.send) {
    const s = ctx.createGain();
    s.gain.value = p.send;
    env.connect(s);
    s.connect(room.input);
  }
  osc.start(start);
  osc.stop(start + p.dur + 0.05);
};

const noise = (o: Out, p: { at?: number; dur: number; gain?: number; from: number; to?: number; q?: number; attack?: number; send?: number }): void => {
  const { ctx, bus, room } = o;
  const start = o.t + (p.at ?? 0);
  const src = ctx.createBufferSource();
  src.buffer = getNoise(ctx);
  src.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = p.q ?? 0.9;
  bp.frequency.setValueAtTime(Math.min(p.from, MAX_CUTOFF), start);
  if (p.to !== undefined) bp.frequency.exponentialRampToValueAtTime(Math.min(Math.max(p.to, 40), MAX_CUTOFF), start + p.dur);
  const env = ctx.createGain();
  const peak = p.gain ?? 0.12;
  env.gain.setValueAtTime(0.0001, start);
  env.gain.linearRampToValueAtTime(peak, start + (p.attack ?? 0.02));
  env.gain.exponentialRampToValueAtTime(0.0001, start + p.dur);
  src.connect(bp);
  bp.connect(env);
  env.connect(bus);
  if (p.send) {
    const s = ctx.createGain();
    s.gain.value = p.send;
    env.connect(s);
    s.connect(room.input);
  }
  src.start(start);
  src.stop(start + p.dur + 0.05);
};

// Pitch set: D minor-ish, low register. Hz.
const D2 = 73.4, A2 = 110, D3 = 146.8, F3 = 174.6, A3 = 220, C4 = 261.6, D4 = 293.7, F4 = 349.2, A4 = 440, D5 = 587.3;

export const CUES: Record<CueName, (o: Out) => void> = {
  click: (o) => { tone(o, { freq: 520, to: 380, dur: 0.05, gain: 0.07, attack: 0.002, cutoff: 1500 }); },
  tab: (o) => { tone(o, { freq: 330, to: 290, dur: 0.07, gain: 0.08, attack: 0.003, cutoff: 1200 }); noise(o, { dur: 0.04, gain: 0.03, from: 900, attack: 0.002 }); },
  orderSent: (o) => {
    tone(o, { freq: D3, dur: 0.16, gain: 0.14, type: 'triangle', cutoff: 1100, send: 0.3 });
    tone(o, { freq: A3, at: 0.07, dur: 0.22, gain: 0.12, cutoff: 1300, send: 0.4 });
  },
  replyReceived: (o) => {
    tone(o, { freq: A3, dur: 0.14, gain: 0.1, cutoff: 1400, send: 0.3 });
    tone(o, { freq: F3, at: 0.09, dur: 0.24, gain: 0.1, cutoff: 1200, send: 0.4 });
  },
  advance: (o) => {
    noise(o, { dur: 0.75, gain: 0.1, from: 150, to: 1600, q: 1.2, attack: 0.3, send: 0.3 });
    tone(o, { freq: D2, to: D3 * 2, dur: 0.75, gain: 0.14, type: 'triangle', attack: 0.25, cutoff: 900, send: 0.3 });
  },
  quarterResolved: (o) => {
    tone(o, { freq: D3, dur: 0.6, gain: 0.13, type: 'triangle', cutoff: 1000, send: 0.5 });
    tone(o, { freq: A3, at: 0.02, dur: 0.6, gain: 0.08, cutoff: 1100, send: 0.5 });
    tone(o, { freq: F4, at: 0.02, dur: 0.5, gain: 0.05, cutoff: 1300, send: 0.5 });
  },
  factionMessage: (o) => {
    tone(o, { freq: D4, dur: 0.12, gain: 0.09, cutoff: 1500, send: 0.4 });
    tone(o, { freq: A4, at: 0.11, dur: 0.3, gain: 0.07, cutoff: 1600, send: 0.5 });
  },
  agreementAccepted: (o) => {
    tone(o, { freq: D3, dur: 0.3, gain: 0.12, type: 'triangle', cutoff: 1100, send: 0.4 });
    tone(o, { freq: A3, at: 0.1, dur: 0.35, gain: 0.1, cutoff: 1200, send: 0.4 });
    tone(o, { freq: D4, at: 0.2, dur: 0.5, gain: 0.09, cutoff: 1400, send: 0.5 });
  },
  agreementDeclined: (o) => {
    tone(o, { freq: A3, to: F3 * 0.9, dur: 0.3, gain: 0.11, type: 'triangle', cutoff: 900, send: 0.3 });
    tone(o, { freq: D3, at: 0.14, to: D3 * 0.85, dur: 0.4, gain: 0.1, cutoff: 800, send: 0.3 });
  },
  researchChosen: (o) => {
    tone(o, { freq: A3, dur: 0.14, gain: 0.1, cutoff: 1500, send: 0.4 });
    tone(o, { freq: D4, at: 0.08, dur: 0.3, gain: 0.09, cutoff: 1500, send: 0.5 });
  },
  researchComplete: (o) => {
    for (const [i, f] of [D3, A3, D4, F4].entries()) tone(o, { freq: f, at: i * 0.09, dur: 0.5, gain: 0.08, cutoff: 1500, send: 0.6 });
  },
  milestone: (o) => {
    tone(o, { freq: D2, dur: 1.0, gain: 0.16, type: 'triangle', cutoff: 700, send: 0.4 });
    for (const [i, f] of [D3, A3, D4, A4].entries()) tone(o, { freq: f, at: 0.1 + i * 0.12, dur: 0.8, gain: 0.07, cutoff: 1500, send: 0.7 });
  },
  trainingStart: (o) => {
    tone(o, { freq: D2 * 0.75, to: D2 * 1.5, dur: 1.0, gain: 0.16, type: 'triangle', attack: 0.4, cutoff: 500, send: 0.3 });
    noise(o, { dur: 1.0, gain: 0.05, from: 120, to: 300, attack: 0.5 });
  },
  event: (o) => {
    tone(o, { freq: A3, dur: 0.5, gain: 0.1, cutoff: 1300, send: 0.6 });
    tone(o, { freq: A3 * 1.0595, at: 0.12, dur: 0.5, gain: 0.08, cutoff: 1300, send: 0.6 }); // minor second: unease
  },
  warning: (o) => {
    for (const at of [0, 0.22]) tone(o, { freq: A3 * 0.75, at, dur: 0.16, gain: 0.13, type: 'triangle', cutoff: 1000, send: 0.3 });
    tone(o, { freq: D3, at: 0.44, dur: 0.4, gain: 0.11, type: 'triangle', cutoff: 800, send: 0.4 });
  },
  launchWindow: (o) => {
    tone(o, { freq: D2, dur: 2.4, gain: 0.17, type: 'triangle', attack: 0.5, cutoff: 600, send: 0.5 });
    tone(o, { freq: D2 * 1.0595, at: 0.3, dur: 2.1, gain: 0.1, attack: 0.5, cutoff: 600, send: 0.5 });
    for (const at of [0.8, 1.5]) tone(o, { freq: A2, at, dur: 0.5, gain: 0.09, cutoff: 700, send: 0.6 });
    noise(o, { dur: 2.2, gain: 0.04, from: 200, to: 500, attack: 1.0 });
  },
  launchSuccess: (o) => {
    noise(o, { dur: 1.6, gain: 0.08, from: 200, to: 1800, q: 1, attack: 0.9, send: 0.4 });
    tone(o, { freq: D2, to: D3, dur: 1.4, gain: 0.15, type: 'triangle', attack: 0.6, cutoff: 800, send: 0.4 });
    for (const [i, f] of [D3, A3, D4, F4, A4, D5].entries()) tone(o, { freq: f, at: 1.2 + i * 0.12, dur: 1.4, gain: 0.07, cutoff: 1800, send: 0.7 });
  },
  containedFailure: (o) => {
    tone(o, { freq: D3, to: D3 * 0.7, dur: 0.9, gain: 0.14, type: 'triangle', cutoff: 800, send: 0.4 });
    tone(o, { freq: A2, at: 0.35, dur: 0.7, gain: 0.1, cutoff: 700, send: 0.5 });
    noise(o, { dur: 0.4, gain: 0.05, from: 600, to: 200 });
  },
  catastrophe: (o) => {
    tone(o, { freq: D2, to: D2 * 0.5, dur: 3.0, gain: 0.2, type: 'sawtooth', attack: 0.05, cutoff: 360, send: 0.5 });
    tone(o, { freq: D2 * 1.0595, to: D2 * 0.55, dur: 3.0, gain: 0.12, type: 'sawtooth', cutoff: 320, send: 0.5 });
    noise(o, { dur: 2.6, gain: 0.1, from: 500, to: 70, q: 0.7, attack: 0.05, send: 0.4 });
  },
  victory: (o) => {
    for (const [i, f] of [D3, A3, D4, F4, A4].entries()) tone(o, { freq: f, at: i * 0.2, dur: 2.0, gain: 0.08, cutoff: 1700, send: 0.7 });
    tone(o, { freq: D2, dur: 3.0, gain: 0.15, type: 'triangle', cutoff: 600, send: 0.5 });
  },
  defeat: (o) => {
    for (const [i, f] of [A3, F3, D3, A2].entries()) tone(o, { freq: f, at: i * 0.3, dur: 1.4, gain: 0.09, type: 'triangle', cutoff: 900, send: 0.7 });
    tone(o, { freq: D2 * 0.75, at: 0.8, dur: 2.6, gain: 0.14, cutoff: 400, send: 0.4 });
  },
  error: (o) => {
    tone(o, { freq: C4, dur: 0.12, gain: 0.1, type: 'triangle', cutoff: 1000 });
    tone(o, { freq: C4 * 0.89, at: 0.12, dur: 0.22, gain: 0.1, type: 'triangle', cutoff: 900, send: 0.2 });
  },
  save: (o) => { tone(o, { freq: A3, dur: 0.1, gain: 0.08, cutoff: 1400 }); tone(o, { freq: D4, at: 0.08, dur: 0.2, gain: 0.08, cutoff: 1400, send: 0.3 }); },
  load: (o) => { tone(o, { freq: D4, dur: 0.1, gain: 0.08, cutoff: 1400 }); tone(o, { freq: A3, at: 0.08, dur: 0.2, gain: 0.08, cutoff: 1400, send: 0.3 }); },
};

export const CUE_NAMES = Object.keys(CUES) as CueName[];

const lastPlayed = new Map<CueName, number>();
const LONG_CUES = new Set<CueName>(['advance', 'event', 'victory', 'defeat', 'catastrophe', 'launchWindow', 'launchSuccess']);

/** Build one cue into the sfx bus. Never throws; silently does nothing when audio is off or unavailable. */
export const playCue = (name: CueName): void => {
  try {
    if (!isAudioEnabled()) return;
    const ctx = getAudioContext();
    const bus = getSfxBus();
    if (!ctx || !bus) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Collapse double-fires (a click and the legacy turnFlow call, or an outcome seen by two paths).
    if (now - (lastPlayed.get(name) ?? -1e9) < (LONG_CUES.has(name) ? 1500 : 45)) return;
    lastPlayed.set(name, now);
    CUES[name]({ ctx, bus, room: getRoom(ctx, bus), t: ctx.currentTime + 0.01 });
  } catch { /* sound must never break the game */ }
};

/** Test hook: build a cue against a given context, ignoring settings and throttling. */
export const buildCueForTests = (name: CueName, ctx: AudioContext, bus: AudioNode): void => {
  CUES[name]({ ctx, bus, room: getRoom(ctx, bus), t: ctx.currentTime });
};
