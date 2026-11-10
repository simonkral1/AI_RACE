import { ACTION_POINTS_PER_TURN } from '../../core/constants.js';
import { ActionChoice, GameState } from '../../core/types.js';
import { type ActionDossierEntry } from '../components/ExpandedCommandCenter.js';
import { type ActionReviewItem } from '../components/ActionReviewModal.js';
import { type ActionReviewRequest } from '../../ai/gamemaster.js';
import { getAction } from '../../core/engine.js';
import { round1 } from '../../core/utils.js';
import { ACTION_REVIEW_AI_ERROR, ACTION_REVIEW_TIMEOUT_MS, app, gamemaster } from './appState.js';
import { withRequestTimeout } from './asyncUi.js';

export type TurnSnapshot = {
  capability: number;
  safety: number;
  trust: number;
  compute: number;
  cybersecurity: number;
  capital: number;
  influence: number;
  hardPower: number;
  safetyCulture: number;
  opsec: number;
  publicOpinion: number;
  securityLevel: number;
  globalSafety: number;
};

export const captureTurnSnapshot = (current: GameState, factionId: string): TurnSnapshot | null => {
  const faction = current.factions[factionId];
  if (!faction) return null;
  return {
    capability: faction.capabilityScore,
    safety: faction.safetyScore,
    trust: faction.resources.trust,
    compute: faction.resources.compute,
    cybersecurity: faction.resources.cybersecurity,
    capital: faction.resources.capital,
    influence: faction.resources.influence,
    hardPower: faction.hardPower,
    safetyCulture: faction.safetyCulture,
    opsec: faction.opsec,
    publicOpinion: faction.publicOpinion,
    securityLevel: faction.securityLevel,
    globalSafety: current.globalSafety,
  };
};

export const signed = (value: number): string => `${value >= 0 ? '+' : ''}${round1(value)}`;

export const summarizeActionMechanics = (order: ActionChoice): string => {
  try {
    const action = getAction(order.actionId);
    const deltas = Object.entries(action.baseResourceDelta ?? {})
      .filter(([, value]) => typeof value === 'number' && value !== 0)
      .map(([key, value]) => `${signed(value as number)} ${key}`);
    const research = Object.entries(action.baseResearch ?? {})
      .filter(([, value]) => typeof value === 'number' && value > 0)
      .map(([branch, value]) => `${signed(value as number)} ${branch} RP`);

    const mechanicsBits = [
      research.length ? `research ${research.join(', ')}` : null,
      deltas.length ? `resources ${deltas.join(', ')}` : null,
      order.openness === 'open'
        ? 'open posture tends to improve soft power and safety'
        : 'secret posture boosts speed but raises exposure risk',
    ].filter(Boolean);

    return `${action.name} (${order.openness}): ${mechanicsBits.join('; ')}.`;
  } catch {
    return `${order.actionId} (${order.openness}) executed.`;
  }
};

export const resourceDeltaFromSnapshot = (before: TurnSnapshot, after: TurnSnapshot, key: string): number | null => {
  switch (key) {
    case 'compute':
      return after.compute - before.compute;
    case 'capital':
      return after.capital - before.capital;
    case 'trust':
      return after.trust - before.trust;
    case 'cybersecurity':
      return after.cybersecurity - before.cybersecurity;
    case 'influence':
      return after.influence - before.influence;
    case 'hardPower':
      return after.hardPower - before.hardPower;
    default:
      return null;
  }
};

export const summarizeActionEffectiveness = (
  order: ActionChoice,
  before: TurnSnapshot,
  after: TurnSnapshot,
): string => {
  try {
    const action = getAction(order.actionId);
    const notes: string[] = [];

    const researchEntries = Object.entries(action.baseResearch ?? {}).filter(([, value]) => typeof value === 'number' && value > 0);
    if (researchEntries.length > 0) {
      const researchDetail = researchEntries.map(([branch, value]) => `${signed(value as number)} ${branch} RP`).join(', ');
      notes.push(`research pipeline advanced (${researchDetail})`);
    }

    const resourceEntries = Object.entries(action.baseResourceDelta ?? {}).filter(([, value]) => typeof value === 'number' && value !== 0);
    if (resourceEntries.length > 0) {
      const resourceDetail = resourceEntries
        .map(([key]) => {
          const actual = resourceDeltaFromSnapshot(before, after, key);
          return actual == null ? null : `${key} ${signed(actual)}`;
        })
        .filter((value): value is string => Boolean(value));
      if (resourceDetail.length) notes.push(`observed shift ${resourceDetail.join(', ')}`);
    }

    if (action.id === 'research_capabilities' && after.capability - before.capability <= 0) {
      notes.push('capability remained flat this quarter; this action typically compounds through later tech unlocks');
    }
    if (action.id === 'research_safety' && after.safety - before.safety <= 0) {
      notes.push('safety gains were limited this quarter despite safety investment');
    }

    const postureNote = order.openness === 'open'
      ? 'open posture improved observability and soft-power pressure'
      : 'secret posture increased speed-at-risk dynamics';
    notes.push(postureNote);

    return `${action.name} (${order.openness}) -> ${notes.join('; ')}.`;
  } catch {
    return `${order.actionId} (${order.openness}) -> execution completed with limited telemetry.`;
  }
};

export const summarizeDirectiveOutcome = (
  directive: string,
  before: TurnSnapshot,
  after: TurnSnapshot,
): string => {
  const trimmed = directive.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();
  const checks: Array<{ keys: string[]; metric: string; delta: number }> = [
    { keys: ['safety', 'alignment', 'secure', 'guardrail'], metric: 'safety', delta: after.safety - before.safety },
    { keys: ['capability', 'research', 'accelerate', 'speed'], metric: 'capability', delta: after.capability - before.capability },
    { keys: ['trust', 'soft power', 'public', 'transparency'], metric: 'soft power', delta: after.trust - before.trust },
    { keys: ['compute', 'infrastructure', 'cluster'], metric: 'compute', delta: after.compute - before.compute },
    { keys: ['capital', 'funding', 'budget'], metric: 'capital', delta: after.capital - before.capital },
  ];

  const matched = checks.find((check) => check.keys.some((key) => lower.includes(key)));
  if (!matched) {
    return `Your directive "${trimmed}" was ingested; measured effects were mixed across key metrics.`;
  }

  if (matched.delta > 0) {
    return `Your directive "${trimmed}" aligned with outcomes: ${matched.metric} moved ${signed(matched.delta)}.`;
  }
  if (matched.delta < 0) {
    return `Your directive "${trimmed}" faced resistance this quarter: ${matched.metric} moved ${signed(matched.delta)}.`;
  }
  return `Your directive "${trimmed}" produced limited immediate movement in ${matched.metric}; impact may be delayed.`;
};

export const formatActionIntelLabel = (order: ActionChoice, current: GameState): string => {
  try {
    const action = getAction(order.actionId);
    const targetName = order.targetFactionId ? current.factions[order.targetFactionId]?.name : null;
    return targetName ? `${action.name} -> ${targetName}` : action.name;
  } catch {
    return order.actionId;
  }
};

export const summarizePublicActionIntel = (
  current: GameState,
  allChoices: Record<string, ActionChoice[]>,
  playerFaction: string,
): string => {
  const lines: string[] = [];
  for (const [factionId, orders] of Object.entries(allChoices)) {
    if (factionId === playerFaction) continue;
    const faction = current.factions[factionId];
    if (!faction) continue;

    const publicOrders = orders.filter((order) => order.openness === 'open');
    if (!publicOrders.length) {
      lines.push(`${faction.name}: no public disclosures`);
      continue;
    }

    const actionNames = publicOrders.map((order) => formatActionIntelLabel(order, current));
    lines.push(`${faction.name}: ${actionNames.join(', ')}`);
  }
  return lines.length ? `Public intel: ${lines.join(' | ')}.` : '';
};

export const ACTION_PAPER_IDS = new Set([
  'research_capabilities',
  'research_safety',
  'publish_research',
  'open_research',
  'policy',
]);

export const describeActionIntel = (
  order: ActionChoice,
  actorId: string,
  targetName: string | null,
): string => {
  const targetSuffix = targetName ? ` Target: ${targetName}.` : '';
  if (actorId === app.playerFactionId) {
    return `Your executed order.${targetSuffix}`;
  }
  if (order.openness === 'open') {
    return `Publicly disclosed by the actor.${targetSuffix}`;
  }
  return `Private execution; intent was not publicly disclosed.${targetSuffix}`;
};

export const buildActionEffectTokens = (order: ActionChoice): string[] => {
  try {
    const action = getAction(order.actionId);
    const effects: string[] = [];
    for (const [branch, value] of Object.entries(action.baseResearch ?? {})) {
      if (typeof value === 'number' && value > 0) {
        effects.push(`${signed(value)} ${branch} RP`);
      }
    }
    for (const [resource, value] of Object.entries(action.baseResourceDelta ?? {})) {
      if (typeof value === 'number' && value !== 0) {
        effects.push(`${signed(value)} ${resource}`);
      }
    }
    if (action.scoreEffects?.capabilityDelta) {
      effects.push(`${signed(action.scoreEffects.capabilityDelta)} capability`);
    }
    if (action.scoreEffects?.safetyDelta) {
      effects.push(`${signed(action.scoreEffects.safetyDelta)} safety`);
    }
    if (action.securityLevelDelta) {
      effects.push(`${signed(action.securityLevelDelta)} security level`);
    }
    if (order.openness === 'open' && ACTION_PAPER_IDS.has(action.id)) {
      effects.push('paper publication: partial diffusion to rivals');
    }
    if (order.openness === 'secret') {
      effects.push('private channel: hidden intent');
    } else {
      effects.push('public channel: visible intent');
    }
    return effects;
  } catch {
    return ['execution complete'];
  }
};

export type ActionReviewDraft = Omit<ActionReviewItem, 'evaluation' | 'source'> & {
  actorId: string;
  isPlayer: boolean;
};

export const buildTurnActionReviewDrafts = (
  allChoices: Record<string, ActionChoice[]>,
  current: GameState,
  currentTurn: number,
): ActionReviewDraft[] => {
  const orderedFactionIds = [
    app.playerFactionId,
    ...Object.keys(current.factions).filter((id) => id !== app.playerFactionId),
  ];
  const items: ActionReviewDraft[] = [];
  let seq = 0;

  for (const factionId of orderedFactionIds) {
    const faction = current.factions[factionId];
    if (!faction) continue;
    const orders = allChoices[factionId] ?? [];
    const resolved = current.actionResults?.filter(r => r.factionId === factionId) ?? [];
    for (const order of orders.slice(0, ACTION_POINTS_PER_TURN)) {
      const result = resolved.shift();
      if (factionId !== app.playerFactionId && order.openness === 'secret') continue;
      const action = getAction(order.actionId);
      const targetName = order.targetFactionId ? current.factions[order.targetFactionId]?.name ?? order.targetFactionId : undefined;
      const visibility = order.openness === 'open' ? 'public' : 'private';
      items.push({
        id: `t${currentTurn}-${factionId}-${seq}`,
        actorName: faction.name,
        actionName: targetName ? `${action.name} → ${targetName}` : action.name,
        openness: order.openness,
        visibility,
        targetName,
        actorId: factionId,
        isPlayer: factionId === app.playerFactionId,
        effects: factionId !== app.playerFactionId ? ['Publicly reported action; consult current intelligence for verified outcomes.'] : result ? result.executed ? Object.entries(result.deltas).map(([key, value]) => `${signed(value)} ${key}`) : [`Not executed: ${result.reason}`] : buildActionEffectTokens(order),
        intel: describeActionIntel(order, factionId, targetName ?? null),
      });
      seq += 1;
    }
  }

  return items;
};

export const buildDeterministicActionReviewItems = (
  drafts: ActionReviewDraft[],
  playerDirective: string,
  playerNetDeltas?: ActionReviewRequest['netDeltas'],
): ActionReviewItem[] => {
  const directiveText = playerDirective.trim();
  return drafts.map((draft) => {
    const thisTurn = draft.visibility === 'public'
      ? `${draft.actorName} publicly executed ${draft.actionName}.`
      : `${draft.actorName} executed ${draft.actionName} through a private channel.`;

    const effectsLine = draft.effects.length
      ? draft.effects.slice(0, 3).join(', ')
      : 'No large direct deltas identified.';

    let nextTurn = draft.isPlayer
      ? 'Maintain a coherent action sequence and verify target selection before advancing.'
      : 'Monitor whether this move cascades into alliance, regulatory, or espionage pressure.';

    if (draft.isPlayer && directiveText && playerNetDeltas) {
      const momentum =
        playerNetDeltas.capability
        + playerNetDeltas.safety
        + playerNetDeltas.trust * 0.5
        + playerNetDeltas.globalSafety * 0.8;
      if (momentum >= 3) {
        nextTurn = 'Directive appears aligned with observed momentum; continue this line with targeted follow-through.';
      } else if (momentum <= -3) {
        nextTurn = 'Directive faced friction this turn; adjust action mix before recommitting to the same directive.';
      } else {
        nextTurn = 'Directive alignment is mixed; tighten next-turn actions around one explicit objective.';
      }
    }

    const evaluation = `This turn: ${thisTurn}\nWhy it matters: ${effectsLine}\nNext turn: ${nextTurn}`;

    return {
      ...draft,
      source: 'deterministic',
      evaluation,
    };
  });
};

export const buildTurnNetDeltas = (before: TurnSnapshot, after: TurnSnapshot): ActionReviewRequest['netDeltas'] => ({
  capability: after.capability - before.capability,
  safety: after.safety - before.safety,
  trust: after.trust - before.trust,
  compute: after.compute - before.compute,
  capital: round1(after.capital - before.capital),
  globalSafety: round1(after.globalSafety - before.globalSafety),
});

export const buildActionAttributeChecks = (
  before: TurnSnapshot | null,
  after: TurnSnapshot,
): ActionReviewRequest['attributeChecks'] => {
  const withDelta = (value: number, prior: number | null): number | undefined =>
    prior == null ? undefined : round1(value - prior);

  return [
    { label: 'Capability', value: round1(after.capability), delta: withDelta(after.capability, before?.capability ?? null) },
    { label: 'Safety', value: round1(after.safety), delta: withDelta(after.safety, before?.safety ?? null) },
    { label: 'Soft Power', value: round1(after.trust), delta: withDelta(after.trust, before?.trust ?? null) },
    { label: 'Compute', value: round1(after.compute), delta: withDelta(after.compute, before?.compute ?? null) },
    { label: 'Capital', value: round1(after.capital), delta: withDelta(after.capital, before?.capital ?? null) },
    { label: 'Influence', value: round1(after.influence), delta: withDelta(after.influence, before?.influence ?? null) },
    { label: 'Hard Power', value: round1(after.hardPower), delta: withDelta(after.hardPower, before?.hardPower ?? null) },
    { label: 'OPSEC', value: round1(after.opsec), delta: withDelta(after.opsec, before?.opsec ?? null) },
    { label: 'Safety Culture', value: round1(after.safetyCulture), delta: withDelta(after.safetyCulture, before?.safetyCulture ?? null) },
  ];
};

export const mapWithConcurrency = async <T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  const output: R[] = new Array(items.length);
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      output[index] = await worker(items[index], index);
    }
  };

  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length || 1)) }, () => runWorker());
  await Promise.all(runners);
  return output;
};

export const narrateActionReviewItems = async (
  drafts: ActionReviewDraft[],
  current: GameState,
  beforeSnapshotsByFaction: Map<string, TurnSnapshot>,
  turnLog: string[],
  playerDirective: string,
  playerNetDeltas?: ActionReviewRequest['netDeltas'],
): Promise<ActionReviewItem[]> => {
  const trimmedDirective = playerDirective.trim();

  return mapWithConcurrency(drafts, 2, async (draft) => {
    let evaluation = ACTION_REVIEW_AI_ERROR;
    const afterSnapshot = captureTurnSnapshot(current, draft.actorId);
    const beforeSnapshot = beforeSnapshotsByFaction.get(draft.actorId) ?? null;
    const attributeChecks = draft.isPlayer && afterSnapshot
      ? buildActionAttributeChecks(beforeSnapshot, afterSnapshot)
      : undefined;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await withRequestTimeout(
          gamemaster.narrateActionReview({
            turn: current.turn,
            year: current.year,
            quarter: current.quarter,
            actorName: draft.actorName,
            actorId: draft.actorId,
            isPlayer: draft.isPlayer,
            actionName: draft.actionName,
            openness: draft.openness,
            visibility: draft.visibility,
            targetName: draft.targetName,
            playerDirective: draft.isPlayer && trimmedDirective ? trimmedDirective : undefined,
            netDeltas: draft.isPlayer ? playerNetDeltas : undefined,
            attributeChecks,
            turnLog: turnLog.slice(-8),
          }),
          ACTION_REVIEW_TIMEOUT_MS,
        );
        const normalized = response?.trim() ?? '';
        if (normalized && !normalized.startsWith('[AI Error]')) {
          evaluation = normalized;
          break;
        }
      } catch {
        // Retry once on transport/model failure before surfacing explicit AI error.
      }
    }

    return {
      ...draft,
      source: evaluation.startsWith('[AI Error]') ? 'error' : 'llm',
      evaluation,
    };
  });
};

export const toActionDossier = (items: ActionReviewItem[]): ActionDossierEntry[] =>
  items.map((item) => ({
    actorName: item.actorName,
    title: item.actionName,
    openness: item.openness,
    source: item.source,
    summary: item.evaluation
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0)?.replace(/^This turn:\s*/i, '') ?? item.evaluation,
    intel: item.intel,
  }));

export const describePlayerOutcome = (before: TurnSnapshot, after: TurnSnapshot): string => {
  const capabilityDelta = after.capability - before.capability;
  const safetyDelta = after.safety - before.safety;
  const trustDelta = after.trust - before.trust;
  const computeDelta = after.compute - before.compute;
  const capitalDelta = after.capital - before.capital;
  const globalDelta = after.globalSafety - before.globalSafety;

  const momentumScore =
    capabilityDelta +
    safetyDelta +
    trustDelta * 0.5 +
    computeDelta * 0.2 +
    capitalDelta * 0.15 +
    globalDelta * 0.8;
  const verdict = momentumScore >= 2.5 ? 'favorable' : momentumScore <= -2.5 ? 'rough' : 'mixed';

  return `Your action outcome this turn is ${verdict}: capability ${signed(capabilityDelta)}, safety ${signed(
    safetyDelta,
  )}, soft power ${signed(trustDelta)}, compute ${signed(computeDelta)}, capital ${signed(
    capitalDelta,
  )}, global safety ${signed(globalDelta)}.`;
};

export const buildTurnNarrativeEntries = (
  turn: number,
  before: TurnSnapshot,
  after: TurnSnapshot,
  orders: ActionChoice[],
  playerDirective: string,
  allChoices: Record<string, ActionChoice[]>,
  afterState: GameState,
  factionId: string,
  turnLog: string[],
): string[] => {
  const entries: string[] = [];
  const actionSummary = orders.length ? orders.map((order) => summarizeActionEffectiveness(order, before, after)).join(' ') : 'No new directive was issued; ongoing commitments continued.';
  const playerOutcome = describePlayerOutcome(before, after);
  const directiveOutcome = summarizeDirectiveOutcome(playerDirective, before, after);
  const publicIntel = summarizePublicActionIntel(afterState, allChoices, factionId);

  entries.push(`Turn ${turn}: ${actionSummary}`);
  if (directiveOutcome) entries.push(directiveOutcome);
  entries.push(playerOutcome);
  if (publicIntel) entries.push(publicIntel);
  for (const item of turnLog.slice(-4)) {
    entries.push(`Notable: ${item}`);
  }
  return entries;
};

export const buildTurnMechanicsExplanation = (
  before: TurnSnapshot | null,
  afterState: GameState,
  factionId: string,
  orders: ActionChoice[],
  playerDirective: string,
  allChoices: Record<string, ActionChoice[]>,
  turnLog: string[] = [],
): string => {
  const after = captureTurnSnapshot(afterState, factionId);
  const actionSummary = before && after && orders.length
    ? orders.map((order) => summarizeActionEffectiveness(order, before, after)).join(' ')
    : orders.length
      ? orders.map((order) => summarizeActionMechanics(order)).join(' ')
      : 'No new directive was issued; ongoing commitments continued.';

  if (!before || !after) {
    return `Turn ${afterState.turn}: ${actionSummary}`;
  }

  const playerOutcome = describePlayerOutcome(before, after);
  const directiveOutcome = summarizeDirectiveOutcome(playerDirective, before, after);
  const publicIntel = summarizePublicActionIntel(afterState, allChoices, factionId);

  const net = [
    `Capability ${signed(after.capability - before.capability)}`,
    `Safety ${signed(after.safety - before.safety)}`,
    `Soft Power ${signed(after.trust - before.trust)}`,
    `Compute ${signed(after.compute - before.compute)}`,
    `Capital ${signed(after.capital - before.capital)}`,
    `Global Safety ${signed(after.globalSafety - before.globalSafety)}`,
  ].join(' · ');

  const notableOutcomes = turnLog.length
    ? ` Notable outcomes: ${turnLog.slice(-4).join(' | ')}.`
    : '';

  const directiveSection = directiveOutcome ? ` ${directiveOutcome}` : '';
  return `Turn ${afterState.turn} results: ${actionSummary}${directiveSection} ${playerOutcome} ${publicIntel} Net effects: ${net}.${notableOutcomes}`;
};
