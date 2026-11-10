/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { ensureCampaignState } from '../../src/core/campaign.js';
import type { GameState } from '../../src/core/types.js';
import { endgameHeadline } from '../../src/ui/endgame/headline.js';
import { keyDecisions } from '../../src/ui/endgame/decisions.js';
import { emptyHistory, fingerprint, loadHistory, recordPoint, recordWindows, saveHistory, snapshotPoint } from '../../src/ui/endgame/history.js';
import { renderEndgameAnalysis } from '../../src/ui/components/EndgameAnalysis.js';
import { renderRaceTimeline } from '../../src/ui/components/RaceTimeline.js';
import { consequenceSentence, eventLocation, categoryLook } from '../../src/ui/events/presentation.js';
import { makeGenerationComplete } from '../helpers/launch.js';

const finished = (patch: Partial<GameState>): GameState => ({ ...createInitialState(), gameOver: true, turn: 12, ...patch });

describe('endgame headline', () => {
  it('is null while the game is on, including after a contained launch failure', () => {
    const state = createInitialState();
    state.log.push('Nexus Labs launched AGI (assurance 50 of 90 needed, global safety 40, estimated launch risk 20–44%) and it failed, but the failure was contained.');
    expect(endgameHeadline(state, 'us_lab_a')).toBeNull();
  });

  it('you won: a launch that held, your own', () => {
    const h = endgameHeadline(finished({ winnerId: 'us_lab_a', victoryType: 'safe_agi' }), 'us_lab_a')!;
    expect(h.kind).toBe('you_won');
    expect(h.tone).toBe('won');
    expect(h.title).toBe('You won the race');
  });

  it('does not say you won when a rival did (the audit bug)', () => {
    const h = endgameHeadline(finished({ winnerId: 'cn_lab', victoryType: 'safe_agi' }), 'us_lab_a')!;
    expect(h.kind).toBe('rival_won');
    expect(h.tone).toBe('lost');
    expect(h.title).toBe('DeepCent won');
    expect(h.subtitle).not.toMatch(/you (successfully )?deployed/i);
    expect(h.subtitle).toMatch(/you did not win/i);
  });

  it('you shared the win: as the lab and as the government', () => {
    const lab = endgameHeadline(finished({ winnerId: 'us_lab_a', coWinnerId: 'us_gov', victoryType: 'governed_transition' }), 'us_lab_a')!;
    expect(lab.kind).toBe('you_shared');
    expect(lab.title).toBe('You shared the win');
    expect(lab.subtitle).toMatch(/US Executive shares the win/);
    const gov = endgameHeadline(finished({ winnerId: 'us_lab_a', coWinnerId: 'us_gov', victoryType: 'governed_transition' }), 'us_gov')!;
    expect(gov.kind).toBe('you_shared');
    expect(gov.subtitle).toMatch(/OpenBrain/);
  });

  it('a rival and a government won together without you', () => {
    const h = endgameHeadline(finished({ winnerId: 'cn_lab', coWinnerId: 'cn_gov', victoryType: 'governed_transition' }), 'us_lab_a')!;
    expect(h.kind).toBe('rivals_shared');
    expect(h.title).toBe('DeepCent and PRC Executive won together');
    expect(h.tone).toBe('lost');
  });

  it('catastrophe: nobody won, said for the player\'s own launch and for a rival\'s', () => {
    const rival = endgameHeadline(finished({ lossType: 'catastrophe', loserId: 'cn_lab' }), 'us_lab_a')!;
    expect(rival.kind).toBe('catastrophe');
    expect(rival.title).toBe('Catastrophe: nobody won');
    expect(rival.subtitle).toMatch(/^DeepCent's launch/);
    const own = endgameHeadline(finished({ lossType: 'catastrophe', loserId: 'us_lab_a' }), 'us_lab_a')!;
    expect(own.subtitle).toMatch(/^Your launch/);
    expect(own.tone).toBe('catastrophe');
  });

  it('turn-limit outcomes: a regulatory win for a government, and a stalemate', () => {
    const won = endgameHeadline(finished({ turn: 32, winnerId: 'us_gov', victoryType: 'regulatory' }), 'us_gov')!;
    expect(won.kind).toBe('you_won');
    expect(won.title).toBe('You won at the deadline');
    const lost = endgameHeadline(finished({ turn: 32, winnerId: 'us_gov', victoryType: 'regulatory' }), 'us_lab_a')!;
    expect(lost.kind).toBe('rival_won');
    expect(lost.title).toBe('US Executive won');
    const stalemate = endgameHeadline(finished({ turn: 32 }), 'us_lab_a')!;
    expect(stalemate.kind).toBe('stalemate');
    expect(stalemate.title).toBe('Turn 32: nobody won');
    expect(stalemate.tone).toBe('neutral');
  });

  it('every decisive victory type reads correctly for the winner and for a rival', () => {
    for (const type of ['safe_agi', 'dominant', 'public_trust', 'regulatory', 'alliance', 'control']) {
      const mine = endgameHeadline(finished({ winnerId: 'us_lab_a', victoryType: type }), 'us_lab_a')!;
      expect(mine.kind, type).toBe('you_won');
      expect(mine.title.startsWith('You '), type).toBe(true);
      const theirs = endgameHeadline(finished({ winnerId: 'us_lab_b', victoryType: type }), 'us_lab_a')!;
      expect(theirs.kind, type).toBe('rival_won');
      expect(theirs.subtitle, type).toMatch(/Nexus Labs/);
      expect(theirs.subtitle, type).not.toMatch(/\byour\b/i);
    }
  });

  it('institutional collapse: yours, and a rival\'s', () => {
    const mine = endgameHeadline(finished({ lossType: 'collapse', loserId: 'us_lab_a' }), 'us_lab_a')!;
    expect(mine.kind).toBe('you_fell');
    const theirs = endgameHeadline(finished({ lossType: 'obsolescence', loserId: 'cn_lab' }), 'us_lab_a')!;
    expect(theirs.kind).toBe('rival_fell');
    expect(theirs.title).toBe('DeepCent fell out of the race');
  });
});

describe('race history', () => {
  it('records one point per turn with generation and assurance, replacing a repeat', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 71.26);
    const history = emptyHistory();
    expect(recordPoint(history, state)).toBe(true);
    expect(history.points[0].labs.us_lab_a).toMatchObject({ gen: 4, assurance: 71.3 });
    expect(Object.keys(history.points[0].labs).sort()).toEqual(['cn_lab', 'us_lab_a', 'us_lab_b']);
    expect(recordPoint(history, state)).toBe(false);
    expect(history.points).toHaveLength(1);
    state.turn = 1;
    expect(recordPoint(history, state)).toBe(true);
    expect(history.points).toHaveLength(2);
    state.turn = 0;
    expect(recordPoint(history, state)).toBe(false);
    expect(history.points).toHaveLength(2);
    expect(snapshotPoint(state).turn).toBe(0);
  });

  it('notes announced windows once', () => {
    const state = createInitialState();
    const history = emptyHistory();
    ensureCampaignState(state).factions.cn_lab.deployment = { announcedTurn: 3, launchTurn: 5, status: 'preparing' };
    expect(recordWindows(history, state)).toBe(true);
    expect(recordWindows(history, state)).toBe(false);
    expect(history.windows).toEqual([{ turn: 3, labId: 'cn_lab', launchTurn: 5 }]);
  });

  describe('storage', () => {
    beforeEach(() => localStorage.clear());

    it('restores a matching campaign and ignores a stale or later one', () => {
      const state = createInitialState();
      state.turn = 4;
      const history = emptyHistory();
      recordPoint(history, state);
      const key = fingerprint(state, 'us_lab_a', 21);
      saveHistory(history, key);
      expect(loadHistory(key, state)?.points).toHaveLength(1);
      expect(loadHistory(fingerprint(state, 'cn_lab', 21), state)).toBeNull();
      const earlier = createInitialState();
      earlier.turn = 2;
      expect(loadHistory(key, earlier)).toBeNull();
    });
  });
});

describe('decisions that mattered', () => {
  it('picks launches, licences and forks, oldest first, at most four', () => {
    const state = finished({ winnerId: 'us_lab_a', victoryType: 'safe_agi' });
    const campaign = ensureCampaignState(state);
    campaign.factions.us_lab_a.publicResearch.push({ betId: 'cap_crash_program', turn: 6 });
    campaign.agreements.push({ id: 'l1', kind: 'license', proposerId: 'us_gov', targetId: 'us_lab_a', offeredTurn: 3, startTurn: 4, endTurn: 12, status: 'active', grantedCompute: 8 });
    campaign.agreements.push({ id: 'l2', kind: 'license', proposerId: 'cn_gov', targetId: 'cn_lab', offeredTurn: 3, startTurn: 4, endTurn: 6, status: 'breached', breachedBy: 'cn_lab', grantedCompute: 8 });
    const history = emptyHistory();
    history.windows.push({ turn: 8, labId: 'us_lab_a', launchTurn: 10 });
    history.launches.push({ turn: 10, labId: 'us_lab_a', outcome: 'success', band: { low: 0.04, high: 0.12 } });
    history.launches.push({ turn: 9, labId: 'us_lab_b', outcome: 'contained', band: null });

    const items = keyDecisions(state, 'us_lab_a', history);
    expect(items.length).toBeLessThanOrEqual(4);
    expect(items.map((i) => i.turn)).toEqual([...items.map((i) => i.turn)].sort((a, b) => a - b));
    const titles = items.map((i) => i.title).join(' | ');
    expect(titles).toMatch(/Your launch held/);
    expect(items.find((i) => /launch held/.test(i.title))!.detail).toMatch(/4–12%/);
  });

  it('falls back to the log when no history was recorded', () => {
    const state = finished({ lossType: 'catastrophe', loserId: 'cn_lab' });
    state.log.push('DeepCent launched AGI (assurance 30 of 90 needed, global safety 40, estimated launch risk 40–70%) and it failed catastrophically.');
    const items = keyDecisions(state, 'us_lab_a', emptyHistory());
    expect(items[0].title).toMatch(/DeepCent's launch failed catastrophically/);
  });

  it('is empty for a campaign with nothing on record', () => {
    expect(keyDecisions(finished({}), 'us_lab_a', emptyHistory())).toEqual([]);
  });
});

describe('endgame screen', () => {
  it('shows the headline, chart, decisions, standings and a restart button', () => {
    const state = finished({ winnerId: 'us_lab_a', coWinnerId: 'us_gov', victoryType: 'governed_transition' });
    const history = emptyHistory();
    for (let turn = 0; turn <= 6; turn += 1) {
      state.turn = turn;
      recordPoint(history, state);
    }
    state.turn = 12;
    history.launches.push({ turn: 6, labId: 'us_lab_a', outcome: 'success', band: { low: 0.03, high: 0.09 } });
    let restarted = false;
    const root = renderEndgameAnalysis(state, 'us_lab_a', { history, onRestart: () => { restarted = true; } });
    expect(root.dataset.endgame).toBe('you_shared');
    expect(root.querySelector('.eg-hero__title')!.textContent).toBe('You shared the win');
    expect(root.querySelector('.eg-timeline__svg')).not.toBeNull();
    expect(root.querySelectorAll('.eg-timeline__line').length).toBe(6);
    expect(root.querySelector('.eg-timeline__diamond')!.getAttribute('data-outcome')).toBe('success');
    expect(root.querySelectorAll('.eg-standings__row').length).toBe(5);
    expect(root.querySelectorAll('.eg-standings__row .faction-sigil').length).toBe(5);
    expect(root.querySelectorAll('.eg-chip--winner').length).toBe(2);
    const restart = root.querySelector<HTMLButtonElement>('[data-endgame="restart"]')!;
    expect(restart.textContent).toBe('Start new campaign');
    restart.click();
    expect(restarted).toBe(true);
  });

  it('says plainly when there is too little history to chart', () => {
    const timeline = renderRaceTimeline({ history: emptyHistory(), playerId: 'us_lab_a' });
    expect(timeline.textContent).toMatch(/not enough history/i);
  });

  it('renders nothing for an unfinished game', () => {
    expect(renderEndgameAnalysis(createInitialState(), 'us_lab_a').children.length).toBe(0);
  });
});

describe('event presentation', () => {
  it('says what a choice does in words', () => {
    expect(consequenceSentence([
      { kind: 'resource', target: 'faction', key: 'compute', delta: -5 },
      { kind: 'score', target: 'faction', key: 'capabilityScore', delta: 8 },
      { kind: 'resource', target: 'faction', key: 'trust', delta: 3 },
      { kind: 'globalSafety', delta: 2 },
      { kind: 'score', target: 'all_labs', key: 'capabilityScore', delta: -2 },
    ])).toBe("You gain 8 capability and 3 trust. You lose 5 compute. Global safety rises by 2 and every lab's capability falls by 2.");
    expect(consequenceSentence([])).toBe('Nothing changes right away.');
    expect(consequenceSentence([{ kind: 'stat', target: 'faction', key: 'opsec', delta: 2 }])).toBe('You gain 2 OPSEC.');
  });

  it('finds a location only when the story has one', () => {
    expect(eventLocation({ title: 'Taiwan Strait Crisis', description: 'Tensions threaten supply.' })).toBe('Taiwan, chip fabrication');
    expect(eventLocation({ title: 'Funding Surge', description: 'Investors want in.' })).toBeNull();
  });

  it('gives every category and a fallback a band', () => {
    for (const category of ['capability', 'safety', 'geopolitical', 'economic', 'lab_drama'] as const) {
      const look = categoryLook({ category });
      expect(look.label.length).toBeGreaterThan(0);
      expect(look.colour).toMatch(/^#/);
    }
    expect(categoryLook({}).label).toBe('Event');
  });
});
