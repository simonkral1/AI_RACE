/**
 * Reading launches out of the event log. The engine writes one `describeLaunch` line per resolved launch
 * (src/core/risk.ts); this is the only place the interface turns those lines back into outcomes.
 */
import type { GameState } from '../../core/types.js';
import type { LaunchOutcome } from '../../core/risk.js';

export interface LaunchResolution {
  labId: string;
  outcome: LaunchOutcome;
  /** The log line it came from. */
  text: string;
}

const OUTCOME_TEXT: Array<[string, LaunchOutcome]> = [
  [' and the system held.', 'success'],
  [' and it failed, but the failure was contained.', 'contained'],
  [' and it failed catastrophically.', 'catastrophe'],
];

/** Parse one log line; null when it is not a launch resolution. */
export const parseLaunchLine = (state: GameState, line: string): LaunchResolution | null => {
  if (!line.includes(' launched AGI (')) return null;
  const faction = Object.values(state.factions).find((f) => f.type === 'lab' && line.startsWith(`${f.name} launched AGI (`));
  if (!faction) return null;
  for (const [suffix, outcome] of OUTCOME_TEXT) {
    if (line.endsWith(suffix)) return { labId: faction.id, outcome, text: line };
  }
  return null;
};

/** Every launch resolution in the log, oldest first. */
export const launchResolutions = (state: GameState): LaunchResolution[] =>
  state.log.map((line) => parseLaunchLine(state, line)).filter((item): item is LaunchResolution => item !== null);
