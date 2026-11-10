import { decideActions, decideActionsHeuristic, getDecisionDiagnostics, resetDecisionDiagnostics } from './ai/decideActions.js';
import { selectCampaignEvent, resolveCampaignEvent } from './core/campaignEvents.js';
import type { EventChoice, EventDefinition } from './data/events.js';
import { ensureCampaignState } from './core/campaign.js';
import { resolveTurn } from './core/engine.js';
import { createInitialState } from './core/state.js';
import { mulberry32, round1 } from './core/utils.js';
import type { GameState } from './core/types.js';

const args = process.argv.slice(2);
const getArgValue = (flag: string, fallback: string): string => {
  const index = args.indexOf(flag);
  if (index === -1 || index === args.length - 1) return fallback;
  return args[index + 1];
};

const isSim = args.includes('--sim');
const live = args.includes('--live');
const turns = Math.max(1, Number(getArgValue('--turns', '32')) || 32);
const seed = Number(getArgValue('--seed', '42')) || 42;
const runs = Math.max(1, Math.floor(Number(getArgValue('--runs', '1')) || 1));
const showLog = args.includes('--log');

type SimulationResult = {
  seed: number;
  outcome: string;
  turns: number;
  winnerId?: string;
  victoryType?: string;
  maxCapability: number;
  maxCapabilityAt8: number;
  saturatedAt8: boolean;
  finalGlobalSafety: number;
  rejectedActions: number;
  plannedActions: number;
  agiUnlockTurns: Record<string, number>;
  launchTurns: Record<string, number>;
  state: GameState;
};

const effectValue = (effect: EventChoice['effects'][number], faction: GameState['factions'][string]): number => {
  if (effect.kind === 'globalSafety') return effect.delta;
  if (effect.kind === 'resource' || effect.kind === 'score' || effect.kind === 'stat') {
    if (effect.target === 'faction') return effect.delta;
    if (effect.target === 'all_labs' && faction.type === 'lab') return effect.delta;
    if (effect.target === 'all_factions') return effect.delta;
  }
  return 0;
};

/** Pick an event choice using the same strategic priorities as the fallback AI. */
const chooseEvent = (event: EventDefinition, state: GameState, factionId: string): EventChoice => {
  const faction = state.factions[factionId];
  const safetyNeed = faction.type === 'lab' && faction.safetyScore < faction.capabilityScore + 12;
  return event.choices
    .map((choice, index) => {
      let score = 0;
      for (const effect of choice.effects) {
        const value = effectValue(effect, faction);
        if (effect.kind === 'score' && effect.key === 'safetyScore') score += value * (safetyNeed ? 2 : 1);
        else if (effect.kind === 'score' && effect.key === 'capabilityScore') score += value * (safetyNeed ? 0.5 : 1.2);
        else if (effect.kind === 'resource' && effect.key === 'capital') score += value * (faction.resources.capital < 20 ? 1.5 : 0.5);
        else if (effect.kind === 'resource' && effect.key === 'trust') score += value * (faction.resources.trust < 45 ? 1.5 : 0.75);
        else if (effect.kind === 'globalSafety') score += value * (state.globalSafety < 75 ? 1.4 : 0.5);
        else score += value * 0.2;
      }
      return { choice, score, index };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)[0]?.choice ?? event.choices[0];
};

const runOne = async (runSeed: number): Promise<SimulationResult> => {
  const rng = mulberry32(runSeed);
  const state = createInitialState();
  resetDecisionDiagnostics();
  let maxCapabilityAt8 = 0;
  let maxCapability = 0;
  let plannedActions = 0;
  const agiUnlockTurns: Record<string, number> = {};
  const launchTurns: Record<string, number> = {};
  const hadAgi = Object.fromEntries(Object.keys(state.factions).map((id) => [id, false]));

  for (let turn = 0; turn < turns && !state.gameOver; turn += 1) {
    for (const factionId of Object.keys(state.factions)) {
      const event = selectCampaignEvent(state, factionId, rng);
      if (event) resolveCampaignEvent(state, event, chooseEvent(event, state, factionId), factionId);
    }

    const choices: Record<string, Awaited<ReturnType<typeof decideActionsHeuristic>>> = {};
    for (const factionId of Object.keys(state.factions)) {
      choices[factionId] = live
        ? await decideActions(state, factionId, rng)
        : decideActionsHeuristic(state, factionId, rng);
    }
    plannedActions += Object.values(choices).reduce((sum, plan) => sum + plan.length, 0);
    resolveTurn(state, choices, rng);

    for (const faction of Object.values(state.factions)) {
      if (faction.canDeployAgi && !hadAgi[faction.id]) agiUnlockTurns[faction.id] = state.turn;
      hadAgi[faction.id] = faction.canDeployAgi;
      const deployment = ensureCampaignState(state).factions[faction.id].deployment;
      if (deployment?.status === 'launched' && launchTurns[faction.id] === undefined) launchTurns[faction.id] = state.turn;
    }

    const currentMax = Math.max(...Object.values(state.factions).map((faction) => faction.capabilityScore));
    maxCapability = Math.max(maxCapability, currentMax);
    if (state.turn <= 8) maxCapabilityAt8 = Math.max(maxCapabilityAt8, currentMax);

    if (showLog && runs === 1) {
      for (const entry of state.log) console.log(entry);
      state.log.length = 0;
    }
  }

  const outcome = state.gameOver
    ? state.lossType ? 'catastrophe' : state.victoryType ?? (state.winnerId ? 'victory' : 'ended')
    : 'stalemate';
  return {
    seed: runSeed,
    outcome,
    turns: state.turn,
    winnerId: state.winnerId,
    victoryType: state.victoryType,
    maxCapability,
    maxCapabilityAt8,
    saturatedAt8: maxCapabilityAt8 >= 95,
    finalGlobalSafety: state.globalSafety,
    rejectedActions: getDecisionDiagnostics().rejectedActions,
    plannedActions,
    agiUnlockTurns,
    launchTurns,
    state,
  };
};

const printSingle = (result: SimulationResult): void => {
  console.log('--- Summary ---');
  for (const faction of Object.values(result.state.factions)) {
    console.log(`${faction.name}: cap ${round1(faction.capabilityScore)} / safety ${round1(faction.safetyScore)} / trust ${round1(faction.resources.trust)} / compute ${round1(faction.resources.compute)}`);
  }
  console.log(`Global Safety: ${round1(result.finalGlobalSafety)}`);
  console.log(`Outcome: ${result.outcome}${result.winnerId ? ` (${result.state.factions[result.winnerId]?.name ?? result.winnerId})` : ''}`);
  console.log(`Rejected planned actions: ${result.rejectedActions}/${result.plannedActions} (${round1(result.rejectedActions / Math.max(1, result.plannedActions) * 100)}%)`);
};

const run = async (): Promise<void> => {
  if (!isSim) {
    console.log('Usage: npm run sim -- --sim [--turns 32] [--seed 42] [--runs N] [--live] [--log]');
    return;
  }

  const results: SimulationResult[] = [];
  for (let index = 0; index < runs; index += 1) results.push(await runOne(seed + index));
  if (runs === 1) {
    printSingle(results[0]);
    return;
  }

  const counts = new Map<string, number>();
  for (const result of results) counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1);
  const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
  const winners = new Map<string, number>();
  for (const result of results) if (result.winnerId) winners.set(result.winnerId, (winners.get(result.winnerId) ?? 0) + 1);
  const median = (values: number[]): number | null => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  };
  const ids = Object.keys(results[0].state.factions);
  const medianUnlocks = Object.fromEntries(ids.map((id) => [id, median(results.flatMap((result) => result.agiUnlockTurns[id] === undefined ? [] : [result.agiUnlockTurns[id]]))]));
  const medianLaunches = Object.fromEntries(ids.map((id) => [id, median(results.flatMap((result) => result.launchTurns[id] === undefined ? [] : [result.launchTurns[id]]))]));
  const endingResources = Object.fromEntries(ids.map((id) => [id, {
    capital: round1(mean(results.map((result) => result.state.factions[id].resources.capital))),
    compute: round1(mean(results.map((result) => result.state.factions[id].resources.compute))),
  }]));
  console.log(`--- Aggregate (${runs} runs, seeds ${seed}-${seed + runs - 1}) ---`);
  console.log(`Outcomes: ${Array.from(counts.entries()).map(([key, value]) => `${key}=${value}`).join(', ')}`);
  console.log(`Mean turns: ${round1(mean(results.map((result) => result.turns)))}`);
  console.log(`Mean final global safety: ${round1(mean(results.map((result) => result.finalGlobalSafety)))}`);
  console.log(`Mean max capability: ${round1(mean(results.map((result) => result.maxCapability)))}`);
  console.log(`Capability saturation by turn 8 (>=95): ${results.filter((result) => result.saturatedAt8).length}/${runs}`);
  console.log(`Winner counts: ${Array.from(winners.entries()).map(([id, value]) => `${id}=${value}`).join(', ') || 'none'}`);
  console.log(`Median AGI unlock turn by faction: ${JSON.stringify(medianUnlocks)}`);
  console.log(`Median deployment launch turn by faction: ${JSON.stringify(medianLaunches)}`);
  console.log(`Mean ending resources: ${JSON.stringify(endingResources)}`);
  const rejected = results.reduce((sum, result) => sum + result.rejectedActions, 0);
  const planned = results.reduce((sum, result) => sum + result.plannedActions, 0);
  console.log(`Rejected planned actions: ${rejected}/${planned} (${round1(rejected / Math.max(1, planned) * 100)}%)`);
};

run().catch((error) => {
  console.error('Simulation failed:', error);
  process.exit(1);
});
