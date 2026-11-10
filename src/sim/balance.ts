/**
 * Balance harness: `npm run balance [-- --runs 200 --seed 1 --turns 32 --strict]`.
 *
 * Runs scripted policies through the real engine and checks the numeric targets
 * in Plans/OVERHAUL_V2.md section 6. Writes output/balance/latest.json.
 * Developer tooling only. Exit code is 0 unless --strict and a target fails.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeBatch, winnersOf, mean, type BatchMetrics } from './metrics.js';
import { POLICIES, type Policy, type PolicyName } from './policies.js';
import { runGame, type GameRecord } from './runGame.js';

export interface BalanceOptions {
  runs: number;
  seed: number;
  turns: number;
  strict: boolean;
  quiet?: boolean;
}

export const PROBE_POLICIES: PolicyName[] = ['passive', 'rush', 'safetyFirst', 'balanced', 'randomLegal'];
const FACTION_IDS = ['us_lab_a', 'us_lab_b', 'cn_lab', 'us_gov', 'cn_gov'];
const LAB_IDS = ['us_lab_a', 'us_lab_b', 'cn_lab'];
const GOV_IDS = ['us_gov', 'cn_gov'];

export interface Target {
  id: string;
  label: string;
  expected: string;
  measured: string;
  value: number | null;
  pass: boolean;
}

export interface ProbeSummary {
  seat: string;
  policy: PolicyName;
  seatWinRate: number;
  seatCatastropheRate: number;
  metrics: BatchMetrics;
}

export interface HeadToHead {
  seat: string;
  pairs: number;
  /** Fraction of seed pairs where the balanced seat did better (ties count half). */
  balancedBeatRate: number;
  balancedWins: number;
  randomWins: number;
  ties: number;
}

const isGovernment = (id: string): boolean => GOV_IDS.includes(id);

const seedsFor = (opts: BalanceOptions): number[] => Array.from({ length: opts.runs }, (_, i) => opts.seed + i);

const runBatch = async (opts: BalanceOptions, policies: Record<string, Policy>): Promise<GameRecord[]> => {
  const records: GameRecord[] = [];
  for (const seed of seedsFor(opts)) records.push(await runGame({ seed, turns: opts.turns, policies, keepState: false }));
  return records;
};

/**
 * How well did the seat do in one game? win > survived without winning > catastrophe,
 * with the end-of-game standing (mean of capability and assurance/safety) as tie-break.
 */
export const seatOutcome = (record: GameRecord, seat: string): { score: number; standing: number } => {
  const win = winnersOf(record).includes(seat);
  const score = win ? 2 : record.outcome === 'catastrophe' ? 0 : 1;
  const final = record.finalScores[seat];
  const res = record.finalResources[seat];
  // Labs: capability and assurance. Governments (no capability race of their own): influence and trust.
  const standing = isGovernment(seat) ? (res ? (res.influence + res.trust) / 2 : 0) : final ? (final.capability + final.safety) / 2 : 0;
  return { score, standing };
};

export const compareHeadToHead = (balanced: GameRecord[], random: GameRecord[], seat: string): HeadToHead => {
  let b = 0;
  let r = 0;
  let t = 0;
  const pairs = Math.min(balanced.length, random.length);
  for (let i = 0; i < pairs; i += 1) {
    const x = seatOutcome(balanced[i], seat);
    const y = seatOutcome(random[i], seat);
    const diff = x.score - y.score || x.standing - y.standing;
    if (Math.abs(diff) < 1e-9) t += 1;
    else if (diff > 0) b += 1;
    else r += 1;
  }
  return { seat, pairs, balancedBeatRate: pairs ? (b + t / 2) / pairs : 0, balancedWins: b, randomWins: r, ties: t };
};

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const fixed = (value: number | null, digits = 1): string => (value === null ? 'n/a' : value.toFixed(digits));

export const evaluateTargets = (
  baseline: BatchMetrics,
  probes: ProbeSummary[],
  headToHead: HeadToHead[],
): Target[] => {
  const games = Math.max(1, baseline.games);
  const share = (id: string): number => (baseline.winnerCounts[id] ?? 0) / games;
  const targets: Target[] = [];
  const add = (id: string, label: string, expected: string, measured: string, value: number | null, pass: boolean): void => {
    targets.push({ id, label, expected, measured, value, pass });
  };

  const passiveProbes = probes.filter((p) => p.policy === 'passive');
  const passiveRate = mean(passiveProbes.map((p) => p.seatWinRate));
  add('passive_win', 'Passive seat win rate (mean over seats)', '< 5%', pct(passiveRate), passiveRate, passiveRate < 0.05);

  const maxWinner = FACTION_IDS.map((id) => ({ id, value: share(id) })).sort((a, b) => b.value - a.value)[0];
  add('max_winner', 'Largest single-faction win share', '<= 40%', `${pct(maxWinner.value)} (${maxWinner.id})`, maxWinner.value, maxWinner.value <= 0.4);

  const minLab = LAB_IDS.map((id) => ({ id, value: share(id) })).sort((a, b) => a.value - b.value)[0];
  add('min_lab', 'Smallest lab win share', '>= 15%', `${pct(minLab.value)} (${minLab.id})`, minLab.value, minLab.value >= 0.15);

  const govCombined = GOV_IDS.reduce((sum, id) => sum + share(id), 0);
  add('gov_combined', 'Governments combined win share', '>= 10%', pct(govCombined), govCombined, govCombined >= 0.1);

  add('catastrophe', 'Catastrophe rate', '10% to 25%', pct(baseline.catastropheRate), baseline.catastropheRate, baseline.catastropheRate >= 0.1 && baseline.catastropheRate <= 0.25);

  const endings = Object.entries(baseline.endingCounts).filter(([, n]) => n / games > 0.08).map(([k]) => k);
  add('ending_types', 'Ending types each above 8%', '>= 3', `${endings.length} (${endings.join(', ') || 'none'})`, endings.length, endings.length >= 3);

  add('median_turns', 'Median game length (turns)', '20 to 28', fixed(baseline.medianTurns), baseline.medianTurns, baseline.medianTurns !== null && baseline.medianTurns >= 20 && baseline.medianTurns <= 28);

  add('lead_changes', 'Mean capability-lead changes per game', '>= 2', fixed(baseline.meanLeadChanges, 2), baseline.meanLeadChanges, baseline.meanLeadChanges >= 2);

  add('pinned', 'Factions ending with a resource >= 99.5', '< 50% (median faction unpinned)', pct(baseline.pinnedShare), baseline.pinnedShare, baseline.pinnedShare < 0.5);

  const pairs = headToHead.reduce((n, h) => n + h.pairs, 0);
  const beat = pairs ? headToHead.reduce((n, h) => n + h.balancedBeatRate * h.pairs, 0) / pairs : 0;
  add('balanced_vs_random', 'Balanced beats randomLegal head to head', '>= 75%', pct(beat), beat, beat >= 0.75);
  return targets;
};

export interface BalanceReport {
  generatedAt: string;
  options: BalanceOptions;
  baseline: BatchMetrics;
  probes: ProbeSummary[];
  headToHead: HeadToHead[];
  targets: Target[];
  allPass: boolean;
}

export const runBalance = async (opts: BalanceOptions): Promise<BalanceReport> => {
  const log = (message: string): void => {
    if (!opts.quiet) console.error(message);
  };

  log(`Baseline: all heuristic, ${opts.runs} seeds from ${opts.seed}`);
  const baseline = summarizeBatch(await runBatch(opts, {}), FACTION_IDS);

  const probes: ProbeSummary[] = [];
  const probeRecords = new Map<string, GameRecord[]>();
  for (const policy of PROBE_POLICIES) {
    for (const seat of FACTION_IDS) {
      log(`Probe: ${seat} plays ${policy}`);
      const records = await runBatch(opts, { [seat]: POLICIES[policy] });
      probeRecords.set(`${policy}:${seat}`, records);
      const metrics = summarizeBatch(records, FACTION_IDS);
      probes.push({
        seat,
        policy,
        seatWinRate: (metrics.winnerCounts[seat] ?? 0) / Math.max(1, metrics.games),
        seatCatastropheRate: metrics.catastropheRate,
        metrics,
      });
    }
  }

  // Head to head: same seat, same seeds; only the seat's policy differs.
  const headToHead = FACTION_IDS.map((seat) =>
    compareHeadToHead(probeRecords.get(`balanced:${seat}`)!, probeRecords.get(`randomLegal:${seat}`)!, seat),
  );

  const targets = evaluateTargets(baseline, probes, headToHead);
  return { generatedAt: new Date().toISOString(), options: opts, baseline, probes, headToHead, targets, allPass: targets.every((t) => t.pass) };
};

const pad = (text: string, width: number): string => (text.length >= width ? text : text + ' '.repeat(width - text.length));

export const formatReport = (report: BalanceReport): string => {
  const { baseline, probes, headToHead, targets, options } = report;
  const lines: string[] = [];
  lines.push(`=== AGI Race balance report (${options.runs} seeds from ${options.seed}, ${options.turns} turns max) ===`);
  lines.push('');
  lines.push('Baseline (all heuristic)');
  lines.push(`  Endings: ${Object.entries(baseline.endingCounts).map(([k, n]) => `${k}=${n}`).join(', ')}`);
  lines.push(`  Winners: ${Object.entries(baseline.winnerCounts).map(([k, n]) => `${k}=${n}`).join(', ')} (no winner ${pct(baseline.noWinnerRate)})`);
  lines.push(`  Median turns ${fixed(baseline.medianTurns)}, mean lead changes ${fixed(baseline.meanLeadChanges, 2)}, pinned share ${pct(baseline.pinnedShare)}`);
  lines.push(`  Contained launch failures: ${pct(baseline.containedFailureRate)} of games, mean ${fixed(baseline.meanContainedFailures, 2)} per game`);
  lines.push(`  Median AGI unlock turn: ${Object.entries(baseline.medianAgiUnlockTurn).map(([k, n]) => `${k}=${fixed(n)}`).join(', ')}`);
  lines.push('');
  lines.push('Probes: seat win rate / catastrophe rate (rest play heuristic)');
  lines.push(`  ${pad('policy', 12)}${FACTION_IDS.map((id) => pad(id, 16)).join('')}`);
  for (const policy of PROBE_POLICIES) {
    const cells = FACTION_IDS.map((seat) => {
      const p = probes.find((x) => x.policy === policy && x.seat === seat)!;
      return pad(`${pct(p.seatWinRate)} / ${pct(p.seatCatastropheRate)}`, 16);
    });
    lines.push(`  ${pad(policy, 12)}${cells.join('')}`);
  }
  lines.push('');
  lines.push('Head to head, balanced vs randomLegal (same seat, same seeds): balanced beat rate');
  lines.push(`  ${headToHead.map((h) => `${h.seat} ${pct(h.balancedBeatRate)} (${h.balancedWins}-${h.randomWins}-${h.ties})`).join(', ')}`);
  lines.push('');
  lines.push(`${pad('Target', 46)}${pad('Expected', 32)}${pad('Measured', 34)}Result`);
  for (const t of targets) lines.push(`${pad(t.label, 46)}${pad(t.expected, 32)}${pad(t.measured, 34)}${t.pass ? 'PASS' : 'FAIL'}`);
  lines.push('');
  lines.push(`${targets.filter((t) => t.pass).length}/${targets.length} targets pass`);
  return lines.join('\n');
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const arg = (flag: string, fallback: number): number => {
    const index = args.indexOf(flag);
    return index === -1 || index === args.length - 1 ? fallback : Number(args[index + 1]) || fallback;
  };
  const opts: BalanceOptions = {
    runs: Math.max(1, Math.floor(arg('--runs', 200))),
    seed: arg('--seed', 1),
    turns: Math.max(1, Math.floor(arg('--turns', 32))),
    strict: args.includes('--strict'),
  };
  const report = await runBalance(opts);
  console.log(formatReport(report));
  const out = new URL('../../output/balance/latest.json', import.meta.url);
  mkdirSync(dirname(fileURLToPath(out)), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(`Wrote ${fileURLToPath(out)}`);
  if (opts.strict && !report.allPass) process.exit(1);
};

// Run only when executed directly (not when imported by tests).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error('Balance run failed:', error);
    process.exit(1);
  });
}
