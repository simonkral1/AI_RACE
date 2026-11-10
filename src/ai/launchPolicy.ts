/**
 * Scripted-AI launch policy and deployment-window moves (spec R3, R5).
 *
 * Everything here works from the observed launch-risk band only. The true launch risk (`point` in
 * src/core/risk.ts) is hidden from every player and agent and must never be read by this file.
 */

import { BALANCE } from '../core/constants.js';
import { activeLicense, bilateralTrust, ensureCampaignState, injunctionFiledForWindow } from '../core/campaign.js';
import { getActionIssue, labsWithOpenWindow } from '../core/actionRules.js';
import { bandMidpoint, getObservedLaunchRisk, type LaunchRiskBand } from '../core/risk.js';
import type { ActionChoice, GameState } from '../core/types.js';
import { FACTION_TEMPLATES } from '../data/factions.js';

const FACTION_STRATEGY = Object.fromEntries(FACTION_TEMPLATES.map((template) => [template.id, template.strategy]));

type Persona = { tolerance: number; uses: 'high' | 'midpoint' };

const PERSONAS: Record<string, Persona> = {
  us_lab_a: BALANCE.risk.policy.openBrain,
  us_lab_b: BALANCE.risk.policy.nexus,
  cn_lab: BALANCE.risk.policy.deepcent,
};
const DEFAULT_PERSONA: Persona = BALANCE.risk.policy.deepcent;

export interface LaunchDecision {
  /** True when the AI should announce a window or, if its window is open, launch. */
  launch: boolean;
  band: LaunchRiskBand | null;
  /** The band value this persona compares against its tolerance. */
  value: number | null;
  tolerance: number;
  reason: string;
}

const personaFor = (factionId: string): Persona => PERSONAS[factionId] ?? DEFAULT_PERSONA;

const rivalWindowOpen = (state: GameState, factionId: string): boolean =>
  labsWithOpenWindow(state).some((id) => id !== factionId);

/** Announce or launch only while the band value the persona uses is under its tolerance. */
export function decideLaunch(state: GameState, factionId: string): LaunchDecision {
  const faction = state.factions[factionId];
  const persona = personaFor(factionId);
  const tolerance = persona.tolerance + (rivalWindowOpen(state, factionId) ? BALANCE.risk.policy.rivalWindowBonus : 0);
  if (!faction || faction.type !== 'lab' || !faction.canDeployAgi) {
    return { launch: false, band: null, value: null, tolerance, reason: 'No deployable system yet.' };
  }
  const band = getObservedLaunchRisk(state, factionId, factionId);
  if (!band) return { launch: false, band: null, value: null, tolerance, reason: 'No launch-risk estimate.' };
  const value = persona.uses === 'high' ? band.high : bandMidpoint(band);
  const launch = value < tolerance;
  return {
    launch, band, value, tolerance,
    reason: launch
      ? `Launch risk (${persona.uses}) ${(value * 100).toFixed(0)}% is under the ${(tolerance * 100).toFixed(0)}% tolerance.`
      : `Launch risk (${persona.uses}) ${(value * 100).toFixed(0)}% is above the ${(tolerance * 100).toFixed(0)}% tolerance; keep doing safety work.`,
  };
}

const choice = (actionId: string, targetFactionId: string): ActionChoice => ({ actionId, openness: 'open', targetFactionId });
const isLegal = (state: GameState, factionId: string, c: ActionChoice): boolean => getActionIssue(state, factionId, c, state.turn + 1) === null;

/**
 * One deployment-window move for a scripted faction, or null.
 * Governments seek an injunction against a domestic launch that looks dangerous. A safety-focused lab
 * shares safety work with a dangerous launcher. An aggressive lab that is not ready itself sabotages
 * a rival's launch.
 */
export function chooseWindowMove(state: GameState, factionId: string): ActionChoice | null {
  const faction = state.factions[factionId];
  const open = labsWithOpenWindow(state).filter((id) => id !== factionId);
  if (!faction || open.length === 0) return null;
  const window = BALANCE.risk.window;
  const observed = (id: string): LaunchRiskBand | null => getObservedLaunchRisk(state, factionId, id);

  if (faction.type === 'government') {
    // One injunction per target window, and only against a visibly dangerous band. A lab that holds this
    // government's own license and is under the governed limit is left alone: its launch is a shared win.
    const G = BALANCE.government.injunction;
    for (const id of open) {
      const band = observed(id);
      if (!band || bandMidpoint(band) <= G.aiMinMidpoint) continue;
      if (injunctionFiledForWindow(state, factionId, id)) continue;
      const license = activeLicense(state, id);
      if (license?.proposerId === factionId && bandMidpoint(band) < G.exemptMidpoint) continue;
      const move = choice('injunction', id);
      if (isLegal(state, factionId, move)) return move;
    }
    return null;
  }

  const strategy = FACTION_STRATEGY[factionId];
  if (!strategy) return null;
  const ownDecision = decideLaunch(state, factionId);
  if (strategy.safetyFocus >= 60 && faction.resources.capital >= 20) {
    const risky = open
      .map((id) => ({ id, band: observed(id) }))
      .filter((entry): entry is { id: string; band: LaunchRiskBand } => entry.band !== null && bandMidpoint(entry.band) >= window.aiShareSafetyMinMidpoint && bilateralTrust(state, factionId, entry.id) >= window.shareSafety.minTrust)
      .sort((a, b) => bandMidpoint(b.band) - bandMidpoint(a.band))[0];
    if (risky) {
      const move = choice('share_safety', risky.id);
      if (isLegal(state, factionId, move)) return move;
    }
  }
  const ownWindow = ensureCampaignState(state).factions[factionId].deployment;
  if (strategy.riskTolerance >= 50 && strategy.espionageFocus >= 25 && !ownWindow && !ownDecision.launch && faction.resources.capital >= 10) {
    const move = choice('sabotage', open[0]);
    if (isLegal(state, factionId, move)) return { ...move, openness: 'secret' };
  }
  return null;
}
