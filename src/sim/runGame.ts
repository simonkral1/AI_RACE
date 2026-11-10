/**
 * The single headless game loop. Used by `npm run sim` (src/cli.ts) and by the
 * balance harness (src/sim/balance.ts). Developer tooling only.
 *
 * Per quarter: every faction faces at most one campaign event (resolved with the
 * fallback event-choice heuristic), every faction's policy plans its moves, then
 * resolveTurn runs the engine (which includes campaign diplomacy).
 */
import { getDecisionDiagnostics, resetDecisionDiagnostics } from '../ai/decideActions.js';
import { selectCampaignEvent, resolveCampaignEvent } from '../core/campaignEvents.js';
import type { EventChoice, EventDefinition } from '../data/events.js';
import { ensureCampaignState } from '../core/campaign.js';
import { resolveTurn } from '../core/engine.js';
import { createInitialState } from '../core/state.js';
import { contestedAssets } from '../core/regions.js';
import { mulberry32 } from '../core/utils.js';
import type { ActionChoice, GameState } from '../core/types.js';
import { setPosture } from '../core/posture.js';
import { heuristic, type Policy, type Posture } from './policies.js';

export interface TurnSnapshot {
  turn: number;
  capability: Record<string, number>;
  safety: Record<string, number>;
}

export interface GameRecord {
  seed: number;
  /** 'catastrophe' | victory type | 'victory' | 'ended' | 'stalemate' */
  outcome: string;
  turns: number;
  winnerId?: string;
  coWinnerId?: string;
  victoryType?: string;
  maxCapability: number;
  maxCapabilityAt8: number;
  saturatedAt8: boolean;
  finalGlobalSafety: number;
  rejectedActions: number;
  plannedActions: number;
  /** Launches that failed but were contained (the game went on). */
  containedFailures: number;
  agiUnlockTurns: Record<string, number>;
  launchTurns: Record<string, number>;
  /** Lab capability leader changes over the game (ties keep the incumbent). */
  leadChanges: number;
  /** Per-turn capability/safety per faction, index 0 is the initial state. */
  series: TurnSnapshot[];
  /** Final resources per faction (for pinned-resource checks). */
  finalResources: Record<string, Record<string, number>>;
  /** Final capability and safety scores per faction. */
  finalScores: Record<string, { capability: number; safety: number }>;
  /** Final alignment (-100 PRC ... +100 US) of each contested region, by asset id. */
  finalRegions?: Record<string, number>;
  /** Final state; omitted when `keepState: false` (large batches). */
  state?: GameState;
}

export interface RunGameOptions {
  seed: number;
  turns?: number;
  /** Policy per faction id; `defaultPolicy` (heuristic) covers the rest. */
  policies?: Record<string, Policy>;
  defaultPolicy?: Policy;
  /** Print engine log lines every turn (single-run CLI use). */
  onLog?: (entry: string) => void;
  /** Keep the final GameState on the record (default true). */
  keepState?: boolean;
}

const effectValue = (effect: EventChoice['effects'][number], faction: GameState['factions'][string]): number => {
  if (effect.kind === 'globalSafety') return effect.delta;
  if (effect.kind === 'region') return effect.delta * (effect.bias === undefined || effect.bias === 'faction' ? 0.5 : 0);
  if (effect.kind === 'resource' || effect.kind === 'score' || effect.kind === 'stat') {
    if (effect.target === 'faction') return effect.delta;
    if (effect.target === 'all_labs' && faction.type === 'lab') return effect.delta;
    if (effect.target === 'all_factions') return effect.delta;
  }
  return 0;
};

/** Pick an event choice using the same strategic priorities as the fallback AI. */
export const chooseEvent = (event: EventDefinition, state: GameState, factionId: string): EventChoice => {
  const faction = state.factions[factionId];
  const safetyNeed = faction.type === 'lab' && faction.safetyScore < faction.capabilityScore + 12;
  return (
    event.choices
      .map((choice, index) => {
        let score = 0;
        for (const effect of choice.effects) {
          const value = effectValue(effect, faction);
          if (effect.kind === 'score' && effect.key === 'safetyScore') score += value * (safetyNeed ? 2 : 1);
          else if (effect.kind === 'score' && effect.key === 'capabilityScore') score += value * (safetyNeed ? 0.5 : 1.2);
          else if (effect.kind === 'resource' && effect.key === 'capital') score += value * (faction.resources.capital < 20 ? 1.5 : 0.5);
          else if (effect.kind === 'resource' && effect.key === 'trust') score += value * (faction.resources.trust < 45 ? 1.5 : 0.75);
          else if (effect.kind === 'region') score += value * 2;
          else if (effect.kind === 'globalSafety') score += value * (state.globalSafety < 75 ? 1.4 : 0.5);
          else score += value * 0.2;
        }
        return { choice, score, index };
      })
      .sort((a, b) => b.score - a.score || a.index - b.index)[0]?.choice ?? event.choices[0]
  );
};

/**
 * Apply a policy's posture request. `setPosture` normalises it and enforces the 30-point inertia limit
 * against last quarter's posture, so a policy cannot swing further than a player could. A policy that
 * returns no posture (passive, randomLegal) keeps whatever the faction already runs.
 */
const applyPosture = (state: GameState, factionId: string, posture: Posture | undefined): void => {
  if (posture) setPosture(state, factionId, posture);
};

/** Matches the event-log line `describeLaunch` writes for a contained launch failure. */
const CONTAINED_LOG = 'the failure was contained';

const labLeader = (state: GameState, incumbent: string | undefined): string | undefined => {
  const labs = Object.values(state.factions).filter((f) => f.type === 'lab');
  let best = labs.find((l) => l.id === incumbent) ?? labs[0];
  for (const lab of labs) if (lab.capabilityScore > best.capabilityScore) best = lab;
  return best?.id;
};

const snapshot = (state: GameState): TurnSnapshot => ({
  turn: state.turn,
  capability: Object.fromEntries(Object.values(state.factions).map((f) => [f.id, f.capabilityScore])),
  safety: Object.fromEntries(Object.values(state.factions).map((f) => [f.id, f.safetyScore])),
});

export const runGame = async (options: RunGameOptions): Promise<GameRecord> => {
  const { seed, turns = 32, policies = {}, defaultPolicy = heuristic, onLog, keepState = true } = options;
  const rng = mulberry32(seed);
  const state = createInitialState();
  resetDecisionDiagnostics();
  const ids = Object.keys(state.factions);
  let maxCapabilityAt8 = 0;
  let maxCapability = 0;
  let plannedActions = 0;
  let containedFailures = 0;
  let leadChanges = 0;
  let leader = labLeader(state, undefined);
  const agiUnlockTurns: Record<string, number> = {};
  const launchTurns: Record<string, number> = {};
  const hadAgi = Object.fromEntries(ids.map((id) => [id, false]));
  const series: TurnSnapshot[] = [snapshot(state)];

  for (let turn = 0; turn < turns && !state.gameOver; turn += 1) {
    for (const factionId of ids) {
      const event = selectCampaignEvent(state, factionId, rng);
      if (event) resolveCampaignEvent(state, event, chooseEvent(event, state, factionId), factionId);
    }

    const choices: Record<string, ActionChoice[]> = {};
    for (const factionId of ids) {
      const policy = policies[factionId] ?? defaultPolicy;
      const result = await policy(state, factionId, rng);
      applyPosture(state, factionId, result.posture);
      choices[factionId] = result.actions;
    }
    plannedActions += Object.values(choices).reduce((sum, plan) => sum + plan.length, 0);
    const logStart = state.log.length;
    resolveTurn(state, choices, rng);
    containedFailures += state.log.slice(logStart).filter((entry) => entry.includes(CONTAINED_LOG)).length;

    for (const faction of Object.values(state.factions)) {
      if (faction.canDeployAgi && !hadAgi[faction.id]) agiUnlockTurns[faction.id] = state.turn;
      hadAgi[faction.id] = faction.canDeployAgi;
      const deployment = ensureCampaignState(state).factions[faction.id].deployment;
      if (deployment?.status === 'launched' && launchTurns[faction.id] === undefined) launchTurns[faction.id] = state.turn;
    }

    const currentMax = Math.max(...Object.values(state.factions).map((faction) => faction.capabilityScore));
    maxCapability = Math.max(maxCapability, currentMax);
    if (state.turn <= 8) maxCapabilityAt8 = Math.max(maxCapabilityAt8, currentMax);

    const newLeader = labLeader(state, leader);
    if (newLeader !== leader) leadChanges += 1;
    leader = newLeader;
    series.push(snapshot(state));

    if (onLog) {
      for (const entry of state.log) onLog(entry);
      state.log.length = 0;
    }
  }

  const coWinnerId = (state as any).coWinnerId as string | undefined;
  const outcome = state.gameOver
    ? state.lossType
      ? 'catastrophe'
      : state.victoryType ?? (state.winnerId ? 'victory' : 'ended')
    : 'stalemate';
  return {
    seed,
    outcome,
    turns: state.turn,
    winnerId: state.winnerId,
    coWinnerId,
    victoryType: state.victoryType,
    maxCapability,
    maxCapabilityAt8,
    saturatedAt8: maxCapabilityAt8 >= 95,
    finalGlobalSafety: state.globalSafety,
    rejectedActions: getDecisionDiagnostics().rejectedActions,
    plannedActions,
    containedFailures,
    agiUnlockTurns,
    launchTurns,
    leadChanges,
    series,
    finalResources: Object.fromEntries(Object.values(state.factions).map((f) => [f.id, { ...f.resources }])),
    finalScores: Object.fromEntries(Object.values(state.factions).map((f) => [f.id, { capability: f.capabilityScore, safety: f.safetyScore }])),
    finalRegions: Object.fromEntries(contestedAssets(state).map((a) => [a.id, a.alignment ?? 0])),
    ...(keepState ? { state } : {}),
  };
};
