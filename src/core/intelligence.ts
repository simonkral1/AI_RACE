import type { GameState } from './types.js';
import { ensureCampaignState, stagedReleaseLive } from './campaign.js';
import { getBet } from './researchBets.js';
import { getResearchMilestone } from './researchStrategy.js';
import { getObservedTrainingRun } from './trainingRuns.js';
import type { ObservedTrainingRun } from './trainingRuns.js';

export interface PublicResearchChoice {
  betId: string;
  name: string;
  /** Fork heading such as "How you build" (forks only). */
  forkLabel?: string;
  turn: number;
}

/**
 * Research choices that are public knowledge once taken: fork options (how a lab builds, automates and finishes,
 * how a government governs) and irreversible bets such as Open weights. Any observer may read them.
 */
export function getPublicResearch(state: GameState, targetId: string): PublicResearchChoice[] {
  const record = ensureCampaignState(state).factions[targetId]?.publicResearch ?? [];
  return record.map((entry) => {
    const bet = getBet(entry.betId);
    return { betId: entry.betId, name: bet?.name ?? entry.betId, ...(bet?.forkLabel ? { forkLabel: bet.forkLabel } : {}), turn: entry.turn };
  });
}

const band = (value: number): string => `${Math.min(80, Math.floor(value / 20) * 20)}–${Math.min(100, Math.floor(value / 20) * 20 + 20)}`;
export function getObservedFaction(state: GameState, observerId: string, targetId: string): {
  capability: string; safety: string; compute: string; researchTarget: string | null;
  deployment: string; confidence: string; observedTurn: number; publicResearch: PublicResearchChoice[];
  /** A training run the observer may know of: own, public (AGI run one quarter after it starts) or seen through intel. */
  trainingRun: ObservedTrainingRun | null;
} {
  const faction = state.factions[targetId];
  const campaign = ensureCampaignState(state);
  const own = observerId === targetId;
  const report = campaign.intel[observerId]?.[targetId];
  const fresh = report && report.expires >= state.turn;
  const verified = fresh && report.source !== 'publication';
  const deployment = campaign.factions[targetId]?.deployment;
  const staged = stagedReleaseLive(state, targetId) ? `Staged release live since turn ${campaign.factions[targetId].stagedReleaseSince}` : null;
  const run = getObservedTrainingRun(state, observerId, targetId);
  const runNote = run && !own ? `Training run under way${run.name ? `: ${run.name}` : ''}, ${run.quartersLeft === 0 ? 'completes this quarter' : `${run.quartersLeft} quarter${run.quartersLeft === 1 ? '' : 's'} left`}` : null;
  const researchId = own ? faction.researchTarget ?? null : fresh ? report.researchTarget : null;
  return {
    capability: own ? String(Math.round(faction.capabilityScore)) : fresh ? String(Math.round(report.capability)) : band(faction.capabilityScore),
    safety: own ? String(Math.round(faction.safetyScore)) : verified ? String(Math.round(report.safety)) : 'Unverified',
    compute: own ? String(Math.round(faction.resources.compute)) : verified ? String(Math.round(report.compute)) : band(faction.resources.compute),
    researchTarget: researchId ? getBet(researchId)?.name ?? researchId : null,
    deployment: deployment ? `Public launch window: turn ${deployment.launchTurn}` : staged ?? runNote ?? (fresh ? report.deployment : 'No public announcement'),
    publicResearch: getPublicResearch(state, targetId),
    trainingRun: run,
    confidence: own ? 'Internal records' : fresh ? report.source === 'publication' ? 'Public benchmark' : `Verified by ${report.source}` : report ? 'Estimate; report expired' : 'Public estimate',
    observedTurn: own ? state.turn : report?.turn ?? state.turn,
  };
}

export function observedCapability(state: GameState, observerId: string, targetId: string): number {
  const value = getObservedFaction(state, observerId, targetId).capability;
  const range = value.split('–').map(Number);
  return range.length === 2 ? (range[0] + range[1]) / 2 : Number(value);
}

/** The event journal and prose share the same visibility as faction intelligence. */
export function getVisibleLog(state: GameState, observerId: string, entries: string[] = state.log): string[] {
  return entries.filter(entry => !state.logVisibility?.[entry] || state.logVisibility[entry].includes(observerId));
}

/** Milestones a faction has shipped (0-4). Public knowledge: anyone can see which generation a rival has reached. */
export const getPublicGeneration = (state: GameState, targetId: string): number =>
  state.factions[targetId] ? getResearchMilestone(state.factions[targetId]).index : 0;
