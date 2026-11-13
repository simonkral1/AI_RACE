// UI Components - Barrel export

// Base utilities
export * from './base.js';

// Modal system
export {
  createModal,
  showModal,
  showConfirmModal,
  MODAL_STYLES,
  type ModalOptions,
  type ModalButton,
  type ModalInstance,
} from './Modal.js';

// Event Modal
export {
  EventModal,
  renderEventModal,
  EVENT_MODAL_STYLES,
  type EventModalCallbacks,
  type EventModalState,
} from './EventModal.js';

// Victory tracking
export {
  renderVictoryTracker,
  renderVictorySummary,
  renderMiniVictoryBars,
  VICTORY_TRACKER_STYLES,
  type VictoryTrackerOptions,
} from './VictoryTracker.js';

export {
  renderEndgameAnalysis,
  ENDGAME_ANALYSIS_STYLES,
  type EndgameAnalysisOptions,
  type EndgameStats,
  type TurningPoint,
} from './EndgameAnalysis.js';


// Faction display
export {
  renderFactionCard,
  renderFactionList,
  type FactionCardOptions,
  type RelationshipIndicator,
  type FactionListCallbacks,
  type FactionListOptions,
} from './FactionCard.js';



export {
  renderMiniRadarChart,
  renderFogOfWarRadarChart,
  RADAR_COLORS,
  valueToBand,
  getResourceBands,
  createResourceAxes,
  type RadarChartOptions,
} from './RadarChart.js';



// Research board and decision prompt
export { ResearchBoard, type ResearchBoardCallbacks } from './ResearchBoard.js';
export { showResearchDecision, type ResearchDecisionOptions } from './ResearchDecision.js';

// Expanded Command Center
export {
  renderExpandedCommandCenter,
  type ExpandedCommandCenterOptions,
  type ExpandedCommandCenterCallbacks,
} from './ExpandedCommandCenter.js';
