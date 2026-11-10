/**
 * Research board view model (package R1b). Pure: no DOM, no game state, no engine calls.
 *
 * Turns "what the faction owns, what it is building, and what its pools earn" into what the board shows:
 * the capability road (milestones and forks), the bet lines, the strategic projects, the status strip and
 * the "your approach so far" sentence. Rules come from `src/core/researchBets.ts`.
 */

import type { FactionType } from '../../core/types.js';
import type { ResearchBet, ResearchTrack } from '../../core/researchBets.js';
import { betLines, betsFor, canStart, describePerks, forkGroups, getBet } from '../../core/researchBets.js';

export type Track = ResearchTrack;
export const TRACKS: readonly Track[] = ['capability', 'safety'];

export interface ProjectInfo {
  betId: string;
  cost: number;
  progress: number;
  etaQuarters: number | null;
  /** A lab milestone whose pool is covered: the training run (R4). `text` is ready to show. */
  run?: { text: string; phase: 'running' | 'starting' | 'waiting' } | null;
}

export interface TrackStatus {
  pool: number;
  income: number;
}

/** What a rival has publicly chosen. Keys are fork ids (and ids of irreversible projects); absent = unknown. */
export interface RivalChoices {
  factionId: string;
  chosen: Record<string, string>;
}

export interface BoardInput {
  factionType: FactionType;
  owned: ReadonlySet<string>;
  projects: Record<Track, ProjectInfo | null>;
  status: Record<Track, TrackStatus>;
  rivals?: RivalChoices[];
}

export type OptionState = 'owned' | 'building' | 'available' | 'locked' | 'closed';

export interface OptionView {
  id: string;
  name: string;
  track: Track;
  kind: ResearchBet['kind'];
  cost: number;
  summary: string;
  tradeoff: string | null;
  perks: string[];
  irreversible: boolean;
  state: OptionState;
  /** Owned or being built: this is the option the player took. */
  taken: boolean;
  /** Plain reason it cannot be started yet (locked), or null. */
  lockedReason: string | null;
  /** Name of the option that closed this one (closed), or null. */
  closedBy: string | null;
  /** Available, but the track is already busy: what it is busy with. */
  busyWith: string | null;
  /** True when choosing it now is possible. */
  canChoose: boolean;
  /** Quarters to finish if started now at current income; null when income is zero. */
  eta: number | null;
  /** Training run line for a milestone being built: "Training run: 2 quarters left, 25 compute locked" or "Waiting for 55 free compute (you have 48)". */
  runText: string | null;
  /** Fork options only: the other options this one closes. */
  closes: string[];
  /** Plain statement of what choosing commits the player to. */
  commitment: string;
  /** Faction ids of rivals who publicly took this option. */
  rivals: string[];
  levelLabel: string | null;
}

export interface StationView {
  option: OptionView;
  /** "Generation 1" for labs, "Milestone 1" for governments. */
  label: string;
  index: number;
}

export interface ForkView {
  id: string;
  question: string;
  track: Track;
  status: 'chosen' | 'open' | 'locked';
  options: OptionView[];
  chosenName: string | null;
  /** Public choices of rivals at this fork; optionName null = not known. */
  rivals: { factionId: string; optionName: string | null }[];
}

export type RoadItem = { type: 'station'; station: StationView } | { type: 'fork'; fork: ForkView };

export interface LineView {
  id: string;
  name: string;
  track: Track;
  blurb: string;
  levels: OptionView[];
  doneCount: number;
  /** The first level not yet owned, or null when the line is complete. */
  next: OptionView | null;
}

export interface ProjectCardView {
  id: string;
  name: string;
  track: Track;
  levels: OptionView[];
  doneCount: number;
  next: OptionView | null;
  irreversible: boolean;
}

export interface TrackView {
  track: Track;
  label: string;
  pool: number;
  income: number;
  project: { option: OptionView; progress: number; cost: number; eta: number | null; cancellable: boolean; runText: string | null } | null;
  /** Something could be started on this track right now. */
  decisionNeeded: boolean;
}

export interface BoardModel {
  factionType: FactionType;
  road: RoadItem[];
  lines: LineView[];
  projects: ProjectCardView[];
  tracks: Record<Track, TrackView>;
  approach: string;
  /** Every option on the board in reading order, for keyboard movement. */
  all: OptionView[];
}

export interface ChoiceGroup {
  /** Fork question, or null for stand-alone choices. */
  label: string | null;
  track: Track;
  options: OptionView[];
}

const FIRST_MILESTONE: Record<FactionType, string> = {
  lab: 'cap_foundation_model',
  government: 'gov_model_eval_authority',
};

const LINE_BLURBS: Record<string, string> = {
  safe_interp: 'Narrows your launch-risk band.',
  safe_align: 'Slows assurance decay at each new generation.',
  safe_control: 'Turns catastrophe chance into contained failure.',
  safe_evals: 'Faster validation; licences and foreign markets.',
  ops_security: 'Espionage and sabotage against you fail more often.',
  gov_oversight: 'See into licensed labs and narrow their risk.',
  gov_diplomacy: 'Influence each quarter; agreements cost less.',
  gov_program: 'Compute and hard power for your programs.',
};

export const trackLabel = (type: FactionType, track: Track): string => {
  if (type === 'government') return track === 'safety' ? 'Safety' : 'Programs';
  return track === 'safety' ? 'Assurance' : 'Capability';
};

const MILESTONE_LABEL: Record<FactionType, (i: number, last: boolean) => string> = {
  lab: (i, last) => (last ? 'Deployment' : `Generation ${i + 1}`),
  government: (i) => `Milestone ${i + 1}`,
};

export const quartersText = (n: number | null): string => {
  if (n === null) return 'no income yet';
  return n <= 1 ? 'next quarter' : `${n} quarters`;
};

/** Quarters to finish a project of `cost` if started now: the pool covers part of it, income covers the rest. */
export const etaFor = (cost: number, status: TrackStatus): number | null => {
  const shortfall = Math.max(0, cost - status.pool);
  if (shortfall === 0) return 1;
  if (status.income <= 0) return null;
  return Math.max(1, Math.ceil(shortfall / status.income));
};

const nameOf = (id: string): string => getBet(id)?.name ?? id;

export function buildBoardModel(input: BoardInput): BoardModel {
  const { factionType: type, owned, projects, status } = input;
  const bets = betsFor(type);
  const building = new Set<string>();
  for (const t of TRACKS) {
    const p = projects[t];
    if (p) building.add(p.betId);
  }
  const taken = (id: string): boolean => owned.has(id) || building.has(id);
  const firstOwned = owned.has(FIRST_MILESTONE[type]);

  const forkTakenBy = (bet: ResearchBet): ResearchBet | undefined =>
    bet.fork ? bets.find((o) => o.id !== bet.id && o.fork === bet.fork && taken(o.id)) : undefined;

  const lockedReason = (bet: ResearchBet): string => {
    if ((bet.kind === 'bet' || bet.kind === 'project') && !firstOwned) return `Needs ${nameOf(FIRST_MILESTONE[type])} first`;
    const missing = bet.prereqs.find((p) => !owned.has(p));
    if (missing) return `Needs ${nameOf(missing)} first`;
    if (bet.anyOf.length > 0 && !bet.anyOf.some((p) => owned.has(p))) {
      const group = getBet(bet.anyOf[0])?.forkLabel;
      return group ? `Needs a choice at "${group}" first` : `Needs one of ${bet.anyOf.map(nameOf).join(', ')} first`;
    }
    if (bet.line && bet.level && bet.level > 1) {
      const prev = nameOf(`${bet.line}_${bet.level - 1}`);
      return `Needs ${prev} first`;
    }
    return 'Not available yet';
  };

  const makeOption = (bet: ResearchBet): OptionView => {
    const closer = forkTakenBy(bet);
    const gate = (bet.kind === 'bet' || bet.kind === 'project') ? firstOwned : true;
    let state: OptionState;
    if (owned.has(bet.id)) state = 'owned';
    else if (building.has(bet.id)) state = 'building';
    else if (closer) state = 'closed';
    else if (gate && canStart(owned, bet.id, type)) state = 'available';
    else state = 'locked';

    const project = projects[bet.track];
    const busyWith = state === 'available' && project ? nameOf(project.betId) : null;
    const siblings = bet.fork ? bets.filter((o) => o.fork === bet.fork && o.id !== bet.id).map((o) => o.name) : [];
    const closes = siblings;

    let commitment: string;
    if (bet.kind === 'fork') commitment = `This closes ${joinNames(siblings)} for this campaign. It cannot be undone.`;
    else if (bet.irreversible) commitment = 'This cannot be undone, and your rivals will see you did it.';
    else if (bet.kind === 'milestone') commitment = 'This starts the work on this milestone.';
    else commitment = 'You can cancel this while it is in progress.';

    return {
      id: bet.id,
      name: bet.name,
      track: bet.track,
      kind: bet.kind,
      cost: bet.cost,
      summary: bet.summary,
      tradeoff: bet.tradeoff,
      perks: describePerks(bet.perks),
      irreversible: bet.irreversible === true,
      state,
      taken: state === 'owned' || state === 'building',
      lockedReason: state === 'locked' ? lockedReason(bet) : null,
      closedBy: state === 'closed' && closer ? closer.name : null,
      busyWith,
      canChoose: state === 'available' && !project,
      eta: etaFor(bet.cost, status[bet.track]),
      runText: project?.betId === bet.id ? project.run?.text ?? null : null,
      closes,
      commitment,
      rivals: (input.rivals ?? [])
        .filter((r) => (bet.fork ? r.chosen[bet.fork] === bet.id : bet.irreversible ? r.chosen[bet.id] === bet.id : false))
        .map((r) => r.factionId),
      levelLabel: bet.level ? `Level ${['I', 'II', 'III'][bet.level - 1]}` : null,
    };
  };

  const optionOf = new Map<string, OptionView>(bets.map((b) => [b.id, makeOption(b)]));
  const opt = (id: string): OptionView => optionOf.get(id)!;

  // ---- road: milestones with the fork that follows each one
  const milestones = bets.filter((b) => b.kind === 'milestone').sort((a, b) => a.cost - b.cost);
  const forks = forkGroups(type);
  const road: RoadItem[] = [];
  milestones.forEach((m, i) => {
    road.push({
      type: 'station',
      station: { option: opt(m.id), label: MILESTONE_LABEL[type](i, i === milestones.length - 1), index: i },
    });
    for (const g of forks) {
      if (g.options[0]?.prereqs[0] !== m.id) continue;
      const options = g.options.map((o) => opt(o.id));
      const chosen = options.find((o) => o.taken) ?? null;
      const any = options.some((o) => o.state === 'available');
      road.push({
        type: 'fork',
        fork: {
          id: g.id,
          question: g.label,
          track: g.track,
          status: chosen ? 'chosen' : any ? 'open' : 'locked',
          options,
          chosenName: chosen?.name ?? null,
          rivals: (input.rivals ?? []).map((r) => {
            const id = r.chosen[g.id];
            return { factionId: r.factionId, optionName: id ? nameOf(id) : null };
          }),
        },
      });
    }
  });

  // ---- lines (bets) and project cards
  const lines: LineView[] = [];
  const projectCards: ProjectCardView[] = [];
  const inLines = new Set<string>();
  for (const l of betLines(type)) {
    const levels = l.levels.map((b) => opt(b.id));
    levels.forEach((o) => inLines.add(o.id));
    const done = levels.filter((o) => o.state === 'owned').length;
    const next = levels.find((o) => o.state !== 'owned') ?? null;
    if (l.levels[0].kind === 'project') {
      projectCards.push({ id: l.id, name: l.name, track: l.track, levels, doneCount: done, next, irreversible: false });
    } else {
      lines.push({ id: l.id, name: l.name, track: l.track, blurb: LINE_BLURBS[l.id] ?? '', levels, doneCount: done, next });
    }
  }
  for (const b of bets) {
    if (b.kind !== 'project' || inLines.has(b.id)) continue;
    const o = opt(b.id);
    projectCards.push({
      id: b.id, name: b.name, track: b.track, levels: [o], doneCount: o.state === 'owned' ? 1 : 0,
      next: o.state === 'owned' ? null : o, irreversible: b.irreversible === true,
    });
  }
  // Keep data order for projects.
  const order = new Map(bets.map((b, i) => [b.id, i]));
  projectCards.sort((a, b) => (order.get(a.levels[0].id) ?? 0) - (order.get(b.levels[0].id) ?? 0));

  // ---- tracks
  const tracks = {} as Record<Track, TrackView>;
  for (const t of TRACKS) {
    const p = projects[t];
    const o = p ? optionOf.get(p.betId) : undefined;
    const decisionNeeded = !p && bets.some((b) => b.track === t && opt(b.id).state === 'available');
    tracks[t] = {
      track: t,
      label: trackLabel(type, t),
      pool: status[t].pool,
      income: status[t].income,
      project: p && o ? { option: o, progress: p.progress, cost: p.cost, eta: p.etaQuarters, cancellable: o.kind === 'bet' || o.kind === 'project', runText: p.run?.text ?? null } : null,
      decisionNeeded,
    };
  }

  const all: OptionView[] = [];
  for (const item of road) {
    if (item.type === 'station') all.push(item.station.option);
    else all.push(...item.fork.options);
  }
  for (const l of lines) if (l.next) all.push(l.next);
  for (const p of projectCards) if (p.next) all.push(p.next);

  return { factionType: type, road, lines, projects: projectCards, tracks, approach: approachText(road, lines, projectCards), all };
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'the other options';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "You build with Scale and automate with Closed loop. Assurance: Interpretability II." */
export function approachText(road: RoadItem[], lines: LineView[], projects: ProjectCardView[]): string {
  const parts: string[] = [];
  for (const item of road) {
    if (item.type !== 'fork' || !item.fork.chosenName) continue;
    const verb = item.fork.question.replace(/^How you /i, '');
    parts.push(`${verb} with ${item.fork.chosenName}`);
  }
  const lead = parts.length
    ? `You ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}.`
    : '';
  const bets = lines.filter((l) => l.doneCount > 0).map((l) => `${l.name} ${['', 'I', 'II', 'III'][l.doneCount]}`);
  const projs = projects.filter((p) => p.doneCount > 0).map((p) => (p.levels.length > 1 ? `${p.name} ${['', 'I', 'II'][p.doneCount]}` : p.name));
  const extra = [...bets, ...projs];
  const tail = extra.length ? ` Also: ${extra.join(', ')}.` : '';
  if (!lead && !tail) {
    const first = road.find((r) => r.type === 'station');
    return `No choices yet. ${first && first.type === 'station' ? first.station.option.name : 'Your first milestone'} comes first and opens the rest.`;
  }
  return `${lead}${tail}`.trim();
}

/** Everything the player could start right now on a track, grouped for the decision prompt. */
export function choicesForTrack(model: BoardModel, track: Track): ChoiceGroup[] {
  const groups: ChoiceGroup[] = [];
  for (const item of model.road) {
    if (item.type === 'station') {
      const o = item.station.option;
      if (o.track === track && o.canChoose) groups.push({ label: null, track, options: [o] });
    } else if (item.fork.track === track) {
      const options = item.fork.options.filter((o) => o.canChoose);
      if (options.length) groups.push({ label: item.fork.question, track, options });
    }
  }
  for (const l of model.lines) if (l.track === track && l.next?.canChoose) groups.push({ label: null, track, options: [l.next] });
  for (const p of model.projects) if (p.track === track && p.next?.canChoose) groups.push({ label: null, track, options: [p.next] });
  return groups;
}
