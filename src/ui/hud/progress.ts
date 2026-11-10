/**
 * Progress through the four milestones of a faction's track (labs: capability, governments: program).
 *
 * The engine only exposes how many milestones are done. Progress inside the current segment is derived
 * from the research chain: the share of the next milestone's prerequisite cost that is already owned.
 * The milestone ids mirror `researchStrategy.ts` (not exported there).
 */

import { TECH_TREE } from '../../data/techTree.js';

export const LAB_MILESTONE_IDS = ['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough'] as const;
export const GOV_MILESTONE_IDS = [
  'gov_model_eval_authority',
  'gov_incident_reporting_mandate',
  'gov_treaty_verification_protocols',
  'gov_global_safety_backstop',
] as const;

export const LAB_MILESTONE_LABELS = ['Foundation model', 'Reliable agents', 'Automated AI research', 'Deployment-ready system'] as const;
export const LAB_MILESTONE_SHORT = ['Foundation', 'Agents', 'AI research', 'Deployment'] as const;
export const GOV_MILESTONE_LABELS = ['Evaluation authority', 'Incident reporting', 'Treaty verification', 'Global safety backstop'] as const;

const byId = new Map(TECH_TREE.map((node) => [node.id, node]));
const closureCache = new Map<string, Set<string>>();

/** A tech and everything it transitively requires. */
const closure = (id: string): Set<string> => {
  const cached = closureCache.get(id);
  if (cached) return cached;
  const out = new Set<string>();
  const visit = (techId: string): void => {
    if (out.has(techId)) return;
    const node = byId.get(techId);
    if (!node) return;
    out.add(techId);
    node.prereqs.forEach(visit);
  };
  visit(id);
  closureCache.set(id, out);
  return out;
};

export interface SegmentProgress {
  /** Milestones owned, 0-4. */
  generation: number;
  /** Share of the current segment completed, 0 to just under 1. Always 0 once all four are owned. */
  progress: number;
}

export function segmentProgress(kind: 'lab' | 'government', unlocked: ReadonlySet<string>): SegmentProgress {
  const ids = kind === 'government' ? GOV_MILESTONE_IDS : LAB_MILESTONE_IDS;
  const generation = ids.filter((id) => unlocked.has(id)).length;
  const nextIndex = ids.findIndex((id) => !unlocked.has(id));
  if (nextIndex < 0) return { generation, progress: 0 };

  const earlier = new Set<string>();
  for (let i = 0; i < nextIndex; i += 1) closure(ids[i]).forEach((tech) => earlier.add(tech));
  let total = 0;
  let owned = 0;
  for (const techId of closure(ids[nextIndex])) {
    if (earlier.has(techId)) continue;
    const cost = byId.get(techId)?.cost ?? 0;
    total += cost;
    if (unlocked.has(techId)) owned += cost;
  }
  const progress = total <= 0 ? 0 : Math.min(0.99, Math.max(0, owned / total));
  return { generation, progress };
}
