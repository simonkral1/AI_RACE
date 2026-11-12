/**
 * Agreement offers between factions that come from agents (package G1c).
 *
 * The decide reply may carry `offers: [{ kind, targetFactionId }]`. Each is validated the way `proposeAgreement`
 * validates a proposal (without changing state), then proposed; the target's own agent answers it through
 * `requestAgreementConsent` (`offerConsent.ts`). A player target keeps the offer pending in Talk. Nothing here is
 * scripted: with agents on, `runCampaignDiplomacy` is told not to propose or answer on anyone's behalf.
 */
import { AGREEMENT_LABELS, AGREEMENT_TERMS, agreementDuration, canRegulate, ensureCampaignState, proposeAgreement, respondToAgreement, type Agreement, type AgreementKind } from '../core/campaign.js';
import { getResearchPerks } from '../core/researchStrategy.js';
import type { GameState } from '../core/types.js';
import type { RepairValidation } from './agentRepair.js';

export type AgreementOffer = { kind: AgreementKind; targetFactionId: string };

export const OFFER_KINDS = Object.keys(AGREEMENT_LABELS) as AgreementKind[];
/** `proposeAgreement` refuses a third offer from one proposer in a quarter. */
export const MAX_OFFERS_PER_QUARTER = 2;

const pair = (a: string, b: string): string => [a, b].sort().join(':');

/** Why `proposeAgreement(state, proposerId, targetId, kind)` would refuse, or null. Mirrors its checks without changing state. */
export const getOfferIssue = (state: GameState, proposerId: string, targetId: string, kind: AgreementKind): string | null => {
  const proposer = state.factions[proposerId];
  const target = state.factions[targetId];
  if (!OFFER_KINDS.includes(kind)) return `Unknown agreement kind "${kind}". Kinds: ${OFFER_KINDS.join(', ')}.`;
  if (!target) return `Unknown faction "${targetId}".`;
  if (!proposer || proposerId === targetId) return 'An offer needs another faction as its target.';
  if (state.gameOver) return 'The game is over.';
  if (kind === 'compute_access' && (proposer.type !== 'government' || target.type !== 'lab')) return 'compute_access is offered by a government to a lab.';
  if (kind === 'license') {
    if (proposer.type !== 'government' || target.type !== 'lab' || !canRegulate(state, proposerId, targetId)) return 'A license goes from a government to a lab in its jurisdiction (or one under inspection or export controls).';
    if (!getResearchPerks(target).licenceEligible) return `${target.name} has not invested in evaluations, so it cannot be licensed yet.`;
  }
  const campaign = ensureCampaignState(state);
  if (kind === 'license' && campaign.agreements.some((a) => a.kind === 'license' && a.targetId === targetId && (a.status === 'offered' || a.status === 'active'))) return `${target.name} already holds or has been offered a license.`;
  if (campaign.agreements.some((a) => a.kind === kind && pair(a.proposerId, a.targetId) === pair(proposerId, targetId) && (a.status === 'offered' || a.status === 'active'))) return `A ${kind} with ${target.name} is already offered or in force.`;
  if (campaign.agreements.filter((a) => a.proposerId === proposerId && a.offeredTurn === state.turn).length >= MAX_OFFERS_PER_QUARTER) return `At most ${MAX_OFFERS_PER_QUARTER} offers per quarter.`;
  return null;
};

/** Offers this faction could make right now, for its prompt. */
export const offersSection = (state: GameState, factionId: string) => {
  const legal: Array<{ kind: AgreementKind; targetFactionId: string }> = [];
  for (const target of Object.values(state.factions)) {
    for (const kind of OFFER_KINDS) {
      if (!getOfferIssue(state, factionId, target.id, kind)) legal.push({ kind, targetFactionId: target.id });
    }
  }
  return {
    rule: `Optional "offers" in your reply: up to ${MAX_OFFERS_PER_QUARTER} agreement offers, each {"kind","targetFactionId"}. The target's own agent decides whether to accept; nobody answers for them. Accepted terms are exactly as written below. If the target is the player, the offer waits in their inbox.`,
    kinds: OFFER_KINDS.map((kind) => ({ kind, label: AGREEMENT_LABELS[kind], terms: AGREEMENT_TERMS[kind], durationQuarters: agreementDuration(kind) })),
    legalOffers: legal,
  };
};

/**
 * Validate the optional `offers` of a decide reply. Missing is fine. A malformed or illegal offer is a rejection
 * with a message for the agent's one repair round-trip. Each pair/kind is counted once and the per-quarter cap applies.
 */
export const validateOffersReply = (raw: unknown, state: GameState, factionId: string): RepairValidation<AgreementOffer[]> => {
  const offers = raw && typeof raw === 'object' ? (raw as { offers?: unknown }).offers : undefined;
  if (offers === undefined || offers === null) return { ok: true, value: [] };
  const shape = 'Reply "offers" must be an array of {"kind":"compute_access|joint_evaluation|deployment_pause|license","targetFactionId":"<faction id>"}.';
  if (!Array.isArray(offers)) return { ok: false, message: shape };
  const problems: string[] = [];
  const out: AgreementOffer[] = [];
  const seen = new Set<string>();
  const already = ensureCampaignState(state).agreements.filter((a) => a.proposerId === factionId && a.offeredTurn === state.turn).length;
  offers.forEach((item, index) => {
    const entry = (item && typeof item === 'object' ? item : {}) as { kind?: unknown; targetFactionId?: unknown };
    const kind = typeof entry.kind === 'string' ? (entry.kind.trim() as AgreementKind) : undefined;
    const targetFactionId = typeof entry.targetFactionId === 'string' ? entry.targetFactionId.trim() : '';
    const slot = `Offer ${index + 1} (${kind ?? 'missing kind'} to ${targetFactionId || 'missing target'})`;
    if (!kind || !targetFactionId) { problems.push(`${slot}: ${shape}`); return; }
    const key = `${kind}:${targetFactionId}`;
    if (seen.has(key)) { problems.push(`${slot}: duplicate offer.`); return; }
    seen.add(key);
    if (already + out.length >= MAX_OFFERS_PER_QUARTER) { problems.push(`${slot}: at most ${MAX_OFFERS_PER_QUARTER} offers per quarter.`); return; }
    const issue = getOfferIssue(state, factionId, targetFactionId, kind);
    if (issue) problems.push(`${slot}: ${issue}`);
    else out.push({ kind, targetFactionId });
  });
  return problems.length ? { ok: false, message: problems.join('\n') } : { ok: true, value: out };
};

/** Put validated offers on the table. Returns the agreements that were created (an offer the engine still refuses is skipped). */
export const proposeAgentOffers = (state: GameState, proposerId: string, offers: AgreementOffer[]): Agreement[] =>
  offers.flatMap((offer) => {
    const agreement = proposeAgreement(state, proposerId, offer.targetFactionId, offer.kind);
    return agreement ? [agreement] : [];
  });

export interface OfferOutcome {
  agreement: Agreement;
  /** `player`: waits in the player's inbox. `unanswered`: the target's agent gave no answer and the player chose to continue without them. */
  status: 'player' | 'accepted' | 'declined' | 'unanswered';
  reply?: string;
}

/**
 * Propose every faction's offers, then let each target's agent answer (`ask` returns null when the player chose to
 * continue without that agent: the offer then stays unanswered and lapses). The agreement forms only on accept.
 * Answers run in parallel; outcomes come back in offer order.
 */
export const runAgentOffers = async (
  state: GameState,
  offersByFaction: Record<string, AgreementOffer[]>,
  playerId: string,
  ask: (agreement: Agreement) => Promise<{ accept: boolean; reply: string } | null>,
): Promise<OfferOutcome[]> => {
  const agreements = Object.entries(offersByFaction).flatMap(([proposerId, offers]) => proposeAgentOffers(state, proposerId, offers));
  return Promise.all(
    agreements.map(async (agreement): Promise<OfferOutcome> => {
      if (agreement.targetId === playerId) return { agreement, status: 'player' };
      const answer = await ask(agreement);
      if (!answer) return { agreement, status: 'unanswered' };
      respondToAgreement(state, agreement.id, agreement.targetId, answer.accept);
      return { agreement, status: answer.accept ? 'accepted' : 'declined', reply: answer.reply };
    }),
  );
};
