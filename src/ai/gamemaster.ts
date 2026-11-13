import { GameState } from '../core/types.js';
import { EventDefinition, EventChoice } from '../data/events.js';
import {
  gmExplain,
  gmAdvice,
  gmNarrateEvent,
  gmSummary,
  gmAsk,
  gmOpening,
  gmIntroduceEvent,
} from './gmClient.js';
import { extractJsonSnippet } from './llmParsing.js';
import { AgentStepFailure } from './agentRetry.js';
import { getObservedFaction } from '../core/intelligence.js';

const DEFAULT_GAMEMASTER_TIMEOUT_MS = 60_000;

/**
 * Gamemaster AI - Interactive narrator and advisor for AGI Race
 *
 * Provides:
 * - Mechanic explanations
 * - Strategic advice
 * - Event narration
 * - Game summaries
 * - History tracking
 */

export type GameEvent = {
  turn: number;
  type: 'event_resolved' | 'directive' | 'turn_advanced' | 'agi_deployed' | 'catastrophe';
  eventId?: string;
  choiceId?: string;
  factionId?: string;
  directive?: string;
  summary?: string;
};

export type PersonalityConfig = {
  tone: 'neutral' | 'ominous' | 'encouraging' | 'dramatic';
  verbosity: 'brief' | 'moderate' | 'verbose';
  riskEmphasis: 'low' | 'medium' | 'high';
};

export type ActionReviewRequest = {
  turn: number;
  year: number;
  quarter: number;
  actorName: string;
  actorId: string;
  isPlayer: boolean;
  actionName: string;
  openness: 'open' | 'secret';
  visibility: 'public' | 'private';
  targetName?: string;
  playerDirective?: string;
  netDeltas?: {
    capability: number;
    safety: number;
    trust: number;
    compute: number;
    capital: number;
    globalSafety: number;
  };
  attributeChecks?: Array<{
    label: string;
    value: number;
    delta?: number;
  }>;
  turnLog: string[];
};

export type GamemasterConfig = {
  personality?: Partial<PersonalityConfig>;
  maxHistorySize?: number;
  /** Always on: the analyst agent is the only source and a failed call throws `AgentStepFailure`. Kept so `appState.ts` still compiles. */
  agentsOnly?: boolean;
};

export interface Gamemaster {
  explainMechanics(topic: string): Promise<string>;
  getStrategicAdvice(state: GameState, factionId?: string): Promise<string>;
  narrateEvent(event: EventDefinition, choice: EventChoice): Promise<string>;
  getGameSummary(state: GameState, factionId?: string): Promise<string>;
  askQuestion(question: string, state: GameState, factionId?: string): Promise<string>;
  /** Generate an analytical opening briefing when the game starts */
  generateOpeningNarration(state: GameState, factionId: string): Promise<string>;
  /** Introduce an event before the player makes a choice — GM sets the scene */
  introduceEvent(event: EventDefinition, state: GameState, factionId: string): Promise<string>;
  recordEvent(event: GameEvent): void;
  recordDirective(turn: number, factionId: string, directive: string): void;
  getHistory(): GameEvent[];
  clearHistory(): void;
}

// Default personality
const DEFAULT_PERSONALITY: PersonalityConfig = {
  tone: 'neutral',
  verbosity: 'moderate',
  riskEmphasis: 'medium',
};

const MAX_HISTORY_SIZE = 100;

type GmTextKind = 'mechanic' | 'advice' | 'event' | 'summary' | 'question' | 'opening' | 'turn' | 'eventIntro';

type TextOutputConfig = {
  kind: GmTextKind;
  maxWords: number;
  maxSentences: number;
  requireActionable?: boolean;
};

type SanitizeOptions = {
  jsonOnly?: boolean;
};

export const GM_UNAVAILABLE_TEXT = 'The analyst could not answer. Check that the agent server is running, then retry.';
export const isGmUnavailableText = (text: string | null | undefined): boolean => !text || text === GM_UNAVAILABLE_TEXT;
const UNAVAILABLE_RESPONSE = GM_UNAVAILABLE_TEXT;

const LEAK_PATTERNS: RegExp[] = [
  /\bthe user\b/i,
  /\bthe player\b/i,
  /\bi need to\b/i,
  /\bneed to\b/i,
  /\bi should\b/i,
  /\blet me\b/i,
  /\blet'?s see\b/i,
  /\blet me think\b/i,
  /\bi have to\b/i,
  /\bmy response\b/i,
  /\bmy personality\b/i,
  /\bkeep (?:it|this) under\b/i,
  /\bunder \d+\s*words?\b/i,
  /\bprompt\b/i,
  /\binstruction(?:s)?\b/i,
  /\blooking at the draft\b/i,
  /\bthe original response\b/i,
  /\boriginal response\b/i,
  /\brewrite this draft\b/i,
  /\bthe json shows\b/i,
  /\bjson shows\b/i,
  /\bcheck (?:the )?(?:current )?game state\b/i,
  /\bthe game state shows\b/i,
  /\bthe current state shows\b/i,
  /\bcurrent state shows\b/i,
  /\bword count\b/i,
  /\bverbosity\b/i,
  /\brisk emphasis\b/i,
  /\bthen mention\b/i,
  /\bmention that\b/i,
  /\bemphasize\b/i,
  /\blooking at\b/i,
  /\bmaybe (?:say|mention)\b/i,
  /\bmaybe point out\b/i,
  /\bso maybe\b/i,
  /\bmaybe:\s*["']/i,
  /\bthat'?s a basic (?:math|question)\b/i,
  /\bsimple math question\b/i,
  /\bthe answer (?:has to|should)\b/i,
  /\banswer must be\b/i,
  /\bshould tie into\b/i,
  /\bcheck the rules\b/i,
  /\bjust the answer\b/i,
  /\bfirst,\s*the answer is\b/i,
  /\bshould be straightforward\b/i,
  /\bthe question itself\b/i,
  /\bsource text\b/i,
  /\bexample response\b/i,
  /\bhow to phrase\b/i,
  /\bpersonality is\b/i,
  /\bgame(?:'s)? personality\b/i,
  /\blike,\s*["']/i,
  /\bit'?s probably\b/i,
  /\bhmm\b/i,
  /\bhere'?s a draft\b/i,
  /\bmaybe something like\b/i,
  /\bshould i\b/i,
  /\bfirst,\s*define\b/i,
  /\bfirst,\s*check\b/i,
  /\bkey points\b/i,
  /\bwait,\s*the\b/i,
  /\b[a-z]{2,}_[a-z0-9_]{2,}\b/,
  /\b(?:capabilityScore|safetyScore|globalSafety|turnLog|factionId|targetFactionId|canDeployAgi)\b/i,
];

const STATE_DUMP_PATTERNS: RegExp[] = [
  /\b(?:the\s+)?year is\b/i,
  /\bturn\s*\d+\b/i,
  /\bthe factions\b/i,
  /\bglobal safety is\b/i,
  /\blooking at (?:their|the) resources\b/i,
  /\bnone can deploy agi yet\b/i,
  /\bq[1-4]\b/i,
];

const ANSWER_KEYS = ['answer', 'text', 'response', 'narrative', 'message'] as const;
const ADVICE_ACTION_PATTERNS: RegExp[] = [
  /\bshould\b/i,
  /\bfocus on\b/i,
  /\bprioriti[sz]e\b/i,
  /\bconsider\b/i,
  /\bavoid\b/i,
  /\binvest\b/i,
  /\bbuild\b/i,
  /\bshift\b/i,
  /\bwarning\b/i,
  /\brisk\b/i,
  /\bcatastroph(?:e|ic)\b/i,
];

const normalizeWhitespace = (text: string): string => text.replace(/\s+/g, ' ').trim();

const splitIntoSentences = (text: string): string[] => {
  const normalized = normalizeWhitespace(text);
  if (!normalized) return [];
  const chunks = normalized.split(/(?<=[.!?])\s+(?=[A-Z0-9"'`])/);
  return chunks.map((chunk) => chunk.trim()).filter(Boolean);
};

const sentenceLooksLeaky = (sentence: string): boolean => {
  const trimmed = sentence.trim();
  if (!trimmed) return true;
  return LEAK_PATTERNS.some((pattern) => pattern.test(trimmed));
};

const looksLikeStateDump = (text: string): boolean => {
  const hits = STATE_DUMP_PATTERNS.reduce((count, pattern) => count + (pattern.test(text) ? 1 : 0), 0);
  return hits >= 2;
};

const withWordLimit = (text: string, maxWords: number): string => {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text;
  return `${words.slice(0, maxWords).join(' ')}.`;
};

const normalizeOutputPunctuation = (text: string): string => {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

const isLowInformation = (text: string): boolean => {
  const normalized = normalizeWhitespace(text).toLowerCase();
  if (!normalized) return true;
  if (normalized === 'text.' || normalized === 'text') return true;
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length <= 2) {
    if (/^\d+(?:\.\d+)?[.!?]?$/.test(normalized)) return false;
    return true;
  }
  return false;
};

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, timeoutMs);

    promise
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      });
  });

const pickAnswerField = (value: unknown): string | null => {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;

  for (const key of ANSWER_KEYS) {
    const candidate = obj[key];
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate;
    }
  }

  if (obj.output && typeof obj.output === 'object') {
    return pickAnswerField(obj.output);
  }

  return null;
};

const extractCandidateText = (raw: string, options?: SanitizeOptions): string | null => {
  const jsonOnly = options?.jsonOnly ?? false;
  const jsonSnippet = extractJsonSnippet(raw, 'object');
  if (jsonSnippet) {
    try {
      const parsed = JSON.parse(jsonSnippet);
      const answer = pickAnswerField(parsed);
      if (answer) return answer;
    } catch {
      // Fall through to raw text path
    }
  }
  return jsonOnly ? null : raw;
};

const sanitizePlayerFacingText = (
  raw: string,
  config: TextOutputConfig,
  options?: SanitizeOptions,
): string | null => {
  const candidate = extractCandidateText(raw, options);
  if (!candidate) return null;

  const normalized = normalizeWhitespace(candidate).replace(/^["'`]+|["'`]+$/g, '');
  if (!normalized) return null;

  const sentences = splitIntoSentences(normalized);
  if (!sentences.length) return null;

  const filtered = sentences.filter((sentence) => !sentenceLooksLeaky(sentence));
  const removedCount = sentences.length - filtered.length;
  if (removedCount > 0 && filtered.length <= Math.floor(sentences.length / 2)) {
    const salvage = normalizeWhitespace(filtered.join(' '));
    const salvageWords = salvage.split(/\s+/).filter(Boolean).length;
    if (!salvage || salvageWords < 10 || looksLikeStateDump(salvage)) return null;
  }
  const selected = (filtered.length > 0 ? filtered : sentences).slice(0, config.maxSentences);
  if (!selected.length) return null;

  const merged = normalizeWhitespace(selected.join(' '));
  if (!merged) return null;
  if (LEAK_PATTERNS.some((pattern) => pattern.test(merged))) return null;
  if ((config.kind === 'advice' || config.kind === 'question') && looksLikeStateDump(merged)) return null;
  if (config.kind === 'advice' && !ADVICE_ACTION_PATTERNS.some((pattern) => pattern.test(merged))) return null;
  if (config.requireActionable && !ADVICE_ACTION_PATTERNS.some((pattern) => pattern.test(merged))) return null;

  const limited = withWordLimit(merged, config.maxWords);
  if (!/[A-Za-z]/.test(limited)) return null;
  if (isLowInformation(limited)) return null;
  return normalizeOutputPunctuation(limited);
};

const buildJsonAnswerInstruction = (maxWords: number): string =>
  [
    'Return JSON only in this exact shape:',
    '{"answer":"<player-facing response>"}',
    'Rules:',
    '- The answer must be final player-facing text, not analysis.',
    '- Answer directly; do not describe your process or how you derived the answer.',
    '- Do not mention prompts, instructions, word limits, or internal reasoning.',
    `- Keep the answer under ${maxWords} words.`,
  ].join('\n');

// All player-facing advice uses the same information boundary as the dossier.
const formatStateForPrompt = (state: GameState, factionId?: string): string => {
  const factions = Object.values(state.factions).map(faction => ({
    id: faction.id,
    name: faction.name,
    type: faction.type,
    intelligence: getObservedFaction(state, factionId ?? 'public-observer', faction.id),
    publicTrust: Math.round(faction.resources.trust),
  }));
  const focus = factionId ? state.factions[factionId] : null;
  return JSON.stringify({
    year: state.year, quarter: state.quarter, turn: state.turn,
    globalSafety: state.globalSafety, gameOver: state.gameOver,
    winnerId: state.winnerId ?? null,
    factions,
    focusFaction: focus ? {
      id: focus.id, name: focus.name, resources: focus.resources,
      research: focus.research, researchTarget: focus.researchTarget,
      safetyCulture: focus.safetyCulture, opsec: focus.opsec,
      commitments: state.campaign?.factions[focus.id],
    } : null,
    informationRule: 'Use only the supplied observations. Unverified values are unknown; ranges are estimates. Do not infer secret actions or research goals.',
  }, null, 2);
};

const formatCompactStateForPrompt = formatStateForPrompt;

// Create the gamemaster instance
// Note: config.personality is accepted for API compatibility but personality now lives
// in the server-side GM system prompt (server/agentServer.ts GM_SYSTEM_PROMPT).
export const createGamemaster = (config?: GamemasterConfig): Gamemaster => {
  const maxHistorySize = config?.maxHistorySize ?? MAX_HISTORY_SIZE;
  const history: GameEvent[] = [];

  /** Call a GM endpoint and run the result through sanitization. Throws `AgentStepFailure` when nothing usable comes back. */
  const callForTextViaGm = async (
    gmFn: (prompt: string) => Promise<string | null>,
    prompt: string,
    outputConfig: TextOutputConfig,
  ): Promise<string> => {
    try {
      const raw = await withTimeout(
        gmFn(prompt),
        DEFAULT_GAMEMASTER_TIMEOUT_MS,
        null,
      );
      if (!raw) throw new AgentStepFailure('The analyst did not answer.');
      const sanitized = sanitizePlayerFacingText(raw, outputConfig);
      if (sanitized) return sanitized;
      throw new AgentStepFailure('The analyst reply was unusable.');
    } catch (error) {
      if (error instanceof AgentStepFailure) throw error;
      throw new AgentStepFailure('The analyst did not answer.');
    }
  };

  const explainMechanics = async (topic: string): Promise<string> => {
    const outputConfig: TextOutputConfig = { kind: 'mechanic', maxWords: 80, maxSentences: 4 };
    const prompt = `Explain this game mechanic briefly (2-3 sentences): "${topic}"\n\n${buildJsonAnswerInstruction(outputConfig.maxWords)}`;
    return callForTextViaGm(gmExplain, prompt, outputConfig);
  };

  const getStrategicAdvice = async (state: GameState, factionId?: string): Promise<string> => {
    const outputConfig: TextOutputConfig = { kind: 'advice', maxWords: 60, maxSentences: 3, requireActionable: true };
    const stateJson = formatCompactStateForPrompt(state, factionId);
    const prompt = `Game state: ${stateJson}\n\nGive 1-2 sentences of strategic advice for ${factionId ? `faction "${factionId}"` : 'the player'}. Be direct and actionable.\n\n${buildJsonAnswerInstruction(outputConfig.maxWords)}`;
    return callForTextViaGm(
      gmAdvice,
      prompt,
      outputConfig);
  };

  const narrateEvent = async (event: EventDefinition, choice: EventChoice): Promise<string> => {
    const outputConfig: TextOutputConfig = { kind: 'event', maxWords: 90, maxSentences: 5 };
    const prompt = `Event: ${event.title}
Description: ${event.description}
Player choice: ${choice.label}
Choice details: ${choice.description}

Provide an immediate consequence brief in 2-4 analytical sentences. Focus on impact, risk, and momentum changes.

${buildJsonAnswerInstruction(outputConfig.maxWords)}`;
    return callForTextViaGm(
      gmNarrateEvent,
      prompt,
      outputConfig);
  };

  const getGameSummary = async (state: GameState, factionId?: string): Promise<string> => {
    const outputConfig: TextOutputConfig = { kind: 'summary', maxWords: 100, maxSentences: 5 };
    const stateJson = formatCompactStateForPrompt(state, factionId);
    const recentHistory = history.slice(-10);
    const prompt = `Current game state:
${stateJson}

Recent history:
${JSON.stringify(recentHistory, null, 2)}

Summarize the current state of the AGI race for the player.

${buildJsonAnswerInstruction(outputConfig.maxWords)}`;
    return callForTextViaGm(gmSummary, prompt, outputConfig);
  };

  const askQuestion = async (question: string, state: GameState, factionId?: string): Promise<string> => {
    const outputConfig: TextOutputConfig = { kind: 'question', maxWords: 80, maxSentences: 4 };
    const stateJson = formatCompactStateForPrompt(state, factionId);
    const prompt = `Game state: ${stateJson}

Player asks: "${question}"

Answer briefly (2-3 sentences).`;
    return callForTextViaGm(gmAsk, prompt, outputConfig);
  };

  const generateOpeningNarration = async (state: GameState, factionId: string): Promise<string> => {
    const faction = state.factions[factionId];
    if (!faction) return UNAVAILABLE_RESPONSE;

    const outputConfig: TextOutputConfig = { kind: 'opening', maxWords: 120, maxSentences: 6 };
    const prompt = `Generate an analytical opening briefing for a new game.
The player leads ${faction.name}, a ${faction.type === 'lab' ? 'private AI research laboratory' : 'government AI authority'}.
Year: ${state.year}

Create a concise strategic baseline describing stakes, constraints, and decision priorities.

${buildJsonAnswerInstruction(outputConfig.maxWords)}`;
    return callForTextViaGm(
      gmOpening,
      prompt,
      outputConfig);
  };

  const introduceEvent = async (event: EventDefinition, state: GameState, factionId: string): Promise<string> => {
    const outputConfig: TextOutputConfig = { kind: 'eventIntro', maxWords: 80, maxSentences: 4 };
    const faction = state.factions[factionId];
    const prompt = `An event has occurred: "${event.title}"
Description: ${event.description}
Faction: ${faction?.name ?? factionId}
Year: ${state.year} Q${state.quarter}

Introduce this event as an analyst briefing with concrete implications.

${buildJsonAnswerInstruction(outputConfig.maxWords)}`;
    return callForTextViaGm(gmIntroduceEvent, prompt, outputConfig);
  };

  const recordEvent = (event: GameEvent): void => {
    history.push(event);
    if (history.length > maxHistorySize) {
      history.splice(0, history.length - maxHistorySize);
    }
  };

  const recordDirective = (turn: number, factionId: string, directive: string): void => {
    recordEvent({ turn, type: 'directive', factionId, directive });
  };

  const getHistory = (): GameEvent[] => [...history];

  const clearHistory = (): void => {
    history.length = 0;
  };

  return {
    explainMechanics,
    getStrategicAdvice,
    narrateEvent,
    getGameSummary,
    askQuestion,
    generateOpeningNarration,
    introduceEvent,
    recordEvent,
    recordDirective,
    getHistory,
    clearHistory,
  };
};
