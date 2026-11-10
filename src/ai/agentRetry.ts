/**
 * Pause-and-retry for agent calls in the player build (no silent substitutes).
 *
 * `runAgentStep` runs one agent call. If it fails it is tried once more automatically. If it still fails the
 * caller's `onWait` is awaited: that is the visible pause ("Waiting for <faction>'s reply") and resolves to
 * `retry` (one more attempt, then the pause shows again) or `skip` ("continue without them this quarter").
 * Nothing here substitutes scripted behaviour: a skipped step returns `skipped` and the caller decides what
 * "without them" means (for a faction's decision: no action this quarter).
 */
import { AgentInvalidReplyError, AgentUnavailableError, isAgentLlmDisabled } from './agentStatus.js';

export type WaitChoice = 'retry' | 'skip';

export type StepResult<T> =
  | { status: 'ok'; value: T; attempts: number }
  | { status: 'skipped'; reason: string; attempts: number };

export interface AgentStepOptions<T> {
  /** One round-trip. Must throw when the agent did not deliver (see `AgentStepFailure`). */
  attempt: () => Promise<T>;
  /** Automatic tries before the pause is shown. Default 2 (the first call plus one retry). */
  autoAttempts?: number;
  /** Shown when the automatic tries failed. Resolves when the player picks Retry or Continue without them. */
  onWait: (info: { reason: string; attempts: number }) => Promise<WaitChoice>;
  /** Called after each failed attempt (for status lines). */
  onFailure?: (reason: string, attempts: number) => void;
}

/** Thrown by agent-only code paths when the agent did not deliver a usable reply. */
export class AgentStepFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentStepFailure';
  }
}

/** True when agents are the only source of AI behaviour (everything except `?no_llm=1`). */
export const agentsEnabled = (): boolean => !isAgentLlmDisabled();

export const failureReason = (error: unknown): string => {
  if (error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError || error instanceof AgentStepFailure) return error.message;
  if (error instanceof Error) return error.message;
  return 'no reply';
};

/** Errors that mean "the agent did not deliver"; anything else is a bug and is rethrown. */
const isAgentFailure = (error: unknown): boolean =>
  error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError || error instanceof AgentStepFailure
  || (error instanceof Error && /timed out/i.test(error.message));

export const runAgentStep = async <T>(options: AgentStepOptions<T>): Promise<StepResult<T>> => {
  const autoAttempts = Math.max(1, options.autoAttempts ?? 2);
  let attempts = 0;
  let reason = 'no reply';
  const tryOnce = async (): Promise<{ ok: true; value: T } | { ok: false }> => {
    attempts += 1;
    try {
      return { ok: true, value: await options.attempt() };
    } catch (error) {
      if (!isAgentFailure(error)) throw error;
      reason = failureReason(error);
      options.onFailure?.(reason, attempts);
      return { ok: false };
    }
  };
  for (let i = 0; i < autoAttempts; i += 1) {
    const result = await tryOnce();
    if (result.ok) return { status: 'ok', value: result.value, attempts };
  }
  for (;;) {
    const choice = await options.onWait({ reason, attempts });
    if (choice === 'skip') return { status: 'skipped', reason, attempts };
    const result = await tryOnce();
    if (result.ok) return { status: 'ok', value: result.value, attempts };
  }
};
