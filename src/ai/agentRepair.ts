import { recordAgentFailure, type AgentTier } from './agentStatus.js';

export type RepairValidation<T> = { ok: true; value: T } | { ok: false; message: string };

export type RepairOptions = {
  /** When set, a reply that stays invalid after the repair round-trip is recorded against this tier. */
  tier?: AgentTier;
  endpoint?: string;
};

/** The text sent back to the same agent session when its reply was rejected. */
export const buildRepairPrompt = (message: string): string =>
  [
    'Your previous reply was rejected by the game engine:',
    message,
    '',
    'Reply again with corrected JSON only, in the same shape as before. Do not apologise or explain.',
  ].join('\n');

/**
 * Ask the agent, validate the reply, and if the validator rejects it send the validation message back
 * to the same session exactly once and ask for corrected JSON.
 *
 * `call(repairPrompt?)` performs one round-trip. Called without an argument it sends the original request;
 * called with a repair prompt it must send that prompt to the same session (the clients keep the session
 * per game, so reusing the endpoint is enough). A `null` reply (agent unavailable, or no_llm) ends the
 * flow immediately: repairing only makes sense when the agent answered.
 *
 * Returns the validated value, or null when there was no usable reply after at most one repair.
 */
export const requestWithRepair = async <Raw, T>(
  call: (repairPrompt?: string) => Promise<Raw | null>,
  validate: (raw: Raw) => RepairValidation<T>,
  options: RepairOptions = {},
): Promise<T | null> => {
  const first = await call();
  if (first === null || first === undefined) return null;

  const firstCheck = validate(first);
  if (firstCheck.ok) return firstCheck.value;

  const second = await call(buildRepairPrompt(firstCheck.message));
  if (second === null || second === undefined) return null;

  const secondCheck = validate(second);
  if (secondCheck.ok) return secondCheck.value;

  if (options.tier) {
    recordAgentFailure(options.tier, options.endpoint ?? 'unknown', 'invalid', secondCheck.message);
  }
  return null;
};
