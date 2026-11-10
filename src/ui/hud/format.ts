/** Quarter-over-quarter delta formatting for the resource bar. */

export type DeltaDirection = 'up' | 'down' | 'flat';
export type DeltaTone = 'good' | 'bad' | 'flat';

export interface FormattedDelta {
  text: string;
  direction: DeltaDirection;
}

const MINUS = '−';

/** Format a change; anything that rounds to zero is "flat". Null (no previous quarter) gives null. */
export function formatDelta(delta: number | null | undefined, digits = 0, suffix = ''): FormattedDelta | null {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return null;
  const factor = 10 ** digits;
  const rounded = Math.round(delta * factor) / factor;
  if (rounded === 0) return { text: `0${suffix}`, direction: 'flat' };
  const body = Math.abs(rounded).toFixed(digits);
  return rounded > 0 ? { text: `+${body}${suffix}`, direction: 'up' } : { text: `${MINUS}${body}${suffix}`, direction: 'down' };
}

/** Whether a change is good news. For launch risk, up is bad. */
export function deltaTone(direction: DeltaDirection, higherIsBetter = true): DeltaTone {
  if (direction === 'flat') return 'flat';
  return (direction === 'up') === higherIsBetter ? 'good' : 'bad';
}

/** Signed per-quarter income, e.g. "+4.2/q" or "-2.4/q". */
export const formatIncome = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return '0/q';
  return `${rounded > 0 ? '+' : MINUS}${Math.abs(rounded).toFixed(1)}/q`;
};

export const formatBandPercent = (band: { low: number; high: number }): string =>
  `${Math.round(band.low * 100)}–${Math.round(band.high * 100)}%`;
