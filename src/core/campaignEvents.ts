/**
 * Campaign event orchestration.
 *
 * The data files describe events; this module owns the small amount of
 * persistent state needed to make event selection and multi-turn chains safe
 * across reloads. All fields are JSON serializable so GameState persistence can
 * store eventState without a custom replacer.
 */

import {
  EVENTS,
  type EventChoice,
  type EventDefinition,
} from '../data/events.js';
export type { EventChoice, EventDefinition } from '../data/events.js';
import {
  getEligibleEvents,
  type ExpandedEventDefinition,
} from '../data/eventsExpanded.js';
import { applyEventEffects } from './eventEffects.js';
import type { GameState } from './types.js';
import { computeGlobalSafety } from './stats.js';

export interface EventHistoryEntry {
  eventId: string;
  turn: number;
  factionId: string;
}

export type WhistleblowerBranch = 'audit' | 'disclose' | 'conceal';

export interface PendingCampaignChain {
  chainId: string;
  eventId: string;
  factionId: string;
  dueTurn: number;
  stage: number;
  branch: WhistleblowerBranch;
}

export interface EventCampaignState {
  history: EventHistoryEntry[];
  pendingChains: PendingCampaignChain[];
  /** Resolution keys prevent duplicate effects after a double click/reload. */
  appliedResolutions?: string[];
  pending?: Record<string, EventDefinition>;
}

type CampaignState = GameState & { eventState?: EventCampaignState };

const OPENING_EVENT_IDS = new Set([
  'the_race_begins',
  'intelligence_briefing',
  'first_board_meeting',
  'public_awareness_spike',
  'early_compute_race',
]);

const WHISTLEBLOWER_CHAIN_ID = 'whistleblower-accountability';

const ensureEventState = (state: CampaignState): EventCampaignState => {
  if (!state.eventState) {
    state.eventState = { history: [], pendingChains: [], appliedResolutions: [] };
  } else {
    state.eventState.history ??= [];
    state.eventState.pendingChains ??= [];
    state.eventState.appliedResolutions ??= [];
  }
  return state.eventState;
};

const toEventDefinition = (event: ExpandedEventDefinition): EventDefinition => ({
  id: event.id,
  title: event.title,
  description: event.description,
  weight: event.weight,
  category: event.category,
  cooldown: event.cooldown,
  conditions: event.conditions,
  ...(event.assetId ? { assetId: event.assetId } : {}),
  choices: event.choices,
});

const chainEvent = (stage: number, branch: WhistleblowerBranch): EventDefinition => {
  if (stage === 2) {
    const byBranch: Record<WhistleblowerBranch, EventDefinition> = {
      audit: {
        id: 'whistleblower_audit_review',
        title: 'Audit Findings',
        description: 'The independent audit has finished. Its findings are difficult to contain.',
        weight: 1,
        category: 'lab_drama',
        cooldown: 999,
        choices: [
          {
            id: 'publish_audit',
            label: 'Publish the findings',
            description: 'Accept scrutiny and give the safety team authority to act.',
            effects: [
              { kind: 'score', target: 'faction', key: 'safetyScore', delta: 8 },
              { kind: 'resource', target: 'faction', key: 'trust', delta: 6 },
              { kind: 'score', target: 'faction', key: 'capabilityScore', delta: -3 },
              { kind: 'globalSafety', delta: 2 },
            ],
          },
          {
            id: 'suppress_audit',
            label: 'Suppress the findings',
            description: 'Keep the audit private and retain control of the program.',
            effects: [
              { kind: 'resource', target: 'faction', key: 'trust', delta: -7 },
              { kind: 'stat', target: 'faction', key: 'opsec', delta: -4 },
              { kind: 'globalSafety', delta: -3 },
            ],
          },
        ],
      },
      disclose: {
        id: 'whistleblower_public_response',
        title: 'Public Response',
        description: 'The disclosure has changed the debate. Stakeholders now expect a concrete remedy.',
        weight: 1,
        category: 'lab_drama',
        cooldown: 999,
        choices: [
          {
            id: 'stand_by_disclosure',
            label: 'Stand by the disclosure',
            description: 'Invite outside reviewers and accept a short safety pause.',
            effects: [
              { kind: 'score', target: 'faction', key: 'safetyScore', delta: 7 },
              { kind: 'resource', target: 'faction', key: 'trust', delta: 8 },
              { kind: 'resource', target: 'faction', key: 'compute', delta: -6 },
              { kind: 'globalSafety', delta: 4 },
            ],
          },
          {
            id: 'limit_disclosure',
            label: 'Limit further disclosure',
            description: 'Keep the first statement intact while narrowing access to sensitive details.',
            effects: [
              { kind: 'resource', target: 'faction', key: 'influence', delta: 3 },
              { kind: 'stat', target: 'faction', key: 'opsec', delta: 3 },
              { kind: 'globalSafety', delta: 1 },
            ],
          },
        ],
      },
      conceal: {
        id: 'whistleblower_coverup_pressure',
        title: 'The Cover-up Tightens',
        description: 'A second source has evidence that the original concerns were concealed.',
        weight: 1,
        category: 'lab_drama',
        cooldown: 999,
        choices: [
          {
            id: 'confess_and_repair',
            label: 'Confess and repair',
            description: 'Admit what happened and fund an independent safety review.',
            effects: [
              { kind: 'score', target: 'faction', key: 'safetyScore', delta: 5 },
              { kind: 'resource', target: 'faction', key: 'trust', delta: -2 },
              { kind: 'resource', target: 'faction', key: 'capital', delta: -8 },
              { kind: 'globalSafety', delta: 2 },
            ],
          },
          {
            id: 'double_down',
            label: 'Double down',
            description: 'Deny the new evidence and press ahead before regulators intervene.',
            effects: [
              { kind: 'score', target: 'faction', key: 'capabilityScore', delta: 5 },
              { kind: 'score', target: 'faction', key: 'safetyScore', delta: -7 },
              { kind: 'resource', target: 'faction', key: 'trust', delta: -10 },
              { kind: 'globalSafety', delta: -5 },
            ],
          },
        ],
      },
    };
    return byBranch[branch];
  }

  const finalByBranch: Record<WhistleblowerBranch, EventDefinition> = {
    audit: {
      id: 'whistleblower_audit_outcome',
      title: 'Audit Outcome',
      description: 'The organization must now live with the precedent set by the audit.',
      weight: 1,
      category: 'lab_drama',
      cooldown: 999,
      choices: [
        {
          id: 'institutionalize_review',
          label: 'Institutionalize review',
          description: 'Make independent safety review a permanent part of deployment.',
          effects: [
            { kind: 'stat', target: 'faction', key: 'safetyCulture', delta: 8 },
            { kind: 'resource', target: 'faction', key: 'trust', delta: 5 },
            { kind: 'globalSafety', delta: 3 },
          ],
        },
        {
          id: 'return_to_business',
          label: 'Return to business',
          description: 'Treat the audit as a one-off and resume the old schedule.',
          effects: [
            { kind: 'score', target: 'faction', key: 'capabilityScore', delta: 5 },
            { kind: 'stat', target: 'faction', key: 'safetyCulture', delta: -4 },
          ],
        },
      ],
    },
    disclose: {
      id: 'whistleblower_disclosure_outcome',
      title: 'Disclosure Outcome',
      description: 'The field has judged your willingness to expose uncomfortable facts.',
      weight: 1,
      category: 'lab_drama',
      cooldown: 999,
      choices: [
        {
          id: 'lead_joint_standard',
          label: 'Lead a joint standard',
          description: 'Use the credibility gained to coordinate a stronger safety baseline.',
          effects: [
            { kind: 'resource', target: 'faction', key: 'influence', delta: 8 },
            { kind: 'score', target: 'faction', key: 'safetyScore', delta: 5 },
            { kind: 'globalSafety', delta: 4 },
          ],
        },
        {
          id: 'move_on_quietly',
          label: 'Move on quietly',
          description: 'Take the reputational win and return attention to capability work.',
          effects: [
            { kind: 'resource', target: 'faction', key: 'capital', delta: 5 },
            { kind: 'score', target: 'faction', key: 'capabilityScore', delta: 4 },
          ],
        },
      ],
    },
    conceal: {
      id: 'whistleblower_concealment_outcome',
      title: 'Concealment Outcome',
      description: 'The cover-up has reached its final test: repair the damage or accept the risk.',
      weight: 1,
      category: 'lab_drama',
      cooldown: 999,
      choices: [
        {
          id: 'submit_to_regulators',
          label: 'Submit to regulators',
          description: 'Hand over the evidence and accept external oversight.',
          effects: [
            { kind: 'resource', target: 'faction', key: 'capital', delta: -12 },
            { kind: 'score', target: 'faction', key: 'safetyScore', delta: 7 },
            { kind: 'globalSafety', delta: 3 },
          ],
        },
        {
          id: 'keep_hidden',
          label: 'Keep it hidden',
          description: 'Protect the program and gamble that no further evidence emerges.',
          effects: [
            { kind: 'resource', target: 'faction', key: 'trust', delta: -8 },
            { kind: 'score', target: 'faction', key: 'safetyScore', delta: -8 },
            { kind: 'globalSafety', delta: -4 },
          ],
        },
      ],
    },
  };
  return finalByBranch[branch];
};

const recordSelection = (campaign: EventCampaignState, eventId: string, turn: number, factionId: string): void => {
  const alreadyRecorded = campaign.history.some(
    (entry) => entry.eventId === eventId && entry.turn === turn && entry.factionId === factionId,
  );
  if (!alreadyRecorded) campaign.history.push({ eventId, turn, factionId });
};

const pendingEventFor = (campaign: EventCampaignState, state: GameState, factionId: string): EventDefinition | null => {
  const pending = campaign.pendingChains
    .filter((chain) => chain.factionId === factionId && chain.dueTurn <= state.turn)
    .sort((a, b) => a.dueTurn - b.dueTurn)[0];
  return pending ? chainEvent(pending.stage, pending.branch) : null;
};

const eventEligibleForFaction = (event: EventDefinition, state: GameState, factionId: string): boolean => {
  const faction = state.factions[factionId];
  if (!faction) return false;
  if (event.minTurn !== undefined && state.turn < event.minTurn) return false;
  if (event.maxTurn !== undefined && state.turn > event.maxTurn) return false;
  return true;
};

/** Select a campaign event and persist its selection in eventState. */
export const selectCampaignEvent = (
  state: GameState,
  factionId: string,
  rng: () => number,
): EventDefinition | null => {
  const campaign = ensureEventState(state as CampaignState);
  if (!state.factions[factionId]) return null;
  campaign.pending ??= {};
  if (campaign.pending[factionId]) return campaign.pending[factionId];

  const pending = pendingEventFor(campaign, state, factionId);
  if (pending) {
    recordSelection(campaign, pending.id, state.turn, factionId);
    campaign.pending[factionId] = pending;
    return pending;
  }

  if (rng() > 0.55) return null;

  const history = campaign.history;
  const expanded = getEligibleEvents(state, factionId, history)
    .filter((event) => event.id !== 'whistleblower' || state.factions[factionId].type === 'lab')
    .map(toEventDefinition);
  const opening = EVENTS.filter((event) =>
    OPENING_EVENT_IDS.has(event.id) && eventEligibleForFaction(event, state, factionId),
  ).filter((event) => {
    const last = history.filter((entry) => entry.eventId === event.id).at(-1);
    return !last || last.turn !== state.turn;
  });
  const eligible = [...expanded, ...opening];
  if (!eligible.length) return null;

  const totalWeight = eligible.reduce((sum, event) => sum + event.weight, 0);
  let roll = rng() * totalWeight;
  const selected = eligible.find((event) => {
    roll -= event.weight;
    return roll <= 0;
  }) ?? eligible[eligible.length - 1];
  recordSelection(campaign, selected.id, state.turn, factionId);
  campaign.pending[factionId] = selected;
  return selected;
};

const resolutionKey = (campaign: EventCampaignState, event: EventDefinition, factionId: string, turn: number): string => {
  const selected = campaign.history.filter(
    (entry) => entry.eventId === event.id && entry.factionId === factionId,
  ).at(-1);
  return `${factionId}:${event.id}:${selected?.turn ?? turn}`;
};

const queueNextWhistleblowerStage = (
  campaign: EventCampaignState,
  state: GameState,
  factionId: string,
  stage: number,
  branch: WhistleblowerBranch,
): void => {
  campaign.pendingChains.push({
    chainId: WHISTLEBLOWER_CHAIN_ID,
    eventId: chainEvent(stage, branch).id,
    factionId,
    dueTurn: state.turn + 1,
    stage,
    branch,
  });
};

/** Resolve one choice exactly once for the faction that owns the event. */
export const resolveCampaignEvent = (
  state: GameState,
  event: EventDefinition,
  choice: EventChoice | string,
  factionId: string,
): void => {
  const campaign = ensureEventState(state as CampaignState);
  if (!state.factions[factionId]) return;
  const selectedChoice = typeof choice === 'string'
    ? event.choices.find((candidate) => candidate.id === choice)
    : event.choices.find((candidate) => candidate.id === choice.id);
  if (!selectedChoice) return;

  const key = resolutionKey(campaign, event, factionId, state.turn);
  if (campaign.appliedResolutions?.includes(key)) return;
  campaign.appliedResolutions?.push(key);
  if (campaign.pending) delete campaign.pending[factionId];

  applyEventEffects(selectedChoice.effects, factionId, state);
  state.globalSafety = computeGlobalSafety(state);

  if (event.id === 'whistleblower') {
    const branch = selectedChoice.id as WhistleblowerBranch;
    if (branch === 'audit' || branch === 'disclose' || branch === 'conceal') {
      queueNextWhistleblowerStage(campaign, state, factionId, 2, branch);
    }
    return;
  }

  const pendingIndex = campaign.pendingChains.findIndex((chain) =>
    chain.factionId === factionId && chainEvent(chain.stage, chain.branch).id === event.id,
  );
  if (pendingIndex < 0) return;
  const pending = campaign.pendingChains[pendingIndex];
  campaign.pendingChains.splice(pendingIndex, 1);
  if (pending.stage === 2) {
    queueNextWhistleblowerStage(campaign, state, factionId, 3, pending.branch);
  }
};

export const WHISTLEBLOWER_CHAIN = WHISTLEBLOWER_CHAIN_ID;
