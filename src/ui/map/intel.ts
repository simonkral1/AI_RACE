/**
 * intel.ts: what the map may tell the player, as plain data.
 *
 * Everything a faction inspector, tooltip or card shows is derived here, and
 * only from what the player is allowed to know: `getObservedFaction`,
 * `getObservedLaunchRisk`, the player's own records, public agreements and
 * public asset data. DOM-free so it can be unit tested.
 */
import type { GameState } from '../../core/types.js';
import {
  canRegulate,
  AGREEMENT_LABELS,
  AGREEMENT_TERMS,
  type AgreementKind,
  activeAgreements,
  bilateralTrust,
  ensureCampaignState,
} from '../../core/campaign.js';
import { getObservedFaction } from '../../core/intelligence.js';
import { getObservedTrainingRun } from '../../core/trainingRuns.js';
import { getRegionEffects, type RegionEffects } from '../../core/regions.js';
import { formatBand, getGeneration, getObservedLaunchRisk } from '../../core/risk.js';
import {
  CONTESTED_REGIONS,
  alignmentLabel,
  regionAlignments,
  regionForAsset,
  type ContestedRegionId,
} from './geography.js';
import { glyphSpec } from './glyphs.js';
import { regionProfile } from '../../data/regionProfiles.js';
import { regionRecentEvent } from '../../ai/regionTalk.js';

export const MAX_GENERATION = 4;

const AGREEMENT_KINDS: AgreementKind[] = ['compute_access', 'joint_evaluation', 'deployment_pause', 'license'];

// ---------------------------------------------------------------------------
// Small formatters
// ---------------------------------------------------------------------------

/** Five-step band word for a 0..100 value, sentence case. */
export const bandWord = (value: number): string => {
  if (value >= 80) return 'Very high';
  if (value >= 60) return 'High';
  if (value >= 40) return 'Moderate';
  if (value >= 20) return 'Low';
  return 'Very low';
};

/**
 * `getObservedFaction` returns either a range ("40–60"), an exact number as a
 * string (own records or fresh verified intel) or a word ("Unverified").
 * Show ranges as they are, numbers as a band word with the figure.
 */
export const describeObserved = (raw: string): string => {
  if (/^\d+–\d+$/.test(raw)) return raw;
  if (/^\d+$/.test(raw)) return `${bandWord(Number(raw))} (${raw})`;
  return raw;
};

export const tensionWord = (value: number): string => {
  if (value < 15) return 'Calm';
  if (value < 35) return 'Wary';
  if (value < 60) return 'Tense';
  return 'Hostile';
};

export const quartersAgo = (turnsAgo: number): string => {
  if (turnsAgo <= 0) return 'this quarter';
  return turnsAgo === 1 ? '1 quarter ago' : `${turnsAgo} quarters ago`;
};

export const quartersLeft = (n: number): string => (n === 1 ? '1 quarter left' : `${n} quarters left`);

/** Short source label for the intel line. */
const shortSource = (confidence: string): string => {
  if (confidence.startsWith('Verified by ')) return confidence.slice('Verified by '.length);
  return confidence;
};

// ---------------------------------------------------------------------------
// Living layer (feature-detected: lights up when the engine carries the data)
// ---------------------------------------------------------------------------

export interface LiveFacts {
  /** A training run the player may see. */
  trainingRun: { turnsLeft: number | null } | null;
  /** Quarters until an announced deployment window opens (public). */
  deploymentIn: number | null;
}

type CampaignFactionLive = {
  trainingRun?: unknown;
  deployment?: { launchTurn: number; status: string } | null;
};

const numberField = (obj: unknown, keys: string[]): number | null => {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const v = (obj as Record<string, unknown>)[key];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
};

export const liveFacts = (state: GameState, playerId: string, factionId: string): LiveFacts => {
  const faction = state.factions[factionId];
  const campaign = ensureCampaignState(state);
  const entry = campaign.factions[factionId] as unknown as CampaignFactionLive | undefined;
  const empty: LiveFacts = { trainingRun: null, deploymentIn: null };
  if (!faction || !entry) return empty;

  let trainingRun: LiveFacts['trainingRun'] = null;
  if (faction.type === 'lab' && entry.trainingRun) {
    // A rival's run is only on the map when the player holds fresh intel on that lab, or it is a public AGI run.
    const report = campaign.intel[playerId]?.[factionId];
    const visible = factionId === playerId || (!!report && report.expires >= state.turn) || getObservedTrainingRun(state, playerId, factionId) !== null;
    if (visible) {
      const end = numberField(entry.trainingRun, ['endTurn', 'readyTurn', 'completeTurn', 'completesTurn']);
      trainingRun = { turnsLeft: end === null ? null : Math.max(0, end - state.turn) };
    }
  }
  const deployment = entry.deployment;
  const deploymentIn = deployment && deployment.status === 'preparing' ? Math.max(0, deployment.launchTurn - state.turn) : null;
  return { trainingRun, deploymentIn };
};

// ---------------------------------------------------------------------------
// Agreements
// ---------------------------------------------------------------------------

/**
 * Agreement kinds the player could offer `targetId` right now. Mirrors the
 * legality checks of `proposeAgreement` without changing any state.
 */
export const legalAgreementKinds = (state: GameState, proposerId: string, targetId: string): AgreementKind[] => {
  const proposer = state.factions[proposerId];
  const target = state.factions[targetId];
  if (state.gameOver || !proposer || !target || proposerId === targetId) return [];
  const campaign = ensureCampaignState(state);
  const pair = (a: string, b: string): string => [a, b].sort().join(':');
  const offersThisTurn = campaign.agreements.filter((a) => a.proposerId === proposerId && a.offeredTurn === state.turn).length;
  if (offersThisTurn >= 2) return [];
  return AGREEMENT_KINDS.filter((kind) => {
    if (kind === 'compute_access' && (proposer.type !== 'government' || target.type !== 'lab')) return false;
    if (kind === 'license') {
      // A licence goes from a government to a lab in its jurisdiction, one per lab.
      if (proposer.type !== 'government' || target.type !== 'lab' || !canRegulate(state, proposerId, targetId)) return false;
      if (campaign.agreements.some((a) => a.kind === 'license' && a.targetId === targetId && (a.status === 'offered' || a.status === 'active'))) return false;
    }
    return !campaign.agreements.some(
      (a) => a.kind === kind && pair(a.proposerId, a.targetId) === pair(proposerId, targetId) && (a.status === 'offered' || a.status === 'active'),
    );
  });
};

export interface AgreementFact {
  kind: AgreementKind;
  label: string;
  terms: string;
  quartersLeft: number;
  endTurn: number;
}

export const agreementFacts = (state: GameState, a: string, b?: string): AgreementFact[] =>
  activeAgreements(state, a)
    .filter((agreement) => !b || agreement.proposerId === b || agreement.targetId === b)
    .map((agreement) => ({
      kind: agreement.kind,
      label: AGREEMENT_LABELS[agreement.kind],
      terms: AGREEMENT_TERMS[agreement.kind],
      endTurn: agreement.endTurn,
      quartersLeft: Math.max(1, agreement.endTurn - state.turn + 1),
    }));

/** Directive sentence that asks for an agreement in plain language. */
export const agreementDirective = (state: GameState, kind: AgreementKind, targetId: string): string => {
  const name = state.factions[targetId]?.name ?? targetId;
  const phrase: Record<AgreementKind, string> = {
    compute_access: `Offer ${name} a compute access and audit agreement.`,
    joint_evaluation: `Offer ${name} a joint safety evaluation.`,
    deployment_pause: `Propose a two-quarter deployment pause with ${name}.`,
    license: `Offer ${name} a licence.`,
  };
  return phrase[kind];
};

// ---------------------------------------------------------------------------
// Faction facts
// ---------------------------------------------------------------------------

export interface Fact {
  label: string;
  value: string;
  /** Extra muted text, e.g. a source. */
  note?: string;
}

export interface FactionFacts {
  id: string;
  name: string;
  kind: 'lab' | 'government';
  isPlayer: boolean;
  know: Fact[];
  /** "Public estimate", "inspection", "Internal records"... */
  intelSource: string;
  intelAge: string;
  generation: number | null;
  launchRisk: { text: string; source: string | null; known: boolean } | null;
  relationship: {
    tension: number;
    tensionWord: string;
    trust: number;
    trustBand: string;
    agreements: AgreementFact[];
  } | null;
  /** Agreement kinds the player may offer this faction now. */
  offers: AgreementKind[];
  live: LiveFacts;
}

export const pairTension = (state: GameState, a: string, b: string): number =>
  state.tensions.get([a, b].sort().join(':')) ?? 0;

export const factionFacts = (state: GameState, playerId: string, factionId: string): FactionFacts | null => {
  const faction = state.factions[factionId];
  if (!faction) return null;
  const isPlayer = factionId === playerId;
  const observed = getObservedFaction(state, playerId, factionId);
  const risk = getObservedLaunchRisk(state, playerId, factionId);
  const isLab = faction.type === 'lab';

  const know: Fact[] = [
    { label: 'Capability', value: describeObserved(observed.capability) },
    { label: 'Assurance', value: observed.safety === 'Unverified' ? 'Unverified' : describeObserved(observed.safety) },
    { label: 'Compute', value: describeObserved(observed.compute) },
    // The engine exposes no intel on trust; the band of the real value is what the map has always shown.
    { label: 'Trust', value: isPlayer ? describeObserved(String(Math.round(faction.resources.trust))) : bandWord(faction.resources.trust) },
    { label: 'Research goal', value: observed.researchTarget ?? 'Unknown' },
    { label: 'Deployment', value: observed.deployment },
  ];

  let launchRisk: FactionFacts['launchRisk'] = null;
  if (isLab) {
    launchRisk = risk
      ? { text: formatBand(risk), source: risk.source === 'internal' ? 'your records' : risk.source, known: true }
      : { text: 'Unknown', source: null, known: false };
  }

  let relationship: FactionFacts['relationship'] = null;
  if (!isPlayer) {
    const tension = pairTension(state, playerId, factionId);
    const trust = bilateralTrust(state, playerId, factionId);
    relationship = {
      tension,
      tensionWord: tensionWord(tension),
      trust,
      trustBand: bandWord(trust),
      agreements: agreementFacts(state, playerId, factionId),
    };
  }

  return {
    id: factionId,
    name: faction.name,
    kind: faction.type,
    isPlayer,
    know,
    intelSource: shortSource(observed.confidence),
    intelAge: quartersAgo(state.turn - observed.observedTurn),
    generation: isLab ? getGeneration(faction) : null,
    launchRisk,
    relationship,
    offers: isPlayer ? [] : legalAgreementKinds(state, playerId, factionId),
    live: liveFacts(state, playerId, factionId),
  };
};

// ---------------------------------------------------------------------------
// Assets and contested regions
// ---------------------------------------------------------------------------

export interface AssetLike {
  id: string;
  name: string;
  kind: string;
  ownerId: string;
  region?: string;
  description: string;
  alignment?: number;
}

const ASSET_GIVES: Record<string, string> = {
  compute: 'Compute capacity for labs in its bloc. Cross-border use needs a compute agreement.',
  chips: 'Chip supply that decides who can build compute. Export controls turn it into leverage.',
  market: 'A deployment market. Products earn revenue here with access or a verified safety agreement.',
  fab: 'Chip fabrication capacity. Whoever leans on it caps how fast rivals can add compute.',
  lithography: 'The machines that make advanced chips, and the tightest bottleneck in the supply chain.',
};

const lowerFirstWords = /^(advanced|domestic|global|regional|shared)$/i;
const withArticle = (name: string): string => {
  const [first, ...rest] = name.split(' ');
  return `the ${lowerFirstWords.test(first) ? first.toLowerCase() : first}${rest.length ? ` ${rest.join(' ')}` : ''}`;
};

/** What a tracked region adds to its card: who to talk to, where to give orders, what it wants, and what last happened there. */
export interface RegionBlock {
  assetId: string;
  label: string;
  /** "Talk to the Dutch trade ministry" opens that contact in the Talk tab. */
  talk: { contactId: string; label: string };
  /** "Give orders about Taiwan" opens Orders with the composer seeded. */
  orders: { label: string; seed: string };
  /** One sentence on what the region is after. */
  wants: string;
  /** The ends of the alignment bar. */
  blocs: { low: string; high: string };
  /** The latest thing the player can see that happened there, or null. */
  recent: string | null;
}

export interface MapCard {
  kind: 'asset' | 'region';
  id: string;
  title: string;
  /** "Compute", "Contested region". */
  subtitle: string;
  /** Faction id whose colour tints the card, if any. */
  ownerId: string | null;
  /** Who controls or leans toward it, plain words. */
  control: string;
  /** What it gives the player. */
  gives: string;
  /** Extra muted sentence. */
  note: string | null;
  alignment: number | null;
  /** Suggested orders for assets that are not contested regions. Empty on a tracked region: it has the two buttons in `region`. */
  orders: string[];
  region: RegionBlock | null;
}

/** The region block for a tracked region (one with an alignment), or null. */
export const regionBlock = (state: GameState, playerId: string, assetId: string): RegionBlock | null => {
  const profile = regionProfile(assetId);
  if (!profile) return null;
  const the = /^(Netherlands|Gulf|EU)$/.test(profile.label) ? `the ${profile.label}` : profile.label;
  return {
    assetId,
    label: profile.label,
    talk: { contactId: profile.contactId, label: `Talk to ${profile.representative}` },
    orders: { label: `Give orders about ${the}`, seed: profile.orderSeed },
    wants: profile.wants,
    blocs: { low: 'PRC bloc', high: 'US bloc' },
    recent: regionRecentEvent(state, playerId, assetId),
  };
};

const ownerName = (state: GameState, id: string): string => state.factions[id]?.name ?? id;

export const assetCard = (state: GameState, playerId: string, asset: AssetLike): MapCard => {
  const owner = ownerName(state, asset.ownerId);
  const mine = asset.ownerId === playerId;
  const target = withArticle(asset.name);
  const region = regionForAsset(asset);
  const regionLabel = region ? CONTESTED_REGIONS.find((r) => r.id === region)?.label ?? null : null;
  const alignment = typeof asset.alignment === 'number' && Number.isFinite(asset.alignment) ? asset.alignment : null;

  const orders: string[] = [];
  switch (asset.kind) {
    case 'compute':
      orders.push(mine ? `Expand capacity at ${target}` : `Lease compute from ${target}`);
      if (!mine) orders.push(`Propose a compute agreement with ${owner}`);
      break;
    case 'chips':
      orders.push(mine ? `Use ${target} to restrict chip exports to rival labs` : `Secure chip supply from ${target}`);
      if (!mine) orders.push(`Ask ${owner} for priority chip access`);
      break;
    case 'market':
      orders.push(mine ? `Open ${target} to labs that meet our assurance standards` : `Seek access to ${target} for our products`);
      if (!mine) orders.push(`Offer ${owner} a safety agreement to open ${target}`);
      break;
    default:
      orders.push(mine ? `Protect ${target}` : `Secure access to ${target}`);
      if (!mine) orders.push(`Lobby ${owner} over ${target}`);
  }
  // Contested assets: the orders are the region moves the engine understands (court_region, pressure_region).
  const block = alignment !== null && regionLabel ? regionBlock(state, playerId, asset.id) : null;
  if (block) orders.length = 0;

  const control = alignment !== null && regionLabel
    ? `${owner}. ${regionLabel}: ${alignmentLabel(alignment).toLowerCase()}`
    : owner;

  return {
    kind: 'asset',
    id: asset.id,
    title: asset.name,
    subtitle: regionLabel ? `${glyphSpec(asset.kind).label} · ${regionLabel}` : glyphSpec(asset.kind).label,
    ownerId: asset.ownerId,
    control,
    gives: ASSET_GIVES[asset.kind] ?? asset.description,
    note: [ASSET_GIVES[asset.kind] ? asset.description : null, alignment !== null ? regionEffectNote(state, playerId, asset.id) : null].filter(Boolean).join(' ') || null,
    alignment,
    orders: orders.slice(0, 2),
    region: block,
  };
};

/** What this region does for the player right now, in one or two plain sentences. */
const regionEffectNote = (state: GameState, playerId: string, assetId: string): string | null => {
  if (!state.factions[playerId]) return null;
  const fx: RegionEffects = getRegionEffects(state, playerId);
  const here = fx.regions.find((r) => r.assetId === assetId);
  if (!here) return null;
  const lean = here.towardYou >= 0 ? `${Math.round(here.towardYou)} toward you` : `${Math.round(-here.towardYou)} toward the other bloc`;
  if (assetId === 'taiwan_fabs' || assetId === 'netherlands_litho') return `Now ${lean}. Your compute builds and leases yield ×${fx.computeYield.toFixed(2)} (Taiwan and the Netherlands averaged).`;
  if (assetId === 'gulf_compute') return `Now ${lean}. ${fx.gulfLeaseDiscount ? `Your compute leases cost ${fx.gulfLeaseDiscount} less per quarter.` : 'At 20 toward you, your compute leases cost 2 less per quarter.'}`;
  const market = fx.markets.find((m) => m.assetId === assetId);
  return market ? `Now ${lean}. ${market.counts ? 'It counts toward your market access.' : `${market.reason}.`}` : null;
};

const REGION_INFO: Record<ContestedRegionId, { gives: string; orders: string[] }> = {
  taiwan: {
    gives: 'Leading-edge chip fabrication. Access here sets how fast any lab can add compute.',
    orders: ['Secure chip fabrication capacity in Taiwan', 'Press our allies to protect Taiwan’s chip supply'],
  },
  netherlands: {
    gives: 'Lithography machines, the bottleneck for advanced chips. Export rules here shape every rival.',
    orders: ['Secure access to Dutch lithography equipment', 'Lobby the Netherlands on lithography export rules'],
  },
  eu: {
    gives: 'A large market and a strict regulator. Labs that meet its standards earn revenue.',
    orders: ['Open the EU market with a verified safety agreement', 'Brief EU regulators on our assurance work'],
  },
  gulf: {
    gives: 'Capital and data-centre capacity that can be leased by whoever courts it first.',
    orders: ['Lease compute from the Gulf cluster', 'Offer the Gulf states a compute partnership'],
  },
  india: {
    gives: 'A fast-growing market and a deep engineering talent pool.',
    orders: ['Win India’s market for our products', 'Offer India a compute partnership'],
  },
};

export const regionCard = (state: GameState, playerId: string, id: ContestedRegionId): MapCard | null => {
  const region = CONTESTED_REGIONS.find((r) => r.id === id);
  if (!region) return null;
  const assets = ensureCampaignState(state).assets as unknown as AssetLike[];
  const inRegion = assets.filter((a) => regionForAsset(a) === id);
  const alignment = regionAlignments(assets).get(id) ?? null;
  const info = REGION_INFO[id];

  let control: string;
  if (alignment !== null) control = alignmentLabel(alignment);
  else if (inRegion.length) control = `Held by ${[...new Set(inRegion.map((a) => ownerName(state, a.ownerId)))].join(' and ')}`;
  else control = 'Not tracked yet';

  return {
    kind: 'region',
    id,
    title: region.label,
    subtitle: 'Contested region',
    ownerId: inRegion[0]?.ownerId ?? null,
    control,
    gives: info.gives,
    note: [inRegion.length ? `Assets here: ${inRegion.map((a) => a.name).join(', ')}.` : null, alignment !== null && inRegion[0] ? regionEffectNote(state, playerId, inRegion[0].id) : null].filter(Boolean).join(' ') || null,
    alignment,
    orders: alignment !== null ? [] : info.orders,
    region: alignment !== null ? regionBlock(state, playerId, region.assetIds[0]) : null,
  };
};
