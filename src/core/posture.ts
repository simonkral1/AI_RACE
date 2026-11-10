/**
 * Posture (spec R1): a faction's standing allocation of compute across three slots.
 * Labs: capability = frontier research, safety = assurance research, products = serving revenue.
 * Governments reuse the slots: capability = national program, safety = oversight, products = diplomacy.
 *
 * Values are integers summing to 100. At most BALANCE.posture.inertia points may be reallocated per
 * quarter, measured against the posture the faction ran last quarter (`postureBase`).
 */

import { BALANCE } from './constants.js';
import { getResearchPerks } from './researchStrategy.js';
import type { FactionState, FactionType, GameState, Posture, PostureKey } from './types.js';

export const POSTURE_KEYS: readonly PostureKey[] = ['capability', 'safety', 'products'];

export const defaultPostureFor = (factionId: string, type: FactionType): Posture => {
  const preset = BALANCE.posture.defaults[factionId]
    ?? (type === 'government' ? BALANCE.posture.fallbackGovernment : BALANCE.posture.fallbackLab);
  return { capability: preset.capability, safety: preset.safety, products: preset.products };
};

const isPosture = (value: unknown): value is Posture => {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return POSTURE_KEYS.every((key) => typeof v[key] === 'number' && Number.isFinite(v[key] as number));
};

/**
 * Turn arbitrary non-negative numbers into integers that sum to 100 (largest-remainder rounding).
 * Negative or non-finite entries count as zero; an all-zero input returns `fallback`.
 */
export const normalizePosture = (input: Partial<Record<PostureKey, number>>, fallback: Posture): Posture => {
  const raw = POSTURE_KEYS.map((key) => {
    const value = input[key];
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  });
  const total = raw.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return { ...fallback };
  const scaled = raw.map((value) => (value / total) * 100);
  const floors = scaled.map(Math.floor);
  let remainder = 100 - floors.reduce((sum, value) => sum + value, 0);
  const order = scaled
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const { index } of order) {
    if (remainder <= 0) break;
    floors[index] += 1;
    remainder -= 1;
  }
  return { capability: floors[0], safety: floors[1], products: floors[2] };
};

/** Points that moved into slots that grew, relative to `from`. */
export const postureShift = (from: Posture, to: Posture): number =>
  POSTURE_KEYS.reduce((sum, key) => sum + Math.max(0, to[key] - from[key]), 0);

/** Pull `target` toward `base` until at most `limit` points have been reallocated. Result is integer, sums to 100. */
const limitShift = (base: Posture, target: Posture, limit: number): Posture => {
  const shift = postureShift(base, target);
  if (shift <= limit) return target;
  const scale = limit / shift;
  const scaled = Object.fromEntries(POSTURE_KEYS.map((key) => [key, base[key] + (target[key] - base[key]) * scale])) as Record<PostureKey, number>;
  const next = normalizePosture(scaled, base);
  // Rounding can push the shift one or two points over the limit; hand those points back.
  let guard = 0;
  while (postureShift(base, next) > limit && guard < 10) {
    guard += 1;
    const grown = POSTURE_KEYS.filter((key) => next[key] > base[key]).sort((a, b) => (next[b] - base[b]) - (next[a] - base[a]))[0];
    const shrunk = POSTURE_KEYS.filter((key) => next[key] < base[key]).sort((a, b) => (base[b] - next[b]) - (base[a] - next[a]))[0];
    if (!grown || !shrunk) break;
    next[grown] -= 1;
    next[shrunk] += 1;
  }
  return next;
};

/** Pure form of the inertia limit for previews: the posture reachable from `base` toward `requested`. */
export const clampPostureShift = (base: Posture, requested: Posture): Posture => limitShift(base, requested, BALANCE.posture.inertia);

/** Make a faction's posture fields valid (old saves, hand-built states). Safe to call every turn. */
export const ensurePosture = (faction: FactionState): void => {
  const fallback = defaultPostureFor(faction.id, faction.type);
  faction.posture = isPosture(faction.posture) ? normalizePosture(faction.posture, fallback) : fallback;
  faction.postureBase = isPosture(faction.postureBase) ? normalizePosture(faction.postureBase, faction.posture) : { ...faction.posture };
};

/** Reallocation still available this quarter, in points (0 to inertia). */
export const getPostureHeadroom = (faction: FactionState): number => {
  ensurePosture(faction);
  return Math.max(0, BALANCE.posture.inertia - postureShift(faction.postureBase, faction.posture));
};

export interface PostureResult {
  /** The posture now in force. */
  posture: Posture;
  /** True when the request was reduced to respect the inertia limit. */
  clamped: boolean;
  /** Reallocation left this quarter after the change, in points. */
  headroom: number;
}

/**
 * Set a faction's posture. The request is normalised to integers summing to 100, then limited so that
 * at most BALANCE.posture.inertia points differ from the posture the faction started the quarter with.
 */
export const setPosture = (state: GameState, factionId: string, requested: Partial<Record<PostureKey, number>>): PostureResult => {
  const faction = state.factions[factionId];
  if (!faction) throw new Error(`Unknown faction: ${factionId}`);
  ensurePosture(faction);
  const wanted = normalizePosture(requested, faction.posture);
  const limited = limitShift(faction.postureBase, wanted, BALANCE.posture.inertia);
  faction.posture = limited;
  return {
    posture: { ...limited },
    clamped: POSTURE_KEYS.some((key) => limited[key] !== wanted[key]),
    headroom: Math.max(0, BALANCE.posture.inertia - postureShift(faction.postureBase, limited)),
  };
};

/** Cap how far `desired` may move from the current posture this quarter. Used by scripted AI planners. */
export const limitedPosture = (faction: FactionState, desired: Partial<Record<PostureKey, number>>): Posture => {
  ensurePosture(faction);
  return limitShift(faction.postureBase, normalizePosture(desired, faction.posture), BALANCE.posture.inertia);
};

/** Products share (R2): capital per quarter for labs, influence for governments. Pure; callers supply free compute. */
export const getProductYield = (faction: FactionState, freeCompute: number, products: number): { resource: 'capital' | 'influence'; amount: number } => {
  ensurePosture(faction);
  const P = BALANCE.research.products;
  const government = faction.type === 'government';
  return {
    resource: government ? 'influence' : 'capital',
    amount: freeCompute * faction.posture.products / 100 * (government ? P.governmentYield : P.labYield) * (1 + P.productBonus * products) * (government ? 1 : getResearchPerks(faction).productIncomeMult),
  };
};
