/**
 * Agreement offers from the player are decided by the other faction's agent, never by a script.
 *
 * `requestAgreementConsent` sends the consent endpoint (`agents/respond`) the written terms, the faction's own
 * situation and the conversation so far. The reply is `{ accept, reply }`: the caller forms the agreement only on
 * accept and shows `reply` (a sentence or two in the faction's voice) in the thread. A missing or unusable reply
 * throws `AgentStepFailure`; the caller shows the failure inline with Retry. The scripted rule
 * (`shouldAcceptAgreement`) is not consulted here; it remains for `?no_llm=1` and the simulator.
 *
 * Nothing here reads the hidden launch risk: a lab sees only its own band, others' bands as the observer would.
 */
import { AGREEMENT_LABELS, AGREEMENT_TERMS, activeAgreements, agreementDuration, bilateralTrust, type Agreement } from '../core/campaign.js';
import { getObservedFaction } from '../core/intelligence.js';
import type { GameState } from '../core/types.js';
import { agentRespond } from './agentClient.js';
import { ownRiskSection, windowSection } from './agentContext.js';
import { AgentStepFailure } from './agentRetry.js';
import { getAgentStatus } from './agentStatus.js';

export type ConversationLine = { role: 'user' | 'assistant'; content: string };

export type AgreementConsent = { accept: boolean; reply: string };

const round1 = (value: number): number => Math.round(value * 10) / 10;
const tensionKey = (a: string, b: string): string => [a, b].sort().join(':');

/** The text sent to the deciding faction's agent. Exported for tests. */
export const buildAgreementConsentPrompt = (
  state: GameState,
  agreement: Pick<Agreement, 'proposerId' | 'targetId' | 'kind'>,
  conversation: ConversationLine[],
): string => {
  const proposer = state.factions[agreement.proposerId];
  const target = state.factions[agreement.targetId];
  const observed = getObservedFaction(state, agreement.targetId, agreement.proposerId);
  return JSON.stringify({
    proposal: {
      from: { id: proposer.id, name: proposer.name, type: proposer.type },
      kind: agreement.kind,
      label: AGREEMENT_LABELS[agreement.kind],
      writtenTerms: AGREEMENT_TERMS[agreement.kind],
      durationQuarters: agreementDuration(agreement.kind),
      note: 'The terms are exactly as written; nothing is negotiable in this message. Accepting puts them in force this quarter; declining ends the offer.',
    },
    yourSituation: {
      you: { id: target.id, name: target.name, type: target.type },
      turn: { year: state.year, quarter: state.quarter, index: state.turn },
      capital: round1(target.resources.capital),
      compute: round1(target.resources.compute),
      influence: round1(target.resources.influence),
      trust: round1(target.resources.trust),
      assurance: round1(target.safetyScore),
      capability: round1(target.capabilityScore),
      globalSafety: round1(state.globalSafety),
      bilateralTrustWithProposer: round1(bilateralTrust(state, agreement.proposerId, agreement.targetId)),
      tensionWithProposer: round1(state.tensions.get(tensionKey(agreement.proposerId, agreement.targetId)) ?? 0),
      alliedWithProposer: (state.alliances.get(agreement.proposerId) ?? []).includes(agreement.targetId) || (state.alliances.get(agreement.targetId) ?? []).includes(agreement.proposerId),
      yourActiveAgreements: activeAgreements(state, agreement.targetId).map((a) => ({ kind: a.kind, with: a.proposerId === agreement.targetId ? a.targetId : a.proposerId, endsTurn: a.endTurn })),
      ...(target.type === 'lab' ? { yourLaunchRisk: ownRiskSection(state, agreement.targetId) } : {}),
      deploymentWindows: windowSection(state, agreement.targetId).openWindows,
      whatYouKnowOfThem: observed,
    },
    conversationSoFar: conversation.slice(-10).map((line) => ({ speaker: line.role === 'user' ? proposer.name : target.name, said: line.content })),
    instruction: 'Decide strictly by your faction\'s incentives and history whether to accept these written terms. Return JSON {"accept": true|false, "reply": "..."} where reply is one or two sentences in your own voice that the other side will read; if you decline, say why in character.',
  });
};

/** Ask the target's agent. Throws `AgentStepFailure` when the agent did not deliver a usable answer. */
export const requestAgreementConsent = async (
  state: GameState,
  agreement: Pick<Agreement, 'proposerId' | 'targetId' | 'kind'>,
  conversation: ConversationLine[],
): Promise<AgreementConsent> => {
  const target = state.factions[agreement.targetId];
  if (!target || !state.factions[agreement.proposerId]) throw new AgentStepFailure('The offer could not be delivered.');
  const output = await agentRespond(agreement.targetId, buildAgreementConsentPrompt(state, agreement, conversation));
  if (!output || typeof output.accept !== 'boolean') {
    throw new AgentStepFailure(`${target.name} did not answer the offer (${getAgentStatus().operational.lastFailureReason ?? 'no usable reply'}).`);
  }
  const reply = String(output.reply ?? '').replace(/\s+/g, ' ').trim();
  if (!reply) throw new AgentStepFailure(`${target.name} answered without a reply.`);
  return { accept: output.accept, reply };
};
