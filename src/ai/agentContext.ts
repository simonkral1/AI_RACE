/**
 * Rule-aware state sections shared by every prompt an agent sees (decide, launch decision, negotiation,
 * directive interpretation). Everything is read from the engine and from `BALANCE`, so the prompts follow
 * the rules. The true launch risk is never read here: only the observed band
 * (`getObservedLaunchRisk`) goes into a prompt, for the faction itself and for rivals it has intel on.
 */

import { BALANCE } from '../core/constants.js';
import { activeLicense, bilateralTrust, controlStreak, ensureCampaignState, exportControlsActive, homeGovernment, injunctionFiledForWindow, labsControlledBy, licenseFloor, ownsChipAsset } from '../core/campaign.js';
import { getActionIssue, labsWithOpenWindow } from '../core/actionRules.js';
import { getEconomyForecast, getResearchForecast } from '../core/forecast.js';
import { getObservedFaction, getPublicGeneration, observedCapability } from '../core/intelligence.js';
import { getPostureHeadroom } from '../core/posture.js';
import { REGION_ACTIONS, REGION_ASSET_IDS, getRegionEffects, regionActionCost, regionLabel } from '../core/regions.js';
import { getFreeCompute } from '../core/compute.js';
import { getNextRunPlan } from '../core/trainingRuns.js';
import { bandMidpoint, formatBand, getGeneration, getObservedLaunchRisk } from '../core/risk.js';
import type { ActionChoice, FactionState, GameState } from '../core/types.js';

/** Actions that must name a target faction (mirrors src/core/actionRules.ts). */
export const TARGET_REQUIRED = new Set([
  'espionage', 'subsidize', 'regulate', 'form_alliance', 'executive_order', 'strategic_initiative',
  'share_safety', 'injunction', 'sabotage', 'export_controls',
]);
/** Targeted actions whose target must be a lab. */
export const TARGET_LAB_ONLY = new Set([
  'subsidize', 'regulate', 'executive_order', 'strategic_initiative',
  'share_safety', 'injunction', 'sabotage', 'export_controls',
]);
/** Deployment-window moves (R5): legal only while some lab has an open window. */
export const WINDOW_MOVE_IDS = ['share_safety', 'injunction', 'sabotage'] as const;

/** The two public region moves (R8). Their target is `targetRegionId`, never a faction. */
export const REGION_MOVE_IDS = [...REGION_ACTIONS];
export const isRegionMove = (actionId: string): boolean => REGION_ACTIONS.has(actionId);

const round1 = (value: number): number => Math.round(value * 10) / 10;
const pct = (value: number): string => `${Math.round(value * 100)}%`;

const bandText = (band: { low: number; high: number } | null): string | null => (band ? formatBand(band) : null);

/** Posture facts: what runs by default this quarter, the base the 30-point limit is measured from, how far you may move. */
export const postureSection = (faction: FactionState) => ({
  /** The default plan: applies unless you reply with a `posture`. */
  defaultThisQuarter: { ...faction.posture },
  ranLastQuarter: { ...faction.postureBase },
  pointsYouMayStillMove: getPostureHeadroom(faction),
  maxPointsMovedPerQuarter: BALANCE.posture.inertia,
  slots: faction.type === 'lab'
    ? { capability: 'frontier research', safety: 'assurance research and validation', products: 'revenue' }
    : { capability: 'national program', safety: 'oversight', products: 'diplomacy (influence)' },
});

/** Research and economy forecast under the current posture. */
export const researchSection = (state: GameState, factionId: string) => {
  const forecast = getResearchForecast(state, factionId);
  const economy = getEconomyForecast(state, factionId);
  const track = (key: 'capability' | 'safety') => ({
    pool: round1(forecast[key].pool),
    outputPerQuarter: round1(forecast[key].incomePerQuarter),
    goal: forecast[key].targetId,
    nextStep: forecast[key].nextTechId,
    nextStepCost: forecast[key].nextTechCost,
    quartersToGoal: forecast[key].etaQuarters,
  });
  return {
    capability: track('capability'),
    safety: track('safety'),
    sprint: { capitalCost: BALANCE.research.sprint.capitalCost, shareOfTrackOutput: BALANCE.research.sprint.share },
    economy: {
      capital: round1(economy.capital),
      netIncomePerQuarter: round1(economy.netIncome),
      runwayQuarters: economy.runway,
      computeFree: round1(economy.computeFree),
      productIncomePerQuarter: round1(economy.productIncome),
    },
  };
};

/**
 * Training runs (R4). A lab milestone completes through a run: it needs free compute and capital to start, locks
 * compute while it runs, and an AGI-generation run becomes public. Own run and next-run needs for a lab, plus
 * every rival run this faction can know about (`getObservedFaction(...).trainingRun`). Governments get rivals only.
 */
export const trainingRunSection = (state: GameState, factionId: string) => {
  const faction = state.factions[factionId];
  const R = BALANCE.runs;
  const rivals = Object.values(state.factions)
    .filter((f) => f.type === 'lab' && f.id !== factionId)
    .map((f) => {
      const run = getObservedFaction(state, factionId, f.id).trainingRun;
      return run ? { id: f.id, run: run.name ?? 'a milestone run', quartersLeft: run.quartersLeft, lockedCompute: run.lockedCompute, learnedFrom: run.source } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const rules = {
    howItWorks: `A lab milestone (foundation model, reliable agent, AI researcher, AGI breakthrough) completes through a training run once the capability pool covers its cost. A run starts when you have the free compute and the capital, locks compute while it runs (locked compute earns no research or product income) and finishes after ${Object.values(R.milestones).map((m) => m.duration).join('/')} quarters. An AGI-generation run becomes public ${R.publicAfterQuarters} quarter after it starts; other runs are seen only through inspection or espionage intel.`,
    perMilestone: Object.entries(R.milestones).map(([id, m]) => ({ milestone: id, freeComputeNeeded: m.threshold, capital: m.capital, quarters: m.duration, computeLocked: m.locked })),
  };
  if (faction?.type !== 'lab') return { rules, rivalRuns: rivals };
  const plan = getNextRunPlan(state, factionId);
  const status = getResearchForecast(state, factionId).capability.run;
  return {
    rules,
    yourRun: status ? { phase: status.phase, text: status.text } : null,
    nextMilestone: plan
      ? { id: plan.techId, poolCoversShare: pct(Math.min(1, plan.funded)), freeComputeNeeded: plan.requirements.threshold, capitalNeeded: plan.requirements.capital, quarters: plan.requirements.duration, computeLocked: plan.requirements.locked, isAgiRun: plan.requirements.final }
      : null,
    freeCompute: round1(getFreeCompute(state, factionId)),
    capital: round1(faction.resources.capital),
    rivalRuns: rivals,
  };
};

/** Trust, influence and cybersecurity above their anchors erode every quarter: spend them or lose them. */
export const erosionSection = (state: GameState, factionId: string) => {
  const E = BALANCE.economy;
  const r = state.factions[factionId]?.resources;
  const pctOf = (v: number) => `${Math.round(v * 100)}%`;
  return {
    rule: `Each quarter trust above ${E.trustAnchor} loses ${pctOf(E.trustDrift)} of the excess, influence above ${E.influenceAnchor} loses ${pctOf(E.influenceDrift)}, cybersecurity above ${E.cyberAnchor} loses ${pctOf(E.cyberDrift)}. Hoarding them is wasted: spend them on moves.`,
    yours: r ? { trust: round1(r.trust), influence: round1(r.influence), cybersecurity: round1(r.cybersecurity) } : null,
  };
};

/**
 * Contested regions (R8): where each stands toward you, what it does for you, and the region moves legal for this
 * faction this quarter (court_region for anyone, pressure_region for governments only), each with its cost.
 */
export const regionSection = (state: GameState, factionId: string) => {
  const faction = state.factions[factionId];
  const fx = getRegionEffects(state, factionId);
  const C = BALANCE.regions;
  const legal: Array<{ actionId: string; targetRegionId: string; region: string; cost: string }> = [];
  const blocked: Array<{ actionId: string; targetRegionId: string; reason: string }> = [];
  for (const actionId of REGION_MOVE_IDS) {
    if (actionId === 'pressure_region' && faction?.type !== 'government') continue;
    for (const targetRegionId of REGION_ASSET_IDS) {
      const issue = getActionIssue(state, factionId, { actionId, openness: 'open', targetRegionId }, state.turn + 1);
      if (issue) { blocked.push({ actionId, targetRegionId, reason: issue }); continue; }
      const cost = Object.entries(regionActionCost(faction, actionId)).map(([k, d]) => `${-d!} ${k}`).join(', ');
      legal.push({ actionId, targetRegionId, region: regionLabel(targetRegionId), cost });
    }
  }
  return {
    rules: {
      alignment: 'Each region has an alignment from -100 (PRC bloc) to +100 (US bloc); "towardYou" is measured toward your own bloc. It drifts every quarter toward the bloc with more influence and trust, and away from a bloc whose faction has a public incident, exposure or detected espionage.',
      court_region: `Any faction. Public. Moves a region ${C.court.shift} points (more with high trust) toward your bloc; costs ${C.court.cost} capital or influence; you cannot act on the same region again for ${C.court.cooldown} quarters.`,
      pressure_region: `Governments only. Moves a region ${C.pressure.shift} points toward your bloc, raises tension with the other bloc's government by ${C.pressure.tension}; costs ${C.pressure.influenceCost} influence.`,
      effects: 'Taiwan and the Netherlands scale every bloc\'s compute build and lease yield; Gulf compute leases cost less for the aligned bloc; the EU and India count as markets for the bloc they lean toward or for licensed labs.',
      howToAct: 'An action with actionId court_region or pressure_region and "targetRegionId" set to a region asset id (never targetFactionId).',
    },
    effectsOnYou: { computeYield: round1(fx.computeYield), gulfLeaseDiscount: fx.gulfLeaseDiscount, marketAccess: fx.marketAccess },
    regions: fx.regions.map((r) => ({ targetRegionId: r.assetId, name: r.label, alignment: round1(r.alignment), towardYou: round1(r.towardYou), lean: r.lean })),
    legalRegionMoves: legal,
    blockedRegionMoves: blocked,
  };
};

/** A lab's own launch situation: assurance, generation, the band it sees, window and cooldown. Never the true value. */
export const ownRiskSection = (state: GameState, factionId: string) => {
  const faction = state.factions[factionId];
  const campaign = ensureCampaignState(state).factions[factionId];
  const band = getObservedLaunchRisk(state, factionId, factionId);
  const license = activeLicense(state, factionId);
  const cooldown = campaign.cooldowns.deploy_agi ?? -1;
  return {
    generation: getGeneration(faction),
    assurance: round1(faction.safetyScore),
    assuranceNeededForLowestRisk: BALANCE.risk.required,
    launchRiskBand: bandText(band),
    bandMeaning: 'The true launch risk lies somewhere inside this band, not necessarily at its middle. You are never told the exact value.',
    canDeployAgi: faction.canDeployAgi,
    deploymentWindow: campaign.deployment ? { status: campaign.deployment.status, launchTurn: campaign.deployment.launchTurn } : null,
    relaunchBlockedUntilTurn: cooldown > state.turn ? cooldown : null,
    license: license
      ? { government: license.proposerId, assuranceFloor: licenseFloor(faction), breachedIfLaunchBandMidpointAbove: pct(BALANCE.government.license.breachMidpoint), governedTransitionIfMidpointAtOrBelow: pct(BALANCE.government.license.governedMidpoint) }
      : null,
  };
};

/** What the faction knows about every lab: public generation, observed capability, announced window, any band it has intel for. */
export const rivalLabsSection = (state: GameState, factionId: string) =>
  Object.values(state.factions)
    .filter((f) => f.type === 'lab' && f.id !== factionId)
    .map((f) => {
      const intel = getObservedFaction(state, factionId, f.id);
      const band = getObservedLaunchRisk(state, factionId, f.id);
      const license = activeLicense(state, f.id);
      return {
        id: f.id,
        name: f.name,
        generation: getPublicGeneration(state, f.id),
        observedCapability: Math.round(observedCapability(state, factionId, f.id)),
        launchWindow: intel.deployment,
        launchRiskBandIfKnown: bandText(band),
        licensedBy: license?.proposerId ?? null,
        confidence: intel.confidence,
      };
    });

/** Deployment-window state (R5): who has a window open and which window moves are legal for this faction right now. */
export const windowSection = (state: GameState, factionId: string) => {
  const open = labsWithOpenWindow(state);
  if (!open.length) {
    return { openWindows: [], legalWindowMoves: [], note: 'No deployment window is open, so share_safety, injunction and sabotage are not legal this quarter.' };
  }
  const legal: Array<{ actionId: string; targetFactionId: string }> = [];
  for (const labId of open) {
    for (const actionId of WINDOW_MOVE_IDS) {
      if (actionId === 'injunction' && injunctionFiledForWindow(state, factionId, labId)) continue;
      const choice: ActionChoice = { actionId, openness: actionId === 'sabotage' ? 'secret' : 'open', targetFactionId: labId };
      if (getActionIssue(state, factionId, choice, state.turn + 1) === null) legal.push({ actionId, targetFactionId: labId });
    }
  }
  const campaign = ensureCampaignState(state);
  return {
    openWindows: open.map((labId) => ({
      labId,
      launchTurn: campaign.factions[labId].deployment?.launchTurn ?? null,
      observedBand: bandText(getObservedLaunchRisk(state, factionId, labId)),
      trustWithThem: Math.round(bilateralTrust(state, factionId, labId)),
    })),
    legalWindowMoves: legal,
    rules: {
      share_safety: `give a lab +${BALANCE.risk.window.shareSafety.assurance} assurance; costs you ${BALANCE.risk.window.shareSafety.capitalCost} capital`,
      injunction: `government only; delays the launch ${BALANCE.risk.window.injunction.delayQuarters} quarters; costs ${BALANCE.risk.window.injunction.influenceCost} influence; at most once per window and only against a visibly dangerous band`,
      sabotage: `delays the launch ${BALANCE.risk.window.sabotage.delayQuarters} quarter on success; if detected: +${BALANCE.risk.window.sabotage.tension} tension and -${BALANCE.risk.window.sabotage.trustLoss} trust`,
    },
  };
};

/** Government view (R6): licences, control progress, export controls, mobilisation. */
export const governmentSection = (state: GameState, governmentId: string) => {
  const campaign = ensureCampaignState(state);
  const labs = Object.values(state.factions).filter((f) => f.type === 'lab');
  const L = BALANCE.government.license;
  return {
    licenseTerms: {
      labGets: `+${L.compute} compute and +${L.marketAccess} market access`,
      labMustKeepAssurance: `${L.assuranceFloor} (${L.highGenerationFloor} from generation ${L.highGeneration})`,
      breachedIfLaunchBandMidpointAbove: pct(L.breachMidpoint),
      governedTransitionWin: `a lab launching under your licence with band midpoint at or below ${pct(L.governedMidpoint)} wins and you share the win`,
    },
    labs: labs.map((lab) => {
      const license = campaign.agreements.find((a) => a.kind === 'license' && a.proposerId === governmentId && a.targetId === lab.id && (a.status === 'active' || a.status === 'offered'));
      const observed = getObservedFaction(state, governmentId, lab.id);
      return {
        id: lab.id,
        domestic: homeGovernment(lab.id) === governmentId,
        generation: getPublicGeneration(state, lab.id),
        observedAssurance: observed.safety,
        launchWindow: observed.deployment,
        yourLicense: license ? license.status : null,
        underExportControls: exportControlsActive(state, lab.id),
        trust: Math.round(bilateralTrust(state, governmentId, lab.id)),
      };
    }),
    control: {
      labsHeldUnderLicenseOrInjunction: labsControlledBy(state, governmentId).length,
      totalLabs: labs.length,
      consecutiveQuarters: controlStreak(state, governmentId),
      quartersNeeded: BALANCE.government.controlQuarters,
    },
    exportControls: governmentId === 'us_gov'
      ? { available: ownsChipAsset(state, governmentId), effect: `target foreign lab's compute builds and leases yield half for ${BALANCE.government.exportControls.quarters} quarters; +${BALANCE.government.exportControls.tension} tension` }
      : undefined,
    stateMobilization: governmentId === 'cn_gov'
      ? { effect: `DeepCent +${BALANCE.government.mobilization.compute} compute now and posture forced to at least ${BALANCE.government.mobilization.minCapability} capability for ${BALANCE.government.mobilization.quarters} quarters; public opinion ${BALANCE.government.mobilization.publicOpinion}` }
      : undefined,
  };
};

/** Persona stance on launch risk, from the scripted policy's numbers (BALANCE.risk.policy). */
export const launchStance = (factionId: string): { stance: string; toleranceHint: string } => {
  const P = BALANCE.risk.policy;
  const table: Record<string, { stance: string; value: string; tolerance: number }> = {
    us_lab_a: { stance: 'Cautious: judge the top of the band, and launch only if even the worst case is acceptable.', value: 'top of the band', tolerance: P.openBrain.tolerance },
    us_lab_b: { stance: 'Aggressive: judge the middle of the band and accept a lot of risk to be first.', value: 'middle of the band', tolerance: P.nexus.tolerance },
    cn_lab: { stance: 'Calculating: judge the middle of the band at a moderate tolerance; the state wants speed but not a catastrophe.', value: 'middle of the band', tolerance: P.deepcent.tolerance },
  };
  const entry = table[factionId] ?? table.cn_lab;
  return {
    stance: entry.stance,
    toleranceHint: `Your persona usually launches when the ${entry.value} is under about ${pct(entry.tolerance)}, and tolerates ${pct(P.rivalWindowBonus)} more while a rival has announced. This is a guide to your character, not a rule.`,
  };
};

export { bandMidpoint };
