/**
 * Interface state of the command rail that is not game state: which tab is open, who you are talking to,
 * what has been read, drafts, typing and failure flags. It lives here (not in the DOM) so the rail can be
 * rebuilt on every render without losing the player's place.
 */
import type { Posture } from '../../core/types.js';

export type RailTab = 'orders' | 'talk' | 'brief' | 'standing';
export const RAIL_TABS: readonly RailTab[] = ['orders', 'talk', 'brief', 'standing'];

/** The Talk contact id of the analyst. Faction contacts use their faction id. */
export const ADVISOR_ID = 'advisor';

export interface RailFailure {
  /** What happened, in plain words. */
  message: string;
  /** The player message that was not answered; Retry sends it again. */
  text: string;
  /** Set when the unanswered thing is an agreement offer: Retry asks the faction's agent again. */
  offerId?: string;
}

export interface RailState {
  tab: RailTab;
  /** Open conversation in Talk: ADVISOR_ID or a faction id. */
  contact: string;
  /** Last quarter the rail rendered; a larger turn means a quarter just resolved. */
  lastTurn: number | null;
  /** Messages already read per contact (count of entries in that thread). */
  seen: Record<string, number>;
  /** Unsent text per contact. */
  drafts: Record<string, string>;
  /** Contacts whose reply is being written. */
  typing: Set<string>;
  /** Contacts whose last request failed. */
  failures: Map<string, RailFailure>;
  /** Offers made by the player that are waiting on an answer from the other side. */
  thinkingOffers: Set<string>;
  /** Posture change the interpreter prepared; committed when the quarter advances. */
  preparedPosture: Partial<Posture> | null;
  /** Scroll memory per scroll region (`orders`, `talk:<contact>`, `brief`, `standing`). */
  scrollMemory: Record<string, { top: number; bottom: boolean }>;
  /** Brief narrative streaming: the text being typed in and how much of it is shown. */
  stream: { text: string; shown: number; done: boolean };
  /** Open state of collapsible parts that must survive a re-render. */
  open: Record<string, boolean>;
}

const fresh = (): RailState => ({
  tab: 'orders',
  contact: ADVISOR_ID,
  lastTurn: null,
  seen: {},
  drafts: {},
  typing: new Set(),
  failures: new Map(),
  thinkingOffers: new Set(),
  preparedPosture: null,
  scrollMemory: {},
  stream: { text: '', shown: 0, done: true },
  open: {},
});

export const rail: RailState = fresh();

/** New campaign or reset: forget everything about the previous one. */
export const resetRailState = (): void => {
  Object.assign(rail, fresh());
};

/** Year and quarter label for a turn number, matching the header ("2026 Q1"). */
export const quarterLabel = (turn: number): string => `${2026 + Math.floor(turn / 4)} Q${(turn % 4) + 1}`;
