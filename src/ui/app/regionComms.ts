/**
 * Talk with the regions: the five representatives in the contact list, sending, retry, and the one message a region
 * may send first after a ruled quarter. Threads live in `src/ai/regionTalk.ts` (the gamemaster reads them with the
 * next ruling); this module owns the interface side. Same states as a faction contact: typing indicator, failure
 * card with Retry, unread dot. There are no agreement-offer cards for regions, and nothing a region says changes the
 * game by itself.
 */
import { agentsEnabled } from '../../ai/agentRetry.js';
import {
  alignmentOf,
  appendRegionMessage,
  chooseRegionVoice,
  getRegionThread,
  requestRegionOpening,
  requestRegionReply,
  type RegionMessage,
} from '../../ai/regionTalk.js';
import { REGION_PROFILES, regionProfileByContact } from '../../data/regionProfiles.js';
import { describeLean, regionLabel } from '../../core/regions.js';
import { app, hooks } from './appState.js';
import { refreshRegionMoves } from './regionLife.js';
import { rail } from '../rail/railState.js';
import type { ContactView, Suggestion } from '../rail/types.js';

const rerender = (): void => {
  hooks.renderCommandCenter?.();
  hooks.render?.(app.state);
};

/** Region contacts for the Talk list, after the factions. `unreadOf` is the rail's own unread count. */
export const buildRegionContacts = (unreadOf: (contactId: string) => number): ContactView[] =>
  REGION_PROFILES.map((profile): ContactView => ({
    id: profile.contactId,
    name: profile.name,
    kind: 'region',
    unread: unreadOf(profile.contactId),
    needsYou: false,
    typing: rail.typing.has(profile.contactId),
    role: profile.roleLine,
    status: describeLean(alignmentOf(app.state, profile.assetId)).replace(/^./, (c) => c.toUpperCase()),
  }));

/** Things worth saying to a region's representative, from the region's own interests. */
export const regionOpeners = (contactId: string): Suggestion[] => {
  const profile = regionProfileByContact(contactId);
  if (!profile) return [];
  const label = profile.label;
  return [
    { id: 'listen', label: 'What do you want', text: `What would it take for ${label} to stand with us?` },
    { id: 'offer', label: 'Make an offer', text: `We are prepared to invest in ${label}. Tell us what would matter most to you.` },
    { id: 'rival', label: 'The other bloc', text: `What has the other bloc offered ${label}, and what do you make of it?` },
  ];
};

/** The thread's messages before the unanswered question, for the request. */
const historyBefore = (contactId: string, text: string): RegionMessage[] => {
  const thread = getRegionThread(contactId);
  const last = thread[thread.length - 1];
  return last && last.role === 'user' && last.content === text ? thread.slice(0, -1) : thread;
};

const requestReply = async (contactId: string, text: string): Promise<void> => {
  const profile = regionProfileByContact(contactId);
  if (!profile) return;
  const turnAtSend = app.state.turn;
  rail.failures.delete(contactId);
  rail.typing.add(contactId);
  rerender();
  try {
    const reply = await requestRegionReply(app.state, app.playerFactionId, contactId, text, historyBefore(contactId, text));
    appendRegionMessage(contactId, { role: 'assistant', content: reply, timestamp: Date.now() }, turnAtSend);
    app.commsFeed = [...app.commsFeed, { factionId: contactId, speaker: profile.name, text: reply }].slice(-40);
  } catch {
    rail.failures.set(contactId, { message: `${profile.name} did not answer. The agent connection dropped or timed out. Retry in a moment.`, text });
  } finally {
    rail.typing.delete(contactId);
    rerender();
  }
};

/** The player writes to a representative. */
export const sendRegionMessage = (contactId: string, text: string): void => {
  if (!regionProfileByContact(contactId)) return;
  appendRegionMessage(contactId, { role: 'user', content: text, timestamp: Date.now() }, app.state.turn);
  void requestReply(contactId, text);
};

/** Send the last unanswered message again. */
export const retryRegionMessage = (contactId: string, text: string): void => {
  void requestReply(contactId, text);
};

/** Quarters in which a region has already written first. Resets with the game. */
let spokeInTurn = -1;
export const resetRegionVoice = (): void => {
  spokeInTurn = -1;
};

/**
 * After a ruled quarter: at most one region writes to the player, when its alignment moved by 5 or more or a situation
 * opened there. One message of a sentence or two, operational tier, never blocks the quarter. A failure is silent: nothing
 * depends on it.
 */
export const maybeRegionSpeaksFirst = (): void => {
  if (!agentsEnabled() || app.state.gameOver || spokeInTurn === app.state.turn) return;
  const voice = chooseRegionVoice(app.state, app.playerFactionId, refreshRegionMoves(app.state));
  if (!voice) return;
  const turn = app.state.turn;
  spokeInTurn = turn;
  const profile = regionProfileByContact(voice.contactId);
  if (!profile) return;
  void requestRegionOpening(app.state, app.playerFactionId, voice.contactId, voice.reason, getRegionThread(voice.contactId))
    .then((message) => {
      if (app.state.turn !== turn) return;
      appendRegionMessage(voice.contactId, { role: 'assistant', content: message, timestamp: Date.now() }, turn);
      app.turnNarrativeFeed = [`${profile.name} (${regionLabel(voice.assetId)}) wrote to you.`, ...app.turnNarrativeFeed].slice(0, 24);
      rerender();
    })
    .catch(() => undefined);
};
