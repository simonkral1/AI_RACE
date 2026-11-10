/**
 * Pure geometry and knowledge rules for the race strip.
 *
 * The track runs from 0 (nothing shipped) to 4 (all four milestones). A faction in generation g sits in
 * segment g..g+1. Generation is public; progress inside the segment is exact only for the player and for
 * rivals on which the player holds fresh inspection or espionage intel.
 */

export const TRACK_LENGTH = 4;

export type Knowledge = 'exact' | 'band' | 'none';

export interface Whisker {
  low: number;
  high: number;
}

export interface PipPlacement {
  /** Pip position on the track, 0-4. */
  pos: number;
  /** Uncertainty range across what the player can know; null when the position is exact. */
  whisker: Whisker | null;
}

const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

export const trackPosition = (generation: number, progress: number): number => {
  const g = clamp(Math.round(generation), 0, TRACK_LENGTH);
  return g >= TRACK_LENGTH ? TRACK_LENGTH : g + clamp(progress, 0, 1);
};

export const trackPercent = (pos: number): number => (clamp(pos, 0, TRACK_LENGTH) / TRACK_LENGTH) * 100;

/** How much the observer knows about a target's progress inside its segment. */
export function knowledgeFromIntel(
  isOwn: boolean,
  report: { source: 'inspection' | 'espionage' | 'publication'; expires: number } | undefined | null,
  turn: number,
): Knowledge {
  if (isOwn) return 'exact';
  if (!report || report.expires < turn) return 'none';
  return report.source === 'publication' ? 'band' : 'exact';
}

/**
 * Where to draw a faction and how wide its whisker is.
 *  exact: true position, no whisker.
 *  band (publication-grade intel): the quarter of the segment containing the truth.
 *  none: centre of the segment, whisker across all of it. Progress never leaks without intel.
 */
export function placePip(generation: number, progress: number, knowledge: Knowledge): PipPlacement {
  const g = clamp(Math.round(generation), 0, TRACK_LENGTH);
  if (g >= TRACK_LENGTH) return { pos: TRACK_LENGTH, whisker: null };
  if (knowledge === 'exact') return { pos: g + clamp(progress, 0, 1), whisker: null };
  if (knowledge === 'band') {
    const low = g + Math.floor(clamp(progress, 0, 0.999) * 4) / 4;
    return { pos: low + 0.125, whisker: { low, high: low + 0.25 } };
  }
  return { pos: g + 0.5, whisker: { low: g, high: g + 1 } };
}

export interface RaceEntry {
  id: string;
  name: string;
  pos: number;
  whisker: Whisker | null;
}

export interface RaceSummary {
  /** Short line for the strip header. */
  headline: string;
  /** Very short form for narrow strips. */
  short: string;
  /** Full sentence for the tooltip. */
  detail: string;
  tone: 'ahead' | 'behind' | 'close';
  /** True when the comparison rests on an estimate. */
  estimated: boolean;
}

const milestones = (value: number): string => (Math.round(value * 10) / 10).toFixed(1);

/**
 * Who is ahead, by how much, and how sure. The player's lab is compared with the best rival lab;
 * a government player is shown the overall leader instead.
 */
export function summarizeRace(labs: RaceEntry[], playerId: string): RaceSummary {
  const player = labs.find((lab) => lab.id === playerId);
  const rivals = labs.filter((lab) => lab.id !== playerId);
  if (labs.length === 0) return { headline: 'No labs in the race', short: '', detail: 'No laboratories are on the track.', tone: 'close', estimated: false };

  if (!player) {
    const leader = [...labs].sort((a, b) => b.pos - a.pos)[0];
    const estimated = leader.whisker !== null;
    return {
      headline: `${leader.name} leads${estimated ? ' (est.)' : ''}`,
      short: 'Leader unknown',
      detail: `${leader.name} is furthest along the track${estimated ? ', but its progress inside the current milestone is unverified' : ''}.`,
      tone: 'close',
      estimated,
    };
  }
  if (rivals.length === 0) return { headline: 'You are alone on the track', short: 'Alone', detail: 'No rival labs.', tone: 'ahead', estimated: false };

  const best = [...rivals].sort((a, b) => b.pos - a.pos)[0];
  const diff = player.pos - best.pos;
  const half = best.whisker ? (best.whisker.high - best.whisker.low) / 2 : 0;
  const estimated = half > 0;
  if (Math.abs(diff) <= half) {
    return {
      headline: `Close with ${best.name}`,
      short: 'Too close',
      detail: `${best.name} is within the range of what you can know, so the race is too close to call. Inspection or espionage would narrow it.`,
      tone: 'close',
      estimated,
    };
  }
  const gap = `${estimated ? '~' : ''}${milestones(Math.abs(diff))}`;
  if (diff > 0) {
    return {
      headline: `You lead by ${gap}`,
      short: `Ahead ${gap}`,
      detail: `You are ${gap} milestones ahead of ${best.name}${estimated ? ' (estimate; its progress is unverified)' : ''}.`,
      tone: 'ahead',
      estimated,
    };
  }
  return {
    headline: `${best.name} leads by ${gap}`,
    short: `Behind ${gap}`,
    detail: `${best.name} is ${gap} milestones ahead of you${estimated ? ' (estimate; its progress is unverified)' : ''}.`,
    tone: 'behind',
    estimated,
  };
}
