/**
 * Faction intents (package GM2). With agents on, an AI faction's quarterly reply is
 * `{ intent, posture?, research?, offers? }`: a paragraph in its own voice plus the three structured choices that stay
 * as they were (validated as before). Launch decisions stay on the strategic-tier call (`askLaunchDecision`).
 */
import type { ActionChoice, GameState } from '../core/types.js';
import { agentIntent } from './agentClient.js';
import { requestWithRepair, type RepairValidation } from './agentRepair.js';
import { getAgentStatus, isAgentLlmDisabled } from './agentStatus.js';
import { AgentStepFailure } from './agentRetry.js';
import { askLaunchDecision, validatePostureReply, type DecisionOutcome } from './llmDecision.js';
import { validateOffersReply } from './agentOffers.js';
import { validateResearchReply } from './researchChoices.js';
import { buildIntentPrompt } from './rulingPrompts.js';

export const MAX_INTENT_CHARS = 1500;

/** What a faction says when it has no agent reply and the player chose to continue without it. */
export const NO_INTENT_TEXT = 'Nothing new this quarter. Ongoing research, projects and the economy continue.';

export interface FactionIntent {
  text: string;
  outcome: DecisionOutcome;
}

/** The text of an intent reply, or the reason it cannot be used. */
export const validateIntentText = (raw: unknown): RepairValidation<string> => {
  const intent = raw && typeof raw === 'object' ? (raw as { intent?: unknown }).intent : undefined;
  if (typeof intent !== 'string' || intent.trim().length < 8) return { ok: false, message: 'Reply must be {"intent":"<a short paragraph saying what you do this quarter and how>", ...}. "intent" is required.' };
  if (intent.length > MAX_INTENT_CHARS) return { ok: false, message: `"intent" is ${intent.length} characters; keep it under ${MAX_INTENT_CHARS}, a short paragraph.` };
  return { ok: true, value: intent.trim() };
};

/** Validate a whole intent reply: the text plus posture, research and offers as for a decide reply. */
export const validateIntentReply = (raw: unknown, state: GameState, factionId: string): RepairValidation<FactionIntent> => {
  const text = validateIntentText(raw);
  const posture = validatePostureReply(raw);
  const research = validateResearchReply(raw, state, factionId);
  const offers = validateOffersReply(raw, state, factionId);
  if (text.ok && posture.ok && research.ok && offers.ok) {
    const outcome: DecisionOutcome = {};
    if (posture.value) outcome.posture = posture.value;
    if (research.value) outcome.research = research.value;
    if (offers.value.length) outcome.offers = offers.value;
    return { ok: true, value: { text: text.value, outcome } };
  }
  const message = [!text.ok ? text.message : '', !posture.ok ? posture.message : '', !research.ok ? research.message : '', !offers.ok ? offers.message : ''].filter(Boolean).join('\n');
  return { ok: false, message };
};

/**
 * Ask one AI faction for its quarter: the launch question first (strategic tier, only when it can announce or launch),
 * then the intent. Throws `AgentStepFailure` when the agent did not deliver a usable intent (after the one repair
 * round-trip) so the turn flow can pause with Retry. Returns null only under `?no_llm=1`.
 */
export const collectFactionIntent = async (
  state: GameState,
  factionId: string,
  context: { playerCommsContext?: string } = {},
): Promise<FactionIntent | null> => {
  const launch = await askLaunchDecision(state, factionId);
  if (launch?.failed) throw new AgentStepFailure(`The launch decision could not be obtained (${getAgentStatus().strategic.lastFailureReason ?? 'no reply'}).`);
  const prompt = buildIntentPrompt(state, factionId, context);
  let lastRaw: unknown = null;
  const result = await requestWithRepair(
    async (repairPrompt) => {
      lastRaw = await agentIntent(factionId, repairPrompt ?? prompt);
      return lastRaw;
    },
    (raw) => validateIntentReply(raw, state, factionId),
  );
  let intent = result;
  if (!intent && lastRaw) {
    // The words were usable but a side field stayed invalid after repair: keep the words, drop the field.
    const text = validateIntentText(lastRaw);
    if (text.ok) {
      const posture = validatePostureReply(lastRaw);
      const research = validateResearchReply(lastRaw, state, factionId);
      const offers = validateOffersReply(lastRaw, state, factionId);
      const outcome: DecisionOutcome = {};
      if (posture.ok && posture.value) outcome.posture = posture.value;
      if (research.ok && research.value) outcome.research = research.value;
      if (offers.ok && offers.value.length) outcome.offers = offers.value;
      intent = { text: text.value, outcome };
    }
  }
  if (!intent) {
    if (isAgentLlmDisabled()) return null;
    throw new AgentStepFailure(`${state.factions[factionId]?.name ?? factionId} did not deliver a usable intent (${getAgentStatus().operational.lastFailureReason ?? 'no reply'}).`);
  }
  if (launch) intent.outcome.launch = launch;
  return intent;
};

/** The launch move a lab's own decision adds to the quarter. The gamemaster cannot rule on launching. */
export const launchChoiceFor = (intent: FactionIntent | null): ActionChoice[] =>
  intent?.outcome.launch?.launch ? [{ actionId: 'deploy_agi', openness: 'open' }] : [];
