/**
 * Regions as actors (the five contested regions: Taiwan, the Netherlands, the Gulf, the EU and India).
 *
 * A region has a representative the player can talk to (Talk tab) and that now and then writes first. Nothing a
 * region says changes the game: the gamemaster hears the conversation with the next ruling (`regionTalkSection`)
 * and decides what it means. This module holds the conversation threads, builds what a representative may know
 * (public facts only), builds the section of the ruling request, picks the one region that may speak first after
 * a quarter, and asks the agent. There is no scripted reply: a failure throws and the interface shows it.
 *
 * What a region may know: its own alignment in words, who courted or pressured it lately in public, public facts
 * about the labs and governments (generation, public trust, announced launch windows), the public accounts of
 * recent rulings and the situations everyone can see. Never: hidden launch risk or `riskBias`, anyone's opsec or
 * exposure, a ruling's private narrative, another party's private messages.
 */
import { AgentInvalidReplyError, isAgentLlmDisabled } from './agentStatus.js';
import { agentRegion } from './agentClient.js';
import { blocName, contestedAssets, leanOfAlignment, regionLabel, resolveRegionId } from '../core/regions.js';
import { getGeneration } from '../core/risk.js';
import { ensureCampaignState } from '../core/campaign.js';
import { getOpenSituations, getRulingHistory } from '../core/adjudication/index.js';
import type { Situation } from '../core/adjudication/index.js';
import type { GameState } from '../core/types.js';
import { REGION_PROFILES, regionProfile, regionProfileByContact, type RegionProfile } from '../data/regionProfiles.js';

export type RegionMessage = { role: 'user' | 'assistant'; content: string; timestamp?: number; turn?: number };

// ---------------------------------------------------------------------------
// Threads (the conversation with each representative)
// ---------------------------------------------------------------------------

const threads = new Map<string, RegionMessage[]>();

export const getRegionThread = (contactId: string): RegionMessage[] => [...(threads.get(contactId) ?? [])];

export const appendRegionMessage = (contactId: string, message: RegionMessage, turn: number, maxMessages = 40): void => {
  threads.set(contactId, [...getRegionThread(contactId), { ...message, turn: message.turn ?? turn }].slice(-maxMessages));
};

/** New campaign or reset. */
export const clearRegionThreads = (): void => threads.clear();

// ---------------------------------------------------------------------------
// Small facts in words
// ---------------------------------------------------------------------------

const quarterLabel = (turn: number): string => `${2026 + Math.floor(turn / 4)} Q${(turn % 4) + 1}`;

const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

/** Band word for a 0..100 value. */
const band = (value: number): string => (value >= 80 ? 'very high' : value >= 60 ? 'high' : value >= 40 ? 'moderate' : value >= 20 ? 'low' : 'very low');

export const alignmentOf = (state: GameState, assetId: string): number =>
  contestedAssets(state).find((a) => a.id === assetId)?.alignment ?? 0;

/** A region's stance in plain words, from its alignment (-100 PRC bloc to +100 US bloc). */
export const regionStance = (alignment: number): string => {
  const level = leanOfAlignment(alignment);
  const abs = Math.abs(alignment);
  if (level === 0) return abs < 6 ? 'non-aligned, listening to both blocs' : `non-aligned, with a slight tilt toward the ${blocName(alignment > 0 ? 'us' : 'prc')} bloc`;
  const bloc = blocName(level > 0 ? 'us' : 'prc');
  if (Math.abs(level) === 2) return `firmly aligned with the ${bloc} bloc`;
  return abs < 30 ? `leaning toward the ${bloc} bloc, but easy to move` : `leaning clearly toward the ${bloc} bloc`;
};

// ---------------------------------------------------------------------------
// What a representative may know
// ---------------------------------------------------------------------------

export interface RecentMove { who: string; when: string; what: string; /** The turn the quarter resolved into (0 when unknown). */ turn: number }

/** Public moves on this region over the last few quarters: the player's own, and any other faction's whose ruling had a public account. */
export const recentRegionMoves = (state: GameState, playerId: string, label: string, quarters = 3): RecentMove[] => {
  const out: RecentMove[] = [];
  for (const quarter of getRulingHistory(state, quarters)) {
    for (const record of quarter.records) {
      const known = record.factionId === playerId || !!record.publicNarrative;
      if (!known) continue;
      for (const applied of record.applied) {
        if (applied.kind === 'region' && applied.text.startsWith(`${label} `)) {
          out.push({ who: state.factions[record.factionId]?.name ?? record.factionId, when: quarterLabel(quarter.turn - 1), what: applied.text, turn: quarter.turn });
        }
      }
    }
    for (const applied of quarter.worldApplied) {
      if (applied.kind === 'region' && applied.text.startsWith(`${label} `)) out.push({ who: 'no single party', when: quarterLabel(quarter.turn - 1), what: applied.text, turn: quarter.turn });
    }
  }
  // The scripted moves of the simulator and `?no_llm=1` log a public line each time a faction courts or pressures a region.
  for (const line of state.log.slice(-60)) {
    if (new RegExp(`(courted|pressured) ${label}\\b`).test(line)) out.push({ who: line.split(' courted ')[0].split(' pressured ')[0], when: 'recently', what: line, turn: 0 });
  }
  return out.slice(-5);
};

const recentMoves = (state: GameState, playerId: string, label: string): Array<{ who: string; when: string; what: string }> =>
  recentRegionMoves(state, playerId, label).map(({ who, when, what }) => ({ who, when, what }));

/** The latest thing the player can see that happened in a region: an applied alignment effect from the ruling history, or an open situation. For the map card. */
export const regionRecentEvent = (state: GameState, playerId: string, assetId: string): string | null => {
  const label = regionLabel(assetId);
  const move = [...recentRegionMoves(state, playerId, label, 4)].reverse().find((m) => m.turn > 0) ?? null;
  const situation = getOpenSituations(state)
    .filter((s) => (s.visibleTo === 'all' || s.visibleTo.includes(playerId) || s.factions.includes(playerId)) && situationRegion(s) === assetId)
    .sort((a, b) => b.openedTurn - a.openedTurn)[0] ?? null;
  if (situation && (!move || situation.openedTurn >= move.turn)) return `Open situation since ${quarterLabel(situation.openedTurn - 1)}: ${situation.title}.`;
  if (move) return `${move.what.replace(/\.$/, '')}${move.who === 'no single party' ? '' : ` (${move.who}`}${move.who === 'no single party' ? ` (${move.when})` : `, ${move.when})`}.`;
  return null;
};

/** Public accounts of recent rulings, plus the headline of each quarter. Secret and undetected work has none. */
const publicEvents = (state: GameState): string[] => {
  const out: string[] = [];
  for (const quarter of getRulingHistory(state, 2)) {
    for (const record of quarter.records) {
      if (record.publicNarrative) out.push(`${quarterLabel(quarter.turn - 1)}: ${clip(record.publicNarrative, 220)}`);
    }
    if (quarter.worldNarrative) out.push(`${quarterLabel(quarter.turn - 1)}: ${clip(quarter.worldNarrative, 220)}`);
  }
  return out.slice(-8);
};

const publicSituations = (state: GameState): Situation[] => getOpenSituations(state).filter((s) => s.visibleTo === 'all');

/** The region a situation touches, if one is named in it or moved by it. */
export const situationRegion = (situation: Situation): string | null => {
  for (const effect of situation.perQuarter) if (effect.kind === 'region') return effect.assetId;
  return resolveRegionId(`${situation.title} ${situation.description}`);
};

/** Everything a representative of the region may know, as data for its request. */
export const regionKnowledge = (state: GameState, playerId: string, assetId: string) => {
  const profile = regionProfile(assetId);
  const label = regionLabel(assetId);
  const campaign = ensureCampaignState(state);
  const player = state.factions[playerId];
  const here = contestedAssets(state).filter((a) => a.id === assetId);
  const tension = state.tensions.get(['cn_gov', 'us_gov'].sort().join(':')) ?? 0;
  return {
    region: label,
    yourAlignment: regionStance(alignmentOf(state, assetId)),
    whatSitsHere: [profile?.holds, ...here.map((a) => `${a.name}: ${a.description}`)].filter(Boolean),
    whatYouGiveEachBloc: { usBloc: profile?.givesUs ?? '', prcBloc: profile?.givesPrc ?? '' },
    whoCourtedOrPressuredYouLately: recentMoves(state, playerId, label),
    quarter: quarterLabel(state.turn),
    theLeaderYouAreTalkingTo: player ? { name: player.name, type: player.type } : null,
    publicFacts: {
      factions: Object.values(state.factions).map((f) => ({
        name: f.name,
        type: f.type,
        bloc: f.id === 'cn_lab' || f.id === 'cn_gov' ? 'PRC' : 'US',
        ...(f.type === 'lab' ? {
          generationReached: getGeneration(f),
          announcedLaunchWindow: (() => {
            const deployment = campaign.factions[f.id]?.deployment;
            return deployment && deployment.status === 'preparing' ? `opens in ${Math.max(0, deployment.launchTurn - state.turn)} quarter(s)` : null;
          })(),
        } : {}),
        publicTrust: band(f.resources.trust),
      })),
      tensionBetweenTheTwoGovernments: tension < 15 ? 'calm' : tension < 35 ? 'wary' : tension < 60 ? 'tense' : 'hostile',
      globalSafety: band(state.globalSafety),
      publicAccountsOfRecentEvents: publicEvents(state),
      openSituationsEveryoneCanSee: publicSituations(state).map((s) => ({ title: s.title, description: clip(s.description, 200) })),
    },
  };
};

const constraints = [
  'Answer only from whatYouKnow. You do not know anyone\'s secrets or what other parties said to each other in private.',
  'One to four sentences. No markdown, no emojis, no exclamation marks.',
  'You may ask for something, refuse, or mention other offers. Agreement is in principle only: nothing is settled until it happens.',
];

/** The request for a representative's reply to something the player said. Pure function of public facts and the thread. */
export const buildRegionTalkPrompt = (state: GameState, playerId: string, assetId: string, message: string, history: RegionMessage[]): string =>
  JSON.stringify({
    whatYouKnow: regionKnowledge(state, playerId, assetId),
    recentConversation: history.slice(-6).map((m) => ({ speaker: m.role === 'user' ? 'the leader' : 'you', said: clip(m.content, 600) })),
    theLeaderSays: message,
    constraints,
    outputFormat: 'Return JSON only: {"reply":"..."}',
  });

/** The request for a message a representative writes unprompted. */
export const buildRegionOpenPrompt = (state: GameState, playerId: string, assetId: string, reasonToWrite: string, history: RegionMessage[]): string =>
  JSON.stringify({
    whatYouKnow: regionKnowledge(state, playerId, assetId),
    recentConversation: history.slice(-4).map((m) => ({ speaker: m.role === 'user' ? 'the leader' : 'you', said: clip(m.content, 600) })),
    reasonToWrite,
    constraints: [...constraints.slice(0, 1), 'One or two sentences.', ...constraints.slice(1)],
    outputFormat: 'Return JSON only: {"reply":"..."}',
  });

const pickReply = (value: unknown): string | null => {
  const reply = value && typeof value === 'object' ? (value as { reply?: unknown }).reply : null;
  if (typeof reply !== 'string') return null;
  const clean = reply.replace(/\s+/g, ' ').trim();
  return clean && !/^(json|n\/a|null|undefined)$/i.test(clean) ? clean : null;
};

/** The agent's words, or a thrown error. Never a stand-in. */
const ask = async (kind: 'talk' | 'open', contactId: string, prompt: string): Promise<string> => {
  if (isAgentLlmDisabled()) throw new Error('Regions answer only when the agent server is on.');
  const reply = pickReply(await agentRegion(kind, contactId, prompt));
  if (!reply) throw new AgentInvalidReplyError(kind === 'talk' ? 'agents/region-talk' : 'agents/region-open', 'operational', 'no reply text');
  return reply;
};

export const requestRegionReply = (state: GameState, playerId: string, contactId: string, message: string, history: RegionMessage[]): Promise<string> => {
  const profile = regionProfileByContact(contactId);
  if (!profile) return Promise.reject(new Error(`Unknown region contact ${contactId}`));
  return ask('talk', contactId, buildRegionTalkPrompt(state, playerId, profile.assetId, message, history));
};

export const requestRegionOpening = (state: GameState, playerId: string, contactId: string, reasonToWrite: string, history: RegionMessage[]): Promise<string> => {
  const profile = regionProfileByContact(contactId);
  if (!profile) return Promise.reject(new Error(`Unknown region contact ${contactId}`));
  return ask('open', contactId, buildRegionOpenPrompt(state, playerId, profile.assetId, reasonToWrite, history));
};

// ---------------------------------------------------------------------------
// What the gamemaster hears
// ---------------------------------------------------------------------------

/** Most characters of one region's conversation that go to the gamemaster, newest kept. */
export const REGION_TALK_CAP = 2000;
const MESSAGE_CAP = 500;

/** The conversation with one region since the last ruling (messages stamped with the current quarter), verbatim but capped. */
export const regionSaid = (profile: RegionProfile, turn: number): Array<{ from: string; said: string }> => {
  const recent = getRegionThread(profile.contactId).filter((m) => m.turn === turn);
  const kept: Array<{ from: string; said: string }> = [];
  let used = 0;
  for (const message of recent.reverse()) {
    const said = clip(message.content, MESSAGE_CAP);
    if (used + said.length > REGION_TALK_CAP) break;
    used += said.length;
    kept.unshift({ from: message.role === 'user' ? 'the player' : profile.name, said });
  }
  return kept;
};

/**
 * The ruling request's section on the regions: each region's stance in words and what the player and the region said to
 * each other since the last ruling. A region's words bind nothing; the gamemaster weighs them.
 */
export const regionTalkSection = (state: GameState) => ({
  note: 'Regions are actors with interests of their own. Below is what the player and each region said to each other since the last ruling, verbatim. Nothing a region said is settled; you decide what it means. Weigh what the player promised and what the region asked for.',
  regions: REGION_PROFILES.map((profile) => ({
    id: profile.assetId,
    region: profile.label,
    representative: profile.name,
    stance: regionStance(alignmentOf(state, profile.assetId)),
    wants: profile.wants,
    conversation: regionSaid(profile, state.turn),
  })),
});

// ---------------------------------------------------------------------------
// A region writes first (at most one per quarter)
// ---------------------------------------------------------------------------

/** Points of alignment in one quarter that make a region speak up. */
export const REGION_SPEAKS_AT = 5;

export interface RegionVoice { assetId: string; contactId: string; reason: string; score: number }

/**
 * After a ruled quarter: the one region that may write to the player, or null. A region qualifies when its alignment moved
 * by `REGION_SPEAKS_AT` or more over the quarter (`moves`: assetId to points, + toward the US bloc) or a public situation
 * opened there. The strongest wins; a tie goes to the earlier region in the list.
 */
export const chooseRegionVoice = (state: GameState, playerId: string, moves: Record<string, number>): RegionVoice | null => {
  const candidates: RegionVoice[] = [];
  for (const profile of REGION_PROFILES) {
    const delta = moves[profile.assetId] ?? 0;
    const opened = getOpenSituations(state).filter((s) => s.openedTurn === state.turn
      && (s.visibleTo === 'all' || s.visibleTo.includes(playerId))
      && situationRegion(s) === profile.assetId);
    const reasons: string[] = [];
    let score = 0;
    if (Math.abs(delta) >= REGION_SPEAKS_AT) {
      reasons.push(`Your own alignment has just moved about ${Math.round(Math.abs(delta))} points toward the ${blocName(delta > 0 ? 'us' : 'prc')} bloc in a single quarter.`);
      score += Math.abs(delta);
    }
    if (opened.length) {
      reasons.push(`A situation has opened that touches you: ${opened[0].title}. ${clip(opened[0].description, 200)}`);
      score += 8;
    }
    if (reasons.length) candidates.push({ assetId: profile.assetId, contactId: profile.contactId, reason: reasons.join(' '), score });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] ?? null;
};
