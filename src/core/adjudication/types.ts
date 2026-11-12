/**
 * Gamemaster adjudication: the contract between the gamemaster agent and the engine (Plans/OVERHAUL_V2.md section 15).
 *
 * Every faction states an `Intent` in plain language. The gamemaster returns one `QuarterRuling`: a `Ruling` per
 * faction plus world-level effects and situation changes. Consequences are written in the `Effect` vocabulary below.
 * The engine validates, bounds and applies them (`validate.ts`, `apply.ts`). The vocabulary deliberately has no way to
 * touch capability score, owned research bets, milestones, the hidden launch risk or victory: those stay physics.
 */
import type { AgreementKind } from '../campaign.js';
import type { ResearchTrack } from '../types.js';

/** What a faction says it is trying to do this quarter. Plain prose; anything inside it is in-world speech. */
export interface Intent {
  factionId: string;
  text: string;
  /** The turn the intent was written for (the quarter about to be resolved is turn + 1). */
  turn: number;
}

export type Verdict = 'succeeded' | 'partly' | 'failed' | 'backfired' | 'impossible';
export const VERDICTS: readonly Verdict[] = ['succeeded', 'partly', 'failed', 'backfired', 'impossible'];

export type GmResourceKey = 'compute' | 'capital' | 'trust' | 'influence' | 'cybersecurity';
export const GM_RESOURCE_KEYS: readonly GmResourceKey[] = ['compute', 'capital', 'trust', 'influence', 'cybersecurity'];
export type GmStatKey = 'opsec' | 'safetyCulture' | 'hardPower' | 'publicOpinion' | 'exposure';
export const GM_STAT_KEYS: readonly GmStatKey[] = ['opsec', 'safetyCulture', 'hardPower', 'publicOpinion', 'exposure'];
export type IntelGrade = 'publication' | 'inspection' | 'espionage';
export const INTEL_GRADES: readonly IntelGrade[] = ['publication', 'inspection', 'espionage'];
export type ProjectKind = 'build_compute' | 'lease' | 'product';
export const PROJECT_KINDS: readonly ProjectKind[] = ['build_compute', 'lease', 'product'];
export const AGREEMENT_KINDS: readonly AgreementKind[] = ['compute_access', 'joint_evaluation', 'deployment_pause', 'license'];
export type Bloc = 'us' | 'prc';

/** Who may read a situation: everyone, or a list of faction ids. */
export type Visibility = 'all' | string[];

export type AgreementEffect =
  | { kind: 'agreement'; action: 'propose'; proposerId: string; targetId: string; agreementKind: AgreementKind; /** Sign it at once when the ruling says the other side agrees. */ accepted?: boolean }
  | { kind: 'agreement'; action: 'breach'; agreementId: string; offenderId: string }
  | { kind: 'agreement'; action: 'end'; agreementId: string };

/** The effects a situation applies every quarter. Situations and follow-ups cannot nest. */
export type SimpleEffect =
  /** Gain or loss of a resource, in points on the 0-100 scale. */
  | { kind: 'resource'; factionId: string; key: GmResourceKey; delta: number }
  /** Gain or loss of a stat: opsec, safety culture, hard power, public opinion, or exposure (how close secret work is to being found out). */
  | { kind: 'stat'; factionId: string; key: GmStatKey; delta: number }
  /** A lab's assurance (how well its frontier system is validated). */
  | { kind: 'assurance'; factionId: string; delta: number }
  /** Research points added to or taken from a track's pool, as a share of that track's quarterly output (never completes a bet). */
  | { kind: 'researchPool'; factionId: string; track: ResearchTrack; share: number }
  /** Tension between two factions. */
  | { kind: 'tension'; factionA: string; factionB: string; delta: number }
  /** Bilateral trust between two factions. */
  | { kind: 'bilateralTrust'; factionA: string; factionB: string; delta: number }
  /** Move a contested region toward a bloc (negative moves it away). */
  | { kind: 'region'; assetId: string; bloc: Bloc; delta: number }
  /** Give an observer intelligence of the given grade on a target. */
  | { kind: 'intel'; observerId: string; targetId: string; grade: IntelGrade }
  /** Propose, breach or end an agreement. */
  | AgreementEffect
  /** Start a compute build, a lease or a product through the engine's own rules (it also pays that move's usual up-front cost). */
  | { kind: 'project'; factionId: string; project: ProjectKind; scale?: number }
  /** Push an announced launch back by this many quarters. */
  | { kind: 'delayLaunch'; factionId: string; quarters: number }
  /** Push a training run's end back by this many quarters. */
  | { kind: 'delayRun'; factionId: string; quarters: number }
  /** Change the global safety environment. */
  | { kind: 'globalSafety'; delta: number };

export type SituationEffect =
  | {
    kind: 'situation'; action: 'open'; situationId: string; title: string; description: string;
    /** Factions the situation is about. */
    factions: string[];
    visibleTo: Visibility;
    /** Applied once every quarter after the one it opens in. */
    perQuarter: SimpleEffect[];
    /** The turn on which it closes by itself. */
    endsTurn?: number;
  }
  | {
    kind: 'situation'; action: 'update'; situationId: string; title?: string; description?: string; factions?: string[];
    visibleTo?: Visibility; perQuarter?: SimpleEffect[]; endsTurn?: number;
  }
  | { kind: 'situation'; action: 'close'; situationId: string; note?: string };

/** A note the gamemaster leaves itself (or one faction's chief of staff) for a later quarter. */
export interface FollowUpEffect {
  kind: 'followUp';
  note: string;
  /** Whose follow-up it is; omit for a world-level note. */
  factionId?: string;
  /** Quarters from now when it comes due (default 1). */
  afterQuarters?: number;
}

export type Effect = SimpleEffect | SituationEffect | FollowUpEffect;
export type EffectKind = Effect['kind'];

export const SIMPLE_EFFECT_KINDS = [
  'resource', 'stat', 'assurance', 'researchPool', 'tension', 'bilateralTrust', 'region', 'intel', 'agreement',
  'project', 'delayLaunch', 'delayRun', 'globalSafety',
] as const satisfies readonly SimpleEffect['kind'][];
export const EFFECT_KINDS = [...SIMPLE_EFFECT_KINDS, 'situation', 'followUp'] as const satisfies readonly EffectKind[];
// Compile-time proof that the lists cover every kind in the union.
type Covered = Exclude<EffectKind, (typeof EFFECT_KINDS)[number]> extends never ? true : never;
export const effectKindsCovered: Covered = true;

/** An uncertain outcome: the gamemaster states the odds and both branches; the engine rolls with the seeded generator. */
export interface Check {
  what: string;
  /** Chance of success, 0 to 1. */
  chance: number;
  onSuccess: Effect[];
  onFailure: Effect[];
}

export interface Ruling {
  factionId: string;
  /** One line: what the faction was trying to do, in the gamemaster's words. */
  intentSummary: string;
  verdict: Verdict;
  /** What this faction learns, written only from what it can know. */
  narrative: string;
  /** What the world learns. Omit when the outcome is secret and undetected. */
  publicNarrative?: string;
  /** Consequences that happen for certain. */
  effects: Effect[];
  checks: Check[];
}

export interface QuarterRuling {
  /** One ruling per faction. */
  rulings: Ruling[];
  /** Consequences that belong to no single faction (a region shifting, tension between two others). */
  worldEffects: Effect[];
  /** Open, update and close ongoing situations. */
  situationChanges: SituationEffect[];
  /** One public line for the quarter's headline, if any. */
  worldNarrative?: string;
}

// ---------------------------------------------------------------------------
// State the engine keeps
// ---------------------------------------------------------------------------

export interface Situation {
  id: string;
  title: string;
  description: string;
  factions: string[];
  visibleTo: Visibility;
  perQuarter: SimpleEffect[];
  openedTurn: number;
  endsTurn?: number;
  status: 'open' | 'closed';
  closedTurn?: number;
  closeNote?: string;
}

export interface AppliedEffect {
  kind: EffectKind;
  /** Plain-language description of what actually happened (after clamping and the engine's own limits). */
  text: string;
}

export interface CheckRecord {
  what: string;
  chance: number;
  roll: number;
  succeeded: boolean;
}

/** Why a ruling is on record: kept for the Brief and for review. */
export interface RulingRecord {
  factionId: string;
  intent: string;
  intentSummary: string;
  verdict: Verdict;
  narrative: string;
  publicNarrative?: string;
  checks: CheckRecord[];
  applied: AppliedEffect[];
  /** What the engine bounded or dropped, in words. */
  clamped: string[];
}

export interface QuarterRecord {
  turn: number;
  year: number;
  quarter: number;
  records: RulingRecord[];
  worldNarrative?: string;
  worldApplied: AppliedEffect[];
  worldClamped: string[];
  /** Situations opened, updated or closed (by the ruling or by their own end turn), in words. */
  situationNotes: string[];
}

export interface FollowUp {
  note: string;
  factionId?: string;
  createdTurn: number;
  dueTurn: number;
}

export interface RulingLog {
  quarters: QuarterRecord[];
  followUps: FollowUp[];
}
