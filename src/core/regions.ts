/**
 * Contested regions (spec R8, package W1).
 *
 * Five places between the two blocs (Taiwan's fabs, Dutch lithography, Gulf compute, the EU market and the
 * Indian market) each carry an alignment from -100 (PRC bloc) to +100 (US bloc). It drifts every quarter,
 * moves when a faction courts or pressures it, and decides three things:
 *   - fab and lithography alignment scale each bloc's compute build and lease yield (0.7x to 1.2x);
 *   - a market counts toward a lab's market access when aligned to its bloc by 30, or under a licence;
 *   - Gulf compute leases cost 2 less per quarter for the aligned bloc.
 * Every number is in `BALANCE.regions`. This module only reads campaign state through `ensureCampaignState`.
 */

import type { ActionChoice, FactionState, GameState, ResourceKey } from './types.js';
import { BALANCE } from './constants.js';
import { ensureCampaignState, homeGovernment, type CampaignState, type StrategicAsset } from './campaign.js';
import { getResearchPerks } from './researchStrategy.js';
import { applyResourceDelta } from './stats.js';
import { clamp } from './utils.js';

export type Bloc = 'us' | 'prc';
/** -2 firmly PRC, -1 leans PRC, 0 non-aligned, 1 leans US, 2 firmly US. */
export type RegionLean = -2 | -1 | 0 | 1 | 2;

export interface RegionShocks { incident: number; exposure: number; espionage: number }
export interface RegionGate { assetId: string; minAssurance: number; until: number }
export interface RegionState {
  /** Last published lean per asset, used to log threshold crossings once. */
  lean: Record<string, RegionLean>;
  /** Public failures this quarter per faction, consumed by `tickRegions`. */
  shocks: Record<string, RegionShocks>;
  /** `${factionId}:${assetId}` -> first turn that faction may court or pressure that region again. */
  cooldowns: Record<string, number>;
  /** Lab id -> conditions on its access to a market (the EU AI Act event). */
  gates: Record<string, RegionGate[]>;
}

export const newRegionState = (): RegionState => ({ lean: {}, shocks: {}, cooldowns: {}, gates: {} });

export const REGION_ACTIONS = new Set(['court_region', 'pressure_region']);

interface RegionInfo { assetId: string; label: string; aliases: string[] }
export const REGIONS: RegionInfo[] = [
  { assetId: 'taiwan_fabs', label: 'Taiwan', aliases: ['taiwan', 'tsmc', 'taipei', 'taiwan fabs', 'chip fabs'] },
  { assetId: 'netherlands_litho', label: 'Netherlands', aliases: ['netherlands', 'dutch', 'holland', 'asml', 'lithography', 'litho'] },
  { assetId: 'gulf_compute', label: 'Gulf', aliases: ['gulf', 'uae', 'emirates', 'saudi', 'qatar', 'abu dhabi'] },
  { assetId: 'eu_market', label: 'EU', aliases: ['eu', 'europe', 'european', 'brussels'] },
  { assetId: 'india_market', label: 'India', aliases: ['india', 'indian', 'delhi'] },
];
export const REGION_ASSET_IDS = REGIONS.map((r) => r.assetId);

export const regionLabel = (assetId: string): string => REGIONS.find((r) => r.assetId === assetId)?.label ?? assetId;

/** Resolve an asset id, a region name or a phrase containing one ("the Gulf states") to an asset id. */
export function resolveRegionId(input: string | undefined | null): string | null {
  if (!input) return null;
  const text = input.toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (!text) return null;
  for (const region of REGIONS) if (region.assetId.replace(/_/g, ' ') === text || region.label.toLowerCase() === text) return region.assetId;
  for (const region of REGIONS) {
    if (region.aliases.some((alias) => new RegExp(`(^|[^a-z])${alias}([^a-z]|$)`).test(text))) return region.assetId;
  }
  return null;
}

/** The region a choice acts on: `targetRegionId`, or a region named in `targetFactionId`. */
export const choiceRegionId = (choice: ActionChoice): string | null => resolveRegionId(choice.targetRegionId) ?? resolveRegionId(choice.targetFactionId);

export const blocOf = (factionId: string): Bloc => (homeGovernment(factionId) === 'cn_gov' ? 'prc' : 'us');
export const blocGovernment = (bloc: Bloc): string => (bloc === 'us' ? 'us_gov' : 'cn_gov');
export const blocName = (bloc: Bloc): string => (bloc === 'us' ? 'US' : 'PRC');
const otherBloc = (bloc: Bloc): Bloc => (bloc === 'us' ? 'prc' : 'us');

export const contestedAssets = (state: GameState): StrategicAsset[] => ensureCampaignState(state).assets.filter((a) => a.contested);
const assetById = (state: GameState, assetId: string): StrategicAsset | undefined => contestedAssets(state).find((a) => a.id === assetId);

/** Alignment of a region toward a bloc: +100 fully theirs, -100 fully the rival's. */
export const alignmentToward = (asset: StrategicAsset | undefined, bloc: Bloc): number => {
  const a = asset?.alignment ?? 0;
  return bloc === 'us' ? a : -a;
};

const leanLevel = (alignment: number, current: RegionLean | undefined): RegionLean => {
  const { lean, firm } = BALANCE.regions;
  const sign = Math.sign(alignment);
  const abs = Math.abs(alignment);
  const same = current !== undefined && current !== 0 && Math.sign(current) === sign;
  // A little hysteresis so a region sitting on a threshold does not log every quarter.
  const firmAt = same && Math.abs(current!) === 2 ? firm - 3 : firm;
  const leanAt = same ? lean - 3 : lean;
  if (abs >= firmAt) return (2 * sign) as RegionLean;
  if (abs >= leanAt) return sign as RegionLean;
  return 0;
};

export function leanOfAlignment(alignment: number): RegionLean {
  return leanLevel(alignment, undefined);
}

/** Plain words for who a region leans toward. */
export function describeLean(alignment: number): string {
  const level = leanOfAlignment(alignment);
  if (level === 0) return 'non-aligned';
  return `${Math.abs(level) === 2 ? 'firmly aligned with' : 'leaning toward'} the ${blocName(level > 0 ? 'us' : 'prc')} bloc`;
}

const syncOwner = (asset: StrategicAsset): void => {
  const a = asset.alignment ?? 0;
  if (a > 0) asset.ownerId = 'us_gov';
  else if (a < 0) asset.ownerId = 'cn_gov';
};

const announceLean = (state: GameState, asset: StrategicAsset, from: RegionLean | undefined, to: RegionLean): void => {
  const label = regionLabel(asset.id);
  if (from === undefined || from === to) return;
  const bloc = blocName(to > 0 ? 'us' : 'prc');
  if (to === 0) state.log.push(`${label} is now non-aligned.`);
  else if (Math.abs(to) === 2) state.log.push(`${label} is now firmly aligned with the ${bloc} bloc.`);
  else if (from !== 0 && Math.sign(from) === Math.sign(to)) state.log.push(`${label} has slipped back to leaning toward the ${bloc} bloc.`);
  else state.log.push(`${label} now leans toward the ${bloc} bloc.`);
};

/** Move a region by `delta` (+ toward the US bloc). Logs a public line when it crosses a threshold. Returns the change applied. */
export function shiftAlignment(state: GameState, assetId: string, delta: number): number {
  const asset = assetById(state, assetId);
  if (!asset) return 0;
  const rs = ensureCampaignState(state).regions;
  const before = asset.alignment ?? 0;
  if (rs.lean[asset.id] === undefined) rs.lean[asset.id] = leanLevel(before, undefined);
  const after = Math.round(clamp(before + delta, -100, 100) * 10) / 10;
  asset.alignment = after;
  syncOwner(asset);
  const level = leanLevel(after, rs.lean[asset.id]);
  announceLean(state, asset, rs.lean[asset.id], level);
  rs.lean[asset.id] = level;
  return after - before;
}

/** Move a region toward `bloc` by `magnitude` points (negative moves it away). */
export const shiftToward = (state: GameState, assetId: string, bloc: Bloc, magnitude: number): number =>
  Math.abs(shiftAlignment(state, assetId, bloc === 'us' ? magnitude : -magnitude)) * Math.sign(magnitude);

// ---------------------------------------------------------------------------
// Quarterly drift
// ---------------------------------------------------------------------------

/** Record a public failure (incident, exposure, detected espionage or sabotage) that pushes regions away from the offender's bloc. */
export function noteRegionShock(state: GameState, factionId: string, kind: keyof RegionShocks): void {
  if (!state.factions[factionId]) return;
  const shocks = ensureCampaignState(state).regions.shocks;
  shocks[factionId] ??= { incident: 0, exposure: 0, espionage: 0 };
  shocks[factionId][kind] += 1;
}

const influenceShare: Record<StrategicAsset['kind'], number> = { fab: 0.7, lithography: 0.7, compute: 0.5, chips: 0.5, market: 0.3 };

/** Weighted mean of influence and trust over a bloc's factions (governments count more). */
function blocStrength(state: GameState, bloc: Bloc, kind: StrategicAsset['kind']): number {
  const P = BALANCE.regions.pull;
  const share = influenceShare[kind] ?? 0.5;
  let total = 0, weight = 0;
  for (const f of Object.values(state.factions)) {
    if (blocOf(f.id) !== bloc) continue;
    const w = f.type === 'government' ? P.governmentWeight : 1;
    total += w * (f.resources.influence * share + f.resources.trust * (1 - share));
    weight += w;
  }
  return weight ? total / weight : 0;
}

/** One quarter of drift for every contested region. Called once per turn by the engine. */
export function tickRegions(state: GameState, rng?: () => number): void {
  const R = BALANCE.regions;
  const campaign = ensureCampaignState(state);
  const rs = campaign.regions;

  // Safety incidents this quarter count as failures of the lab's bloc.
  for (const [id, f] of Object.entries(campaign.factions)) {
    if (state.factions[id]?.type === 'lab' && f.safety.lastIncidentTurn === state.turn) noteRegionShock(state, id, 'incident');
  }
  const push: Record<Bloc, number> = { us: 0, prc: 0 };
  for (const [id, s] of Object.entries(rs.shocks)) {
    if (!state.factions[id]) continue;
    push[blocOf(id)] += s.incident * R.shock.incident + s.exposure * R.shock.exposure + s.espionage * R.shock.espionage;
  }
  const shock = Math.min(push.prc, R.shock.cap) - Math.min(push.us, R.shock.cap);
  rs.shocks = {};

  let perk = 0;
  for (const f of Object.values(state.factions)) {
    if (f.type === 'lab' && getResearchPerks(f).regionDriftTowardBloc) perk += (blocOf(f.id) === 'us' ? 1 : -1) * R.openWeightsPull;
  }

  for (const asset of contestedAssets(state)) {
    const gap = blocStrength(state, 'us', asset.kind) - blocStrength(state, 'prc', asset.kind);
    const pull = clamp(gap * R.pull.perPoint, -R.maxDriftPerQuarter, R.maxDriftPerQuarter);
    // Seeded noise so regions do not all move in lockstep (none without an rng).
    const noise = rng ? (rng() * 2 - 1) * R.noise : 0;
    let delta = pull + shock + perk + noise;
    const a = asset.alignment ?? 0;
    // Drift further out is harder than drift back toward neutral.
    if (Math.sign(delta) === Math.sign(a) && a !== 0) delta *= 1 - R.resistance * Math.abs(a) / 100;
    delta = clamp(delta, -R.maxDriftPerQuarter, R.maxDriftPerQuarter);
    shiftAlignment(state, asset.id, Math.round(delta * 10) / 10);
  }
}

// ---------------------------------------------------------------------------
// Effects (R8)
// ---------------------------------------------------------------------------

const yieldAt = (towardBloc: number): number => {
  const E = BALANCE.regions.effects;
  return towardBloc >= 0 ? 1 + (E.yieldMax - 1) * towardBloc / 100 : 1 + (1 - E.yieldMin) * towardBloc / 100;
};

/** Multiplier on a faction's compute build and lease yield from Taiwan's and the Netherlands' alignment. */
export function regionComputeYield(state: GameState, factionId: string): number {
  const bloc = blocOf(factionId);
  const parts = contestedAssets(state).filter((a) => a.kind === 'fab' || a.kind === 'lithography').map((a) => yieldAt(alignmentToward(a, bloc)));
  if (!parts.length) return 1;
  return Math.round(parts.reduce((s, v) => s + v, 0) / parts.length * 100) / 100;
}

/** Capital per quarter off each compute lease while the Gulf leans to the faction's bloc. */
export function gulfLeaseDiscount(state: GameState, factionId: string): number {
  const E = BALANCE.regions.effects;
  const gulf = assetById(state, 'gulf_compute');
  return gulf && alignmentToward(gulf, blocOf(factionId)) >= E.gulfLeaseAlignment ? E.gulfLeaseDiscount : 0;
}

const marketGateOk = (state: GameState, labId: string, assetId: string): boolean => {
  const lab = state.factions[labId];
  return !(ensureCampaignState(state).regions.gates[labId] ?? []).some((g) => g.assetId === assetId && g.until >= state.turn && lab.safetyScore < g.minAssurance);
};

interface MarketReason { assetId: string; label: string; counts: boolean; reason: string }
function contestedMarkets(state: GameState, labId: string): MarketReason[] {
  const E = BALANCE.regions.effects;
  const lab = state.factions[labId];
  if (!lab || lab.type !== 'lab') return [];
  const bloc = blocOf(labId);
  // Governments that hold an active licence over this lab: a market leaning toward their bloc is open to the lab.
  const licensors = ensureCampaignState(state).agreements.filter((a) => a.kind === 'license' && a.status === 'active' && a.endTurn >= state.turn && a.targetId === labId).map((a) => a.proposerId);
  return contestedAssets(state).filter((a) => a.kind === 'market').map((asset) => {
    const toward = alignmentToward(asset, bloc);
    const label = regionLabel(asset.id);
    if (!marketGateOk(state, labId, asset.id)) return { assetId: asset.id, label, counts: false, reason: `Access to the ${label} market needs more assurance (enforcement)` };
    if (toward >= E.marketAlignment) return { assetId: asset.id, label, counts: true, reason: `${label} is aligned with your bloc` };
    const licensor = licensors.find((g) => alignmentToward(asset, blocOf(g)) >= BALANCE.regions.lean);
    if (licensor) return { assetId: asset.id, label, counts: true, reason: `Your licence from ${state.factions[licensor]?.name ?? licensor} opens the ${label} market` };
    return { assetId: asset.id, label, counts: false, reason: toward <= -E.marketAlignment ? `${label} is aligned against your bloc` : `${label} is not yet aligned with your bloc (needs ${E.marketAlignment})` };
  });
}

/** Contested markets that count toward a lab's market access. */
export const contestedMarketAccess = (state: GameState, factionId: string): number => contestedMarkets(state, factionId).filter((m) => m.counts).length;

export interface RegionEffects {
  /** Build and lease yield multiplier for this faction's bloc. */
  computeYield: number;
  /** Capital off each lease per quarter. */
  gulfLeaseDiscount: number;
  /** Market access from contested markets. */
  marketAccess: number;
  markets: MarketReason[];
  regions: Array<{ assetId: string; label: string; alignment: number; towardYou: number; lean: string }>;
}

/** Everything the regions do for one faction, for the economy forecast and the map cards. */
export function getRegionEffects(state: GameState, factionId: string): RegionEffects {
  const bloc = blocOf(factionId);
  const markets = contestedMarkets(state, factionId);
  return {
    computeYield: regionComputeYield(state, factionId),
    gulfLeaseDiscount: gulfLeaseDiscount(state, factionId),
    marketAccess: markets.filter((m) => m.counts).length,
    markets,
    regions: contestedAssets(state).map((a) => ({ assetId: a.id, label: regionLabel(a.id), alignment: a.alignment ?? 0, towardYou: alignmentToward(a, bloc), lean: describeLean(a.alignment ?? 0) })),
  };
}

/** Final control of each region: which bloc it leans toward at all, or neither. */
export function regionControl(state: GameState): Record<string, 'us' | 'prc' | 'neutral'> {
  const out: Record<string, 'us' | 'prc' | 'neutral'> = {};
  for (const a of contestedAssets(state)) {
    const level = leanOfAlignment(a.alignment ?? 0);
    out[a.id] = level > 0 ? 'us' : level < 0 ? 'prc' : 'neutral';
  }
  return out;
}

// ---------------------------------------------------------------------------
// Moves: court_region and pressure_region
// ---------------------------------------------------------------------------

/** Points a faction's courting moves a region: more when its trust is high. */
export function courtShift(faction: FactionState): number {
  const C = BALANCE.regions.court;
  return C.shift + (faction.resources.trust >= C.highTrust ? C.highTrustBonus : faction.resources.trust >= C.midTrust ? C.midTrustBonus : 0);
}

/** The resource a faction pays for court_region: labs pay capital, governments influence, either falling back to the other. */
export function courtPayment(faction: FactionState): ResourceKey | null {
  const cost = BALANCE.regions.court.cost;
  const order: ResourceKey[] = faction.type === 'lab' ? ['capital', 'influence'] : ['influence', 'capital'];
  return order.find((key) => faction.resources[key] >= cost) ?? null;
}

/** Resource cost of a region move, for budgeting a plan. */
export function regionActionCost(faction: FactionState, actionId: string): Partial<Record<ResourceKey, number>> {
  if (actionId === 'court_region') {
    const key = courtPayment(faction);
    return key ? { [key]: -BALANCE.regions.court.cost } : {};
  }
  if (actionId === 'pressure_region') return { influence: -BALANCE.regions.pressure.influenceCost };
  return {};
}

const cooldownKey = (factionId: string, assetId: string): string => `${factionId}:${assetId}`;

/** Why a region move is not legal, or null. `turn` is the turn the move would resolve on. */
export function getRegionActionIssue(state: GameState, factionId: string, choice: ActionChoice, turn: number = state.turn): string | null {
  const faction = state.factions[factionId];
  if (!faction || !REGION_ACTIONS.has(choice.actionId)) return null;
  const assetId = choiceRegionId(choice);
  const asset = assetId ? assetById(state, assetId) : undefined;
  if (!asset) return 'Choose a contested region: Taiwan, the Netherlands, the Gulf, the EU or India.';
  if (choice.actionId === 'pressure_region' && faction.type !== 'government') return 'Only governments can pressure a region.';
  const cap = choice.actionId === 'court_region' ? BALANCE.regions.court.maxAlignment : BALANCE.regions.pressure.maxAlignment;
  const bloc = blocOf(factionId);
  if (alignmentToward(asset, bloc) >= cap) return `${regionLabel(asset.id)} is already firmly in your bloc.`;
  const until = ensureCampaignState(state).regions.cooldowns[cooldownKey(factionId, asset.id)] ?? -1;
  if (until > turn) return `You acted on ${regionLabel(asset.id)} recently; available again on turn ${until}.`;
  if (choice.actionId === 'court_region' && !courtPayment(faction)) return `Insufficient capital or influence: requires ${BALANCE.regions.court.cost} of either.`;
  return null;
}

/** Order text for the interface and prompts. */
export const REGION_MOVE_EFFECT: Record<string, string> = {
  court_region: `Move a chosen region ${BALANCE.regions.court.shift} points (up to ${BALANCE.regions.court.shift + BALANCE.regions.court.highTrustBonus} with high trust) toward your bloc, in public. Costs ${BALANCE.regions.court.cost} capital or ${BALANCE.regions.court.cost} influence`,
  pressure_region: `Move a chosen region ${BALANCE.regions.pressure.shift} points toward your bloc; tension with the other bloc's government rises ${BALANCE.regions.pressure.tension}. Costs ${BALANCE.regions.pressure.influenceCost} influence`,
};

/** Resolve court_region. The action has already been validated. */
export function courtRegion(state: GameState, faction: FactionState, assetId: string): void {
  const C = BALANCE.regions.court;
  const key = courtPayment(faction);
  if (key) applyResourceDelta(faction, { [key]: -C.cost });
  const bloc = blocOf(faction.id);
  ensureCampaignState(state).regions.cooldowns[cooldownKey(faction.id, assetId)] = state.turn + C.cooldown;
  const moved = shiftToward(state, assetId, bloc, courtShift(faction));
  state.log.push(`${faction.name} courted ${regionLabel(assetId)} in public: it moved ${Math.round(moved * 10) / 10} points toward the ${blocName(bloc)} bloc.`);
}

/** Resolve pressure_region (the influence cost is charged by the engine from the action definition). */
export function pressureRegion(state: GameState, faction: FactionState, assetId: string): void {
  const P = BALANCE.regions.pressure;
  const bloc = blocOf(faction.id);
  ensureCampaignState(state).regions.cooldowns[cooldownKey(faction.id, assetId)] = state.turn + P.cooldown;
  const moved = shiftToward(state, assetId, bloc, P.shift);
  const rival = blocGovernment(otherBloc(bloc));
  const key = [faction.id, rival].sort().join(':');
  state.tensions.set(key, clamp((state.tensions.get(key) ?? 0) + P.tension, 0, 100));
  state.log.push(`${faction.name} pressured ${regionLabel(assetId)}: it moved ${Math.round(moved * 10) / 10} points toward the ${blocName(bloc)} bloc, and tension with ${state.factions[rival]?.name ?? rival} rose ${P.tension}.`);
}

// ---------------------------------------------------------------------------
// Scripted use of the moves
// ---------------------------------------------------------------------------

/**
 * A bounded, in-character region move for a scripted faction, or null. Governments act at most once every
 * `governmentEvery` quarters (pressure when they have influence to spare, otherwise courting); labs once every
 * `labEvery` quarters per lab in their bloc, and only when rich. Regions already lost or won are left alone.
 */
export function chooseRegionMove(state: GameState, factionId: string, rng?: () => number): ActionChoice | null {
  const A = BALANCE.regions.ai;
  const faction = state.factions[factionId];
  if (!faction) return null;
  const turn = state.turn + 1;
  if (turn < A.fromTurn) return null;
  // Labs share their bloc's turn: a bloc with more labs has each of them act less often, so no bloc gets more moves than the other.
  const blocLabs = Object.values(state.factions).filter((f) => f.type === 'lab' && blocOf(f.id) === blocOf(factionId)).length;
  const every = faction.type === 'government' ? A.governmentEvery : A.labEvery * Math.max(1, blocLabs);
  const stagger = Math.max(0, Object.keys(state.factions).indexOf(factionId));
  if ((turn + stagger) % every !== 0) return null;
  if (faction.type === 'lab' && faction.resources.capital < A.labMinCapital) return null;
  const bloc = blocOf(factionId);
  const campaign = ensureCampaignState(state).factions[factionId];

  const priority = (asset: StrategicAsset): number => {
    if (faction.type === 'lab') {
      if (asset.kind === 'fab' || asset.kind === 'lithography') return faction.resources.compute < 60 ? 10 : 3;
      if (asset.kind === 'market') return campaign.products > 0 ? 10 : 4;
      return faction.resources.compute < 70 ? 6 : 2;
    }
    if (factionId === 'us_gov') return asset.kind === 'fab' || asset.kind === 'lithography' ? 6 : 2;
    return asset.kind === 'compute' || asset.id === 'india_market' ? 6 : asset.kind === 'fab' ? 4 : 2;
  };
  const candidates = contestedAssets(state)
    .map((asset) => ({ asset, toward: alignmentToward(asset, bloc) }))
    .filter(({ toward }) => toward > A.minAlignment && toward < A.maxAlignment)
    .sort((a, b) => (priority(b.asset) - Math.abs(b.toward - A.targetAlignment) / 4) - (priority(a.asset) - Math.abs(a.toward - A.targetAlignment) / 4));
  const actionIds = faction.type === 'government' && faction.resources.influence >= A.pressureMinInfluence ? ['pressure_region', 'court_region'] : ['court_region'];
  // Now and then take the second-best target, so two games with the same start do not play out alike.
  if (rng && candidates.length > 1 && rng() < A.secondChoice) [candidates[0], candidates[1]] = [candidates[1], candidates[0]];
  for (const { asset } of candidates) {
    for (const actionId of actionIds) {
      const choice: ActionChoice = { actionId, openness: 'open', targetRegionId: asset.id };
      if (getRegionActionIssue(state, factionId, choice, turn) === null && faction.resources.influence >= (actionId === 'pressure_region' ? BALANCE.regions.pressure.influenceCost : 0)) return choice;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** Event effect: move a region. `delta` is toward the acting faction's bloc (`bias` 'faction', the default), the US ('us') or the PRC ('prc'). */
export function applyRegionEffect(state: GameState, factionId: string, assetId: string, delta: number, bias: 'faction' | 'us' | 'prc' = 'faction'): void {
  const bloc: Bloc = bias === 'faction' ? blocOf(factionId) : bias;
  shiftToward(state, assetId, bloc, delta);
}

/** Event effect: the faction's access to a market now needs `minAssurance` until `quarters` quarters from now. */
export function applyRegionGate(state: GameState, factionId: string, assetId: string, minAssurance: number, quarters: number): void {
  const gates = ensureCampaignState(state).regions.gates;
  gates[factionId] = [...(gates[factionId] ?? []).filter((g) => g.assetId !== assetId), { assetId, minAssurance, until: state.turn + quarters }];
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** Give a save written before the contested regions their assets (at the starting alignments) and bookkeeping. */
export function migrateRegions(campaign: CampaignState, defaults: StrategicAsset[]): void {
  campaign.regions = newRegionState();
  campaign.assets ??= [];
  for (const asset of defaults) {
    const existing = campaign.assets.find((a) => a.id === asset.id);
    if (!existing) campaign.assets.push({ ...asset });
    else if (asset.contested) {
      existing.contested = true;
      if (typeof existing.alignment !== 'number' || !Number.isFinite(existing.alignment)) existing.alignment = asset.alignment;
    }
  }
}
