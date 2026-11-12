/**
 * The chief of staff (package GM2): the conversation that replaces the order interpreter. The player writes anything;
 * the reply restates the plan, says in words what it will likely cost and risk, and may ask one question. It is an
 * estimate, not the ruling. A posture change asked for in words, agreement offers and an announced launch come back as
 * structured side fields and are applied as before.
 */
import type { GameState, Posture } from '../core/types.js';
import { gmChiefOfStaff } from './gmClient.js';
import { requestWithRepair, type RepairValidation } from './agentRepair.js';
import { isAgentLlmDisabled } from './agentStatus.js';
import { AgentStepFailure } from './agentRetry.js';
import { validatePostureReply } from './llmDecision.js';
import { validateOffersReply, type AgreementOffer } from './agentOffers.js';
import { getActionIssue } from '../core/actionRules.js';
import { buildChiefOfStaffRequest } from './rulingPrompts.js';

export interface CosReply {
  plan: string;
  expectation: string;
  question?: string;
  posture?: Posture;
  offers?: AgreementOffer[];
  launch?: boolean;
}

export const CHIEF_OF_STAFF_FAILED = 'Your chief of staff did not answer. Retry, or advance: your orders still go to the gamemaster as written.';

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const validateCosReply = (raw: unknown, state: GameState, playerId: string): RepairValidation<CosReply> => {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!text(o.plan) || !text(o.expectation)) return { ok: false, message: 'Reply must be {"plan":"...","expectation":"...","question":"..."?,"posture":{...}?,"offers":[...]?,"launch":true?}. "plan" and "expectation" are required text.' };
  const posture = validatePostureReply(o);
  if (!posture.ok) return posture;
  const offers = validateOffersReply(o, state, playerId);
  if (!offers.ok) return offers;
  const reply: CosReply = { plan: text(o.plan), expectation: text(o.expectation) };
  if (text(o.question)) reply.question = text(o.question);
  if (posture.value) reply.posture = posture.value;
  if (offers.value.length) reply.offers = offers.value;
  if (o.launch === true) {
    const issue = getActionIssue(state, playerId, { actionId: 'deploy_agi', openness: 'open' }, state.turn + 1);
    if (issue) return { ok: false, message: `"launch" cannot be true: ${issue}` };
    reply.launch = true;
  }
  return { ok: true, value: reply };
};

/**
 * Ask the chief of staff about the orders written so far. Returns null only under `?no_llm=1`; throws
 * `AgentStepFailure` when no usable reply came back after one repair round-trip.
 */
export const askChiefOfStaff = async (state: GameState, playerId: string, messages: string[]): Promise<CosReply | null> => {
  if (isAgentLlmDisabled()) return null;
  const prompt = buildChiefOfStaffRequest(state, playerId, messages);
  const reply = await requestWithRepair<unknown, CosReply>(
    (repairPrompt) => gmChiefOfStaff(repairPrompt ?? prompt),
    (raw) => validateCosReply(raw, state, playerId),
    { tier: 'operational', endpoint: 'gm/chief-of-staff' },
  );
  if (!reply) throw new AgentStepFailure('The chief of staff did not deliver a usable reply.');
  return reply;
};
