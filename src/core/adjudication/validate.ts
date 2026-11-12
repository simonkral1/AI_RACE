/**
 * Validation, bounds and clamping for gamemaster rulings.
 *
 * `validateQuarterRuling` returns plain-language problems a model can act on in one repair round-trip.
 * `clampQuarterRuling` brings what is still out of bounds inside the caps (BALANCE.adjudication) and reports what it did.
 * `effectProblems` / `fitEffect` / `newBudget` are shared with `apply.ts`, so applying a ruling enforces the same rules
 * whether or not the caller validated first.
 */
import { BALANCE } from '../constants.js';
import { ensureCampaignState } from '../campaign.js';
import { getActionIssue } from '../actionRules.js';
import { REGION_ASSET_IDS } from '../regions.js';
import type { GameState } from '../types.js';
import {
  AGREEMENT_KINDS, GM_RESOURCE_KEYS, GM_STAT_KEYS, INTEL_GRADES, PROJECT_KINDS, SIMPLE_EFFECT_KINDS, VERDICTS,
  type Check, type Effect, type QuarterRuling, type Ruling, type SimpleEffect, type SituationEffect,
} from './types.js';

const L = () => BALANCE.adjudication.limits;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();
const signed = (n: number): string => `${n >= 0 ? '+' : ''}${fmt(n)}`;

export const SITUATION_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const PHYSICS_NOTE = 'The engine alone decides capability, owned research bets and milestones, training runs, the hidden launch risk, the launch roll and who wins.';

/** Property names that would reach the physics. Seeing one anywhere in an effect is a problem of its own. */
const FORBIDDEN_FIELDS = new Set([
  'capability', 'capabilityscore', 'capabilitydelta', 'safetyscore', 'ownedbets', 'unlockedtechs', 'unlock', 'tech', 'techid', 'bet', 'betid',
  'milestone', 'generation', 'riskbias', 'launchrisk', 'risk', 'hiddenrisk', 'point', 'winner', 'winnerid', 'coWinnerId'.toLowerCase(), 'victory', 'victorytype',
  'gameover', 'canDeployAgi'.toLowerCase(), 'trainingrun', 'losstype',
]);

const FIELDS: Record<string, readonly string[]> = {
  resource: ['kind', 'factionId', 'key', 'delta'],
  stat: ['kind', 'factionId', 'key', 'delta'],
  assurance: ['kind', 'factionId', 'delta'],
  researchPool: ['kind', 'factionId', 'track', 'share'],
  tension: ['kind', 'factionA', 'factionB', 'delta'],
  bilateralTrust: ['kind', 'factionA', 'factionB', 'delta'],
  region: ['kind', 'assetId', 'bloc', 'delta'],
  intel: ['kind', 'observerId', 'targetId', 'grade'],
  'agreement:propose': ['kind', 'action', 'proposerId', 'targetId', 'agreementKind', 'accepted'],
  'agreement:breach': ['kind', 'action', 'agreementId', 'offenderId'],
  'agreement:end': ['kind', 'action', 'agreementId'],
  project: ['kind', 'factionId', 'project', 'scale'],
  delayLaunch: ['kind', 'factionId', 'quarters'],
  delayRun: ['kind', 'factionId', 'quarters'],
  globalSafety: ['kind', 'delta'],
  'situation:open': ['kind', 'action', 'situationId', 'title', 'description', 'factions', 'visibleTo', 'perQuarter', 'endsTurn'],
  'situation:update': ['kind', 'action', 'situationId', 'title', 'description', 'factions', 'visibleTo', 'perQuarter', 'endsTurn'],
  'situation:close': ['kind', 'action', 'situationId', 'note'],
  followUp: ['kind', 'note', 'factionId', 'afterQuarters'],
};

export const factionName = (state: GameState, id: string): string => state.factions[id]?.name ?? id;

// ---------------------------------------------------------------------------
// Structure: ids, keys, physics
// ---------------------------------------------------------------------------

/** Situations the quarter's own earlier changes have opened or closed, so one ruling can open and then update a situation. */
export interface ValidationContext {
  state: GameState;
  /** The turn number the quarter being resolved will have: `state.turn + 1` before `resolveTurn` runs, `state.turn` once it has. */
  resolving: number;
  openedHere: Set<string>;
  closedHere: Set<string>;
}
export const newContext = (state: GameState, resolving: number = state.turn + 1): ValidationContext => ({ state, resolving, openedHere: new Set(), closedHere: new Set() });

const openSituationIds = (state: GameState): string[] => ensureCampaignState(state).situations.filter((s) => s.status === 'open').map((s) => s.id);

/** Problems with one effect on its own: unknown ids and keys, forbidden targets, bad numbers. Empty means it can be applied. */
export function effectProblems(ctx: ValidationContext, raw: unknown, nested = false): string[] {
  const { state } = ctx;
  if (!isObj(raw)) return ['an effect must be an object with a "kind".'];
  const kind = raw.kind;
  if (typeof kind !== 'string') return ['an effect has no "kind".'];
  const out: string[] = [];
  const sub = kind === 'agreement' || kind === 'situation' ? `${kind}:${String(raw.action)}` : kind;
  const allowed = FIELDS[sub];
  if (!allowed) {
    if (kind === 'agreement' || kind === 'situation') return [`${kind} effects need action ${kind === 'agreement' ? '"propose", "breach" or "end"' : '"open", "update" or "close"'}, not "${String(raw.action)}".`];
    return [`"${kind}" is not in the effect vocabulary (${[...SIMPLE_EFFECT_KINDS, 'situation', 'followUp'].join(', ')}). ${PHYSICS_NOTE} Reach them only through their inputs: compute, capital, trust, assurance within bounds, delays, intel, agreements, regions, situations.`];
  }
  if (nested && (kind === 'situation' || kind === 'followUp')) out.push(`a situation's per-quarter effects cannot contain a "${kind}" effect.`);
  for (const field of Object.keys(raw)) {
    if (allowed.includes(field)) continue;
    out.push(FORBIDDEN_FIELDS.has(field.toLowerCase())
      ? `"${field}" is not something a ${kind} effect can change. ${PHYSICS_NOTE}`
      : `a ${kind} effect has an unexpected field "${field}" (allowed: ${allowed.join(', ')}).`);
  }
  const faction = (field: string, label = field): void => {
    const id = raw[field];
    if (typeof id !== 'string' || !state.factions[id]) out.push(`${kind} effect: ${label} "${String(id)}" is not a faction. Factions: ${Object.keys(state.factions).join(', ')}.`);
  };
  const delta = (field = 'delta'): void => { if (!num(raw[field])) out.push(`${kind} effect: "${field}" must be a finite number.`); };
  const pair = (): void => {
    faction('factionA'); faction('factionB');
    if (raw.factionA === raw.factionB) out.push(`${kind} effect: factionA and factionB must be different factions.`);
  };
  const campaign = ensureCampaignState(state);
  switch (kind) {
    case 'resource':
      faction('factionId'); delta();
      if (!GM_RESOURCE_KEYS.includes(raw.key as never)) out.push(`resource effect: key "${String(raw.key)}" is not one of ${GM_RESOURCE_KEYS.join(', ')}.`);
      break;
    case 'stat':
      faction('factionId'); delta();
      if (!GM_STAT_KEYS.includes(raw.key as never)) out.push(`stat effect: key "${String(raw.key)}" is not one of ${GM_STAT_KEYS.join(', ')}.`);
      break;
    case 'assurance':
      faction('factionId'); delta();
      if (typeof raw.factionId === 'string' && state.factions[raw.factionId]?.type === 'government') out.push(`assurance effect: ${factionName(state, raw.factionId)} is a government and has no assurance (use a safetyCulture stat effect).`);
      break;
    case 'researchPool':
      faction('factionId'); delta('share');
      if (raw.track !== 'capability' && raw.track !== 'safety') out.push('researchPool effect: track must be "capability" or "safety".');
      break;
    case 'tension': case 'bilateralTrust':
      pair(); delta();
      break;
    case 'region':
      delta();
      if (!REGION_ASSET_IDS.includes(raw.assetId as string)) out.push(`region effect: "${String(raw.assetId)}" is not a contested region. Regions: ${REGION_ASSET_IDS.join(', ')}.`);
      if (raw.bloc !== 'us' && raw.bloc !== 'prc') out.push('region effect: bloc must be "us" or "prc".');
      break;
    case 'intel':
      faction('observerId'); faction('targetId');
      if (raw.observerId === raw.targetId) out.push('intel effect: observer and target must differ.');
      if (!INTEL_GRADES.includes(raw.grade as never)) out.push(`intel effect: grade must be one of ${INTEL_GRADES.join(', ')}.`);
      break;
    case 'agreement':
      if (raw.action === 'propose') {
        faction('proposerId'); faction('targetId');
        if (raw.proposerId === raw.targetId) out.push('agreement effect: proposer and target must differ.');
        if (!AGREEMENT_KINDS.includes(raw.agreementKind as never)) out.push(`agreement effect: agreementKind must be one of ${AGREEMENT_KINDS.join(', ')}.`);
        if (raw.accepted !== undefined && typeof raw.accepted !== 'boolean') out.push('agreement effect: "accepted" must be true or false.');
      } else {
        const agreement = campaign.agreements.find((a) => a.id === raw.agreementId);
        const live = agreement && (agreement.status === 'active' || (raw.action === 'end' && agreement.status === 'offered'));
        if (!live) out.push(`agreement effect: no ${raw.action === 'end' ? 'active or offered' : 'active'} agreement has id "${String(raw.agreementId)}". Open agreements: ${campaign.agreements.filter((a) => a.status === 'active' || a.status === 'offered').map((a) => a.id).join(', ') || 'none'}.`);
        if (raw.action === 'breach') {
          faction('offenderId');
          if (agreement && raw.offenderId !== agreement.proposerId && raw.offenderId !== agreement.targetId) out.push(`agreement effect: ${String(raw.offenderId)} is not a party to ${agreement.id}.`);
        }
      }
      break;
    case 'project': {
      faction('factionId');
      if (!PROJECT_KINDS.includes(raw.project as never)) out.push(`project effect: project must be one of ${PROJECT_KINDS.join(', ')}.`);
      if (raw.scale !== undefined && !num(raw.scale)) out.push('project effect: "scale" must be a number.');
      const f = typeof raw.factionId === 'string' ? state.factions[raw.factionId] : undefined;
      if (f && f.type !== 'lab') out.push(`project effect: ${f.name} is a government; only labs build compute, lease it or ship products.`);
      else if (f && PROJECT_KINDS.includes(raw.project as never)) {
        const actionId = raw.project === 'build_compute' ? 'build_compute' : raw.project === 'lease' ? 'hardware_partnership' : 'deploy_products';
        const issue = getActionIssue(state, f.id, { actionId, openness: 'open' });
        if (issue) out.push(`project effect for ${f.name}: ${issue}`);
      }
      break;
    }
    case 'delayLaunch': case 'delayRun': {
      faction('factionId');
      if (!num(raw.quarters) || !Number.isInteger(raw.quarters) || raw.quarters < 1) out.push(`${kind} effect: "quarters" must be a whole number of at least 1.`);
      const id = raw.factionId;
      if (typeof id === 'string' && state.factions[id]) {
        const fc = campaign.factions[id];
        if (kind === 'delayLaunch' && fc.deployment?.status !== 'preparing') out.push(`delayLaunch effect: ${factionName(state, id)} has no announced launch window to delay.`);
        if (kind === 'delayRun' && !fc.trainingRun) out.push(`delayRun effect: ${factionName(state, id)} has no training run under way.`);
      }
      break;
    }
    case 'globalSafety':
      delta();
      break;
    case 'situation': {
      const id = raw.situationId;
      if (typeof id !== 'string' || !SITUATION_ID.test(id)) { out.push(`situation effect: situationId must be a short lowercase slug like "senate-inquiry-nexus", not "${String(id)}".`); break; }
      const isOpen = (openSituationIds(state).includes(id) || ctx.openedHere.has(id)) && !ctx.closedHere.has(id);
      if (raw.action === 'open') {
        if (isOpen) out.push(`situation effect: "${id}" is already open; use action "update" to change it.`);
        for (const [field, max] of [['title', L().titleChars], ['description', L().narrativeChars]] as const) {
          const v = raw[field];
          if (typeof v !== 'string' || !v.trim()) out.push(`situation effect: "${field}" is required.`);
          else if (v.length > max) out.push(`situation effect: "${field}" is ${v.length} characters; the limit is ${max}.`);
        }
        if (!Array.isArray(raw.factions) || !raw.factions.length) out.push('situation effect: "factions" must list the factions involved.');
        if (raw.perQuarter === undefined) out.push('situation effect: "perQuarter" is required (use an empty list for none).');
      } else {
        if (!isOpen) out.push(`situation effect: no open situation has id "${id}". Open situations: ${[...openSituationIds(state), ...ctx.openedHere].filter((s) => !ctx.closedHere.has(s)).join(', ') || 'none'}.`);
        if (raw.action === 'update') for (const [field, max] of [['title', L().titleChars], ['description', L().narrativeChars]] as const) {
          const v = raw[field];
          if (v !== undefined && (typeof v !== 'string' || !v.trim() || v.length > max)) out.push(`situation effect: "${field}" must be text of at most ${max} characters.`);
        }
        if (raw.action === 'close' && raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > L().noteChars)) out.push(`situation effect: "note" must be text of at most ${L().noteChars} characters.`);
      }
      if (raw.action !== 'close') {
        if (raw.factions !== undefined) {
          if (!Array.isArray(raw.factions)) out.push('situation effect: "factions" must be a list of faction ids.');
          else for (const f of raw.factions) if (typeof f !== 'string' || !state.factions[f]) out.push(`situation effect: "${String(f)}" in factions is not a faction.`);
        }
        if (raw.visibleTo !== undefined) {
          if (raw.visibleTo === 'all') { /* fine */ }
          else if (Array.isArray(raw.visibleTo)) { for (const f of raw.visibleTo) if (typeof f !== 'string' || !state.factions[f]) out.push(`situation effect: "${String(f)}" in visibleTo is not a faction.`); }
          else out.push('situation effect: "visibleTo" must be "all" or a list of faction ids.');
        }
        if (raw.perQuarter !== undefined) {
          if (!Array.isArray(raw.perQuarter)) out.push('situation effect: "perQuarter" must be a list of effects.');
          else {
            if (raw.perQuarter.length > L().situationEffects) out.push(`situation effect: "perQuarter" has ${raw.perQuarter.length} effects; the limit is ${L().situationEffects}.`);
            raw.perQuarter.forEach((e, i) => { for (const p of effectProblems(ctx, e, true)) out.push(`situation "${id}" per-quarter effect ${i + 1}: ${p}`); });
          }
        }
        if (raw.endsTurn !== undefined && (!num(raw.endsTurn) || !Number.isInteger(raw.endsTurn) || raw.endsTurn <= ctx.resolving)) out.push(`situation effect: "endsTurn" must be a whole turn number after the quarter being resolved (turn ${ctx.resolving}).`);
      }
      break;
    }
    case 'followUp':
      if (typeof raw.note !== 'string' || !raw.note.trim() || raw.note.length > L().noteChars) out.push(`followUp effect: "note" must be text of at most ${L().noteChars} characters.`);
      if (raw.factionId !== undefined) faction('factionId');
      if (raw.afterQuarters !== undefined && (!num(raw.afterQuarters) || !Number.isInteger(raw.afterQuarters) || raw.afterQuarters < 1 || raw.afterQuarters > L().followUpQuarters)) out.push(`followUp effect: "afterQuarters" must be a whole number from 1 to ${L().followUpQuarters}.`);
      break;
    default:
      break;
  }
  return out;
}

/** Track what a ruling or quarter has already used of each cap. */
export interface Budget { used: Record<string, number> }
export const newBudget = (): Budget => ({ used: {} });
export const cloneBudget = (b: Budget): Budget => ({ used: { ...b.used } });

export interface Fit { effect: Effect | null; notes: string[] }

/**
 * Bring one structurally valid effect inside the per-effect caps and what is left of the per-quarter totals.
 * `scale` shrinks the totals (situations use half of a faction's budget). Returns null when nothing is left to apply.
 */
export function fitEffect(state: GameState, effect: Effect, budget: Budget, scale = 1): Fit {
  const A = BALANCE.adjudication;
  const e = structuredClone(effect) as Effect;
  const notes: string[] = [];
  const name = (id: string): string => factionName(state, id);

  /** Clamp a signed magnitude to `cap`, then to what is left in the bucket. */
  const fitSigned = (value: number, cap: number, scope: string, gainKey: string | null, gainLimit: number, lossKey: string | null, lossLimit: number, what: string): number => {
    let v = value;
    if (Math.abs(v) > cap) { notes.push(`${what} limited from ${signed(v)} to ${signed(Math.sign(v) * cap)} (one effect may change it by at most ${cap}).`); v = Math.sign(v) * cap; }
    const bucket = v >= 0 ? gainKey : lossKey;
    const limit = (v >= 0 ? gainLimit : lossLimit) * scale;
    if (bucket && v !== 0) {
      const key = `${scope}:${bucket}`;
      const left = Math.max(0, limit - (budget.used[key] ?? 0));
      if (Math.abs(v) > left + 1e-9) {
        const cut = Math.sign(v) * left;
        notes.push(left <= 0 ? `${what} dropped: ${scope === 'world' ? 'the world' : name(scope)} has used its ${v >= 0 ? 'gain' : 'loss'} allowance of ${fmt(limit)} for this quarter.` : `${what} limited from ${signed(v)} to ${signed(cut)} (quarter allowance of ${fmt(limit)} nearly used).`);
        v = cut;
      }
      budget.used[key] = (budget.used[key] ?? 0) + Math.abs(v);
    }
    return v;
  };
  const fitCount = (scope: string, key: string, limit: number, what: string): boolean => {
    const k = `${scope}:${key}`;
    if ((budget.used[k] ?? 0) >= Math.max(1, Math.floor(limit * scale))) {
      notes.push(`${what} dropped: ${scope === 'world' ? 'the world' : name(scope)} already has ${Math.max(1, Math.floor(limit * scale))} of these this quarter.`);
      return false;
    }
    budget.used[k] = (budget.used[k] ?? 0) + 1;
    return true;
  };
  const F = A.perFactionQuarter;
  switch (e.kind) {
    case 'resource': {
      e.delta = fitSigned(e.delta, A.perEffect.resource[e.key], e.factionId, 'resource+', F.resourceGain, 'resource-', F.resourceLoss, `${name(e.factionId)}'s ${e.key}`);
      break;
    }
    case 'stat':
      e.delta = fitSigned(e.delta, A.perEffect.stat[e.key], e.factionId, 'stat+', F.statGain, 'stat-', F.statLoss, `${name(e.factionId)}'s ${e.key}`);
      break;
    case 'assurance':
      e.delta = fitSigned(e.delta, A.perEffect.assurance, e.factionId, 'assurance+', F.assuranceGain, 'assurance-', F.assuranceLoss, `${name(e.factionId)}'s assurance`);
      break;
    case 'researchPool': {
      const cap = A.perEffect.researchPoolShare;
      let v = e.share;
      if (Math.abs(v) > cap) { notes.push(`${name(e.factionId)}'s ${e.track} research pool change limited from ${signed(v)} to ${signed(Math.sign(v) * cap)} of a quarter's output.`); v = Math.sign(v) * cap; }
      const key = `${e.factionId}:pool`;
      const left = Math.max(0, F.researchPoolShare * scale - (budget.used[key] ?? 0));
      if (Math.abs(v) > left + 1e-9) { notes.push(`${name(e.factionId)}'s research pool change limited to ${fmt(left)} of a quarter's output (quarter allowance).`); v = Math.sign(v) * left; }
      budget.used[key] = (budget.used[key] ?? 0) + Math.abs(v);
      e.share = v;
      break;
    }
    case 'tension': case 'bilateralTrust': {
      const cap = e.kind === 'tension' ? A.perEffect.tension : A.perEffect.bilateralTrust;
      e.delta = fitSigned(e.delta, cap, 'world', null, 0, null, 0, `${e.kind === 'tension' ? 'tension' : 'trust'} between ${name(e.factionA)} and ${name(e.factionB)}`);
      e.delta = fitAbs(budget, notes, `world:${e.kind}`, e.delta, A.world[e.kind] * scale, `${e.kind} between ${name(e.factionA)} and ${name(e.factionB)}`);
      break;
    }
    case 'region':
      e.delta = fitSigned(e.delta, A.perEffect.region, 'world', null, 0, null, 0, `${e.assetId} alignment`);
      e.delta = fitAbs(budget, notes, 'world:region', e.delta, A.world.region * scale, `${e.assetId} alignment`);
      break;
    case 'globalSafety':
      e.delta = fitSigned(e.delta, A.perEffect.globalSafety, 'world', null, 0, null, 0, 'global safety');
      e.delta = fitAbs(budget, notes, 'world:globalSafety', e.delta, A.world.globalSafety * scale, 'global safety');
      break;
    case 'project': {
      const { min, max } = A.perEffect.projectScale;
      if (e.scale !== undefined && (e.scale < min || e.scale > max)) { const s = Math.min(max, Math.max(min, e.scale)); notes.push(`${name(e.factionId)}'s ${e.project} scale limited from ${fmt(e.scale)} to ${fmt(s)}.`); e.scale = s; }
      if (!fitCount(e.factionId, 'projects', F.projects, `${name(e.factionId)}'s ${e.project} project`)) return { effect: null, notes };
      break;
    }
    case 'agreement': {
      const scope = e.action === 'propose' ? e.proposerId : e.action === 'breach' ? e.offenderId : 'world';
      if (scope !== 'world' && !fitCount(scope, 'agreements', F.agreements, `${name(scope)}'s agreement change`)) return { effect: null, notes };
      break;
    }
    case 'delayLaunch': case 'delayRun': {
      const cap = e.kind === 'delayLaunch' ? A.perEffect.delayLaunch : A.perEffect.delayRun;
      if (e.quarters > cap) { notes.push(`${name(e.factionId)}'s ${e.kind === 'delayLaunch' ? 'launch' : 'training run'} delay limited from ${e.quarters} to ${cap} quarters.`); e.quarters = cap; }
      if (!fitCount(e.factionId, 'delays', F.delays, `${name(e.factionId)}'s delay`)) return { effect: null, notes };
      break;
    }
    case 'followUp':
      if (!fitCount(e.factionId ?? 'world', 'followUps', F.followUps, 'follow-up note')) return { effect: null, notes };
      break;
    default:
      break;
  }
  return { effect: e, notes };
}

/** Clamp a signed amount against one shared absolute allowance. */
function fitAbs(budget: Budget, notes: string[], key: string, value: number, limit: number, what: string): number {
  const left = Math.max(0, limit - (budget.used[key] ?? 0));
  let v = value;
  if (Math.abs(v) > left + 1e-9) {
    notes.push(left <= 0 ? `${what} change dropped: the quarter's allowance of ${fmt(limit)} for this kind of change is used up.` : `${what} change limited from ${signed(v)} to ${signed(Math.sign(v) * left)} (quarter allowance of ${fmt(limit)}).`);
    v = Math.sign(v) * left;
  }
  budget.used[key] = (budget.used[key] ?? 0) + Math.abs(v);
  return v;
}

// ---------------------------------------------------------------------------
// Whole rulings
// ---------------------------------------------------------------------------

/** Keep a situation effect's per-quarter list inside the caps (each effect against a fresh half-sized budget, as at tick time). */
export function fitSituation(state: GameState, effect: SituationEffect, notes: string[]): SituationEffect {
  if (effect.action === 'close' || !effect.perQuarter) return effect;
  const budget = newBudget();
  const perQuarter: SimpleEffect[] = [];
  for (const e of effect.perQuarter.slice(0, L().situationEffects)) {
    const fit = fitEffect(state, e, budget, BALANCE.adjudication.limits.situationScale);
    notes.push(...fit.notes.map((n) => `Situation "${effect.situationId}": ${n}`));
    if (fit.effect) perQuarter.push(fit.effect as SimpleEffect);
  }
  return { ...effect, perQuarter };
}

const effectFits = (state: GameState, effect: Effect, budget: Budget, notes: string[]): Effect | null => {
  if (effect.kind === 'situation') return fitSituation(state, effect, notes);
  const fit = fitEffect(state, effect, budget);
  notes.push(...fit.notes);
  return fit.effect;
};

/** Keep only effects that pass `effectProblems`, noting each one dropped. */
function structurallyValid(ctx: ValidationContext, effects: unknown, where: string, notes: string[]): Effect[] {
  if (!Array.isArray(effects)) return [];
  const out: Effect[] = [];
  for (const e of effects) {
    const problems = effectProblems(ctx, e);
    if (problems.length) notes.push(`${where}: an effect was dropped (${problems[0]})`);
    else {
      out.push(e as Effect);
      if (isObj(e) && e.kind === 'situation') {
        if (e.action === 'open') { ctx.openedHere.add(String(e.situationId)); ctx.closedHere.delete(String(e.situationId)); }
        if (e.action === 'close') ctx.closedHere.add(String(e.situationId));
      }
    }
  }
  return out;
}

/**
 * Bring a ruling inside the caps and drop what the engine cannot apply (unknown ids, forbidden targets), reporting each
 * change in words. Per-effect caps are exact. Per-quarter totals count the sure effects of every ruling in order, and
 * each check's two branches separately on top of that ruling's sure effects; `applyQuarterRuling` enforces the totals
 * again on whatever actually happens.
 */
export function clampQuarterRuling(state: GameState, input: QuarterRuling): { ruling: QuarterRuling; clamped: string[] } {
  const clamped: string[] = [];
  const ctx = newContext(state);
  const shared = newBudget();
  const rulings: Ruling[] = [];
  for (const r of input.rulings ?? []) {
    const where = `Ruling for ${factionName(state, r.factionId)}`;
    const notes: string[] = [];
    const impossible = r.verdict === 'impossible';
    if (impossible && ((r.effects?.length ?? 0) || (r.checks?.length ?? 0))) notes.push('an "impossible" verdict cannot carry effects; they were dropped.');
    const sure: Effect[] = [];
    for (const e of impossible ? [] : structurallyValid(ctx, r.effects, where, notes).slice(0, L().effectsPerRuling)) {
      const fitted = effectFits(state, e, shared, notes);
      if (fitted) sure.push(fitted);
    }
    const checks: Check[] = [];
    for (const c of impossible ? [] : (r.checks ?? []).slice(0, L().checksPerRuling)) {
      const chance = num(c.chance) ? Math.min(1, Math.max(0, c.chance)) : 0;
      if (chance !== c.chance) notes.push(`the chance for "${c.what}" was outside 0 to 1 and was set to ${fmt(chance)}.`);
      checks.push({ what: c.what, chance, onSuccess: [], onFailure: [] });
    }
    // Branches: each against its own copy of the budget the ruling's sure effects left behind.
    const successBudget = cloneBudget(shared);
    const failureBudget = cloneBudget(shared);
    (impossible ? [] : (r.checks ?? []).slice(0, L().checksPerRuling)).forEach((c, i) => {
      for (const e of structurallyValid(ctx, c.onSuccess, where, notes).slice(0, L().effectsPerBranch)) {
        const fitted = effectFits(state, e, successBudget, notes);
        if (fitted) checks[i].onSuccess.push(fitted);
      }
      for (const e of structurallyValid(ctx, c.onFailure, where, notes).slice(0, L().effectsPerBranch)) {
        const fitted = effectFits(state, e, failureBudget, notes);
        if (fitted) checks[i].onFailure.push(fitted);
      }
    });
    clamped.push(...notes.map((n) => `${where}: ${n}`.replace(`${where}: ${where}: `, `${where}: `)));
    rulings.push({ ...r, effects: sure, checks });
  }
  const world = structurallyValid(ctx, input.worldEffects, 'World effects', clamped).slice(0, L().worldEffects);
  const situationChanges = structurallyValid(ctx, input.situationChanges, 'Situation changes', clamped).filter((e): e is SituationEffect => e.kind === 'situation');
  return {
    ruling: {
      ...input,
      rulings,
      worldEffects: world.flatMap((e) => { const f = effectFits(state, e, shared, clamped); return f ? [f] : []; }),
      situationChanges: situationChanges.map((s) => fitSituation(state, s, clamped)),
    },
    clamped,
  };
}

const checkText = (path: string, v: unknown, max: number, required: boolean, out: string[]): void => {
  if (typeof v !== 'string' || (required && !v.trim())) { if (required || v !== undefined) out.push(`${path} must be ${required ? 'non-empty ' : ''}text.`); return; }
  if (v.length > max) out.push(`${path} is ${v.length} characters; the limit is ${max}.`);
};

/**
 * Problems in a ruling as plain sentences, for sending back to the model. An empty list means the ruling can be applied
 * as written. Things the caps would trim are reported too, so the model can fix them rather than be clamped.
 */
export function validateQuarterRuling(state: GameState, ruling: unknown): string[] {
  const out: string[] = [];
  if (!isObj(ruling)) return ['The ruling must be a JSON object with "rulings", "worldEffects" and "situationChanges".'];
  if (!Array.isArray(ruling.rulings)) return ['"rulings" must be a list with one ruling per faction.'];
  if (!Array.isArray(ruling.worldEffects)) out.push('"worldEffects" must be a list (use an empty list for none).');
  if (!Array.isArray(ruling.situationChanges)) out.push('"situationChanges" must be a list (use an empty list for none).');
  if (ruling.worldNarrative !== undefined) checkText('"worldNarrative"', ruling.worldNarrative, L().narrativeChars, false, out);
  const ctx = newContext(state);
  const seen = new Set<string>();
  const clean: QuarterRuling = { rulings: [], worldEffects: [], situationChanges: [] };
  const collect = (effects: unknown, where: string, nested: boolean): Effect[] => {
    if (!Array.isArray(effects)) { out.push(`${where}: effects must be a list.`); return []; }
    const good: Effect[] = [];
    for (const [i, e] of effects.entries()) {
      const p = effectProblems(ctx, e, nested);
      if (p.length) out.push(...p.map((m) => `${where}, effect ${i + 1}: ${m}`));
      else {
        good.push(e as Effect);
        if (isObj(e) && e.kind === 'situation') {
          if (e.action === 'open') ctx.openedHere.add(String(e.situationId));
          if (e.action === 'close') ctx.closedHere.add(String(e.situationId));
        }
      }
    }
    return good;
  };
  ruling.rulings.forEach((raw: unknown, i: number) => {
    const at = `Ruling ${i + 1}`;
    if (!isObj(raw)) { out.push(`${at} must be an object.`); return; }
    const id = raw.factionId;
    if (typeof id !== 'string' || !state.factions[id]) { out.push(`${at}: "${String(id)}" is not a faction. Factions: ${Object.keys(state.factions).join(', ')}.`); return; }
    const where = `Ruling for ${factionName(state, id)}`;
    if (seen.has(id)) out.push(`${where}: there is more than one ruling for this faction.`);
    seen.add(id);
    if (!VERDICTS.includes(raw.verdict as never)) out.push(`${where}: verdict must be one of ${VERDICTS.join(', ')}.`);
    checkText(`${where}: "intentSummary"`, raw.intentSummary, L().intentChars, true, out);
    checkText(`${where}: "narrative"`, raw.narrative, L().narrativeChars, true, out);
    checkText(`${where}: "publicNarrative"`, raw.publicNarrative, L().narrativeChars, false, out);
    const effects = Array.isArray(raw.effects) ? raw.effects : (out.push(`${where}: "effects" must be a list.`), []);
    const checks = Array.isArray(raw.checks) ? raw.checks : (out.push(`${where}: "checks" must be a list.`), []);
    if (effects.length > L().effectsPerRuling) out.push(`${where}: ${effects.length} sure effects; the limit is ${L().effectsPerRuling}. Keep the ones that matter.`);
    if (checks.length > L().checksPerRuling) out.push(`${where}: ${checks.length} checks; the limit is ${L().checksPerRuling}.`);
    if (raw.verdict === 'impossible' && (effects.length || checks.length)) out.push(`${where}: an "impossible" verdict cannot carry effects or checks.`);
    const sure = collect(effects, where, false);
    const cleanChecks: Check[] = [];
    checks.forEach((c: unknown, j: number) => {
      const cw = `${where}, check ${j + 1}`;
      if (!isObj(c)) { out.push(`${cw} must be an object.`); return; }
      checkText(`${cw}: "what"`, c.what, L().noteChars, true, out);
      if (!num(c.chance) || c.chance < 0 || c.chance > 1) out.push(`${cw}: "chance" must be a number from 0 to 1, not ${JSON.stringify(c.chance)}.`);
      for (const branch of ['onSuccess', 'onFailure'] as const) {
        const list = c[branch];
        if (Array.isArray(list) && list.length > L().effectsPerBranch) out.push(`${cw}: "${branch}" has ${list.length} effects; the limit is ${L().effectsPerBranch}.`);
      }
      cleanChecks.push({
        what: String(c.what ?? ''), chance: num(c.chance) ? Math.min(1, Math.max(0, c.chance)) : 0,
        onSuccess: collect(c.onSuccess, `${cw}, onSuccess`, false), onFailure: collect(c.onFailure, `${cw}, onFailure`, false),
      });
    });
    clean.rulings.push({ factionId: id, intentSummary: String(raw.intentSummary ?? ''), verdict: raw.verdict as never, narrative: String(raw.narrative ?? ''), effects: sure, checks: cleanChecks });
  });
  for (const id of Object.keys(state.factions)) if (!seen.has(id)) out.push(`There is no ruling for ${factionName(state, id)} (${id}). Every faction needs one, even if it did nothing.`);
  if (Array.isArray(ruling.worldEffects)) {
    if (ruling.worldEffects.length > L().worldEffects) out.push(`There are ${ruling.worldEffects.length} world effects; the limit is ${L().worldEffects}.`);
    clean.worldEffects = collect(ruling.worldEffects, 'World effects', false);
  }
  if (Array.isArray(ruling.situationChanges)) {
    const changes = collect(ruling.situationChanges, 'Situation changes', false);
    for (const [i, c] of changes.entries()) if (c.kind !== 'situation') out.push(`Situation changes, effect ${i + 1}: only "situation" effects belong in situationChanges.`);
    clean.situationChanges = changes.filter((c): c is SituationEffect => c.kind === 'situation');
    const open = new Set(openSituationIds(state));
    for (const c of clean.situationChanges) { if (c.action === 'open') open.add(c.situationId); if (c.action === 'close') open.delete(c.situationId); }
    if (open.size > L().openSituations) out.push(`That would leave ${open.size} situations open; the limit is ${L().openSituations}. Close one first.`);
  }
  // What the caps would still trim, in the same words the clamp reports.
  out.push(...clampQuarterRuling(state, clean).clamped.filter((n) => !n.includes('was dropped (') && !n.includes('"impossible"')).map((n) => `Over a limit: ${n}`));
  return out;
}
