import { decideActions } from './ai/decideActions.js';
import { choosePosture } from './ai/posturePolicy.js';
import { round1 } from './core/utils.js';
import { mean, median, summarizeRegions, winnersOf } from './sim/metrics.js';
import { runGame, type GameRecord } from './sim/runGame.js';
import type { Policy } from './sim/policies.js';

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

const livePolicy: Policy = async (state, factionId, rng) => ({ posture: choosePosture(state, factionId), actions: await decideActions(state, factionId, rng) });

const runOne = (runSeed: number): Promise<GameRecord> =>
  runGame({
    seed: runSeed,
    keepState: runs === 1,
    turns,
    ...(live ? { defaultPolicy: livePolicy } : {}),
    ...(showLog && runs === 1 ? { onLog: (entry: string) => console.log(entry) } : {}),
  });

const printSingle = (result: GameRecord): void => {
  const state = result.state!;
  console.log('--- Summary ---');
  for (const faction of Object.values(state.factions)) {
    console.log(`${faction.name}: cap ${round1(faction.capabilityScore)} / safety ${round1(faction.safetyScore)} / trust ${round1(faction.resources.trust)} / compute ${round1(faction.resources.compute)}`);
  }
  console.log(`Global Safety: ${round1(result.finalGlobalSafety)}`);
  console.log(`Outcome: ${result.outcome}${result.winnerId ? ` (${state.factions[result.winnerId]?.name ?? result.winnerId})` : ''}`);
  console.log(`Contained launch failures: ${result.containedFailures}`);
  console.log(`Rejected planned actions: ${result.rejectedActions}/${result.plannedActions} (${round1(result.rejectedActions / Math.max(1, result.plannedActions) * 100)}%)`);
};

const run = async (): Promise<void> => {
  if (!isSim) {
    console.log('Usage: npm run sim -- --sim [--turns 32] [--seed 42] [--runs N] [--live] [--log]');
    return;
  }

  const results: GameRecord[] = [];
  for (let index = 0; index < runs; index += 1) {
    const record = await runOne(seed + index);
    results.push(record);
  }
  if (runs === 1) {
    printSingle(results[0]);
    return;
  }

  const counts = new Map<string, number>();
  for (const result of results) counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1);
  const winners = new Map<string, number>();
  for (const result of results) for (const id of winnersOf(result)) winners.set(id, (winners.get(id) ?? 0) + 1);
  const ids = Object.keys(results[0].finalResources);
  const medianUnlocks = Object.fromEntries(ids.map((id) => [id, median(results.flatMap((result) => result.agiUnlockTurns[id] === undefined ? [] : [result.agiUnlockTurns[id]]))]));
  const medianLaunches = Object.fromEntries(ids.map((id) => [id, median(results.flatMap((result) => result.launchTurns[id] === undefined ? [] : [result.launchTurns[id]]))]));
  const endingResources = Object.fromEntries(ids.map((id) => [id, {
    capital: round1(mean(results.map((result) => result.finalResources[id].capital))),
    compute: round1(mean(results.map((result) => result.finalResources[id].compute))),
  }]));
  console.log(`--- Aggregate (${runs} runs, seeds ${seed}-${seed + runs - 1}) ---`);
  console.log(`Outcomes: ${Array.from(counts.entries()).map(([key, value]) => `${key}=${value}`).join(', ')}`);
  const containedGames = results.filter((result) => result.containedFailures > 0).length;
  console.log(`Contained launch failures: ${results.reduce((sum, result) => sum + result.containedFailures, 0)} in ${containedGames}/${runs} games; catastrophes ${counts.get('catastrophe') ?? 0}/${runs}`);
  console.log(`Mean turns: ${round1(mean(results.map((result) => result.turns)))}`);
  console.log(`Mean final global safety: ${round1(mean(results.map((result) => result.finalGlobalSafety)))}`);
  console.log(`Mean max capability: ${round1(mean(results.map((result) => result.maxCapability)))}`);
  console.log(`Capability saturation by turn 8 (>=95): ${results.filter((result) => result.saturatedAt8).length}/${runs}`);
  console.log(`Winner counts: ${Array.from(winners.entries()).map(([id, value]) => `${id}=${value}`).join(', ') || 'none'}`);
  console.log(`Median AGI unlock turn by faction: ${JSON.stringify(medianUnlocks)}`);
  console.log(`Median deployment launch turn by faction: ${JSON.stringify(medianLaunches)}`);
  console.log(`Mean ending resources: ${JSON.stringify(endingResources)}`);
  const control = summarizeRegions(results);
  for (const [id, c] of Object.entries(control)) {
    console.log(`Region ${id}: US ${c.us}, PRC ${c.prc}, non-aligned ${c.neutral} of ${runs} games (mean alignment ${c.meanAlignment})`);
  }
  const rejected = results.reduce((sum, result) => sum + result.rejectedActions, 0);
  const planned = results.reduce((sum, result) => sum + result.plannedActions, 0);
  console.log(`Rejected planned actions: ${rejected}/${planned} (${round1(rejected / Math.max(1, planned) * 100)}%)`);
};

run().catch((error) => {
  console.error('Simulation failed:', error);
  process.exit(1);
});
