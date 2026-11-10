import type { TechNode } from '../core/types.js';
import { RESEARCH_BETS } from './researchBets.js';

/**
 * The technology list the game plays on: the 47 research bets of Plans/OVERHAUL_V2.md section 12,
 * viewed as `TechNode`s so older readers keep working. The source of truth is `src/data/researchBets.ts`
 * and the rules over it live in `src/core/researchBets.ts`; fork exclusivity and `anyOf` are enforced there
 * (and in `src/core/researchChoice.ts`), not by this list.
 *
 * `prereqs` here also contains the previous level of a bet line, so graph readers see the ordering.
 */
export const TECH_TREE: TechNode[] = RESEARCH_BETS.map((bet) => ({
  id: bet.id,
  name: bet.name,
  branch: bet.branch,
  allowedFor: bet.allowedFor,
  cost: bet.cost,
  prereqs: bet.line && bet.level && bet.level > 1 ? [...bet.prereqs, `${bet.line}_${bet.level - 1}`] : [...bet.prereqs],
  effects: bet.effects,
  anyOf: bet.anyOf,
  kind: bet.kind,
  track: bet.track,
  fork: bet.fork,
  forkLabel: bet.forkLabel,
  line: bet.line,
  lineName: bet.lineName,
  level: bet.level,
  irreversible: bet.irreversible,
  summary: bet.summary,
  tradeoff: bet.tradeoff,
}));
