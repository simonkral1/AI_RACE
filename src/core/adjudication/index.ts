/** Gamemaster adjudication: the engine side (Plans/OVERHAUL_V2.md section 15). */
export * from './types.js';
export { QUARTER_RULING_SCHEMA } from './schema.js';
export { validateQuarterRuling, clampQuarterRuling } from './validate.js';
export { applyQuarterRuling, type ApplyOptions } from './apply.js';
export { resolveQuarterByRuling, tickSituations, type ResolveByRulingOptions } from './quarter.js';
export { buildPrecedents } from './precedents.js';
export { getSituations, getOpenSituations, getSituation, situationsVisibleTo } from './situations.js';
export { ensureRulingLog, getRulingHistory, dueFollowUps, clearDueFollowUps } from './log.js';
