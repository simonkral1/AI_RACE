/**
 * Setting: which tier rules a quiet quarter.
 * A quiet quarter has no open launch window, no crisis-stage lab and no situation due (`isQuietQuarter`).
 * By default quiet quarters use the operational tier, which answers several times faster; every other quarter
 * uses the strategic tier. To send every quarter to the strategic tier, add `?quiet_gm=strategic` to the
 * address or set `localStorage['agi_race_quiet_gm']='strategic'`.
 */
const KEY = 'agi_race_quiet_gm';

export const quietQuartersUseOperational = (): boolean => {
  try {
    if (typeof window !== 'undefined') {
      const fromAddress = new URLSearchParams(window.location.search).get('quiet_gm');
      if (fromAddress === 'strategic') return false;
      if (fromAddress === 'operational') return true;
    }
    if (typeof localStorage !== 'undefined') return localStorage.getItem(KEY) !== 'strategic';
  } catch {
    // Storage can be blocked; the default applies.
  }
  return true;
};

export const setQuietQuartersOperational = (on: boolean): void => {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'strategic');
  } catch {
    // Ignore.
  }
};
