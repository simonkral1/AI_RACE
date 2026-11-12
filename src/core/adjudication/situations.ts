/**
 * Situations: named ongoing circumstances the gamemaster opens, changes and closes ("Senate inquiry into Nexus").
 * They live in `campaign.situations` (persisted, defaulted for old saves). This file holds the bookkeeping; the
 * once-a-quarter tick that applies their effects is `tickSituations` in quarter.ts.
 */
import { BALANCE } from '../constants.js';
import { ensureCampaignState } from '../campaign.js';
import type { GameState } from '../types.js';
import type { Situation, SituationEffect } from './types.js';

export const getSituations = (state: GameState): Situation[] => ensureCampaignState(state).situations;
export const getOpenSituations = (state: GameState): Situation[] => getSituations(state).filter((s) => s.status === 'open');
export const getSituation = (state: GameState, id: string): Situation | undefined => getSituations(state).find((s) => s.id === id);

/** Everyone sees an "all" situation; otherwise the listed factions and the factions it is about do. */
export const canSee = (situation: Situation, factionId: string): boolean =>
  situation.visibleTo === 'all' || situation.visibleTo.includes(factionId) || situation.factions.includes(factionId);

/** Open situations a faction can know about (what an agent writing for that faction may be shown). */
export const situationsVisibleTo = (state: GameState, factionId: string): Situation[] =>
  getOpenSituations(state).filter((s) => canSee(s, factionId));

/** Who may read the log line for a situation: null means everyone. */
export const audienceOf = (situation: Situation): string[] | null =>
  situation.visibleTo === 'all' ? null : [...new Set([...situation.visibleTo, ...situation.factions])];

export function openSituation(state: GameState, e: Extract<SituationEffect, { action: 'open' }>): Situation {
  const situation: Situation = {
    id: e.situationId, title: e.title.trim(), description: e.description.trim(), factions: [...new Set(e.factions)],
    visibleTo: e.visibleTo === 'all' ? 'all' : [...new Set(e.visibleTo)], perQuarter: structuredClone(e.perQuarter),
    openedTurn: state.turn, endsTurn: e.endsTurn, status: 'open',
  };
  const list = getSituations(state);
  const index = list.findIndex((s) => s.id === situation.id);
  if (index >= 0) list[index] = situation; else list.push(situation);
  return situation;
}

export function updateSituation(state: GameState, e: Extract<SituationEffect, { action: 'update' }>): Situation | null {
  const s = getSituation(state, e.situationId);
  if (!s || s.status !== 'open') return null;
  if (e.title !== undefined) s.title = e.title.trim();
  if (e.description !== undefined) s.description = e.description.trim();
  if (e.factions !== undefined) s.factions = [...new Set(e.factions)];
  if (e.visibleTo !== undefined) s.visibleTo = e.visibleTo === 'all' ? 'all' : [...new Set(e.visibleTo)];
  if (e.perQuarter !== undefined) s.perQuarter = structuredClone(e.perQuarter);
  if (e.endsTurn !== undefined) s.endsTurn = e.endsTurn;
  return s;
}

export function closeSituation(state: GameState, id: string, note?: string): Situation | null {
  const s = getSituation(state, id);
  if (!s || s.status !== 'open') return null;
  s.status = 'closed';
  s.closedTurn = state.turn;
  if (note) s.closeNote = note;
  return s;
}

/** Forget situations that closed long ago, so the save stays small. */
export function pruneSituations(state: GameState): void {
  const campaign = ensureCampaignState(state);
  campaign.situations = campaign.situations.filter((s) => s.status === 'open' || (s.closedTurn ?? 0) > state.turn - BALANCE.adjudication.closedSituationQuarters);
}
