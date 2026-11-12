// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMusic } from '../src/ui/audio/music';
import { deriveMusicState, initMusic, loadMusicSettings, saveMusicSettings } from '../src/ui/audio/musicBoot';

const param = () => {
  const calls: string[] = [];
  const p: Record<string, unknown> = { value: 0, calls };
  for (const m of ['setValueAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime', 'setTargetAtTime', 'cancelScheduledValues']) {
    p[m] = (...a: unknown[]) => { calls.push(`${m}:${a.join(',')}`); return p; };
  }
  return p;
};
const node = (extra: Record<string, unknown> = {}) => {
  const n: Record<string, unknown> = {
    connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
    gain: param(), frequency: param(), detune: param(), Q: param(), delayTime: param(),
    getChannelData: () => new Float32Array(64), ...extra,
  };
  return n;
};
const makeCtx = () => {
  const made: { gains: Array<Record<string, unknown>>; oscs: Array<Record<string, unknown>> } = { gains: [], oscs: [] };
  const ctx = {
    currentTime: 0, sampleRate: 100, state: 'running', destination: node(),
    resume: () => Promise.resolve(),
    createGain: () => { const g = node(); made.gains.push(g); return g; },
    createOscillator: () => { const o = node(); made.oscs.push(o); return o; },
    createBiquadFilter: () => node(),
    createBufferSource: () => node(),
    createDelay: () => node(),
    createBuffer: () => node(),
  };
  return { ctx: ctx as unknown as AudioContext, raw: ctx, made };
};

describe('music scheduler', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('schedules ahead of the audio clock without throwing', () => {
    const { ctx, raw, made } = makeCtx();
    const m = createMusic(ctx, node() as unknown as AudioNode);
    expect(() => m.start()).not.toThrow();
    const afterStart = made.oscs.length;
    expect(afterStart).toBeGreaterThan(0);
    const starts = made.oscs.flatMap((o) => (o.start as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as number));
    expect(Math.max(...starts)).toBeGreaterThan(0); // notes are timed on the audio clock
    for (let i = 0; i < 100; i++) { raw.currentTime += 1; vi.advanceTimersByTime(200); }
    expect(made.oscs.length).toBeGreaterThan(afterStart);
    m.dispose();
  });

  it('cross-fades levels when the mood changes', () => {
    const { ctx, made } = makeCtx();
    const m = createMusic(ctx, node() as unknown as AudioNode);
    m.start();
    const pulse = made.gains[3]; // pulseBus
    const before = (pulse.gain as { calls: string[] }).calls.filter((c) => c.startsWith('setTargetAtTime')).length;
    m.setMood('crisis');
    const calls = (pulse.gain as { calls: string[] }).calls.filter((c) => c.startsWith('setTargetAtTime'));
    expect(calls.length).toBeGreaterThan(before);
    expect(Number(calls[calls.length - 1].split(':')[1].split(',')[0])).toBeGreaterThan(0.3);
    expect(Number(calls[calls.length - 1].split(':')[1].split(',')[2])).toBeGreaterThan(1); // slow time constant
    m.dispose();
  });

  it('defeat coda stops the music and victory returns to calm', () => {
    const { ctx, raw } = makeCtx();
    const m = createMusic(ctx, node() as unknown as AudioNode);
    m.start();
    m.setMood('victory');
    raw.currentTime = 30;
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    m.setMood('defeat');
    raw.currentTime = 80;
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    m.dispose();
  });

  it('never throws when the context is broken', () => {
    const bad = { currentTime: 0, createGain: () => { throw new Error('no audio'); } } as unknown as AudioContext;
    const m = createMusic(bad, {} as AudioNode);
    expect(() => { m.start(); m.setMood('crisis'); m.setIntensity(2); m.setVolume(-1); m.stop(); m.dispose(); }).not.toThrow();
  });
});

describe('music boot', () => {
  beforeEach(() => { localStorage.clear(); });

  it('persists settings with safe defaults', () => {
    expect(loadMusicSettings()).toEqual({ on: true, volume: 0.4 });
    saveMusicSettings({ on: false, volume: 0.2 });
    expect(loadMusicSettings()).toEqual({ on: false, volume: 0.2 });
    localStorage.setItem('agi-race-music', '{bad');
    expect(loadMusicSettings().on).toBe(true);
  });

  it('derives mood from snapshots', () => {
    const base = { playerFactionId: 'p', factions: [{ id: 'p', capability: 20, safety: 20 }] };
    expect(deriveMusicState({ ...base, globalSafety: 70 }).mood).toBe('calm');
    expect(deriveMusicState({ ...base, globalSafety: 40 }).mood).toBe('tension');
    expect(deriveMusicState({ ...base, globalSafety: 10 }).mood).toBe('crisis');
    expect(deriveMusicState({ ...base, globalSafety: 70, playerCanDeployAgi: true }).mood).toBe('launch');
    expect(deriveMusicState({ ...base, gameOver: true, outcome: 'winner:p' }).mood).toBe('victory');
    expect(deriveMusicState({ ...base, gameOver: true, outcome: 'catastrophe' }).mood).toBe('defeat');
    expect(deriveMusicState(null).mood).toBe('calm');
  });

  it('adds gear menu controls and survives missing audio', () => {
    document.body.innerHTML = '<div id="gearMenu"></div>';
    expect(() => initMusic()).not.toThrow();
    expect(document.getElementById('gearMusic')?.textContent).toBe('Music: on');
    document.getElementById('gearMusic')!.click();
    expect(loadMusicSettings().on).toBe(false);
    const slider = document.querySelector('#gearMusicVolume input') as HTMLInputElement;
    slider.value = '70';
    slider.dispatchEvent(new Event('input'));
    expect(loadMusicSettings().volume).toBeCloseTo(0.7);
  });
});
