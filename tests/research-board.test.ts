import { describe, expect, it } from 'vitest';
import {
  buildBoardModel,
  choicesForTrack,
  etaFor,
  type BoardInput,
  type ForkView,
  type ProjectInfo,
} from '../src/ui/research/viewModel.js';

const status = { capability: { pool: 18, income: 20 }, safety: { pool: 0, income: 10 } };

const input = (over: Partial<BoardInput> & { owned?: string[] } = {}): BoardInput => ({
  factionType: 'lab',
  owned: new Set(over.owned ?? []),
  projects: over.projects ?? { capability: null, safety: null },
  status: over.status ?? status,
  rivals: over.rivals,
});

const fork = (m: ReturnType<typeof buildBoardModel>, id: string): ForkView => {
  const item = m.road.find((r) => r.type === 'fork' && r.fork.id === id);
  if (!item || item.type !== 'fork') throw new Error(`no fork ${id}`);
  return item.fork;
};
const stateOf = (f: ForkView) => Object.fromEntries(f.options.map((o) => [o.id, o.state]));
const project = (betId: string, cost = 60): ProjectInfo => ({ betId, cost, progress: 10, etaQuarters: 3 });

describe('research board view model: lab', () => {
  it('at the start only the first milestone is available; everything else is locked', () => {
    const m = buildBoardModel(input());
    const stations = m.road.filter((r) => r.type === 'station');
    expect(stations).toHaveLength(4);
    expect(stations.map((s) => s.type === 'station' && s.station.option.state)).toEqual(['available', 'locked', 'locked', 'locked']);
    expect(fork(m, 'cap_build').status).toBe('locked');
    expect(m.lines.every((l) => l.next?.state === 'locked')).toBe(true);
    expect(m.lines[0].next?.lockedReason).toBe('Needs Foundation model first');
    expect(m.tracks.capability.decisionNeeded).toBe(true);
    expect(m.tracks.safety.decisionNeeded).toBe(false);
    expect(m.approach).toContain('No choices yet');
  });

  it('after the first milestone the first fork opens, bets and projects become available', () => {
    const m = buildBoardModel(input({ owned: ['cap_foundation_model'] }));
    const f = fork(m, 'cap_build');
    expect(f.status).toBe('open');
    expect(Object.values(stateOf(f))).toEqual(['available', 'available', 'available']);
    expect(m.lines.every((l) => l.next?.state === 'available')).toBe(true);
    expect(m.tracks.safety.decisionNeeded).toBe(true);
    expect(fork(m, 'cap_automate').status).toBe('locked');
  });

  it('a fork option in progress is chosen and closes its siblings', () => {
    const m = buildBoardModel(input({
      owned: ['cap_foundation_model'],
      projects: { capability: project('cap_agents'), safety: null },
    }));
    const f = fork(m, 'cap_build');
    expect(stateOf(f)).toEqual({ cap_scale: 'closed', cap_agents: 'building', cap_reasoning: 'closed' });
    expect(f.status).toBe('chosen');
    expect(f.chosenName).toBe('Agents');
    const scale = f.options.find((o) => o.id === 'cap_scale')!;
    expect(scale.closedBy).toBe('Agents');
    expect(scale.canChoose).toBe(false);
    expect(m.approach).toBe('You build with Agents.');
  });

  it('a busy track blocks choosing but keeps options available', () => {
    const m = buildBoardModel(input({
      owned: ['cap_foundation_model', 'cap_scale', 'cap_reliable_agent'],
      projects: { capability: project('ops_efficient_inference', 70), safety: null },
    }));
    const opt = fork(m, 'cap_automate').options[0];
    expect(opt.state).toBe('available');
    expect(opt.canChoose).toBe(false);
    expect(opt.busyWith).toBe('Efficient inference');
    expect(m.tracks.capability.project?.cancellable).toBe(true);
  });

  it('a milestone in progress is not cancellable', () => {
    const m = buildBoardModel(input({ projects: { capability: project('cap_foundation_model', 20), safety: null } }));
    expect(m.tracks.capability.project?.cancellable).toBe(false);
  });

  it('ten quarters in: forks taken, closed and locked read correctly and the approach line is assembled', () => {
    const owned = ['cap_foundation_model', 'cap_scale', 'cap_reliable_agent', 'cap_supervised_automation', 'safe_interp_1', 'safe_interp_2', 'safe_align_1', 'ops_efficient_inference'];
    const m = buildBoardModel(input({ owned, projects: { capability: null, safety: null } }));
    expect(stateOf(fork(m, 'cap_build'))).toEqual({ cap_scale: 'owned', cap_agents: 'closed', cap_reasoning: 'closed' });
    expect(stateOf(fork(m, 'cap_automate'))).toEqual({ cap_closed_loop: 'closed', cap_supervised_automation: 'owned', cap_open_collaboration: 'closed' });
    expect(fork(m, 'cap_finish').status).toBe('locked');
    const interp = m.lines.find((l) => l.id === 'safe_interp')!;
    expect(interp.doneCount).toBe(2);
    expect(interp.next?.id).toBe('safe_interp_3');
    expect(m.approach).toBe('You build with Scale and automate with Supervised automation. Also: Interpretability II, Alignment I, Efficient inference.');
  });

  it('line levels unlock in order and a building level keeps the next one locked', () => {
    const m = buildBoardModel(input({
      owned: ['cap_foundation_model'],
      projects: { capability: null, safety: project('safe_align_1', 40) },
    }));
    const align = m.lines.find((l) => l.id === 'safe_align')!;
    expect(align.levels.map((o) => o.state)).toEqual(['building', 'locked', 'locked']);
    expect(align.levels[1].lockedReason).toBe('Needs Alignment I first');
  });

  it('the irreversible project says so and is public once rivals take it', () => {
    const m = buildBoardModel(input({
      owned: ['cap_foundation_model'],
      rivals: [{ factionId: 'cn_lab', chosen: { pol_open_weights: 'pol_open_weights' } }],
    }));
    const card = m.projects.find((p) => p.id === 'pol_open_weights')!;
    expect(card.irreversible).toBe(true);
    expect(card.next?.commitment).toContain('cannot be undone');
    expect(card.next?.rivals).toEqual(['cn_lab']);
  });

  it('rivals appear on the fork option they took, and as unknown where they have not', () => {
    const m = buildBoardModel(input({
      owned: ['cap_foundation_model'],
      rivals: [
        { factionId: 'us_lab_b', chosen: { cap_build: 'cap_reasoning' } },
        { factionId: 'cn_lab', chosen: {} },
      ],
    }));
    const f = fork(m, 'cap_build');
    expect(f.options.find((o) => o.id === 'cap_reasoning')!.rivals).toEqual(['us_lab_b']);
    expect(f.rivals).toEqual([
      { factionId: 'us_lab_b', optionName: 'Reasoning' },
      { factionId: 'cn_lab', optionName: null },
    ]);
  });

  it('the fork commitment names the options it closes', () => {
    const m = buildBoardModel(input({ owned: ['cap_foundation_model'] }));
    const scale = fork(m, 'cap_build').options.find((o) => o.id === 'cap_scale')!;
    expect(scale.commitment).toBe('This closes Agents and Reasoning for this campaign. It cannot be undone.');
    expect(scale.closes).toEqual(['Agents', 'Reasoning']);
    expect(scale.perks.length).toBeGreaterThan(0);
  });

  it('choicesForTrack groups a fork as one choice and lists stand-alone options', () => {
    const m = buildBoardModel(input({ owned: ['cap_foundation_model'] }));
    const cap = choicesForTrack(m, 'capability');
    expect(cap[0].label).toBe('How you build');
    expect(cap[0].options).toHaveLength(3);
    expect(cap.slice(1).every((g) => g.label === null && g.options.length === 1)).toBe(true);
    const safety = choicesForTrack(m, 'safety');
    expect(safety.map((g) => g.options[0].id)).toEqual(['safe_interp_1', 'safe_align_1', 'safe_control_1', 'safe_evals_1', 'pol_policy_shop', 'pol_open_weights']);
  });

  it('eta uses the pool first, then income, at least one quarter', () => {
    expect(etaFor(60, { pool: 100, income: 5 })).toBe(1);
    expect(etaFor(60, { pool: 20, income: 15 })).toBe(3);
    expect(etaFor(60, { pool: 0, income: 0 })).toBeNull();
  });
});

describe('research board view model: government', () => {
  const gov = (owned: string[] = [], projects: BoardInput['projects'] = { capability: null, safety: null }) =>
    buildBoardModel({ factionType: 'government', owned: new Set(owned), projects, status });

  it('has four milestones, the govern fork and three bet lines, no projects', () => {
    const m = gov();
    expect(m.road.filter((r) => r.type === 'station')).toHaveLength(4);
    expect(m.road.filter((r) => r.type === 'fork')).toHaveLength(1);
    expect(m.lines.map((l) => l.id)).toEqual(['gov_oversight', 'gov_diplomacy', 'gov_program']);
    expect(m.projects).toHaveLength(0);
    expect(fork(m, 'gov_govern').options).toHaveLength(2);
  });

  it('the govern fork opens after the first milestone and closes the other once chosen', () => {
    expect(fork(gov(), 'gov_govern').status).toBe('locked');
    const open = gov(['gov_model_eval_authority']);
    expect(fork(open, 'gov_govern').status).toBe('open');
    const taken = gov(['gov_model_eval_authority', 'gov_hard_enforcement']);
    expect(stateOf(fork(taken, 'gov_govern'))).toEqual({ gov_light_touch: 'closed', gov_hard_enforcement: 'owned' });
    expect(taken.approach).toContain('govern with Hard enforcement');
  });

  it('later milestones need the fork, and bets need the first milestone', () => {
    const m = gov();
    const second = m.road.find((r) => r.type === 'station' && r.station.index === 1);
    expect(second && second.type === 'station' && second.station.option.state).toBe('locked');
    expect(m.lines[0].next?.lockedReason).toBe('Needs Model evaluation authority first');
    const later = gov(['gov_model_eval_authority', 'gov_light_touch', 'gov_incident_reporting_mandate']);
    expect(later.lines[0].next?.state).toBe('available');
    const s2 = later.road.find((r) => r.type === 'station' && r.station.index === 2);
    expect(s2 && s2.type === 'station' && s2.station.option.state).toBe('available');
  });

  it('labels the tracks for a government', () => {
    const m = gov();
    expect(m.tracks.safety.label).toBe('Safety');
    expect(m.tracks.capability.label).toBe('Programs');
  });
});

describe('training runs on the board (R4)', () => {
  const stationOf = (m: ReturnType<typeof buildBoardModel>, id: string) => {
    const item = m.road.find((r) => r.type === 'station' && r.station.option.id === id);
    if (!item || item.type !== 'station') throw new Error(`no station ${id}`);
    return item.station.option;
  };

  it('shows the run line on the milestone station and in the track status', () => {
    const running: ProjectInfo = { betId: 'cap_foundation_model', cost: 20, progress: 20, etaQuarters: 1, run: { phase: 'running', text: 'Training run: 2 quarters left, 25 compute locked' } };
    const m = buildBoardModel(input({ projects: { capability: running, safety: null } }));
    expect(stationOf(m, 'cap_foundation_model').runText).toBe('Training run: 2 quarters left, 25 compute locked');
    expect(m.tracks.capability.project?.runText).toBe('Training run: 2 quarters left, 25 compute locked');

    const waiting: ProjectInfo = { betId: 'cap_foundation_model', cost: 20, progress: 20, etaQuarters: null, run: { phase: 'waiting', text: 'Waiting for 55 free compute (you have 48)' } };
    const w = buildBoardModel(input({ projects: { capability: waiting, safety: null } }));
    expect(stationOf(w, 'cap_foundation_model').runText).toBe('Waiting for 55 free compute (you have 48)');
  });

  it('has no run line without a run', () => {
    const m = buildBoardModel(input({ projects: { capability: project('cap_foundation_model', 20), safety: null } }));
    expect(stationOf(m, 'cap_foundation_model').runText).toBeNull();
    expect(m.tracks.capability.project?.runText).toBeNull();
    expect(stationOf(buildBoardModel(input()), 'cap_foundation_model').runText).toBeNull();
  });
});
