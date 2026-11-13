import type { AgreementKind } from '../../core/campaign.js';

/** One message in a Talk thread. `turn` is the quarter it was sent in (stamped when it is stored). */
export interface ThreadMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp?: number;
  turn?: number;
}

/** Kept under its old name: other modules store faction messages with this shape. */
export type FactionChatMessage = ThreadMessage;

export interface ContactView {
  id: string;
  name: string;
  kind: 'advisor' | 'lab' | 'government' | 'region';
  unread: number;
  /** A decision is waiting in this thread (an offer to answer). */
  needsYou: boolean;
  typing: boolean;
  /** Short role line under the name. */
  role: string;
  /** Something the player should know before writing, e.g. an open launch window. */
  status: string | null;
}

export interface OfferView {
  id: string;
  kind: AgreementKind;
  label: string;
  terms: string;
  /** incoming: you decide; outgoing: they decide; active: in force. */
  state: 'incoming' | 'outgoing' | 'active';
  /** Quarters left for an active agreement. */
  remaining: number | null;
  endTurn: number | null;
}

export interface Suggestion {
  id: string;
  /** Short chip label. */
  label: string;
  /** Plain-language text placed in the composer. */
  text: string;
}

export interface ThreadView {
  contact: ContactView;
  messages: ThreadMessage[];
  offers: OfferView[];
  typing: boolean;
  failure: { message: string } | null;
  openers: Suggestion[];
  draft: string;
}
