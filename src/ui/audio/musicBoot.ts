/**
 * Wires the generative score into the page: starts on the first user gesture,
 * follows the game via render_game_to_text() snapshots, pauses with the tab and
 * exposes a toggle and volume slider in the gear menu. Never throws into the game.
 */
import { createMusic, type Mood, type Music } from './music.js';

interface CoreLike {
  getAudioContext?: () => AudioContext | null;
  getMusicBus?: () => AudioNode | null;
}

// Optional shared audio core (written by another package); works with or without it.
const coreModules = import.meta.glob('./core.ts', { eager: true }) as Record<string, CoreLike>;
const core: CoreLike | undefined = Object.values(coreModules)[0];

const KEY = 'agi-race-music';
interface Settings { on: boolean; volume: number }
const DEFAULTS: Settings = { on: true, volume: 0.4 };

export const loadMusicSettings = (): Settings => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null;
    return {
      on: typeof raw?.on === 'boolean' ? raw.on : DEFAULTS.on,
      volume: typeof raw?.volume === 'number' && raw.volume >= 0 && raw.volume <= 1 ? raw.volume : DEFAULTS.volume,
    };
  } catch {
    return { ...DEFAULTS };
  }
};

export const saveMusicSettings = (s: Settings): void => {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
};

interface Snapshot {
  gameOver?: boolean;
  outcome?: string;
  playerFactionId?: string;
  playerCanDeployAgi?: boolean;
  globalSafety?: number;
  factions?: Array<{ id: string; capability?: number; safety?: number }>;
}

export interface MusicState { mood: Mood; intensity: number }

/** Pure mapping from a snapshot to a mood and intensity. */
export const deriveMusicState = (snap: Snapshot | null): MusicState => {
  if (!snap) return { mood: 'calm', intensity: 0 };
  if (snap.gameOver) {
    const won = typeof snap.outcome === 'string' && snap.outcome === `winner:${snap.playerFactionId}`;
    return { mood: won ? 'victory' : 'defeat', intensity: 0.5 };
  }
  const gs = Number.isFinite(snap.globalSafety) ? (snap.globalSafety as number) : 50;
  const me = snap.factions?.find((f) => f.id === snap.playerFactionId);
  // Gap between the player's capability and safety: the "safety stage" of the player's lab.
  const gap = me && Number.isFinite(me.capability) && Number.isFinite(me.safety)
    ? (me.capability as number) - (me.safety as number) : 0;
  const danger = Math.max(0, Math.min(1, (60 - gs) / 50)); // low global safety is dangerous
  const exposure = Math.max(0, Math.min(1, gap / 40));
  const intensity = Math.max(danger, exposure * 0.8);
  if (snap.playerCanDeployAgi) return { mood: 'launch', intensity: Math.max(0.4, intensity) };
  if (gs < 25 || gap > 30) return { mood: 'crisis', intensity };
  if (gs < 50 || gap > 12) return { mood: 'tension', intensity };
  return { mood: 'calm', intensity };
};

const readSnapshot = (): Snapshot | null => {
  try {
    const raw = (window as unknown as { render_game_to_text?: () => string }).render_game_to_text?.();
    return raw ? (JSON.parse(raw) as Snapshot) : null;
  } catch {
    return null;
  }
};

export const initMusic = (): void => {
  try {
    let settings = loadMusicSettings();
    let music: Music | null = null;
    let ctxMade: AudioContext | null = null;
    let gestured = false;
    let pending: { mood: Mood; count: number } = { mood: 'calm', count: 0 };
    let current: Mood = 'calm';
    let codaPlayed = false;

    const ensure = (): Music | null => {
      if (music) return music;
      try {
        let ctx = core?.getAudioContext?.() ?? null;
        let dest: AudioNode | null = core?.getMusicBus?.() ?? null;
        if (!ctx) {
          const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!Ctor) return null;
          ctx = ctxMade = new Ctor();
        }
        if (!dest) {
          const g = ctx.createGain();
          g.gain.value = 1;
          g.connect(ctx.destination);
          dest = g;
        }
        music = createMusic(ctx, dest);
        music.setVolume(settings.volume);
        return music;
      } catch {
        return null;
      }
    };

    const apply = (): void => {
      try {
        if (!gestured) return;
        if (settings.on && !document.hidden) {
          ensure()?.start();
          const ctx = ctxMade ?? core?.getAudioContext?.() ?? null;
          if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
        } else {
          music?.stop();
        }
      } catch { /* ignore */ }
    };

    const poll = (): void => {
      try {
        if (!music || !settings.on) return;
        const { mood, intensity } = deriveMusicState(readSnapshot());
        music.setIntensity(intensity);
        if (mood === 'victory' || mood === 'defeat') {
          if (!codaPlayed) { codaPlayed = true; current = mood; music.setMood(mood); }
          return;
        }
        codaPlayed = false;
        // Require two consecutive polls so one noisy reading does not flip the score.
        if (mood === pending.mood) pending.count++; else pending = { mood, count: 1 };
        if (mood !== current && pending.count >= 2) { current = mood; music.setMood(mood); }
      } catch { /* ignore */ }
    };

    const onGesture = (): void => {
      if (gestured) return;
      gestured = true;
      for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.removeEventListener(ev, onGesture, true);
      apply();
    };
    for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, onGesture, true);
    document.addEventListener('visibilitychange', apply);
    setInterval(poll, 1000);

    const menu = document.getElementById('gearMenu');
    if (menu && !document.getElementById('gearMusic')) {
      const toggle = document.createElement('button');
      toggle.id = 'gearMusic';
      toggle.className = 'topbar__gear-menu-item';
      const label = (): void => { toggle.textContent = settings.on ? 'Music: on' : 'Music: off'; };
      label();
      toggle.addEventListener('click', () => {
        settings = { ...settings, on: !settings.on };
        saveMusicSettings(settings);
        label();
        gestured = true; // the click is itself a gesture
        apply();
      });
      const row = document.createElement('label');
      row.className = 'topbar__gear-menu-item';
      row.id = 'gearMusicVolume';
      row.style.display = 'flex';
      row.style.gap = '8px';
      row.style.alignItems = 'center';
      row.append('Volume');
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '100';
      slider.value = String(Math.round(settings.volume * 100));
      slider.setAttribute('aria-label', 'Music volume');
      slider.style.width = '90px';
      slider.addEventListener('input', () => {
        settings = { ...settings, volume: Number(slider.value) / 100 };
        saveMusicSettings(settings);
        music?.setVolume(settings.volume);
      });
      row.addEventListener('click', (e) => e.stopPropagation()); // keep the menu open while dragging
      row.append(slider);
      menu.append(toggle, row);
    }
  } catch { /* music is optional */ }
};
