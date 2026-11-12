// Wires sound to the game: delegated click handlers on stable selectors, a snapshot watcher fed from render,
// and the Sound controls in the gear menu. Nothing here may throw or block the UI.
import { bindAudioGesture, getSfxVolume, isAudioEnabled, onAudioSettingsChange, setAudioEnabled, setSfxVolume } from './core.js';
import { playCue, type CueName } from './sfx.js';

const CLICK_CUES: Array<[string, CueName]> = [
  ['.command-center__advance-btn', 'advance'],
  ['.command-center__directive-submit', 'orderSent'],
  ['.rail-talk__send', 'orderSent'],
  ['.rb-confirm [data-action="confirm"]', 'researchChosen'],
  ['.rb [data-bet-id]', 'click'],
  ['[data-rail-tab]', 'tab'],
  ['.event-modal__choice', 'click'],
  ['.rail-offer__accept', 'agreementAccepted'],
  ['.rail-offer__decline', 'agreementDeclined'],
  ['.world-map__marker-core', 'click'],
];

export interface Snap {
  turn?: number; gameOver?: boolean; outcome?: string; commsCount?: number;
  researchTargets?: { capability: string | null; safety: string | null } | null;
  campaign?: { player?: { deployment?: { status?: string } | null; safety?: { stage?: string }; trainingRun?: unknown } };
  pendingEvent?: { id: string } | null;
  factionChat?: { threadCount?: number };
}
let prev: Snap | null = null;

const readSnap = (): Snap | null => {
  try {
    const raw = (window as unknown as { render_game_to_text?: () => string }).render_game_to_text?.();
    return raw ? (JSON.parse(raw) as Snap) : null;
  } catch { return null; }
};

/** Compare the new snapshot with the last one and name the cues that changed. Exported for tests. */
export const diffSnapshots = (a: Snap | null, b: Snap): CueName[] => {
  if (!a) return [];
  const cues: CueName[] = [];
  const pa = a.campaign?.player, pb = b.campaign?.player;
  if (b.gameOver && !a.gameOver) {
    cues.push(b.outcome === 'catastrophe' ? 'catastrophe' : b.outcome?.startsWith('winner:') ? 'victory' : 'defeat');
    return cues;
  }
  if (typeof a.turn === 'number' && typeof b.turn === 'number' && b.turn > a.turn) cues.push('quarterResolved');
  if ((b.commsCount ?? 0) > (a.commsCount ?? 0) || (b.factionChat?.threadCount ?? 0) > (a.factionChat?.threadCount ?? 0)) cues.push('factionMessage');
  const ta = a.researchTargets, tb = b.researchTargets;
  if (ta && tb) {
    if ((ta.capability && !tb.capability) || (ta.safety && !tb.safety)) cues.push('researchComplete');
    else if (ta.capability !== tb.capability || ta.safety !== tb.safety) cues.push('researchChosen');
  }
  const sa = pa?.safety?.stage, sb = pb?.safety?.stage;
  if (sb && sb !== sa && (sb === 'incident' || sb === 'crisis' || sb === 'warning')) cues.push('warning');
  const da = pa?.deployment?.status, db = pb?.deployment?.status;
  if (db === 'preparing' && da !== 'preparing') cues.push('launchWindow');
  if (db === 'launched' && da !== 'launched') cues.push('launchSuccess');
  if (!pa?.trainingRun && pb?.trainingRun) cues.push('trainingStart');
  if (b.pendingEvent && b.pendingEvent.id !== a.pendingEvent?.id) cues.push('event');
  return cues;
};

/** Called once per render pass. Cheap: one JSON parse. */
export const syncAudioWithGame = (): void => {
  try {
    const snap = readSnap();
    if (!snap) return;
    for (const cue of diffSnapshots(prev, snap)) playCue(cue);
    prev = snap;
  } catch { /* never block rendering */ }
};

const addGearControls = (): void => {
  const menu = document.getElementById('gearMenu');
  if (!menu || menu.querySelector('[data-sound-controls]')) return;
  const wrap = document.createElement('div');
  wrap.className = 'topbar__gear-menu-item';
  wrap.dataset.soundControls = '1';
  wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;cursor:default';
  wrap.innerHTML = `
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input type="checkbox" data-sound-toggle> Sound on</label>
    <label style="display:flex;align-items:center;gap:8px">Effects <input type="range" min="0" max="100" step="5" data-sound-volume style="flex:1;min-width:80px" aria-label="Effects volume"></label>`;
  menu.appendChild(wrap);
  const toggle = wrap.querySelector<HTMLInputElement>('[data-sound-toggle]')!;
  const vol = wrap.querySelector<HTMLInputElement>('[data-sound-volume]')!;
  const sync = (): void => { toggle.checked = isAudioEnabled(); vol.value = String(Math.round(getSfxVolume() * 100)); vol.disabled = !toggle.checked; };
  toggle.addEventListener('change', () => { setAudioEnabled(toggle.checked); if (toggle.checked) playCue('click'); });
  vol.addEventListener('input', () => setSfxVolume(Number(vol.value) / 100));
  vol.addEventListener('change', () => playCue('click'));
  wrap.addEventListener('click', (e) => e.stopPropagation()); // keep the menu open while adjusting
  onAudioSettingsChange(sync);
  sync();
};

let initialised = false;
export const initAudioWiring = (): void => {
  if (initialised || typeof document === 'undefined') return;
  initialised = true;
  try {
    bindAudioGesture();
    document.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      if (!target?.closest) return;
      for (const [selector, cue] of CLICK_CUES) {
        const hit = target.closest(selector);
        if (hit && !(hit as HTMLButtonElement).disabled) { playCue(cue); return; }
      }
    }, true);
    addGearControls();
  } catch { /* ignore */ }
};
