/**
 * Talk: conversations with your analyst and the other factions, shown in the command rail.
 * This module owns the thread data (history, unread, typing, failures), sending, agreement offers
 * made in conversation, and answers to offers. The rail only draws what `buildTalkView` returns.
 */
import {
  AGREEMENT_LABELS,
  AGREEMENT_TERMS,
  type AgreementKind,
  activeAgreements,
  ensureCampaignState,
  proposeAgreement,
  respondToAgreement,
  shouldAcceptAgreement,
} from '../../core/campaign.js';
import { requestAgreementConsent } from '../../ai/offerConsent.js';
import { agentsEnabled } from '../../ai/agentRetry.js';
import { labsWithOpenWindow } from '../../core/actionRules.js';
import { autosave } from '../saveManager.js';
import { getFactionChatReply } from '../../ai/factionComms.js';
import { getAgentStatus } from '../../ai/agentStatus.js';
import { FACTION_ORDER, getFactionIdentity } from '../factionIdentity.js';
import { app, commsLog, factionChatHistory, hooks } from './appState.js';
import { ADVISOR_ID, rail } from '../rail/railState.js';
import { talkOpeners } from '../rail/suggestions.js';
import type { ContactView, FactionChatMessage, OfferView, ThreadMessage, ThreadView } from '../rail/types.js';
import { askAdvisor, getAdvisorThread } from './gamemasterPanel.js';
import { getRegionThread } from '../../ai/regionTalk.js';
import { isRegionContact } from '../../data/regionProfiles.js';
import { buildRegionContacts, regionOpeners, retryRegionMessage, sendRegionMessage } from './regionComms.js';

export type FactionChatTarget = { id: string; name: string; type: 'lab' | 'government' };

/** `?no_llm=1` only: how long the scripted rule takes to answer an offer, so the exchange still reads as a conversation. */
const OFFER_REPLY_DELAY_MS = 1400;

/** Agent answers to offers that are still in flight; advancing the quarter waits for them. */
const pendingOfferReplies = new Set<Promise<void>>();

export const awaitPendingOfferReplies = async (): Promise<void> => {
  while (pendingOfferReplies.size) await Promise.all([...pendingOfferReplies]);
};

/**
 * Offers the player made that no agent answered (the call failed and the player moved on): they are withdrawn
 * before the quarter resolves, so the engine's scripted diplomacy never decides them. Returns how many.
 */
export const withdrawUnansweredOffers = (): number => {
  let withdrawn = 0;
  for (const offer of ensureCampaignState(app.state).agreements) {
    if (offer.status !== 'offered' || offer.proposerId !== app.playerFactionId) continue;
    offer.status = 'expired';
    withdrawn += 1;
    const name = app.state.factions[offer.targetId]?.name ?? offer.targetId;
    app.state.log.push(`Your ${AGREEMENT_LABELS[offer.kind].toLowerCase()} offer to ${name} was withdrawn unanswered.`);
    rail.failures.delete(offer.targetId);
  }
  return withdrawn;
};

export const getFactionChatTargets = (): FactionChatTarget[] => {
  const factions = Object.values(app.state.factions).filter((faction) => faction.id !== app.playerFactionId);
  const rank = (id: string): number => {
    const index = FACTION_ORDER.indexOf(id);
    return index === -1 ? FACTION_ORDER.length : index;
  };
  return factions
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((faction) => ({ id: faction.id, name: faction.name, type: faction.type }));
};

export const getChatHistoryForFaction = (factionId: string): FactionChatMessage[] =>
  [...(factionChatHistory.get(factionId) ?? [])];

/** Store a message in a faction thread. Called from the turn flow when agents write to the player. */
export const appendFactionChatMessage = (
  factionId: string,
  message: FactionChatMessage,
  maxMessages = 40,
): void => {
  const stamped: FactionChatMessage = { ...message, turn: message.turn ?? app.state.turn };
  const next = [...getChatHistoryForFaction(factionId), stamped].slice(-maxMessages);
  factionChatHistory.set(factionId, next);
};

export const buildFactionDecisionContext = (factionId: string): string | undefined => {
  const history = getChatHistoryForFaction(factionId).slice(-6);
  if (!history.length) return undefined;
  return history
    .map((entry) => `${entry.role === 'user' ? 'Player' : 'Faction'}: ${entry.content}`)
    .join('\n');
};

export const renderCommsPanel = (): void => {
  if (!commsLog) return;
  commsLog.innerHTML = '';
  const recent = app.commsFeed.slice(-8).reverse();
  for (const line of recent) {
    const li = document.createElement('li');
    li.className = 'comms-line';
    li.innerHTML = `<strong>${line.speaker}:</strong> ${line.text}`;
    commsLog.appendChild(li);
  }
};

export const ensureSelectedChatFaction = (): void => {
  const targets = getFactionChatTargets();
  if (!targets.length) {
    app.selectedChatFactionId = '';
    return;
  }
  if (!targets.some((target) => target.id === app.selectedChatFactionId)) {
    app.selectedChatFactionId = targets[0].id;
  }
};

const rerender = (): void => hooks.renderCommandCenter?.();

/* ------------------------------------------------------------------ thread data */

const threadFor = (contactId: string): ThreadMessage[] =>
  contactId === ADVISOR_ID ? getAdvisorThread() : isRegionContact(contactId) ? getRegionThread(contactId) : getChatHistoryForFaction(contactId);

const isViewing = (contactId: string): boolean => rail.tab === 'talk' && rail.contact === contactId;

export const markThreadSeen = (contactId: string): void => {
  rail.seen[contactId] = threadFor(contactId).length;
};

/** Unread replies in a contact's thread (for the rail, the map and the debug hook). */
export const unreadFor = (contactId: string): number => {
  if (isViewing(contactId)) return 0;
  const thread = threadFor(contactId);
  const seen = rail.seen[contactId] ?? 0;
  return thread.slice(seen).filter((message) => message.role === 'assistant').length;
};

const offersFor = (contactId: string): OfferView[] => {
  if (contactId === ADVISOR_ID) return [];
  const campaign = ensureCampaignState(app.state);
  const playerId = app.playerFactionId;
  const involves = (a: { proposerId: string; targetId: string }): boolean =>
    (a.proposerId === contactId && a.targetId === playerId) || (a.proposerId === playerId && a.targetId === contactId);
  const view = (id: string, kind: AgreementKind, state: OfferView['state'], endTurn: number): OfferView => ({
    id,
    kind,
    label: AGREEMENT_LABELS[kind],
    terms: AGREEMENT_TERMS[kind],
    state,
    remaining: state === 'active' ? Math.max(0, endTurn - app.state.turn + 1) : null,
    endTurn: state === 'active' ? endTurn : null,
  });
  const offers: OfferView[] = [];
  for (const agreement of campaign.agreements.filter((a) => a.status === 'offered' && involves(a))) {
    offers.push(view(agreement.id, agreement.kind, agreement.targetId === playerId ? 'incoming' : 'outgoing', agreement.endTurn));
  }
  for (const agreement of activeAgreements(app.state, playerId).filter(involves)) {
    offers.push(view(agreement.id, agreement.kind, 'active', agreement.endTurn));
  }
  return offers;
};

const pendingIncoming = (contactId: string): number => offersFor(contactId).filter((offer) => offer.state === 'incoming').length;

export const buildContacts = (): ContactView[] => {
  const windows = labsWithOpenWindow(app.state);
  const advisor: ContactView = {
    id: ADVISOR_ID,
    name: 'Your analyst',
    kind: 'advisor',
    unread: unreadFor(ADVISOR_ID),
    needsYou: false,
    typing: rail.typing.has(ADVISOR_ID),
    role: 'Answers questions about the race',
    status: null,
  };
  const others = getFactionChatTargets().map((target): ContactView => ({
    id: target.id,
    name: target.name,
    kind: target.type,
    unread: unreadFor(target.id),
    needsYou: pendingIncoming(target.id) > 0,
    typing: rail.typing.has(target.id),
    role: getFactionIdentity(target.id).kindLabel,
    status: windows.includes(target.id) ? 'Launch window open' : null,
  }));
  return [advisor, ...others, ...buildRegionContacts(unreadFor)];
};

export const buildTalkView = (contacts: ContactView[] = buildContacts()): ThreadView => {
  const contact = contacts.find((item) => item.id === rail.contact) ?? contacts[0];
  const failure = rail.failures.get(contact.id);
  return {
    contact,
    messages: threadFor(contact.id),
    offers: offersFor(contact.id),
    typing: rail.typing.has(contact.id),
    failure: failure ? { message: failure.message } : null,
    openers: contact.kind === 'region' ? regionOpeners(contact.id) : talkOpeners(app.state, app.playerFactionId, contact.id),
    draft: rail.drafts[contact.id] ?? '',
  };
};

/** Totals for the Talk tab's dot. */
export const talkBadge = (contacts: ContactView[]): { unread: number; needsYou: boolean } => ({
  unread: contacts.reduce((total, contact) => total + contact.unread, 0),
  needsYou: contacts.some((contact) => contact.needsYou),
});

/* ------------------------------------------------------------------ navigation */

export const selectContact = (contactId: string): void => {
  rail.contact = contactId;
  if (contactId !== ADVISOR_ID && !isRegionContact(contactId)) app.selectedChatFactionId = contactId;
  rerender();
};

/** Switch the rail to Talk, optionally with a contact open. */
export const openTalk = (contactId?: string): void => {
  const known = contactId === ADVISOR_ID || isRegionContact(contactId ?? '') || getFactionChatTargets().some((target) => target.id === contactId);
  if (contactId && known) rail.contact = contactId;
  if (contactId && contactId !== ADVISOR_ID && !isRegionContact(contactId) && known) app.selectedChatFactionId = contactId;
  rail.tab = 'talk';
  hooks.render(app.state);
};

/** Entry point kept from the old pop-up: the map's "Open channel" and the C key call this. */
export const openFactionChatModal = (): void => {
  ensureSelectedChatFaction();
  openTalk(app.selectedChatFactionId || ADVISOR_ID);
};

export const updateFactionChatModalState = (): void => rerender();

/* ------------------------------------------------------------------ sending */

const detectAgreement = (message: string): AgreementKind | null => {
  if (!/propos|offer|agreement|agree|deal|treaty|can we|could we|let.s|request|licen[sc]e/i.test(message)) return null;
  if (/licen[sc]e/i.test(message)) return 'license';
  if (/compute.*access|supply.*compute|share.*compute|compute.*deal/i.test(message)) return 'compute_access';
  if (/joint.*eval|shared.*eval|audit.*agreement/i.test(message)) return 'joint_evaluation';
  if (/deployment.*pause|pause.*deploy|moratorium/i.test(message)) return 'deployment_pause';
  return null;
};

/** The failure marker is recorded by the agent client; a reply that arrived after the call began is a success. */
const operationalFailedSince = (since: number): boolean => {
  const status = getAgentStatus().operational;
  const failed = status.lastFailureAt !== null && status.lastFailureAt >= since;
  const succeeded = status.lastSuccessAt !== null && status.lastSuccessAt >= since;
  return failed && !succeeded;
};

const save = (): void => autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });

const requestFactionReply = async (contactId: string, text: string): Promise<void> => {
  const name = app.state.factions[contactId]?.name ?? 'They';
  rail.failures.delete(contactId);
  rail.typing.add(contactId);
  rerender();
  const startedAt = Date.now();
  try {
    const history = getChatHistoryForFaction(contactId);
    const reply = await getFactionChatReply(app.state, app.playerFactionId, contactId, text, history);
    if (operationalFailedSince(startedAt)) {
      rail.failures.set(contactId, { message: `${name} did not answer. The agent connection dropped or timed out. Retry in a moment.`, text });
    } else {
      appendFactionChatMessage(contactId, { role: 'assistant', content: reply, timestamp: Date.now() });
      app.commsFeed = [...app.commsFeed, { factionId: contactId, speaker: name, text: reply }].slice(-40);
    }
  } catch {
    rail.failures.set(contactId, { message: `${name} did not answer. Check your connection, then retry.`, text });
  } finally {
    rail.typing.delete(contactId);
    renderCommsPanel();
    rerender();
  }
};

/** Offer an agreement in conversation: the card appears at once, the other side answers after a moment. */
const offerInConversation = (contactId: string, kind: AgreementKind): void => {
  const player = app.state.factions[app.playerFactionId];
  const contact = app.state.factions[contactId];
  if (!player || !contact) return;
  // Governments supply compute and licences; everything else is proposed by the player.
  const governmentOffers = kind === 'compute_access' || kind === 'license';
  let proposerId = app.playerFactionId;
  let targetId = contactId;
  if (governmentOffers) {
    const gov = player.type === 'government' ? player : contact.type === 'government' ? contact : null;
    const lab = player.type === 'lab' ? player : contact.type === 'lab' ? contact : null;
    if (!gov || !lab) {
      appendFactionChatMessage(contactId, { role: 'assistant', content: 'That kind of agreement only works between a government and a lab.', timestamp: Date.now() });
      return;
    }
    proposerId = gov.id;
    targetId = lab.id;
  }
  const offer = proposeAgreement(app.state, proposerId, targetId, kind);
  if (!offer) {
    appendFactionChatMessage(contactId, {
      role: 'assistant',
      content: 'We already have terms like that pending or in force, or they are not available to us right now.',
      timestamp: Date.now(),
    });
    return;
  }
  if (targetId === app.playerFactionId) {
    appendFactionChatMessage(contactId, { role: 'assistant', content: `Written terms are below. Accept to put them in force, or decline.`, timestamp: Date.now() });
    return;
  }
  if (agentsEnabled()) {
    trackOfferReply(offer.id, contactId);
    return;
  }
  // ?no_llm=1 (test tooling): the scripted rule answers after a short delay.
  rail.thinkingOffers.add(offer.id);
  rail.typing.add(contactId);
  const turnAtOffer = app.state.turn;
  setTimeout(() => {
    rail.thinkingOffers.delete(offer.id);
    rail.typing.delete(contactId);
    if (app.state.turn !== turnAtOffer || !ensureCampaignState(app.state).agreements.some((a) => a.id === offer.id && a.status === 'offered')) {
      rerender();
      return;
    }
    const accepted = shouldAcceptAgreement(app.state, offer);
    respondToAgreement(app.state, offer.id, contactId, accepted);
    appendFactionChatMessage(contactId, {
      role: 'assistant',
      content: accepted ? `Agreed. The terms are in force from this quarter.` : `We cannot agree to that right now. Our position may change if the situation does.`,
      timestamp: Date.now(),
    });
    save();
    hooks.render(app.state);
  }, OFFER_REPLY_DELAY_MS);
};

/** The faction's agent decides the written terms; the agreement forms only on accept. A failure is shown inline with Retry. */
const answerOffer = async (offerId: string, contactId: string): Promise<void> => {
  const offer = ensureCampaignState(app.state).agreements.find((a) => a.id === offerId && a.status === 'offered');
  if (!offer) return;
  const name = app.state.factions[contactId]?.name ?? 'They';
  const turnAtOffer = app.state.turn;
  rail.failures.delete(contactId);
  rail.thinkingOffers.add(offerId);
  rail.typing.add(contactId);
  rerender();
  try {
    const consent = await requestAgreementConsent(app.state, offer, getChatHistoryForFaction(contactId));
    if (app.state.turn !== turnAtOffer || !ensureCampaignState(app.state).agreements.some((a) => a.id === offerId && a.status === 'offered')) return;
    respondToAgreement(app.state, offerId, contactId, consent.accept);
    appendFactionChatMessage(contactId, { role: 'assistant', content: consent.reply, timestamp: Date.now() });
    app.commsFeed = [...app.commsFeed, { factionId: contactId, speaker: name, text: consent.reply }].slice(-40);
    save();
  } catch {
    rail.failures.set(contactId, { message: `${name} has not answered your offer. The agent connection dropped or timed out. Retry, or advance and the offer is withdrawn.`, text: '', offerId });
  } finally {
    rail.thinkingOffers.delete(offerId);
    rail.typing.delete(contactId);
    renderCommsPanel();
    hooks.render(app.state);
  }
};

const trackOfferReply = (offerId: string, contactId: string): void => {
  const pending: Promise<void> = answerOffer(offerId, contactId).finally(() => { pendingOfferReplies.delete(pending); });
  pendingOfferReplies.add(pending);
};

/**
 * The map inspector's "Offer ..." buttons: open the thread, state the proposal in it and put the written terms
 * in front of the faction's agent, exactly as an offer written in Talk does.
 */
export const offerAgreementFromMap = (kind: AgreementKind, targetFactionId: string): void => {
  if (app.isAdvancing || app.state.gameOver || !app.state.factions[targetFactionId] || targetFactionId === app.playerFactionId) return;
  openTalk(targetFactionId);
  appendFactionChatMessage(targetFactionId, { role: 'user', content: `We propose a ${AGREEMENT_LABELS[kind].toLowerCase()}.`, timestamp: Date.now() });
  offerInConversation(targetFactionId, kind);
  save();
  rerender();
};

export const sendTalkMessage = (contactId: string, raw: string): void => {
  const text = raw.trim();
  if (!text || app.isAdvancing || app.state.gameOver) return;
  rail.drafts[contactId] = '';
  rail.failures.delete(contactId);
  if (contactId === ADVISOR_ID) {
    void askAdvisor(text);
    return;
  }
  if (isRegionContact(contactId)) {
    sendRegionMessage(contactId, text);
    return;
  }
  appendFactionChatMessage(contactId, { role: 'user', content: text, timestamp: Date.now() });
  const kind = detectAgreement(text);
  if (kind) {
    offerInConversation(contactId, kind);
    save();
    rerender();
    return;
  }
  void requestFactionReply(contactId, text);
};

/** Send the last unanswered message again. */
export const retryTalk = (contactId: string): void => {
  const failure = rail.failures.get(contactId);
  if (!failure || app.isAdvancing) return;
  rail.failures.delete(contactId);
  if (failure.offerId) {
    trackOfferReply(failure.offerId, contactId);
    return;
  }
  if (contactId === ADVISOR_ID) {
    void askAdvisor(failure.text, true);
    return;
  }
  if (isRegionContact(contactId)) {
    retryRegionMessage(contactId, failure.text);
    return;
  }
  void requestFactionReply(contactId, failure.text);
};

/** Answer an offer from a card in the thread. */
export const respondToOffer = (offerId: string, accept: boolean): void => {
  if (app.isAdvancing || app.state.gameOver) return;
  const agreement = ensureCampaignState(app.state).agreements.find((a) => a.id === offerId);
  if (!agreement) return;
  const contactId = agreement.proposerId === app.playerFactionId ? agreement.targetId : agreement.proposerId;
  if (!respondToAgreement(app.state, offerId, app.playerFactionId, accept)) return;
  appendFactionChatMessage(contactId, {
    role: 'user',
    content: accept ? `I accept the ${AGREEMENT_LABELS[agreement.kind].toLowerCase()}.` : `I decline the ${AGREEMENT_LABELS[agreement.kind].toLowerCase()}.`,
    timestamp: Date.now(),
  });
  save();
  hooks.render(app.state);
};
