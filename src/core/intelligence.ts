import type { GameState } from './types.js';
import { ensureCampaignState } from './campaign.js';
import { getResearchMilestone } from './researchStrategy.js';

const band = (value: number): string => `${Math.min(80, Math.floor(value / 20) * 20)}–${Math.min(100, Math.floor(value / 20) * 20 + 20)}`;
export function getObservedFaction(state: GameState, observerId: string, targetId: string): {
  capability: string; safety: string; compute: string; researchTarget: string | null;
  deployment: string; confidence: string; observedTurn: number;
} {
  const faction = state.factions[targetId];
  const campaign = ensureCampaignState(state);
  const own = observerId === targetId;
  const report = campaign.intel[observerId]?.[targetId];
  const fresh = report && report.expires >= state.turn;
  const verified = fresh && report.source !== 'publication';
  const deployment = campaign.factions[targetId]?.deployment;
  return {
    capability: own ? String(Math.round(faction.capabilityScore)) : fresh ? String(Math.round(report.capability)) : band(faction.capabilityScore),
    safety: own ? String(Math.round(faction.safetyScore)) : verified ? String(Math.round(report.safety)) : 'Unverified',
    compute: own ? String(Math.round(faction.resources.compute)) : verified ? String(Math.round(report.compute)) : band(faction.resources.compute),
    researchTarget: own ? faction.researchTarget ?? null : fresh ? report.researchTarget : null,
    deployment: deployment ? `Public launch window: turn ${deployment.launchTurn}` : fresh ? report.deployment : 'No public announcement',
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
