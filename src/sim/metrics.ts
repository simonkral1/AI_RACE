/** Per-batch balance metrics computed from GameRecords. Developer tooling only. */
import type { GameRecord } from './runGame.js';
import { BALANCE } from '../core/constants.js';

export const PINNED_THRESHOLD = 99.5;

export interface SeriesPoint {
  turn: number;
  /** Games still being played at this turn. */
  games: number;
  capability: Record<string, number>;
  safety: Record<string, number>;
}

export interface BatchMetrics {
  games: number;
  factionIds: string[];
  /** Count of each ending type (catastrophe, victory types, stalemate...). */
  endingCounts: Record<string, number>;
  /** Wins per faction; a co-winner counts as a win for that faction as well. */
  winnerCounts: Record<string, number>;
  /** Share of games with no winner at all. */
  noWinnerRate: number;
  catastropheRate: number;
  /** Share of games with at least one contained launch failure. */
  containedFailureRate: number;
  /** Mean contained launch failures per game. */
  meanContainedFailures: number;
  medianTurns: number | null;
  meanTurns: number;
  /** Mean number of lab capability-leader changes per game. */
  meanLeadChanges: number;
  /** Share of (game, faction) endings with any resource >= 99.5. */
  pinnedShare: number;
  /** Median turn each faction unlocked AGI, over games where it did. */
  medianAgiUnlockTurn: Record<string, number | null>;
  /** Share of games in which each faction unlocked AGI. */
  agiUnlockRate: Record<string, number>;
  /** Contested regions (R8): for each, how many games ended with it leaning to each bloc, plus its mean final alignment. */
  regionControl: Record<string, { us: number; prc: number; neutral: number; meanAlignment: number }>;
  /** Mean capability and safety per faction at each turn (games that reached it). */
  series: SeriesPoint[];
}

export const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
};

export const mean = (values: number[]): number => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0);

/** Factions credited with a win in one game (winner plus co-winner when present). */
export const winnersOf = (record: Pick<GameRecord, 'winnerId' | 'coWinnerId'>): string[] => {
  const out: string[] = [];
  if (record.winnerId) out.push(record.winnerId);
  if (record.coWinnerId && record.coWinnerId !== record.winnerId) out.push(record.coWinnerId);
  return out;
};

export const isPinned = (resources: Record<string, number>): boolean =>
  Object.values(resources).some((value) => value >= PINNED_THRESHOLD);

/** Which bloc a final alignment leans toward (15 or more either way), or neither. */
export const regionSide = (alignment: number): 'us' | 'prc' | 'neutral' =>
  alignment >= BALANCE.regions.lean ? 'us' : alignment <= -BALANCE.regions.lean ? 'prc' : 'neutral';

export const summarizeRegions = (records: GameRecord[]): BatchMetrics['regionControl'] => {
  const out: BatchMetrics['regionControl'] = {};
  for (const record of records) {
    for (const [id, alignment] of Object.entries(record.finalRegions ?? {})) {
      out[id] ??= { us: 0, prc: 0, neutral: 0, meanAlignment: 0 };
      out[id][regionSide(alignment)] += 1;
      out[id].meanAlignment += alignment;
    }
  }
  for (const entry of Object.values(out)) entry.meanAlignment = Math.round(entry.meanAlignment / Math.max(1, records.length) * 10) / 10;
  return out;
};

export const summarizeBatch = (records: GameRecord[], factionIds?: string[]): BatchMetrics => {
  const ids = factionIds ?? (records[0] ? Object.keys(records[0].finalResources) : []);
  const games = records.length;
  const endingCounts: Record<string, number> = {};
  const winnerCounts: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));
  let noWinner = 0;
  let pinned = 0;
  let pinnedTotal = 0;

  for (const record of records) {
    endingCounts[record.outcome] = (endingCounts[record.outcome] ?? 0) + 1;
    const winners = winnersOf(record);
    if (winners.length === 0) noWinner += 1;
    for (const id of winners) winnerCounts[id] = (winnerCounts[id] ?? 0) + 1;
    for (const id of ids) {
      const resources = record.finalResources[id];
      if (!resources) continue;
      pinnedTotal += 1;
      if (isPinned(resources)) pinned += 1;
    }
  }

  const maxLen = records.reduce((m, r) => Math.max(m, r.series.length), 0);
  const series: SeriesPoint[] = [];
  for (let index = 0; index < maxLen; index += 1) {
    const at = records.filter((r) => r.series[index]);
    if (at.length === 0) continue;
    series.push({
      turn: at[0].series[index].turn,
      games: at.length,
      capability: Object.fromEntries(ids.map((id) => [id, mean(at.map((r) => r.series[index].capability[id] ?? 0))])),
      safety: Object.fromEntries(ids.map((id) => [id, mean(at.map((r) => r.series[index].safety[id] ?? 0))])),
    });
  }

  return {
    games,
    factionIds: ids,
    endingCounts,
    winnerCounts,
    noWinnerRate: games ? noWinner / games : 0,
    catastropheRate: games ? (endingCounts.catastrophe ?? 0) / games : 0,
    containedFailureRate: games ? records.filter((r) => (r.containedFailures ?? 0) > 0).length / games : 0,
    meanContainedFailures: mean(records.map((r) => r.containedFailures ?? 0)),
    medianTurns: median(records.map((r) => r.turns)),
    meanTurns: mean(records.map((r) => r.turns)),
    meanLeadChanges: mean(records.map((r) => r.leadChanges)),
    pinnedShare: pinnedTotal ? pinned / pinnedTotal : 0,
    medianAgiUnlockTurn: Object.fromEntries(
      ids.map((id) => [id, median(records.flatMap((r) => (r.agiUnlockTurns[id] === undefined ? [] : [r.agiUnlockTurns[id]])))]),
    ),
    agiUnlockRate: Object.fromEntries(ids.map((id) => [id, games ? records.filter((r) => r.agiUnlockTurns[id] !== undefined).length / games : 0])),
    regionControl: summarizeRegions(records),
    series,
  };
};
