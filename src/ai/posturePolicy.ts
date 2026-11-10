/**
 * Posture for scripted AI factions (spec R1, R2). Developer tooling and the offline fallback only:
 * agents choose their own posture in the player build.
 *
 * `choosePosture` returns the posture the faction should run this quarter. It starts from the persona's
 * default, shifts toward safety after a milestone has dropped assurance or while the launch-risk band
 * is above the persona's tolerance, shifts toward capability when far behind, and finally respects the
 * 30-point inertia limit relative to last quarter. Only the launch-risk band is read, never the true risk.
 */

import { BALANCE } from '../core/constants.js';
import { observedCapability } from '../core/intelligence.js';
import { defaultPostureFor, limitedPosture, setPosture } from '../core/posture.js';
import { bandMidpoint, getGeneration, getObservedLaunchRisk } from '../core/risk.js';
import type { GameState, Posture, PostureKey } from '../core/types.js';

const PERSONA_TOLERANCE: Record<string, { tolerance: number; uses: 'high' | 'midpoint' }> = {
  us_lab_a: BALANCE.risk.policy.openBrain,
  us_lab_b: BALANCE.risk.policy.nexus,
  cn_lab: BALANCE.risk.policy.deepcent,
};

const MIN_SLOT = 5;

/** Move up to `amount` points into `to`, taking from `sources` in order and never below their floors. */
const shiftPoints = (posture: Posture, to: PostureKey, amount: number, sources: PostureKey[], floors: Record<PostureKey, number>): Posture => {
  const next = { ...posture };
  let remaining = amount;
  for (const key of sources) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Math.max(0, next[key] - floors[key]));
    next[key] -= take;
    next[to] += take;
    remaining -= take;
  }
  return next;
};

export interface PostureReasons {
  /** A milestone dropped assurance well below what a launch needs. */
  assuranceDrop: boolean;
  /** The persona's launch-risk value is above its tolerance while a launch is near. */
  bandAboveTolerance: boolean;
  /** Far behind the best rival's observed capability. */
  farBehind: boolean;
  lowCapital: boolean;
}

/** The posture this faction should run, with the reasons for any shift. */
export const explainPosture = (state: GameState, factionId: string): { posture: Posture; reasons: PostureReasons } => {
  const faction = state.factions[factionId];
  const reasons: PostureReasons = { assuranceDrop: false, bandAboveTolerance: false, farBehind: false, lowCapital: false };
  if (!faction) return { posture: defaultPostureFor(factionId, 'lab'), reasons };
  const A = BALANCE.research.ai;
  const floors: Record<PostureKey, number> = { capability: MIN_SLOT, safety: MIN_SLOT, products: A.productsFloor };
  let posture = defaultPostureFor(factionId, faction.type);

  if (faction.type === 'government') {
    // Oversight when the world is unsafe; otherwise the standing defaults.
    if (state.globalSafety < BALANCE.risk.globalSafetyFloor) {
      posture = shiftPoints(posture, 'safety', A.assuranceShift, ['products', 'capability'], floors);
    }
    return { posture: limitedPosture(faction, posture), reasons };
  }

  const generation = getGeneration(faction);
  const persona = PERSONA_TOLERANCE[factionId] ?? BALANCE.risk.policy.deepcent;
  const band = getObservedLaunchRisk(state, factionId, factionId);
  const value = band ? (persona.uses === 'high' ? band.high : bandMidpoint(band)) : 0;
  reasons.assuranceDrop = generation >= 1 && faction.safetyScore < BALANCE.risk.required - 25;
  reasons.bandAboveTolerance = (generation >= 3 || faction.canDeployAgi) && value > persona.tolerance;
  const rivals = Object.values(state.factions).filter((f) => f.type === 'lab' && f.id !== factionId);
  const bestRival = rivals.reduce((best, f) => Math.max(best, observedCapability(state, factionId, f.id)), 0);
  reasons.farBehind = bestRival - faction.capabilityScore >= A.behindGap;
  reasons.lowCapital = faction.resources.capital < 25;

  const needsSafety = reasons.assuranceDrop || reasons.bandAboveTolerance;
  if (reasons.assuranceDrop) posture = shiftPoints(posture, 'safety', A.assuranceShift, ['capability', 'products'], floors);
  if (reasons.bandAboveTolerance) posture = shiftPoints(posture, 'safety', A.bandShift, ['capability', 'products'], floors);
  if (!needsSafety && reasons.farBehind) posture = shiftPoints(posture, 'capability', A.behindShift, ['products', 'safety'], floors);
  if (reasons.lowCapital) posture = shiftPoints(posture, 'products', 10, ['capability', 'safety'], floors);
  else if (faction.resources.capital >= A.richCapital && posture.products > A.productsFloor) {
    posture = shiftPoints(posture, needsSafety ? 'safety' : 'capability', posture.products - A.productsFloor, ['products'], floors);
  }
  return { posture: limitedPosture(faction, posture), reasons };
};

export const choosePosture = (state: GameState, factionId: string): Posture => explainPosture(state, factionId).posture;

/** Apply `choosePosture` to every faction except the player. Call once per quarter, before the engine runs. */
export const applyAiPostures = (state: GameState, playerFactionId?: string): void => {
  for (const id of Object.keys(state.factions)) {
    if (id === playerFactionId) continue;
    setPosture(state, id, choosePosture(state, id));
  }
};
