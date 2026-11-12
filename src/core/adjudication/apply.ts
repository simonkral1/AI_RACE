/**
 * Applying a gamemaster ruling. Effects go through the engine's own functions wherever one exists
 * (`applyResourceDelta`, `proposeAgreement`, `shiftToward`, `recordIntelligence`, ...). Every effect is checked against
 * the vocabulary and bounded by `BALANCE.adjudication` as it is applied, so a ruling that was never validated cannot
 * reach the physics: capability score, owned bets, the hidden launch risk and victory have no effect that touches them.
 */
import { ACTIONS } from '../../data/actions.js';
import { BALANCE } from '../constants.js';
import {
  AGREEMENT_LABELS, bilateralTrust, changeBilateralTrust, endAgreement, ensureCampaignState, exportControlYield,
  proposeAgreement, recordIntelligence, respondToAgreement,
} from '../campaign.js';
import { regionComputeYield, regionLabel, shiftToward } from '../regions.js';
import { addResearch, getResearchOutput, getResearchPool, spendResearch } from '../research.js';
import { getCurrentProject } from '../researchChoice.js';
import { applyResourceDelta, applyScoreDelta, applyStatDelta, computeGlobalSafety } from '../stats.js';
import type { GameState } from '../types.js';
import { clamp } from '../utils.js';
import { ensureRulingLog, recordQuarter } from './log.js';
import { audienceOf, closeSituation, openSituation, updateSituation } from './situations.js';
import type { AppliedEffect, CheckRecord, Effect, Intent, QuarterRecord, QuarterRuling, Ruling, RulingRecord, SituationEffect } from './types.js';
import { type Budget, effectProblems, factionName, fitEffect, fitSituation, newBudget, newContext, type ValidationContext } from './validate.js';

const r1 = (n: number): number => Math.round(n * 10) / 10;
const signed = (n: number): string => `${n >= 0 ? '+' : ''}${r1(n)}`;

/** Append a log line, visible to everyone (audience null) or only to the listed factions. */
export function writeLog(state: GameState, text: string, audience: string[] | null): void {
  state.log.push(text);
  if (audience) {
    state.logVisibility ??= {};
    state.logVisibility[text] = [...audience];
  }
}

/** Factions an effect touches: who sees its outcome when the ruling is secret. */
export function effectFactions(e: Effect): string[] {
  switch (e.kind) {
    case 'resource': case 'stat': case 'assurance': case 'researchPool': case 'project': case 'delayLaunch': case 'delayRun': return [e.factionId];
    case 'tension': case 'bilateralTrust': return [e.factionA, e.factionB];
    case 'intel': return [e.observerId, e.targetId];
    case 'agreement': return e.action === 'propose' ? [e.proposerId, e.targetId] : e.action === 'breach' ? [e.offenderId] : [];
    case 'followUp': return e.factionId ? [e.factionId] : [];
    case 'situation': return e.action === 'close' ? [] : (e.factions ?? []);
    default: return [];
  }
}

interface Outcome { text?: string; skipped?: string }

/** Apply one structurally valid, already bounded effect. Never throws; an effect the engine refuses is reported as skipped. */
function applyOne(state: GameState, e: Effect): Outcome {
  const campaign = ensureCampaignState(state);
  const name = (id: string): string => factionName(state, id);
  switch (e.kind) {
    case 'resource': {
      const f = state.factions[e.factionId];
      const before = f.resources[e.key];
      applyResourceDelta(f, { [e.key]: e.delta });
      return { text: `${name(e.factionId)}: ${e.key} ${signed(f.resources[e.key] - before)}` };
    }
    case 'stat': {
      const f = state.factions[e.factionId];
      const before = f[e.key];
      if (e.key === 'publicOpinion') f.publicOpinion = clamp(f.publicOpinion + e.delta, 0, 100);
      else if (e.key === 'exposure') f.exposure = Math.max(0, f.exposure + e.delta);
      else applyStatDelta(f, e.key, e.delta);
      return { text: `${name(e.factionId)}: ${e.key} ${signed(f[e.key] - before)}` };
    }
    case 'assurance': {
      const f = state.factions[e.factionId];
      const before = f.safetyScore;
      applyScoreDelta(f, 'safetyScore', e.delta);
      return { text: `${name(e.factionId)}: assurance ${signed(f.safetyScore - before)}` };
    }
    case 'researchPool': {
      const f = state.factions[e.factionId];
      const output = getResearchOutput(state, e.factionId)[e.track];
      let amount = e.share * output;
      if (amount > 0) {
        // Never complete a bet: leave the pool just under the cost of the project it is paying for.
        const project = getCurrentProject(state, e.factionId, e.track);
        if (project && project.run?.phase !== 'running') amount = Math.min(amount, Math.max(0, project.cost - 0.01 - getResearchPool(f, e.track)));
        if (amount > 0) addResearch(f, e.track, amount);
      } else if (amount < 0) {
        amount = -Math.min(-amount, getResearchPool(f, e.track));
        if (amount < 0) spendResearch(f, e.track, -amount);
      }
      return { text: `${name(e.factionId)}: ${e.track} research pool ${signed(amount)} RP` };
    }
    case 'tension': {
      const key = [e.factionA, e.factionB].sort().join(':');
      const before = state.tensions.get(key) ?? 0;
      const after = clamp(before + e.delta, 0, 100);
      if (after < 1) state.tensions.delete(key); else state.tensions.set(key, after);
      return { text: `Tension between ${name(e.factionA)} and ${name(e.factionB)} ${signed(after - before)}` };
    }
    case 'bilateralTrust': {
      const before = bilateralTrust(state, e.factionA, e.factionB);
      changeBilateralTrust(state, e.factionA, e.factionB, e.delta);
      return { text: `Trust between ${name(e.factionA)} and ${name(e.factionB)} ${signed(bilateralTrust(state, e.factionA, e.factionB) - before)}` };
    }
    case 'region': {
      const moved = shiftToward(state, e.assetId, e.bloc, e.delta);
      return { text: `${regionLabel(e.assetId)} ${signed(moved)} points toward the ${e.bloc === 'us' ? 'US' : 'PRC'} bloc` };
    }
    case 'intel':
      recordIntelligence(state, e.observerId, e.targetId, e.grade);
      return { text: `${name(e.observerId)} gained ${e.grade}-grade intelligence on ${name(e.targetId)}` };
    case 'agreement': {
      if (e.action === 'propose') {
        const offer = proposeAgreement(state, e.proposerId, e.targetId, e.agreementKind);
        if (!offer) return { skipped: `the engine would not allow ${AGREEMENT_LABELS[e.agreementKind]} between ${name(e.proposerId)} and ${name(e.targetId)} (not eligible, already in place, or too many offers this quarter)` };
        const signedNow = e.accepted === true && respondToAgreement(state, offer.id, e.targetId, true);
        return { text: `${name(e.proposerId)} offered ${AGREEMENT_LABELS[e.agreementKind]} to ${name(e.targetId)}${signedNow ? ' and it was signed' : ''} (${offer.id})` };
      }
      const agreement = campaign.agreements.find((a) => a.id === e.agreementId);
      if (!agreement) return { skipped: `agreement ${e.agreementId} no longer exists` };
      if (e.action === 'breach') {
        if (agreement.status !== 'active') return { skipped: `${e.agreementId} is not active, so it cannot be breached` };
        endAgreement(state, agreement, 'breached', e.offenderId);
        return { text: `${AGREEMENT_LABELS[agreement.kind]} breached by ${name(e.offenderId)}` };
      }
      if (agreement.status === 'active') endAgreement(state, agreement, 'expired');
      else if (agreement.status === 'offered') agreement.status = 'expired';
      else return { skipped: `${e.agreementId} has already ended` };
      return { text: `${AGREEMENT_LABELS[agreement.kind]} ended` };
    }
    case 'project': {
      const f = state.factions[e.factionId];
      const fc = campaign.factions[e.factionId];
      const scale = e.scale ?? 1;
      const actionId = e.project === 'build_compute' ? 'build_compute' : e.project === 'lease' ? 'hardware_partnership' : 'deploy_products';
      const action = ACTIONS.find((a) => a.id === actionId)!;
      applyResourceDelta(f, action.baseResourceDelta);
      if (e.project === 'build_compute') {
        const compute = r1(12 * scale);
        fc.projects.push({ readyTurn: state.turn + 2, compute });
        return { text: `${name(e.factionId)} began construction: ${compute} compute ready on turn ${state.turn + 2}` };
      }
      if (e.project === 'lease') {
        const yielded = r1(12 * scale * exportControlYield(state, e.factionId) * regionComputeYield(state, e.factionId));
        const granted = Math.min(yielded, 100 - f.resources.compute);
        fc.leases.push({ endTurn: state.turn + 3, compute: granted, upkeep: 3 });
        applyResourceDelta(f, { compute: granted });
        return { text: `${name(e.factionId)} leased ${granted} compute for three quarters at 3 capital a quarter` };
      }
      fc.products += 1;
      fc.cooldowns.deploy_products = state.turn + 2;
      return { text: `${name(e.factionId)} launched a revenue product (${fc.products} operating)` };
    }
    case 'delayLaunch': {
      const d = campaign.factions[e.factionId].deployment;
      if (!d || d.status !== 'preparing') return { skipped: `${name(e.factionId)} has no announced launch window to delay` };
      d.launchTurn = Math.max(d.launchTurn, state.turn) + e.quarters;
      return { text: `${name(e.factionId)}'s launch delayed ${e.quarters} quarter${e.quarters > 1 ? 's' : ''}, now turn ${d.launchTurn}` };
    }
    case 'delayRun': {
      const run = campaign.factions[e.factionId].trainingRun;
      if (!run) return { skipped: `${name(e.factionId)} has no training run to delay` };
      run.endTurn += e.quarters;
      return { text: `${name(e.factionId)}'s training run delayed ${e.quarters} quarter${e.quarters > 1 ? 's' : ''}, now ends turn ${run.endTurn}` };
    }
    case 'globalSafety': {
      const before = state.globalSafety;
      state.globalSafetyModifier = (state.globalSafetyModifier ?? 0) + e.delta;
      state.globalSafety = computeGlobalSafety(state);
      return { text: `Global safety ${signed(state.globalSafety - before)}` };
    }
    case 'followUp': {
      const log = ensureRulingLog(state);
      log.followUps.push({ note: e.note.trim(), factionId: e.factionId, createdTurn: state.turn, dueTurn: state.turn + (e.afterQuarters ?? 1) });
      return { text: `Follow-up noted for ${e.afterQuarters ?? 1} quarter${(e.afterQuarters ?? 1) > 1 ? 's' : ''} from now` };
    }
    case 'situation': {
      if (e.action === 'open') {
        const s = openSituation(state, e);
        writeLog(state, `Situation opened: ${s.title}. ${s.description}`, audienceOf(s));
        return { text: `Situation opened: ${s.title}` };
      }
      if (e.action === 'update') {
        const s = updateSituation(state, e);
        if (!s) return { skipped: `situation ${e.situationId} is not open` };
        writeLog(state, `Situation changed: ${s.title}. ${s.description}`, audienceOf(s));
        return { text: `Situation updated: ${s.title}` };
      }
      const s = closeSituation(state, e.situationId, e.note);
      if (!s) return { skipped: `situation ${e.situationId} is not open` };
      writeLog(state, `Situation closed: ${s.title}${e.note ? `. ${e.note}` : ''}`, audienceOf(s));
      return { text: `Situation closed: ${s.title}` };
    }
    default:
      return { skipped: 'unknown effect' };
  }
}

export interface EffectSink { applied: AppliedEffect[]; clamped: string[] }

/**
 * Check, bound and apply a list of effects in order. Effects the vocabulary or the engine rejects are skipped and noted
 * in `sink.clamped`. `scale` shrinks the per-quarter totals (situation ticks use half).
 */
export function applyEffectList(state: GameState, effects: Effect[], budget: Budget, ctx: ValidationContext, sink: EffectSink, scale = 1): Set<string> {
  const touched = new Set<string>();
  for (const raw of effects) {
    const problems = effectProblems(ctx, raw);
    if (problems.length) { sink.clamped.push(`Dropped: ${problems[0]}`); continue; }
    let effect: Effect | null;
    if (raw.kind === 'situation') {
      const notes: string[] = [];
      effect = fitSituation(state, raw, notes);
      sink.clamped.push(...notes);
      if (raw.action === 'open') ctx.openedHere.add(raw.situationId);
      if (raw.action === 'close') ctx.closedHere.add(raw.situationId);
    } else {
      const fit = fitEffect(state, raw, budget, scale);
      sink.clamped.push(...fit.notes);
      effect = fit.effect;
    }
    if (!effect) continue;
    const outcome = applyOne(state, effect);
    if (outcome.text) { sink.applied.push({ kind: effect.kind, text: outcome.text }); for (const id of effectFactions(effect)) touched.add(id); }
    if (outcome.skipped) sink.clamped.push(`Skipped: ${outcome.skipped}.`);
  }
  return touched;
}

const rollCheck = (check: { what: string; chance: number }, rng: () => number): CheckRecord => {
  const chance = Number.isFinite(check.chance) ? clamp(check.chance, 0, 1) : 0;
  const roll = rng();
  return { what: check.what, chance, roll: Math.round(roll * 1000) / 1000, succeeded: roll < chance };
};

export interface ApplyOptions {
  /** What each faction said it would do, kept in the record for the Brief. */
  intents?: Intent[];
}

/**
 * Apply a quarter's ruling: roll every check with the seeded generator, apply the effects that follow, and write the
 * record. Rulings apply in the order given; world effects and situation changes come after. Secret rulings (no
 * `publicNarrative`) keep their narrative and the engine's log lines private to the factions involved.
 */
export function applyQuarterRuling(state: GameState, ruling: QuarterRuling, rng: () => number, options: ApplyOptions = {}): QuarterRecord {
  const ctx = newContext(state, state.turn);
  const budget = newBudget();
  const intentText = (id: string): string => options.intents?.find((i) => i.factionId === id)?.text.slice(0, BALANCE.adjudication.limits.intentChars) ?? '';
  const record: QuarterRecord = { turn: state.turn, year: state.year, quarter: state.quarter, records: [], worldNarrative: ruling.worldNarrative, worldApplied: [], worldClamped: [], situationNotes: [] };

  for (const r of ruling.rulings ?? []) {
    if (!state.factions[r.factionId]) continue;
    record.records.push(applyOneRuling(state, r, rng, budget, ctx, intentText(r.factionId)));
  }

  const worldSink: EffectSink = { applied: [], clamped: [] };
  applyEffectList(state, ruling.worldEffects ?? [], budget, ctx, worldSink);
  const changes = (ruling.situationChanges ?? []).filter((c): c is SituationEffect => c?.kind === 'situation');
  applyEffectList(state, changes, budget, ctx, worldSink);
  record.worldApplied = worldSink.applied;
  record.worldClamped = worldSink.clamped;
  record.situationNotes.push(...worldSink.applied.filter((a) => a.kind === 'situation').map((a) => a.text));
  if (ruling.worldNarrative?.trim()) writeLog(state, ruling.worldNarrative.trim(), null);

  recordQuarter(state, record);
  return record;
}

function applyOneRuling(state: GameState, r: Ruling, rng: () => number, budget: Budget, ctx: ValidationContext, intent: string): RulingRecord {
  const sink: EffectSink = { applied: [], clamped: [] };
  const impossible = r.verdict === 'impossible';
  const logStart = state.log.length;
  const touched = new Set<string>([r.factionId]);
  if (impossible && ((r.effects?.length ?? 0) || (r.checks?.length ?? 0))) sink.clamped.push('An impossible verdict cannot carry effects; they were dropped.');
  if (!impossible) for (const id of applyEffectList(state, r.effects ?? [], budget, ctx, sink)) touched.add(id);
  const checks: CheckRecord[] = [];
  if (!impossible) {
    for (const check of (r.checks ?? []).slice(0, BALANCE.adjudication.limits.checksPerRuling)) {
      const result = rollCheck(check, rng);
      checks.push(result);
      const branch = result.succeeded ? check.onSuccess : check.onFailure;
      for (const id of applyEffectList(state, branch ?? [], budget, ctx, sink)) touched.add(id);
    }
  }
  const isPublic = !!r.publicNarrative?.trim();
  // The engine's own log lines from a secret ruling go only to the factions it involved.
  if (!isPublic) {
    state.logVisibility ??= {};
    for (const line of state.log.slice(logStart)) state.logVisibility[line] ??= [...touched];
  }
  const name = factionName(state, r.factionId);
  writeLog(state, `${name}: ${r.narrative.trim()}`, [r.factionId]);
  if (isPublic) writeLog(state, r.publicNarrative!.trim(), null);
  return {
    factionId: r.factionId, intent, intentSummary: r.intentSummary, verdict: r.verdict, narrative: r.narrative,
    publicNarrative: isPublic ? r.publicNarrative : undefined, checks, applied: sink.applied, clamped: sink.clamped,
  };
}
