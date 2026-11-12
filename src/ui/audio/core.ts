// Audio core: one shared AudioContext, a master chain (gain -> gentle compressor -> destination) and two buses.
// Everything here fails soft: with no Web Audio (tests, old browsers) the getters return null and nothing throws.

const KEY_ENABLED = 'agi_race_audio_enabled'; // same key as the old module, so an existing mute carries over
const KEY_VOLUME = 'agi_race_sfx_volume';
const KEY_MUSIC_VOLUME = 'agi_race_music_volume';

const DEFAULT_SFX_VOLUME = 0.7;
const DEFAULT_MUSIC_VOLUME = 0.5;
const MASTER_LEVEL = 0.8;

interface Graph {
  ctx: AudioContext;
  master: GainNode;
  sfx: GainNode;
  music: GainNode;
}

let graph: Graph | null = null;
let failed = false;
let gestureBound = false;
const listeners = new Set<() => void>();

const readStore = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const writeStore = (key: string, value: string): void => {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
};
const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0);
const readNumber = (key: string, fallback: number): number => {
  const raw = readStore(key);
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? clamp01(n) : fallback;
};

const notify = (): void => { listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } }); };

/** Subscribe to settings changes (mute, volumes). Returns an unsubscribe function. */
export const onAudioSettingsChange = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

export const isAudioEnabled = (): boolean => readStore(KEY_ENABLED) !== 'false';
export const getSfxVolume = (): number => readNumber(KEY_VOLUME, DEFAULT_SFX_VOLUME);
export const getMusicVolume = (): number => readNumber(KEY_MUSIC_VOLUME, DEFAULT_MUSIC_VOLUME);

const applyLevels = (): void => {
  if (!graph) return;
  const t = graph.ctx.currentTime;
  try {
    graph.master.gain.setTargetAtTime(isAudioEnabled() ? MASTER_LEVEL : 0, t, 0.03);
    graph.sfx.gain.setTargetAtTime(getSfxVolume(), t, 0.03);
    graph.music.gain.setTargetAtTime(getMusicVolume(), t, 0.03);
  } catch { /* ignore */ }
};

export const setAudioEnabled = (enabled: boolean): void => {
  writeStore(KEY_ENABLED, enabled ? 'true' : 'false');
  applyLevels();
  notify();
};
export const toggleAudioEnabled = (): boolean => {
  const next = !isAudioEnabled();
  setAudioEnabled(next);
  return next;
};
export const setSfxVolume = (value: number): void => {
  writeStore(KEY_VOLUME, String(clamp01(value)));
  applyLevels();
  notify();
};
export const setMusicVolume = (value: number): void => {
  writeStore(KEY_MUSIC_VOLUME, String(clamp01(value)));
  applyLevels();
  notify();
};

const build = (): Graph | null => {
  if (graph) return graph;
  if (failed) return null;
  try {
    const Ctor = (typeof window !== 'undefined'
      ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined) ?? (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctor) { failed = true; return null; }
    const ctx = new Ctor();
    const master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.knee.value = 18;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.25;
    const sfx = ctx.createGain();
    const music = ctx.createGain();
    sfx.connect(master);
    music.connect(master);
    master.connect(limiter);
    limiter.connect(ctx.destination);
    graph = { ctx, master, sfx, music };
    master.gain.value = isAudioEnabled() ? MASTER_LEVEL : 0;
    sfx.gain.value = getSfxVolume();
    music.gain.value = getMusicVolume();
    return graph;
  } catch {
    failed = true;
    return null;
  }
};

/** Shared context, or null when Web Audio is unavailable. Resumes it if the browser suspended it. */
export const getAudioContext = (): AudioContext | null => {
  const g = build();
  if (!g) return null;
  try { if (g.ctx.state === 'suspended') void Promise.resolve(g.ctx.resume()).catch(() => undefined); } catch { /* ignore */ }
  return g.ctx;
};
export const getSfxBus = (): GainNode | null => build()?.sfx ?? null;
export const getMusicBus = (): GainNode | null => build()?.music ?? null;

/** Create the context on the first user gesture (autoplay policy). Safe to call more than once. */
export const bindAudioGesture = (): void => {
  if (gestureBound || typeof document === 'undefined') return;
  gestureBound = true;
  const unlock = (): void => {
    getAudioContext();
    document.removeEventListener('pointerdown', unlock, true);
    document.removeEventListener('keydown', unlock, true);
  };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);
};

/** Test hook: forget the shared graph so the next call builds a fresh one. */
export const resetAudioCoreForTests = (): void => {
  graph = null;
  failed = false;
  gestureBound = false;
  listeners.clear();
};
