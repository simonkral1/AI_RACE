import { ActionChoice, GameState, TechNode } from '../../core/types.js';
import { type ActionReviewItem, ActionReviewModal } from '../components/ActionReviewModal.js';
import { type ChatMessage } from '../GamemasterPanel.js';
import { type DialogueLine } from '../../ai/dialogueAI.js';
import { type EventDefinition } from '../../data/events.js';
import { EventModal } from '../components/EventModal.js';
import { type FactionChatMessage } from '../rail/types.js';
import { type Gamemaster, createGamemaster } from '../../ai/gamemaster.js';
import { IntroSequence } from '../components/IntroSequence.js';
import { type NegotiationExchange } from '../../ai/negotiation.js';
import type { ResearchBoard } from '../components/ResearchBoard.js';
import { createInitialState } from '../../core/state.js';
import { mulberry32 } from '../../core/utils.js';
import { type HudSnapshot, emptySnapshot } from '../hud/adapter.js';
import { type RaceHistory, emptyHistory } from '../endgame/history.js';

// DOM element references
export const factionList = document.getElementById('factionList');
export const worldMapContainer = document.getElementById('worldMap');
export const recentActions = document.getElementById('recentActions');
export const commandCenterContainer = document.getElementById('commandCenter');
export const focusCard = document.getElementById('focusCard');
export const startOverlay = document.getElementById('startOverlay');
export const endgameOverlay = document.getElementById('endgameOverlay');
export const endgameTitle = document.getElementById('endgameTitle');
export const endgameSubtitle = document.getElementById('endgameSubtitle');
export const endgameMeta = document.getElementById('endgameMeta');
export const endgameReset = document.getElementById('endgameReset');
export const headerElement = document.querySelector('header.topbar') as HTMLElement | null;
export const ordersContainer = document.querySelector('.orders') as HTMLElement | null;
export const eventPanel = document.getElementById('eventPanel');
export const commsLog = document.getElementById('commsLog');
export const gamemasterContainer = document.getElementById('gamemasterPanel');
export const victoryTrackerContainer = document.getElementById('victoryTracker');
export const autoStart = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('autostart') === '1';
// Gamemaster AI instance and state
export const gamemaster: Gamemaster = createGamemaster({ agentsOnly: true });
export const factionChatHistory = new Map<string, FactionChatMessage[]>();
export const lastInboundTurnByFaction = new Map<string, number>();
export const ANALYST_TIMEOUT_MS = 60_000;
export const ACTION_REVIEW_TIMEOUT_MS = 50_000;
export const ACTION_REVIEW_AI_ERROR = 'The analyst could not review this action. The facts above are still accurate.';

export interface AppState {
  /** Resource-bar baseline: last quarter's values, for quarter-over-quarter deltas. UI only. */
  hud: HudSnapshot;
  /** One compact point per quarter (labs' generation and assurance), launches and windows, for the endgame chart. UI only. */
  history: RaceHistory;
  victoryTrackerCollapsed: boolean;
  seed: number;
  rng: () => number;
  state: GameState;
  playerFactionId: string;
  focusFactionId: string;
  activeOrderIndex: number;
  activeBranch: 'all' | TechNode['branch'];
  selectedTechId: string | null;
  pendingEvent: EventDefinition | null;
  pendingEventChoices: Map<string, string>;
  selectedMapFactionId: string | null;
  latestNegotiations: NegotiationExchange[];
  eventHistory: string[];
  commsFeed: DialogueLine[];
  campaignStarted: boolean;
  playerOrders: ActionChoice[];
  narrativeDirective: string;
  directiveDraft: string;
  lockedDirectives: string[];
  directiveInterpretationNote: string;
  directiveInterpretationSource: 'llm' | 'fallback' | 'error';
  directiveInterpretationPending: boolean;
  directiveInterpretationRequestKey: number;
  preparedDirective: string;
  /** The chief of staff's replies, one per message in `lockedDirectives` (null while unanswered). */
  cosReplies: Array<import('../../ai/chiefOfStaff.js').CosReply | null>;
  isAdvancing: boolean;
  gamemasterChatHistory: ChatMessage[];
  gamemasterNarrative: string;
  gamemasterLoading: boolean;
  /**
   * The analyst's summary for the last thing that needed one (opening briefing, quarter summary, event
   * introduction) did not arrive. The Brief says so and offers Retry, which runs `analystRetries`.
   */
  analystFailed: boolean;
  /** One retry per kind of analyst text that failed (`opening`, `summary`, `intro`); the Brief's Retry runs them all. */
  analystRetries: Map<string, () => void>;
  gamemasterPanelElement: HTMLElement | null;
  eventModalInstance: EventModal | null;
  /** Retained for the turn flow; Talk lives in the command rail now, so this is always null. */
  factionChatModalOverlay: HTMLElement | null;
  techTreeModalInstance: ResearchBoard | null;
  introSequenceInstance: IntroSequence | null;
  actionReviewModalInstance: ActionReviewModal | null;
  factionChatLoading: boolean;
  selectedChatFactionId: string;
  factionCommsUnreadCount: number;
  turnNarrativeFeed: string[];
  latestActionReviewItems: ActionReviewItem[];
  pendingActionReviewItems: ActionReviewItem[];
  actionReviewGenerationKey: number;
  turnAdvanceLoadingOverlay: HTMLElement | null;
  turnAdvanceLoadingDetail: HTMLElement | null;
  turnAdvanceLoadingShownAt: number;
  turnAdvanceLoadingHideTimer: ReturnType<typeof setTimeout> | null;
  renderErrorBanner: HTMLElement | null;
  shortcutsOverlayVisible: boolean;
}

/** Mutable session state shared by all UI modules. */
export const app: AppState = {
  hud: emptySnapshot(),
  history: emptyHistory(),
  victoryTrackerCollapsed: false,
  seed: 21,
  rng: mulberry32(21),
  state: createInitialState(),
  playerFactionId: 'us_lab_a',
  focusFactionId: 'us_lab_a',
  activeOrderIndex: 0,
  activeBranch: 'all',
  selectedTechId: null,
  pendingEvent: null,
  pendingEventChoices: new Map<string, string>(),
  selectedMapFactionId: null,
  latestNegotiations: [],
  eventHistory: [],
  commsFeed: [],
  campaignStarted: autoStart,
  playerOrders: [],
  narrativeDirective: '',
  directiveDraft: '',
  lockedDirectives: [],
  directiveInterpretationNote: 'Submit a directive to update your quarter plan.',
  directiveInterpretationSource: 'fallback',
  directiveInterpretationPending: false,
  directiveInterpretationRequestKey: 0,
  preparedDirective: '',
  cosReplies: [],
  isAdvancing: false,
  gamemasterChatHistory: [],
  gamemasterNarrative: '',
  gamemasterLoading: false,
  analystFailed: false,
  analystRetries: new Map<string, () => void>(),
  gamemasterPanelElement: null,
  eventModalInstance: null,
  factionChatModalOverlay: null,
  techTreeModalInstance: null,
  introSequenceInstance: null,
  actionReviewModalInstance: null,
  factionChatLoading: false,
  selectedChatFactionId: 'us_lab_b',
  factionCommsUnreadCount: 0,
  turnNarrativeFeed: [],
  latestActionReviewItems: [],
  pendingActionReviewItems: [],
  actionReviewGenerationKey: 0,
  turnAdvanceLoadingOverlay: null,
  turnAdvanceLoadingDetail: null,
  turnAdvanceLoadingShownAt: 0,
  turnAdvanceLoadingHideTimer: null,
  renderErrorBanner: null,
  shortcutsOverlayVisible: false,
};

export interface Hooks {
  render: (state: GameState) => void;
  resolveEventChoice: (choiceId: string) => void;
  reset: () => void;
  renderCommandCenter: () => void;
}

/** Late-bound cross-module callbacks (registered by the owning module at load). */
export const hooks = {} as Hooks;
