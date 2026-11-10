import type { GameState } from '../core/types.js';
import { FACTION_TEMPLATES } from '../data/factions.js';
import { agentComms } from './agentClient.js';

export type FactionCommsMessage = {
  role: 'user' | 'assistant';
  content: string;
  timestamp?: number;
};

const UNAVAILABLE_REPLY = 'Channel unstable. We cannot commit to a response right now.';

const pickReplyField = (value: unknown): string | null => {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  for (const key of ['reply', 'answer', 'text', 'message']) {
    const candidate = obj[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
};

const sanitizeReply = (reply: string): string | null => {
  const normalized = reply.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  if (/^(json|n\/a|null|undefined)$/i.test(normalized)) return null;
  return normalized;
};

const fallbackReply = (state: GameState, targetFactionId: string): string => {
  const faction = state.factions[targetFactionId];
  if (!faction) return UNAVAILABLE_REPLY;

  if (state.globalSafety < 40) {
    return `${faction.name}: Global safety is deteriorating. We can discuss limited coordination on safety controls.`;
  }
  if (faction.resources.trust < 40) {
    return `${faction.name}: Our trust position is fragile. Any agreement must protect our public standing.`;
  }
  if (faction.type === 'government') {
    return `${faction.name}: We are open to dialogue, but policy enforcement remains on the table.`;
  }
  return `${faction.name}: We acknowledge your message. We may cooperate if incentives and safety terms are credible.`;
};

export const getFactionChatReply = async (
  state: GameState,
  playerFactionId: string,
  targetFactionId: string,
  playerMessage: string,
  history: FactionCommsMessage[],
): Promise<string> => {
  const targetFaction = state.factions[targetFactionId];
  const playerFaction = state.factions[playerFactionId];
  if (!targetFaction || !playerFaction) return UNAVAILABLE_REPLY;

  const strategy = FACTION_TEMPLATES.find((item) => item.id === targetFactionId)?.strategy ?? null;
  const recentHistory = history.slice(-8).map((entry) => ({
    role: entry.role,
    content: entry.content,
  }));

  const payload = {
    instruction:
      'Reply as the target faction representative. Keep it concise and in-world. Return JSON only {"reply":"..."}',
    roleBoundary:
      'You are faction comms, not the Gamemaster and not the action decision engine.',
    turn: { year: state.year, quarter: state.quarter, index: state.turn },
    globalSafety: Math.round(state.globalSafety * 10) / 10,
    playerFaction: {
      id: playerFaction.id,
      name: playerFaction.name,
      type: playerFaction.type,
    },
    targetFaction: {
      id: targetFaction.id,
      name: targetFaction.name,
      type: targetFaction.type,
      strategy,
      capabilityScore: Math.round(targetFaction.capabilityScore * 10) / 10,
      assurance: Math.round(targetFaction.safetyScore * 10) / 10,
      trust: Math.round(targetFaction.resources.trust * 10) / 10,
      influence: Math.round(targetFaction.resources.influence * 10) / 10,
    },
    recentHistory,
    latestPlayerMessage: playerMessage,
    constraints: [
      '1-3 sentences max.',
      'No markdown, no bullets.',
      'No references to prompts or internal reasoning.',
      'No commitments that violate faction incentives.',
      'Never state an exact launch risk: it is only known as a band, and you may not know the other side\'s.',
    ],
  };

  // The target faction's own persistent agent answers (operational tier), so it remembers the
  // conversation and speaks with its persona. Unavailable or unusable replies use the fallback line.
  const output = await agentComms(targetFactionId, JSON.stringify(payload));
  const reply = pickReplyField(output);
  const clean = reply ? sanitizeReply(reply) : null;
  return clean ?? fallbackReply(state, targetFactionId);
};
