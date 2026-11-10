/**
 * Brief model: last quarter in three parts. Pure function of game state and the action review items the
 * turn flow leaves behind, so the Brief component only draws and the logic can be tested.
 */
import type { GameState, ResearchTrack } from '../../core/types.js';
import { AGREEMENT_LABELS, ensureCampaignState } from '../../core/campaign.js';
import { formatBand, getObservedLaunchRisk } from '../../core/risk.js';
import { getResearchForecast } from '../../core/forecast.js';
import { labsWithOpenWindow } from '../../core/actionRules.js';
import type { ActionReviewItem } from '../components/ActionReviewModal.js';
import { quarterLabel } from './railState.js';

export interface BriefMove {
  title: string;
  openness: 'open' | 'secret';
  targetName?: string;
  /** Actual effects from the engine, e.g. "+4 capital". */
  effects: string[];
  /** The order did not execute; `effects` then holds the reason. */
  failed: boolean;
}

export interface BriefRivalGroup {
  factionId: string;
  name: string;
  lines: string[];
}

export type DecisionKind = 'offer' | 'safety' | 'window' | 'launch' | 'research';

export interface BriefDecision {
  id: string;
  kind: DecisionKind;
  title: string;
  detail: string;
  /** Where the button takes you. */
  go: { label: string; to: 'talk' | 'orders' | 'standing' | 'research'; contactId?: string; prefill?: string };
}

export interface BriefModel {
  /** Quarter that just resolved, or null before the first advance. */
  resolved: string | null;
  moves: BriefMove[];
  rivals: BriefRivalGroup[];
  decisions: BriefDecision[];
}

const stripAgentError = (text: string): string => text.replace(/^\[AI Error\]\s*/i, '');

/** First useful sentence of a review's evaluation: the factual line, not the analyst's commentary. */
export const factualLine = (item: ActionReviewItem): string => {
  const first = item.evaluation
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? '';
  const cleaned = stripAgentError(first.replace(/^This turn:\s*/i, ''));
  if (!cleaned || item.source === 'error') return `${item.actorName} ${item.visibility === 'public' ? 'publicly ran' : 'ran'} ${item.actionName}.`;
  return cleaned;
};

/** The group header already names the faction, so a line starts at the verb: "Publicly executed Safety Sprint." */
const withoutActor = (line: string, name: string): string => {
  if (!line.startsWith(`${name} `)) return line;
  const rest = line.slice(name.length + 1);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
};

export const buildBrief = (
  state: GameState,
  playerId: string,
  items: ActionReviewItem[],
  pendingChoices: ResearchTrack[] = [],
): BriefModel => {
  const player = state.factions[playerId];
  const campaign = ensureCampaignState(state);
  const mine = items.filter((item) => item.actorName === player?.name);
  const theirs = items.filter((item) => item.actorName !== player?.name);

  const moves: BriefMove[] = mine.map((item) => {
    const failed = item.effects.some((effect) => effect.startsWith('Not executed'));
    return {
      title: item.actionName.split(' → ')[0],
      openness: item.openness,
      targetName: item.targetName,
      effects: item.effects.filter((effect) => !/channel/i.test(effect)).slice(0, 5),
      failed,
    };
  });

  const groups = new Map<string, BriefRivalGroup>();
  for (const item of theirs) {
    const faction = Object.values(state.factions).find((f) => f.name === item.actorName);
    if (!faction) continue;
    const group = groups.get(faction.id) ?? { factionId: faction.id, name: faction.name, lines: [] };
    group.lines.push(withoutActor(factualLine(item), faction.name));
    groups.set(faction.id, group);
  }

  const decisions: BriefDecision[] = [];

  for (const offer of campaign.agreements.filter((a) => a.status === 'offered' && a.targetId === playerId)) {
    const from = state.factions[offer.proposerId];
    decisions.push({
      id: `offer-${offer.id}`,
      kind: 'offer',
      title: `${from?.name ?? 'A faction'} offers a ${AGREEMENT_LABELS[offer.kind].toLowerCase()}`,
      detail: 'Terms are in your conversation. Accept or decline before the offer lapses.',
      go: { label: 'Read the offer', to: 'talk', contactId: offer.proposerId },
    });
  }

  const own = campaign.factions[playerId];
  if (own && own.safety.stage !== 'stable') {
    const stage = own.safety.stage;
    decisions.push({
      id: 'safety',
      kind: 'safety',
      title: stage === 'warning' ? 'Safety warning' : stage === 'incident' ? 'Safety incident' : 'Safety crisis',
      detail: `Your safety deficit is ${Math.round(own.safety.debt)}. ${stage === 'warning' ? 'Act before it becomes an incident.' : 'It is costing you every quarter until you fix it.'}`,
      go: { label: 'Order a fix', to: 'orders', prefill: 'Investigate the safety warning and fix what is causing it.' },
    });
  }

  for (const labId of labsWithOpenWindow(state)) {
    const lab = state.factions[labId];
    const window = campaign.factions[labId].deployment;
    const left = window ? Math.max(0, window.launchTurn - state.turn) : 0;
    if (labId === playerId) {
      decisions.push({
        id: `window-${labId}`,
        kind: 'launch',
        title: 'Your launch window is open',
        detail: `Launch in ${left} quarter${left === 1 ? '' : 's'}. Withdraw it from Standing if your assurance is not where you want it.`,
        go: { label: 'Open Standing', to: 'standing' },
      });
      continue;
    }
    const band = getObservedLaunchRisk(state, playerId, labId);
    decisions.push({
      id: `window-${labId}`,
      kind: 'window',
      title: `${lab.name} has announced a launch`,
      detail: `Launch in ${left} quarter${left === 1 ? '' : 's'}. ${band ? `Their risk looks like ${formatBand(band)}.` : 'You have no read on their risk.'}`,
      go: { label: 'Talk to them', to: 'talk', contactId: labId },
    });
  }

  if (pendingChoices.length) {
    decisions.push({
      id: 'research-choice',
      kind: 'research',
      title: pendingChoices.length === 2 ? 'Both research lanes need a decision' : `The ${pendingChoices[0]} lane needs a decision`,
      detail: 'Research points are accumulating with nothing to spend them on.',
      go: { label: 'Choose research', to: 'research' },
    });
  } else if (player) {
    const forecast = getResearchForecast(state, playerId);
    for (const track of ['capability', 'safety'] as ResearchTrack[]) {
      const f = forecast[track];
      if (!f.targetId && f.pool >= 20) {
        decisions.push({
          id: `idle-${track}`,
          kind: 'research',
          title: `The ${track} track is idle`,
          detail: `${Math.round(f.pool)} research points are waiting and nothing is queued.`,
          go: { label: 'Open research', to: 'research' },
        });
      }
    }
  }

  return {
    resolved: state.turn > 0 ? quarterLabel(state.turn - 1) : null,
    moves,
    rivals: [...groups.values()],
    decisions,
  };
};

/** Brief text that came from an agent: never show a raw error marker, and keep it to a few sentences. */
export const briefNarrativeText = (raw: string, sentences = 3): string => {
  const text = raw.trim();
  if (!text || /^\[AI Error\]/i.test(text)) return '';
  const parts = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [text];
  return parts.slice(0, sentences).join('').trim();
};
