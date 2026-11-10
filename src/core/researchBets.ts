/**
 * Pure rules over the research-bet data (Plans/OVERHAUL_V2.md section 12).
 * No game-state mutation. `owned` is any iterable of owned bet ids.
 */
import type { FactionType } from './types.js';
import { RESEARCH_BETS } from '../data/researchBets.js';
import type { BetPerks, ResearchBet, ResearchTrack } from '../data/researchBets.js';

export type { BetPerks, ResearchBet, ResearchTrack, BetKind } from '../data/researchBets.js';

export type OwnedIds = Iterable<string>;

/** Neutral perks: aggregating nothing yields exactly this. Multipliers 1, additive fields 0, flags false. */
export const BASE_PERKS: BetPerks = {
  researchMult: 1,
  researchMultWithAgreement: 1,
  computeResearchBonus: 0,
  capabilityPerLaterMilestone: 0,
  productIncomePerProduct: 0,
  productIncomeMult: 1,
  upkeepPerQuarter: 0,
  computeBuildYieldMult: 1,
  computeUpkeepMult: 1,
  influencePerQuarter: 0,
  agreementUpkeepDelta: 0,
  foreignAgreementUpkeepDelta: 0,
  safetyDeficitDelta: 0,
  incidentChanceMult: 1,
  incidentDamageMult: 1,
  assuranceDecayDelta: 0,
  bandHalfWidthDelta: 0,
  launchRiskDelta: 0,
  finalRunAssurance: 0,
  containedShare: 0,
  relaunchCooldownDelta: 0,
  validationSpeedMult: 1,
  jointEvalMult: 1,
  shareSafetyBonus: 0,
  revealsBandHalf: false,
  licenceEligible: false,
  foreignMarketEligible: false,
  runThresholdDelta: 0,
  runCapitalMult: 1,
  runDurationDelta: 0,
  finalRunThresholdDelta: 0,
  finalRunCapitalMult: 1,
  finalRunDurationDelta: 0,
  stagedRelease: false,
  stagedReleaseBandMult: 1,
  windowPublicEarlyQuarters: 0,
  espionageDefenceMult: 1,
  sabotageDefenceMult: 1,
  espionageSuccessBonus: 0,
  sabotageDelayBonus: 0,
  detectedTensionDelta: 0,
  rivalSpilloverShare: 0,
  rivalCapabilityGrant: 0,
  secretResearchBonusLost: false,
  regionDriftTowardBloc: false,
  injunctionCostMult: 1,
  injunctionDelayDelta: 0,
  exportControlDurationDelta: 0,
  licenceAcceptanceBonus: 0,
  licenceFloorDelta: 0,
  domesticLabTrustDelta: 0,
  allLabTrustDelta: 0,
  inspectionIntelOnLicensed: false,
  licensedBandNarrowing: 0,
  allianceWeightMult: 1,
  computeGrant: 0,
  hardPowerGrant: 0,
  hostsLabTrainingCompute: false,
};

const ORDER = new Map<string, number>(RESEARCH_BETS.map((b, i) => [b.id, i]));
const BY_ID = new Map<string, ResearchBet>(RESEARCH_BETS.map((b) => [b.id, b]));

export function getBet(id: string): ResearchBet | undefined {
  return BY_ID.get(id);
}

/** All nodes a faction type can research, in data order. */
export function betsFor(factionType: FactionType): ResearchBet[] {
  return RESEARCH_BETS.filter((b) => b.allowedFor.includes(factionType));
}

export interface ForkGroup {
  id: string;
  /** Player-facing heading, for example "How you build". */
  label: string;
  track: ResearchTrack;
  options: ResearchBet[];
}

export function forkGroups(factionType: FactionType): ForkGroup[] {
  const groups = new Map<string, ForkGroup>();
  for (const b of betsFor(factionType)) {
    if (b.kind !== 'fork' || !b.fork) continue;
    let g = groups.get(b.fork);
    if (!g) {
      g = { id: b.fork, label: b.forkLabel ?? b.fork, track: b.track, options: [] };
      groups.set(b.fork, g);
    }
    g.options.push(b);
  }
  return [...groups.values()];
}

export interface BetLine {
  id: string;
  name: string;
  track: ResearchTrack;
  /** Levels in order (index 0 = level I). */
  levels: ResearchBet[];
}

export function betLines(factionType: FactionType): BetLine[] {
  const lines = new Map<string, BetLine>();
  for (const b of betsFor(factionType)) {
    if (!b.line) continue;
    let l = lines.get(b.line);
    if (!l) {
      l = { id: b.line, name: b.lineName ?? b.line, track: b.track, levels: [] };
      lines.set(b.line, l);
    }
    l.levels.push(b);
  }
  for (const l of lines.values()) l.levels.sort((a, c) => (a.level ?? 0) - (c.level ?? 0));
  return [...lines.values()];
}

function toSet(owned: OwnedIds): Set<string> {
  return owned instanceof Set ? owned : new Set(owned);
}

/** True when another option of the same fork is owned. */
export function isClosed(owned: OwnedIds, id: string): boolean {
  const bet = BY_ID.get(id);
  if (!bet || bet.kind !== 'fork' || !bet.fork) return false;
  const set = toSet(owned);
  return RESEARCH_BETS.some((o) => o.id !== id && o.fork === bet.fork && set.has(o.id));
}

function previousLevelId(bet: ResearchBet): string | null {
  if (!bet.line || !bet.level || bet.level <= 1) return null;
  return `${bet.line}_${bet.level - 1}`;
}

/** Prerequisites met, anyOf satisfied, not owned, not closed, previous level owned, allowed for the faction type. */
export function canStart(owned: OwnedIds, id: string, factionType: FactionType): boolean {
  const bet = BY_ID.get(id);
  if (!bet || !bet.allowedFor.includes(factionType)) return false;
  const set = toSet(owned);
  if (set.has(id) || isClosed(set, id)) return false;
  if (!bet.prereqs.every((p) => set.has(p))) return false;
  if (bet.anyOf.length > 0 && !bet.anyOf.some((p) => set.has(p))) return false;
  const prev = previousLevelId(bet);
  if (prev && !set.has(prev)) return false;
  return true;
}

export type Choice =
  | { type: 'node'; bet: ResearchBet }
  | { type: 'fork'; fork: string; label: string; options: ResearchBet[] };

export type AvailableChoices = Record<ResearchTrack, Choice[]>;

/** What the faction could choose next, by track. Fork options are listed together as one group. */
export function availableChoices(owned: OwnedIds, factionType: FactionType): AvailableChoices {
  const set = toSet(owned);
  const out: AvailableChoices = { capability: [], safety: [] };
  const seenForks = new Set<string>();
  for (const b of betsFor(factionType)) {
    if (!canStart(set, b.id, factionType)) continue;
    if (b.kind === 'fork' && b.fork) {
      if (seenForks.has(b.fork)) continue;
      seenForks.add(b.fork);
      const options = betsFor(factionType).filter(
        (o) => o.fork === b.fork && canStart(set, o.id, factionType),
      );
      out[b.track].push({ type: 'fork', fork: b.fork, label: b.forkLabel ?? b.fork, options });
    } else {
      out[b.track].push({ type: 'node', bet: b });
    }
  }
  return out;
}

const NEUTRAL_KEYS = Object.keys(BASE_PERKS) as (keyof BetPerks)[];

/** Combined perks of the owned ids: *Mult fields multiplied, numbers summed, flags OR-ed. Unknown ids are ignored. */
export function aggregatePerks(owned: OwnedIds): BetPerks {
  const result: BetPerks = { ...BASE_PERKS };
  const r = result as unknown as Record<string, number | boolean>;
  for (const id of toSet(owned)) {
    const perks = BY_ID.get(id)?.perks;
    if (!perks) continue;
    for (const key of Object.keys(perks) as (keyof BetPerks)[]) {
      const v = perks[key];
      if (v === undefined) continue;
      if (typeof v === 'boolean') r[key] = (r[key] as boolean) || v;
      else if (key.includes('Mult')) r[key] = (r[key] as number) * v;
      else r[key] = (r[key] as number) + v;
    }
  }
  // Remove float dust from repeated addition and multiplication.
  for (const key of NEUTRAL_KEYS) {
    const v = r[key];
    if (typeof v === 'number') r[key] = Math.round(v * 1e9) / 1e9;
  }
  return result;
}

/** The next lab or government milestone not yet owned (lowest cost first), or null when all are done. */
export function nextMilestone(owned: OwnedIds, factionType: FactionType): ResearchBet | null {
  const set = toSet(owned);
  const pending = betsFor(factionType)
    .filter((b) => b.kind === 'milestone' && !set.has(b.id))
    .sort((a, b) => a.cost - b.cost);
  return pending[0] ?? null;
}

function needed(
  id: string,
  set: Set<string>,
  factionType: FactionType,
  trail: Set<string>,
): Map<string, ResearchBet> | null {
  if (set.has(id)) return new Map();
  const bet = BY_ID.get(id);
  if (!bet || !bet.allowedFor.includes(factionType) || isClosed(set, id) || trail.has(id)) return null;
  const next = new Set(trail).add(id);
  const out = new Map<string, ResearchBet>([[id, bet]]);
  const required = [...bet.prereqs];
  const prev = previousLevelId(bet);
  if (prev) required.push(prev);
  for (const r of required) {
    const sub = needed(r, set, factionType, next);
    if (!sub) return null;
    sub.forEach((v, k) => out.set(k, v));
  }
  if (bet.anyOf.length > 0 && !bet.anyOf.some((a) => set.has(a))) {
    let best: Map<string, ResearchBet> | null = null;
    let bestCost = Infinity;
    for (const a of bet.anyOf) {
      const sub = needed(a, set, factionType, next);
      if (!sub) continue;
      const c = sum(sub);
      if (c < bestCost) {
        best = sub;
        bestCost = c;
      }
    }
    if (!best) return null;
    best.forEach((v, k) => out.set(k, v));
  }
  return out;
}

function sum(m: Map<string, ResearchBet>): number {
  let t = 0;
  m.forEach((b) => (t += b.cost));
  return t;
}

/**
 * Cheapest legal path to `id`: the ids still to buy (including `id`), in data order, which respects prerequisites.
 * Empty when owned; null when unreachable (closed by a fork, wrong faction type, unknown id).
 */
export function pathTo(owned: OwnedIds, id: string, factionType: FactionType): ResearchBet[] | null {
  const plan = needed(id, toSet(owned), factionType, new Set());
  if (!plan) return null;
  const bets = [...plan.values()];
  // Two options of one fork in a single plan cannot both be bought.
  const forks = new Set<string>();
  for (const b of bets) {
    if (b.fork) {
      if (forks.has(b.fork)) return null;
      forks.add(b.fork);
    }
  }
  return bets.sort((a, b) => ORDER.get(a.id)! - ORDER.get(b.id)!);
}

/** Total cost of the cheapest legal path to `id`. 0 when owned, Infinity when it cannot be reached. */
export function remainingCostTo(owned: OwnedIds, id: string, factionType: FactionType): number {
  const path = pathTo(owned, id, factionType);
  return path ? path.reduce((t, b) => t + b.cost, 0) : Infinity;
}

type Line = (p: BetPerks) => string | null;

const pct = (m: number) => Math.round(Math.abs(m - 1) * 100);
const signed = (n: number, unit = '') => `${n > 0 ? '+' : '-'}${Math.abs(Math.round(n * 1000) / 1000)}${unit}`;
const mult = (label: string, key: keyof BetPerks): Line => (p) => {
  const v = p[key] as number;
  return v === 1 ? null : `${label} ${v > 1 ? '+' : '-'}${pct(v)}%`;
};
const num = (label: string, key: keyof BetPerks, unit = '', scale = 1): Line => (p) => {
  const v = p[key] as number;
  return v === 0 ? null : `${label} ${signed(v * scale, unit)}`;
};
const flag = (text: string, key: keyof BetPerks): Line => (p) => (p[key] ? text : null);

const DESCRIBERS: Line[] = [
  mult('Research output', 'researchMult'),
  mult('Research output while in an agreement', 'researchMultWithAgreement'),
  num('Compute counts more for research', 'computeResearchBonus', '%', 100),
  num('Capability at each later milestone', 'capabilityPerLaterMilestone'),
  num('Capital per product', 'productIncomePerProduct'),
  mult('Product income', 'productIncomeMult'),
  num('Capital upkeep per quarter', 'upkeepPerQuarter'),
  mult('Compute build yield', 'computeBuildYieldMult'),
  mult('Compute upkeep', 'computeUpkeepMult'),
  num('Influence per quarter', 'influencePerQuarter'),
  num('Agreement upkeep per quarter', 'agreementUpkeepDelta'),
  num('Foreign agreement upkeep per quarter', 'foreignAgreementUpkeepDelta'),
  num('Safety deficit', 'safetyDeficitDelta'),
  mult('Incident chance', 'incidentChanceMult'),
  mult('Incident damage', 'incidentDamageMult'),
  num('Assurance decay per generation', 'assuranceDecayDelta', ' points', 100),
  num('Risk band half-width', 'bandHalfWidthDelta'),
  num('Launch risk', 'launchRiskDelta'),
  num('Assurance when the final run completes', 'finalRunAssurance'),
  num('Catastrophe chance moved to contained failure', 'containedShare', '%', 100),
  num('Relaunch cooldown after a contained failure', 'relaunchCooldownDelta', ' quarters'),
  mult('Validation speed', 'validationSpeedMult'),
  mult('Joint evaluation assurance', 'jointEvalMult'),
  num('Assurance from sharing safety work', 'shareSafetyBonus'),
  flag('Shows which half of the band holds the true risk', 'revealsBandHalf'),
  flag('Eligible for government licences', 'licenceEligible'),
  flag('Eligible for foreign markets', 'foreignMarketEligible'),
  num('Training run compute needed', 'runThresholdDelta'),
  mult('Training run capital cost', 'runCapitalMult'),
  num('Training run length', 'runDurationDelta', ' quarters'),
  num('Final run compute needed', 'finalRunThresholdDelta'),
  mult('Final run capital cost', 'finalRunCapitalMult'),
  num('Final run length', 'finalRunDurationDelta', ' quarters'),
  flag('Limited release before launch', 'stagedRelease'),
  mult('Risk band during staged release', 'stagedReleaseBandMult'),
  num('Launch window becomes public earlier', 'windowPublicEarlyQuarters', ' quarters'),
  mult('Espionage against you succeeds', 'espionageDefenceMult'),
  mult('Sabotage against you succeeds', 'sabotageDefenceMult'),
  num('Your espionage success', 'espionageSuccessBonus', ' points', 100),
  num('Your sabotage delay', 'sabotageDelayBonus', ' quarters'),
  num('Tension when your covert action is detected', 'detectedTensionDelta'),
  num('Rival spillover of your capability output', 'rivalSpilloverShare', '%', 100),
  num('Capability research given to every rival', 'rivalCapabilityGrant'),
  flag('Secret research gives no bonus', 'secretResearchBonusLost'),
  flag('Contested regions drift toward your bloc', 'regionDriftTowardBloc'),
  mult('Injunction influence cost', 'injunctionCostMult'),
  num('Injunction delay', 'injunctionDelayDelta', ' quarters'),
  num('Export controls last', 'exportControlDurationDelta', ' quarters'),
  num('Labs accept licences', 'licenceAcceptanceBonus', ' points', 100),
  num('Licence assurance floor', 'licenceFloorDelta'),
  num('Trust with domestic labs', 'domesticLabTrustDelta'),
  num('Trust with every lab', 'allLabTrustDelta'),
  flag('Inspection-grade intel on licensed labs', 'inspectionIntelOnLicensed'),
  num('Licensed labs\' risk band narrows by', 'licensedBandNarrowing'),
  mult('Agreements count toward alliance', 'allianceWeightMult'),
  num('Compute from programs', 'computeGrant'),
  num('Hard power from programs', 'hardPowerGrant'),
  flag('Can host a lab\'s training-run compute', 'hostsLabTrainingCompute'),
];

/** Short player-facing lines for every non-neutral field of `perks`. */
export function describePerks(perks: Partial<BetPerks>): string[] {
  const full: BetPerks = { ...BASE_PERKS, ...perks };
  return DESCRIBERS.map((d) => d(full)).filter((l): l is string => l !== null);
}
