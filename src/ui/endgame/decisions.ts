/**
 * The few decisions that mattered most, picked from the state and the interface's own history.
 * Fork choices (how a lab builds, automates and finishes), licences and their breaches, launch windows and
 * launches. Scored by how much each one could have changed the ending, then shown oldest first.
 */
import type { GameState } from '../../core/types.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { getBet } from '../../core/researchBets.js';
import { formatBand } from '../../core/risk.js';
import { launchResolutions } from '../launch/launchEvents.js';
import type { RaceHistory } from './history.js';
import { quarterLabel } from '../rail/railState.js';

export interface KeyDecision {
  turn: number;
  /** "2027 Q3" */
  when: string;
  title: string;
  detail: string;
  tone: 'good' | 'bad' | 'neutral';
  /** Which faction made it. */
  factionId: string;
  score: number;
}

const name = (state: GameState, id: string): string => state.factions[id]?.name ?? id;
const possessive = (state: GameState, id: string, playerId: string): string => (id === playerId ? 'Your' : `${name(state, id)}'s`);
const who = (state: GameState, id: string, playerId: string): string => (id === playerId ? 'You' : name(state, id));

export const keyDecisions = (state: GameState, playerId: string, history: RaceHistory, max = 4): KeyDecision[] => {
  const campaign = ensureCampaignState(state);
  const items: KeyDecision[] = [];
  const push = (turn: number, factionId: string, title: string, detail: string, tone: KeyDecision['tone'], score: number): void => {
    items.push({ turn, when: quarterLabel(Math.max(0, turn)), title, detail, tone, factionId, score });
  };

  // Launches: from the interface's record, or the log's last lines when the record is empty (a resumed save).
  const marks = history.launches.length
    ? history.launches
    : launchResolutions(state).map((r) => ({ turn: state.turn, labId: r.labId, outcome: r.outcome, band: null as { low: number; high: number } | null }));
  for (const mark of marks) {
    const band = mark.band ? `The band showing beforehand was ${formatBand(mark.band)}.` : 'There was no read on the band beforehand.';
    if (mark.outcome === 'success') {
      push(mark.turn, mark.labId, `${possessive(state, mark.labId, playerId)} launch held`, `${band} It decided the race.`, mark.labId === playerId ? 'good' : 'bad', 100);
    } else if (mark.outcome === 'contained') {
      push(mark.turn, mark.labId, `${possessive(state, mark.labId, playerId)} launch failed and was contained`, `${band} It cost capability, trust and capital, and the race went on.`, 'bad', 80);
    } else {
      push(mark.turn, mark.labId, `${possessive(state, mark.labId, playerId)} launch failed catastrophically`, `${band} Nobody won.`, 'bad', 100);
    }
  }

  // Windows announced by the player or by the winner.
  for (const w of history.windows) {
    const own = w.labId === playerId;
    const winner = w.labId === state.winnerId;
    if (!own && !winner) continue;
    push(w.turn, w.labId, `${who(state, w.labId, playerId)} announced a launch window`, `${own ? 'Your' : 'Their'} launch was set for ${quarterLabel(w.launchTurn)}, giving rivals two quarters to respond.`, 'neutral', own ? 60 : 55);
  }

  // Licences and breaches involving the player or the winners.
  const involved = new Set([playerId, state.winnerId, state.coWinnerId].filter(Boolean) as string[]);
  for (const a of campaign.agreements) {
    if (a.status === 'offered' || a.status === 'declined') continue;
    if (![a.proposerId, a.targetId].some((id) => involved.has(id))) continue;
    const lab = a.targetId;
    if (a.status === 'breached') {
      const offender = a.breachedBy ?? a.targetId;
      push(a.endTurn, offender, `${who(state, offender, playerId)} breached a ${a.kind.replace('_', ' ')}`, `The agreement between ${name(state, a.proposerId)} and ${name(state, a.targetId)} ended early, and trust between them took the damage.`, offender === playerId ? 'bad' : 'neutral', a.kind === 'license' ? 90 : 70);
    } else if (a.kind === 'license') {
      push(a.startTurn, a.proposerId, `${name(state, a.proposerId)} licensed ${who(state, lab, playerId) === 'You' ? 'you' : name(state, lab)}`, 'The licence gave compute and market access in return for an assurance floor, and made a governed transition possible.', 'good', 65);
    } else if (a.kind === 'deployment_pause') {
      push(a.startTurn, a.proposerId, `A deployment pause between ${name(state, a.proposerId)} and ${name(state, a.targetId)}`, 'Both sides held back for two quarters and gained assurance each quarter.', 'good', 50);
    }
  }

  // Fork choices: the player's, and the winner's when it was someone else.
  const forkOwners = new Set([playerId, state.winnerId].filter(Boolean) as string[]);
  for (const id of forkOwners) {
    for (const record of campaign.factions[id]?.publicResearch ?? []) {
      const bet = getBet(record.betId);
      if (!bet || bet.kind !== 'fork') continue;
      push(record.turn, id, `${who(state, id, playerId)} chose ${bet.name}`, `${bet.forkLabel ?? 'A fork in the research'}: ${bet.summary}`, 'neutral', id === playerId ? 58 : 52);
    }
  }

  // Highest score first, at most two of any kind of decision per faction, then oldest first.
  const chosen: KeyDecision[] = [];
  for (const item of [...items].sort((a, b) => b.score - a.score || a.turn - b.turn)) {
    if (chosen.length >= max) break;
    if (chosen.some((c) => c.title === item.title && c.turn === item.turn)) continue;
    if (chosen.filter((c) => c.factionId === item.factionId).length >= 3) continue;
    chosen.push(item);
  }
  return chosen.sort((a, b) => a.turn - b.turn || b.score - a.score);
};
