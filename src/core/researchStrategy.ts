import { aggregatePerks } from './researchBets.js';
import type { BetPerks } from './researchBets.js';
import type { FactionState } from './types.js';

/**
 * Derived strategic effects of the research bets a faction owns (Plans/OVERHAUL_V2.md section 12).
 * The tables that used to live here (162 old technologies) are gone: `aggregatePerks` over the owned ids is
 * the single source. Economy, risk and engine code read these fields and never look at individual bets.
 */
export type ResearchPerks = BetPerks;

export interface ResearchMilestone {
  label: string;
  /** Number of milestone technologies already completed. */
  index: number;
  /** Completion ratio in the inclusive range [0, 1]. */
  progress: number;
  nextTechId: string | null;
}

type Milestone = { id: string; label: string };

/** The four lab and four government milestone nodes (ids are unchanged from the old tree). */
const LAB_MILESTONES: Milestone[] = [
  { id: 'cap_foundation_model', label: 'Foundation model' },
  { id: 'cap_reliable_agent', label: 'Reliable agents' },
  { id: 'cap_ai_researcher', label: 'Automated AI research' },
  { id: 'cap_agi_breakthrough', label: 'Deployment-ready system' },
];

const GOVERNMENT_MILESTONES: Milestone[] = [
  { id: 'gov_model_eval_authority', label: 'Evaluation authority' },
  { id: 'gov_incident_reporting_mandate', label: 'Incident reporting' },
  { id: 'gov_treaty_verification_protocols', label: 'Treaty verification' },
  { id: 'gov_global_safety_backstop', label: 'Global safety backstop' },
];

/** The first milestone of a faction type: bets and projects need it before they can be started. */
export const firstMilestoneId = (type: FactionState['type']): string =>
  (type === 'government' ? GOVERNMENT_MILESTONES : LAB_MILESTONES)[0].id;

export const getResearchMilestone = (faction: FactionState): ResearchMilestone => {
  const milestones = faction.type === 'government' ? GOVERNMENT_MILESTONES : LAB_MILESTONES;
  const completed = milestones.filter(({ id }) => faction.unlockedTechs.has(id)).length;
  const next = milestones.find(({ id }) => !faction.unlockedTechs.has(id));
  const progress = milestones.length === 0 ? 1 : completed / milestones.length;
  const active = next ?? milestones[milestones.length - 1];

  return {
    label: active?.label ?? 'Research complete',
    index: completed,
    progress,
    nextTechId: next?.id ?? null,
  };
};

/** Combined perks of everything the faction owns. Old, unknown ids from earlier saves are ignored. */
export const getResearchPerks = (faction: FactionState): ResearchPerks => aggregatePerks(faction.unlockedTechs);

/**
 * The training-run perks, for the later training-run package (R4/E3). They are stored and aggregated here but
 * no run exists yet: milestones still complete when their cost is covered at the end of a quarter.
 */
export type TrainingRunPerks = Pick<BetPerks,
  'runThresholdDelta' | 'runCapitalMult' | 'runDurationDelta'
  | 'finalRunThresholdDelta' | 'finalRunCapitalMult' | 'finalRunDurationDelta' | 'finalRunAssurance'
  | 'stagedRelease' | 'stagedReleaseBandMult' | 'windowPublicEarlyQuarters' | 'hostsLabTrainingCompute'>;

export const getTrainingRunPerks = (faction: FactionState): TrainingRunPerks => {
  const p = getResearchPerks(faction);
  return {
    runThresholdDelta: p.runThresholdDelta,
    runCapitalMult: p.runCapitalMult,
    runDurationDelta: p.runDurationDelta,
    finalRunThresholdDelta: p.finalRunThresholdDelta,
    finalRunCapitalMult: p.finalRunCapitalMult,
    finalRunDurationDelta: p.finalRunDurationDelta,
    finalRunAssurance: p.finalRunAssurance,
    stagedRelease: p.stagedRelease,
    stagedReleaseBandMult: p.stagedReleaseBandMult,
    windowPublicEarlyQuarters: p.windowPublicEarlyQuarters,
    hostsLabTrainingCompute: p.hostsLabTrainingCompute,
  };
};
