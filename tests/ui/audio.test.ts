/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { bindAudioGesture, getAudioContext, getMusicBus, getSfxBus, getSfxVolume, isAudioEnabled, resetAudioCoreForTests, setAudioEnabled, setSfxVolume } from '../../src/ui/audio/core.js';
import { buildCueForTests, CUE_NAMES, playCue } from '../../src/ui/audio/sfx.js';
import { diffSnapshots } from '../../src/ui/audio/wiring.js';
import { toggleAudio, playAdvance } from '../../src/ui/audio.js';

/** A node that accepts any property/method; records connections. */
const makeNode = (log: { nodes: number }): unknown => {
  log.nodes += 1;
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
  const target: Record<string, unknown> = {
    connect: (n: unknown) => n, disconnect() {}, start() {}, stop() {},
    gain: param(), frequency: param(), Q: param(), delayTime: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
  };
  return target;
};

class StubContext {
  static log = { nodes: 0 };
  state = 'running';
  currentTime = 0;
  sampleRate = 8000;
  destination = {};
  resume() { return Promise.resolve(); }
  createGain() { return makeNode(StubContext.log); }
  createOscillator() { return makeNode(StubContext.log); }
  createBiquadFilter() { return makeNode(StubContext.log); }
  createDelay() { return makeNode(StubContext.log); }
  createDynamicsCompressor() { return makeNode(StubContext.log); }
  createBufferSource() { return makeNode(StubContext.log); }
  createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
}

beforeEach(() => {
  localStorage.clear();
  resetAudioCoreForTests();
  StubContext.log.nodes = 0;
  (window as unknown as { AudioContext?: unknown }).AudioContext = StubContext;
});
afterEach(() => {
  delete (window as unknown as { AudioContext?: unknown }).AudioContext;
  resetAudioCoreForTests();
});

describe('sound core', () => {
  it('exposes a shared context and two buses', () => {
    const ctx = getAudioContext();
    expect(ctx).toBeTruthy();
    expect(getAudioContext()).toBe(ctx);
    expect(getSfxBus()).toBeTruthy();
    expect(getMusicBus()).toBeTruthy();
    expect(getSfxBus()).not.toBe(getMusicBus());
  });

  it('persists mute and volume', () => {
    expect(isAudioEnabled()).toBe(true);
    setAudioEnabled(false);
    setSfxVolume(0.25);
    resetAudioCoreForTests();
    expect(isAudioEnabled()).toBe(false);
    expect(getSfxVolume()).toBeCloseTo(0.25);
    expect(localStorage.getItem('agi_race_audio_enabled')).toBe('false');
  });

  it('returns null buses and never throws without Web Audio', () => {
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    expect(getAudioContext()).toBeNull();
    expect(getSfxBus()).toBeNull();
    expect(getMusicBus()).toBeNull();
    for (const name of CUE_NAMES) expect(() => playCue(name)).not.toThrow();
    expect(() => bindAudioGesture()).not.toThrow();
  });

  it('survives unavailable storage', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => isAudioEnabled()).not.toThrow();
    spy.mockRestore();
  });
});

describe('sound cues', () => {
  it('has the whole palette', () => {
    for (const n of ['click', 'tab', 'orderSent', 'replyReceived', 'advance', 'quarterResolved', 'factionMessage', 'agreementAccepted', 'agreementDeclined', 'researchChosen', 'researchComplete', 'milestone', 'trainingStart', 'event', 'warning', 'launchWindow', 'launchSuccess', 'containedFailure', 'catastrophe', 'victory', 'defeat', 'error']) {
      expect(CUE_NAMES).toContain(n);
    }
  });

  it.each(CUE_NAMES)('%s builds a node graph without throwing', (name) => {
    const ctx = getAudioContext()!;
    const bus = getSfxBus()!;
    const before = StubContext.log.nodes;
    expect(() => buildCueForTests(name, ctx, bus)).not.toThrow();
    expect(StubContext.log.nodes).toBeGreaterThan(before);
    expect(() => playCue(name)).not.toThrow();
  });

  it('is silent when muted', () => {
    getAudioContext();
    setAudioEnabled(false);
    const before = StubContext.log.nodes;
    playCue('milestone');
    expect(StubContext.log.nodes).toBe(before);
  });

  it('keeps the legacy exports working', () => {
    expect(() => playAdvance()).not.toThrow();
    expect(toggleAudio()).toBe(false);
    expect(toggleAudio()).toBe(true);
  });
});

describe('state watcher', () => {
  const base = { turn: 3, gameOver: false, commsCount: 0, researchTargets: { capability: null, safety: null }, campaign: { player: { deployment: null, safety: { stage: 'stable' } } } };
  it('names what changed', () => {
    expect(diffSnapshots(null, base)).toEqual([]);
    expect(diffSnapshots(base, { ...base, turn: 4 })).toContain('quarterResolved');
    expect(diffSnapshots(base, { ...base, commsCount: 1 })).toContain('factionMessage');
    expect(diffSnapshots(base, { ...base, researchTargets: { capability: 'x', safety: null } })).toContain('researchChosen');
    expect(diffSnapshots({ ...base, researchTargets: { capability: 'x', safety: null } }, base)).toContain('researchComplete');
    expect(diffSnapshots(base, { ...base, campaign: { player: { deployment: { status: 'preparing' }, safety: { stage: 'incident' } } } })).toEqual(expect.arrayContaining(['warning', 'launchWindow']));
    expect(diffSnapshots(base, { ...base, gameOver: true, outcome: 'catastrophe' })).toEqual(['catastrophe']);
    expect(diffSnapshots(base, { ...base, gameOver: true, outcome: 'winner:us_lab_a' })).toEqual(['victory']);
  });
});
