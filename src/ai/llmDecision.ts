import type { GameState, Posture } from '../core/types.js';
import { agentLaunchDecision } from './agentClient.js';
import type { RepairValidation } from './agentRepair.js';
import { AgentInvalidReplyError, AgentUnavailableError, recordAgentFailure } from './agentStatus.js';
import { setPosture } from '../core/posture.js';
import type { AgreementOffer } from './agentOffers.js';
import { buildLaunchPrompt, launchQuestion } from './launchPrompt.js';
import { applyResearchChoices, type ResearchReply } from './researchChoices.js';

export type DecisionOutcome = {
  /** A valid compute posture the agent chose for this quarter (three integers summing to 100). Not yet clamped by inertia. */
  posture?: Posture;
  /**
   * Set when the lab could announce or launch and the strategic launch decision was asked. `launch: false` also
   * covers a failed call (after one retry): the lab does not launch this quarter.
   */
  launch?: { launch: boolean; reasoning: string; failed?: boolean };
  /** Bets the agent chose to start on idle tracks (validated; applied with `applyDecisionOutcome`). A track it left out stays idle. */
  research?: ResearchReply;
  /** Agreement offers the agent chose to make this quarter (validated like `proposeAgreement`). The turn flow proposes them and the targets' agents answer. */
  offers?: AgreementOffer[];
};

/**
 * Validate the optional `posture` of a decide reply: three integers, each 0-100, summing to 100. A missing
 * posture is fine (the posture stays as it is). The 30-point inertia limit is not a rejection:
 * `setPosture` cuts a larger move back to the limit.
 */
export const validatePostureReply = (raw: unknown): RepairValidation<Posture | null> => {
  const posture = raw && typeof raw === 'object' ? (raw as { posture?: unknown }).posture : undefined;
  if (posture === undefined || posture === null) return { ok: true, value: null };
  const shape = 'Reply "posture" must be {"capability":N,"safety":N,"products":N}: three integers that sum to 100.';
  if (typeof posture !== 'object' || Array.isArray(posture)) return { ok: false, message: shape };
  const p = posture as Record<string, unknown>;
  const keys = ['capability', 'safety', 'products'] as const;
  const values = keys.map((key) => p[key]);
  if (!values.every((v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100)) return { ok: false, message: shape };
  const sum = (values as number[]).reduce((a, b) => a + b, 0);
  if (sum !== 100) return { ok: false, message: `${shape} Yours sums to ${sum}.` };
  return { ok: true, value: { capability: p.capability as number, safety: p.safety as number, products: p.products as number } };
};

/** Apply what the agent chose besides actions: its compute posture (clamped to the inertia limit by `setPosture`) and its research bets (`chooseResearch`). */
export const applyDecisionOutcome = (state: GameState, factionId: string, outcome: DecisionOutcome): void => {
  if (outcome.posture && state.factions[factionId]) setPosture(state, factionId, outcome.posture);
  if (outcome.research) applyResearchChoices(state, factionId, outcome.research);
};

const LAUNCH_ATTEMPTS = 2;

/**
 * Strategic tier: ask the lab whether to announce or launch now. One retry; if the call still fails the lab
 * does not launch this quarter and the failure is recorded in agent status. Returns null when no question
 * applies.
 */
export const askLaunchDecision = async (
  state: GameState,
  factionId: string,
): Promise<NonNullable<DecisionOutcome['launch']> | null> => {
  const phase = launchQuestion(state, factionId);
  if (!phase) return null;
  const prompt = buildLaunchPrompt(state, factionId, phase);
  let lastError = 'no reply';
  for (let attempt = 1; attempt <= LAUNCH_ATTEMPTS; attempt += 1) {
    try {
      const decision = await agentLaunchDecision(factionId, prompt);
      if (decision === null) return null;
      return { launch: decision.launch, reasoning: decision.reasoning };
    } catch (error) {
      if (!(error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError)) throw error;
      lastError = error.message;
    }
  }
  recordAgentFailure('strategic', 'agents/launch-decision', 'unavailable', `No launch this quarter for ${factionId}: ${lastError}`);
  return { launch: false, reasoning: 'The launch decision could not be obtained, so the lab holds this quarter.', failed: true };
};
