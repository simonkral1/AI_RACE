/**
 * Test-only hooks, installed only with `?test_hooks=1` in the address. They let browser tests put the game in
 * a late-campaign situation (a rival's open window, a launch resolving, an ending) without playing thirty
 * quarters. They write game state the way the engine does, then render. Nothing here runs in normal play.
 */
import { applyContainedFailure, describeLaunch, getObservedLaunchRisk } from '../../core/risk.js';
import { ensureCampaignState, recordIntelligence } from '../../core/campaign.js';
import { app, hooks } from '../app/appState.js';
import { emptyHistory } from '../endgame/history.js';
import { EVENTS, EXPANDED_EVENTS } from '../../data/events.js';

const LAB_MILESTONE_IDS = ['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough'];

type Outcome = 'success' | 'contained' | 'catastrophe';

interface EndOptions {
  winnerId?: string;
  coWinnerId?: string;
  victoryType?: string;
  lossType?: string;
  loserId?: string;
}

export interface LaunchTestHooks {
  /** Open a launch window for a lab. `intel` gives the player a read on its band. */
  openWindow: (labId: string, quartersLeft?: number, intel?: 'inspection' | 'espionage' | 'publication' | null) => void;
  /** Resolve a launch the way the engine does, then render. */
  resolveLaunch: (labId: string, outcome: Outcome, coWinnerId?: string) => void;
  /** Finish the game with the given outcome fields. */
  endGame: (options: EndOptions) => void;
  /** Fill the race history with a plausible eight-quarter run for the chart. */
  seedHistory: (turns?: number) => void;
  /** Give a lab the generation it would have after `count` milestones. */
  setGeneration: (labId: string, count: number) => void;
  /** Set a lab's assurance and re-render. */
  setAssurance: (labId: string, value: number) => void;
  /** Open an event in the event modal. */
  showEvent: (eventId: string) => void;
}

declare global {
  interface Window {
    __agiTest?: LaunchTestHooks;
  }
}

const enabled = (): boolean => {
  try {
    return new URLSearchParams(window.location.search).get('test_hooks') === '1';
  } catch {
    return false;
  }
};

export const installLaunchTestHooks = (): void => {
  if (typeof window === 'undefined' || !enabled()) return;
  const hooksApi: LaunchTestHooks = {
    openWindow: (labId, quartersLeft = 2, intel = 'inspection') => {
      const state = app.state;
      const lab = state.factions[labId];
      lab.canDeployAgi = true;
      ensureCampaignState(state).factions[labId].deployment = { announcedTurn: Math.max(0, state.turn - (2 - quartersLeft)), launchTurn: state.turn + quartersLeft, status: 'preparing' };
      if (intel && labId !== app.playerFactionId) recordIntelligence(state, app.playerFactionId, labId, intel);
      hooks.render(state);
    },
    resolveLaunch: (labId, outcome, coWinnerId) => {
      const state = app.state;
      const faction = state.factions[labId];
      const band = getObservedLaunchRisk(state, labId, labId)!;
      state.log.push(describeLaunch(state, labId, outcome, band));
      state.turn += 1;
      if (outcome === 'success') {
        state.gameOver = true;
        state.winnerId = labId;
        state.victoryType = coWinnerId ? 'governed_transition' : 'safe_agi';
        state.coWinnerId = coWinnerId;
        ensureCampaignState(state).factions[labId].deployment = { announcedTurn: state.turn - 2, launchTurn: state.turn - 1, status: 'launched' };
        state.log.push(`${faction.name}'s AGI launch held and ${faction.name} wins the race!`);
      } else if (outcome === 'catastrophe') {
        state.gameOver = true;
        state.winnerId = undefined;
        state.lossType = 'catastrophe';
        state.loserId = labId;
        state.log.push(`Catastrophe: ${faction.name}'s system escaped control. Nobody wins.`);
      } else {
        applyContainedFailure(state, labId);
      }
      hooks.render(state);
    },
    endGame: (options) => {
      const state = app.state;
      state.gameOver = true;
      state.winnerId = options.winnerId;
      state.coWinnerId = options.coWinnerId;
      state.victoryType = options.victoryType;
      state.lossType = options.lossType;
      state.loserId = options.loserId;
      hooks.render(state);
    },
    seedHistory: (turns = 9) => {
      const history = emptyHistory();
      const labs = Object.values(app.state.factions).filter((f) => f.type === 'lab');
      const pace: Record<string, number> = { us_lab_a: 2.1, us_lab_b: 2.6, cn_lab: 2.3 };
      for (let turn = 0; turn <= turns; turn += 1) {
        const point: (typeof history.points)[number] = { turn, labs: {} };
        for (const lab of labs) {
          const gen = Math.min(4, Math.floor(turn / (pace[lab.id] ?? 2.4)));
          const sinceUnlock = turn - Math.ceil(gen * (pace[lab.id] ?? 2.4));
          const base = 62 + gen * 4 - Math.max(0, 14 - sinceUnlock * 6) - (lab.id === 'cn_lab' ? 8 : 0);
          point.labs[lab.id] = { gen, assurance: Math.max(20, Math.min(100, base + turn * 1.2)), capability: Math.min(100, 10 + turn * 7) };
        }
        history.points.push(point);
      }
      history.windows.push({ turn: Math.max(1, turns - 3), labId: 'us_lab_b', launchTurn: Math.max(3, turns - 1) });
      app.history = history;
      app.state.turn = turns;
      hooks.render(app.state);
    },
    setAssurance: (labId, value) => {
      app.state.factions[labId].safetyScore = value;
      hooks.render(app.state);
    },
    showEvent: (eventId) => {
      const event = [...EVENTS, ...EXPANDED_EVENTS].find((e) => e.id === eventId);
      if (event) app.eventModalInstance?.open(event as never);
    },
    setGeneration: (labId, count) => {
      const lab = app.state.factions[labId];
      LAB_MILESTONE_IDS.slice(0, count).forEach((id) => lab.unlockedTechs.add(id));
      lab.canDeployAgi = count >= 4;
      hooks.render(app.state);
    },
  };
  window.__agiTest = hooksApi;
};
