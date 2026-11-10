/**
 * Persistence and start policy. A finished or skipped tour is never offered again automatically;
 * "Replay tutorial" in the gear menu starts it on demand.
 */

export const TUTORIAL_STORAGE_KEY = 'agi_race_tutorial_v2';

export type TutorialRecord = 'completed' | 'skipped';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined;

export const readTutorialRecord = (storage: StorageLike): TutorialRecord | null => {
  try {
    const value = storage?.getItem(TUTORIAL_STORAGE_KEY);
    return value === 'completed' || value === 'skipped' ? value : null;
  } catch {
    return null;
  }
};

export const writeTutorialRecord = (storage: StorageLike, record: TutorialRecord): void => {
  try {
    storage?.setItem(TUTORIAL_STORAGE_KEY, record);
  } catch {
    // Private mode or blocked storage: the tour may be offered again next time.
  }
};

export const clearTutorialRecord = (storage: StorageLike): void => {
  try {
    storage?.removeItem(TUTORIAL_STORAGE_KEY);
  } catch {
    // ignore
  }
};

/** Automatic start: first campaign only, never under `?autostart=1` or `?tutorial=0`. */
export const shouldAutoStartTutorial = (search: string, storage: StorageLike): boolean => {
  const params = new URLSearchParams(search);
  if (params.get('autostart') === '1') return false;
  if (params.get('tutorial') === '0') return false;
  return readTutorialRecord(storage) === null;
};
