/**
 * Interface state for the deployment-window board and the launch beat. Not game state, never saved:
 * what the player could see before a launch, which banner they dismissed, and the beat on screen.
 */
import type { LaunchOutcome } from '../../core/risk.js';

export interface BeatData {
  labId: string;
  outcome: LaunchOutcome;
  /** The band the player saw before the launch; null when they had no read on it. */
  shownBand: { low: number; high: number } | null;
  /** Where the band came from ("Inspection", "Internal records", ...). */
  shownSource: string;
  /** The turn this was detected on. */
  turn: number;
}

export interface LaunchUiState {
  /** Launch resolutions already seen in the log; -1 until the first sync of a campaign. */
  seen: number;
  /** The player's last view of each open window's band, keyed by lab id. */
  shown: Record<string, { low: number; high: number; source: string } | null>;
  dismissed: Set<string>;
  beat: BeatData | null;
  queue: BeatData[];
}

export const launchUi: LaunchUiState = { seen: -1, shown: {}, dismissed: new Set(), beat: null, queue: [] };

export const resetLaunchUi = (): void => {
  launchUi.seen = -1;
  launchUi.shown = {};
  launchUi.dismissed = new Set();
  launchUi.beat = null;
  launchUi.queue = [];
};

export const bannerKey = (labId: string, announcedTurn: number): string => `${labId}:${announcedTurn}`;
