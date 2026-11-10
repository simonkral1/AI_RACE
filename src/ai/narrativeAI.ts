import { ActionChoice, BranchId, GameState, ResourceKey } from '../core/types.js';
import { getObservedFaction } from '../core/intelligence.js';
import { ACTIONS } from '../data/actions.js';
import { FACTION_TEMPLATES } from '../data/factions.js';
import { callLlm, LlmMessage } from './llmClient.js';
import { extractJsonSnippet } from './llmParsing.js';

export type NarrativeDirective = {
  factionId: string;
  text: string;
  source: 'player' | 'ai';
};

type GmEffect =
  | {
      kind: 'resource';
      factionId: string;
      key: ResourceKey;
      delta: number;
      reason?: string;
    }
  | {
      kind: 'score';
      factionId: string;
      key: 'capabilityScore' | 'safetyScore';
      delta: number;
      reason?: string;
    }
  | {
      kind: 'stat';
      factionId: string;
      key: 'safetyCulture' | 'opsec' | 'hardPower';
      delta: number;
      reason?: string;
    }
  | {
      kind: 'research';
      factionId: string;
      branch: BranchId;
      delta: number;
      reason?: string;
    }
  | {
      kind: 'unlock';
      factionId: string;
      techId: string;
      reason?: string;
    }
  | {
      kind: 'log';
      message: string;
    };

type GmResult = {
  effects?: GmEffect[];
  summary?: string;
};

const ACTION_NAME = new Map(ACTIONS.map((action) => [action.id, action.name]));

const formatNumber = (value: number): number => Math.round(value * 10) / 10;

const sanitizeDirective = (text: string): string => {
  const cleaned = text.replace(/[\r\n]+/g, ' ').replace(/["`]/g, '').trim();
  return cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned;
};

const actionToPhrase = (choice: ActionChoice, state: GameState): string => {
  switch (choice.actionId) {
    case 'research_capabilities':
      return 'Invest in capabilities research';
    case 'research_safety':
      return 'Invest in safety research';
    case 'build_compute':
      return 'Expand compute infrastructure';
    case 'deploy_products':
      return 'Launch new products';
    case 'deploy_agi':
      return 'Prepare to deploy AGI';
    case 'policy':
      return 'Pursue policy and diplomacy';
    case 'espionage': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId]?.name : undefined;
      return target ? `Conduct espionage against ${target}` : 'Conduct espionage';
    }
    case 'subsidize': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId]?.name : undefined;
      return target ? `Subsidize ${target}` : 'Subsidize allies';
    }
    case 'regulate': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId]?.name : undefined;
      return target ? `Regulate ${target}` : 'Tighten regulations';
    }
    case 'counterintel':
      return 'Strengthen counter-intelligence';
    default:
      return ACTION_NAME.get(choice.actionId) ?? 'Advance strategic priorities';
  }
};

const fallbackDirective = (faction: { type: string; name: string }): string => {
  // Simple fallback based on faction type when LLM is unavailable
  if (faction.type === 'government') {
    return 'Pursue diplomatic and regulatory priorities.';
  }
  return 'Advance research and development priorities.';
};

const getFactionStrategy = (factionId: string) => {
  const template = FACTION_TEMPLATES.find((item) => item.id === factionId);
  return template?.strategy;
};

export const generateDirective = async (
  state: GameState,
  factionId: string,
  _rng: () => number,
): Promise<string> => {
  const faction = state.factions[factionId];
  if (!faction) return fallbackDirective({ type: 'lab', name: factionId });

  const strategy = getFactionStrategy(factionId);
  const objective =
    faction.type === 'lab'
      ? 'Win by being first to deploy safe AGI, without causing catastrophe.'
      : 'Maximize global safety and national influence while keeping labs aligned.';

  const payload = {
    objective,
    output: 'Return ONE short action sentence (max 14 words). No quotes, no markdown.',
    turn: { year: state.year, quarter: state.quarter, index: state.turn },
    globalSafety: formatNumber(state.globalSafety),
    faction: {
      id: faction.id,
      name: faction.name,
      type: faction.type,
      strategy,
      resources: faction.resources,
      safetyCulture: formatNumber(faction.safetyCulture),
      opsec: formatNumber(faction.opsec),
      capabilityScore: formatNumber(faction.capabilityScore),
      safetyScore: formatNumber(faction.safetyScore),
      hardPower: formatNumber(faction.hardPower),
      exposure: formatNumber(faction.exposure),
      canDeployAgi: faction.canDeployAgi,
    },
    otherFactions: Object.values(state.factions)
      .filter((other) => other.id !== factionId)
      .map((other) => ({
        id: other.id,
        name: other.name,
        type: other.type,
        intelligence: getObservedFaction(state, factionId, other.id),
      })),
    guidance: [
      'Be specific and actionable.',
      'Align with your strategy and the current safety climate.',
      'Keep it to one sentence.',
    ],
  };

  const messages: LlmMessage[] = [
    {
      role: 'system',
      content: 'You are a strategy game player. Output a single concise action sentence only.',
    },
    {
      role: 'user',
      content: JSON.stringify(payload),
    },
  ];

  const content = await callLlm(messages, {
    maxTokens: 64,
    temperature: 0.6,
    topP: 0.9,
    timeoutMs: 1200,
    reasoningEffort: 'none',
  });
  if (!content) return fallbackDirective(faction);
  return sanitizeDirective(content);
};

export const resolveNarrativeEffects = async (
  state: GameState,
  directives: NarrativeDirective[],
): Promise<GmResult | null> => {
  if (!directives.length) return null;

  const payload = {
    role: 'Game Master',
    instruction:
      'Interpret the directives and output JSON only as {"effects":[...],"summary":"..."} with no extra text.',
    rules: {
      maxEffects: 8,
      maxDelta: {
        resource: 12,
        score: 8,
        stat: 6,
        research: 16,
      },
      unlockRule: 'Only unlock a tech if its prerequisites are already unlocked.',
      avoid: 'Do not directly set gameOver or winnerId. Do not modify year/quarter/turn.',
    },
    schema: {
      effects: [
        {
          kind: 'resource|score|stat|research|unlock|log',
          factionId: 'required for resource/score/stat/research/unlock',
          key: 'resource key or score/stat key',
          branch: 'capabilities|safety|ops|policy (for research)',
          delta: 'number',
          techId: 'tech id (for unlock)',
          message: 'string (for log)',
          reason: 'short reason',
        },
      ],
      summary: 'short 1-sentence recap',
    },
    state: {
      year: state.year,
      quarter: state.quarter,
      globalSafety: formatNumber(state.globalSafety),
      factions: Object.values(state.factions).map((faction) => ({
        id: faction.id,
        name: faction.name,
        type: faction.type,
        resources: faction.resources,
        capabilityScore: formatNumber(faction.capabilityScore),
        safetyScore: formatNumber(faction.safetyScore),
        hardPower: formatNumber(faction.hardPower),
        safetyCulture: formatNumber(faction.safetyCulture),
        opsec: formatNumber(faction.opsec),
        exposure: formatNumber(faction.exposure),
        research: faction.research,
        unlockedTechs: Array.from(faction.unlockedTechs),
      })),
    },
    directives: directives.map((directive) => ({
      factionId: directive.factionId,
      factionName: state.factions[directive.factionId]?.name ?? directive.factionId,
      source: directive.source,
      text: directive.text,
    })),
  };

  const messages: LlmMessage[] = [
    {
      role: 'system',
      content: 'You are a careful game master. Output JSON only, no markdown or extra text.',
    },
    {
      role: 'user',
      content: JSON.stringify(payload),
    },
  ];

  const content = await callLlm(messages, {
    maxTokens: 420,
    temperature: 0.4,
    topP: 0.9,
    timeoutMs: 1500,
    reasoningEffort: 'none',
  });
  if (!content) return null;
  const json = extractJsonSnippet(content, 'object');
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as GmResult;
    return parsed;
  } catch {
    return null;
  }
};

export const applyNarrativeEffects = (state: GameState, result: GmResult): string[] => {
  const logEntries: string[] = [];
  const effects = Array.isArray(result.effects) ? result.effects : [];

  for (const effect of effects) {
    if (!effect || typeof effect !== 'object') continue;
    switch (effect.kind) {
      case 'resource': {
        const faction = state.factions[effect.factionId];
        if (!faction) break;
        logEntries.push(
          `${faction.name} would ${effect.delta >= 0 ? 'gain' : 'lose'} ${Math.abs(effect.delta)} ${effect.key}: ${effect.reason ?? 'the directive changes resource pressure'}.`,
        );
        break;
      }
      case 'score': {
        const faction = state.factions[effect.factionId];
        if (!faction) break;
        logEntries.push(
          `${faction.name} would ${effect.delta >= 0 ? 'improve' : 'decline'} ${effect.key} by ${Math.abs(effect.delta)}: ${effect.reason ?? 'the directive changes strategic momentum'}.`,
        );
        break;
      }
      case 'stat': {
        const faction = state.factions[effect.factionId];
        if (!faction) break;
        logEntries.push(
          `${faction.name} would see ${effect.key} ${effect.delta >= 0 ? 'rise' : 'fall'} by ${Math.abs(effect.delta)}: ${effect.reason ?? 'the directive changes operating conditions'}.`,
        );
        break;
      }
      case 'research': {
        const faction = state.factions[effect.factionId];
        if (!faction) break;
        logEntries.push(
          `${faction.name} would ${effect.delta >= 0 ? 'advance' : 'lose'} ${Math.abs(effect.delta)} RP in ${effect.branch}: ${effect.reason ?? 'the directive changes research momentum'}.`,
        );
        break;
      }
      case 'unlock': {
        const faction = state.factions[effect.factionId];
        if (!faction) break;
        logEntries.push(
          `${faction.name} would consider unlocking ${effect.techId}: ${effect.reason ?? 'the directive identifies a possible research milestone'}.`,
        );
        break;
      }
      case 'log': {
        if (effect.message) logEntries.push(effect.message);
        break;
      }
      default:
        break;
    }
  }

  if (result.summary) {
    logEntries.push(`Narrative: ${result.summary}`);
  }

  return logEntries;
};
