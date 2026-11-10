/**
 * Research choices for scripted (non-player) factions and for the balance harness's policies.
 *
 * The player always chooses their own research; a faction that is not the player picks through this module
 * whenever one of its tracks has no project. Each persona has weights per bet; a seeded per-faction jitter
 * makes games differ; a few circumstances (an assurance drop, an agreement in hand) move the weights.
 * Nothing here reads the hidden launch-risk value.
 *
 * Personas (Plans/OVERHAUL_V2.md section 13):
 *  - OpenBrain: Reasoning, Supervised automation, Verified build; deep on Alignment and Interpretability.
 *  - Nexus: Agents, Closed loop, Crash program, Efficient inference; thin on safety.
 *  - DeepCent: Scale, Closed loop (Open collaboration while it holds an agreement), Datacenter engineering and Security.
 *  - Governments: their own defaults (US Executive: light touch, oversight and diplomacy; PRC Executive: hard enforcement, national program).
 */
import { BALANCE } from '../core/constants.js';
import { activeAgreements, ensureCampaignState } from '../core/campaign.js';
import { chooseResearch, getCurrentProject, getStartableBets } from '../core/researchChoice.js';
import type { ResearchBet } from '../core/researchBets.js';
import { getGeneration } from '../core/risk.js';
import type { FactionState, GameState, ResearchTrack } from '../core/types.js';

/** `persona`: by faction. `rush`, `safety`, `balanced`: the harness's generic styles. `random`: any startable bet. `none`: nothing. */
export type ResearchStyle = 'persona' | 'rush' | 'safety' | 'balanced' | 'random' | 'none';

interface Profile {
  /** Weight by bet id, or `line:<id>` for every level of a bet line. Missing entries use `DEFAULTS`. */
  weights: Record<string, number>;
  /** Points taken off a line's weight for each level beyond the first (a thin persona stops early). */
  levelPenalty: number;
}

const DEFAULTS = { milestone: 120, fork: 40, bet: 30, project: 30 };

const OPENBRAIN: Profile = {
  levelPenalty: 0,
  weights: {
    cap_reasoning: 100, cap_agents: 55, cap_scale: 50,
    cap_supervised_automation: 100, cap_open_collaboration: 55, cap_closed_loop: 40,
    cap_verified_build: 100, cap_staged_release: 55, cap_crash_program: 35,
    'line:safe_align': 105, 'line:safe_interp': 100, 'line:safe_evals': 80, 'line:safe_control': 70,
    'line:ops_security': 55, ops_efficient_inference: 40, ops_datacenter_engineering: 45, ops_offensive_cyber: 5,
    pol_policy_shop: 50, pol_open_weights: 12,
  },
};

const NEXUS: Profile = {
  levelPenalty: 25,
  weights: {
    cap_agents: 100, cap_reasoning: 60, cap_scale: 55,
    cap_closed_loop: 100, cap_open_collaboration: 50, cap_supervised_automation: 35,
    cap_crash_program: 100, cap_staged_release: 60, cap_verified_build: 30,
    'line:safe_evals': 60, 'line:safe_align': 45, 'line:safe_control': 28, 'line:safe_interp': 25,
    'line:ops_security': 50, ops_efficient_inference: 110, ops_datacenter_engineering: 85, ops_offensive_cyber: 45,
    pol_policy_shop: 30, pol_open_weights: 8,
  },
};

const DEEPCENT: Profile = {
  levelPenalty: 15,
  weights: {
    cap_scale: 100, cap_agents: 60, cap_reasoning: 50,
    cap_closed_loop: 90, cap_open_collaboration: 40, cap_supervised_automation: 20,
    cap_crash_program: 100, cap_staged_release: 40, cap_verified_build: 25,
    'line:safe_evals': 55, 'line:safe_align': 40, 'line:safe_control': 32, 'line:safe_interp': 30,
    'line:ops_security': 105, ops_efficient_inference: 70, ops_datacenter_engineering: 110, ops_offensive_cyber: 60,
    pol_policy_shop: 55, pol_open_weights: 10,
  },
};

const US_GOV: Profile = {
  levelPenalty: 0,
  weights: {
    gov_light_touch: 100, gov_hard_enforcement: 35,
    'line:gov_oversight': 100, 'line:gov_diplomacy': 90, 'line:gov_program': 55,
  },
};

const CN_GOV: Profile = {
  levelPenalty: 0,
  weights: {
    gov_hard_enforcement: 100, gov_light_touch: 35,
    'line:gov_program': 100, 'line:gov_diplomacy': 80, 'line:gov_oversight': 70,
  },
};

/** Generic styles for the balance harness (labs). Governments always use their own profile. */
const STYLES: Record<'rush' | 'safety' | 'balanced', Profile> = {
  rush: {
    levelPenalty: 0,
    weights: {
      cap_agents: 100, cap_scale: 90, cap_reasoning: 40,
      cap_closed_loop: 100, cap_open_collaboration: 40, cap_supervised_automation: 20,
      cap_crash_program: 100, cap_staged_release: 40, cap_verified_build: 20,
      ops_datacenter_engineering: 90, ops_efficient_inference: 60, 'line:ops_security': 40, ops_offensive_cyber: 30,
      'line:safe_interp': 0, 'line:safe_align': 0, 'line:safe_control': 0, 'line:safe_evals': 0,
      pol_policy_shop: 0, pol_open_weights: 0,
    },
  },
  safety: {
    levelPenalty: 0,
    weights: {
      cap_reasoning: 100, cap_agents: 40, cap_scale: 40,
      cap_supervised_automation: 100, cap_closed_loop: 20, cap_open_collaboration: 40,
      cap_verified_build: 100, cap_staged_release: 50, cap_crash_program: 20,
      'line:safe_align': 100, 'line:safe_interp': 100, 'line:safe_control': 95, 'line:safe_evals': 100,
      'line:ops_security': 60, ops_efficient_inference: 30, ops_datacenter_engineering: 30, ops_offensive_cyber: 0,
      pol_policy_shop: 50, pol_open_weights: 0,
    },
  },
  balanced: {
    levelPenalty: 5,
    weights: {
      cap_reasoning: 90, cap_agents: 70, cap_scale: 70,
      cap_supervised_automation: 90, cap_closed_loop: 60, cap_open_collaboration: 50,
      cap_verified_build: 90, cap_staged_release: 50, cap_crash_program: 40,
      'line:safe_align': 80, 'line:safe_interp': 75, 'line:safe_control': 60, 'line:safe_evals': 85,
      'line:ops_security': 50, ops_efficient_inference: 60, ops_datacenter_engineering: 65, ops_offensive_cyber: 10,
      pol_policy_shop: 45, pol_open_weights: 0,
    },
  },
};

const PERSONAS: Record<string, Profile> = {
  us_lab_a: OPENBRAIN,
  us_lab_b: NEXUS,
  cn_lab: DEEPCENT,
  us_gov: US_GOV,
  cn_gov: CN_GOV,
};

const profileFor = (faction: FactionState, style: ResearchStyle): Profile => {
  if (faction.type === 'government') return PERSONAS[faction.id] ?? (faction.id.startsWith('cn_') ? CN_GOV : US_GOV);
  if (style === 'rush' || style === 'safety' || style === 'balanced') return STYLES[style];
  return PERSONAS[faction.id] ?? STYLES.balanced;
};

/** FNV-1a over a string and a seed, as a number in [0, 1). */
const hash01 = (seed: number, text: string): number => {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h / 4294967296;
};

/** The faction's research seed, drawn once from the game's rng so that games differ and a game stays consistent. */
const researchSeed = (state: GameState, factionId: string, rng: () => number): number => {
  const campaign = ensureCampaignState(state).factions[factionId];
  if (campaign.researchSeed === undefined) campaign.researchSeed = Math.floor(rng() * 2147483647);
  return campaign.researchSeed;
};

const baseWeight = (profile: Profile, bet: ResearchBet): number => {
  const direct = profile.weights[bet.id];
  if (direct !== undefined) return direct;
  const line = bet.line ? profile.weights[`line:${bet.line}`] : undefined;
  if (line !== undefined) return line;
  return DEFAULTS[bet.kind];
};

/** Score a startable bet for a faction: persona weight, level penalty, circumstance, seeded jitter. */
export const scoreBet = (state: GameState, faction: FactionState, bet: ResearchBet, style: ResearchStyle, seed: number): number => {
  const profile = profileFor(faction, style);
  const A = BALANCE.bets.ai;
  let score = baseWeight(profile, bet) - ((bet.level ?? 1) - 1) * profile.levelPenalty;
  // Circumstances.
  if (faction.id === 'cn_lab' && style === 'persona') {
    const partnered = activeAgreements(state, faction.id).length > 0;
    if (bet.id === 'cap_open_collaboration' && partnered) score += 60;
    if (bet.id === 'cap_closed_loop' && partnered) score -= 25;
  }
  if (faction.type === 'lab' && bet.track === 'safety' && bet.branch === 'safety' && style !== 'rush') {
    if (getGeneration(faction) >= 1 && faction.safetyScore < BALANCE.risk.required - 25) score += A.assuranceBoost;
  }
  return score + (hash01(seed, bet.id) - 0.5) * 2 * A.jitter;
};

/**
 * Start a project on every track of `factionId` that has none, by the faction's persona (or the harness style).
 * Returns the ids started. `none` starts nothing; `random` picks uniformly among startable bets.
 */
export const chooseAiResearch = (state: GameState, factionId: string, rng: () => number, style: ResearchStyle = 'persona'): string[] => {
  const faction = state.factions[factionId];
  if (!faction || style === 'none' || state.gameOver) return [];
  const started: string[] = [];
  const tracks: ResearchTrack[] = ['capability', 'safety'];
  const seed = style === 'random' ? 0 : researchSeed(state, factionId, rng);
  for (const track of tracks) {
    if (getCurrentProject(state, factionId, track)) continue;
    const options = getStartableBets(faction, track);
    if (options.length === 0) continue;
    let pick: ResearchBet | undefined;
    if (style === 'random') {
      pick = options[Math.floor(rng() * options.length)];
    } else {
      const scored = options
        .map((bet) => ({ bet, score: scoreBet(state, faction, bet, style, seed) }))
        .filter((entry) => entry.score >= BALANCE.bets.ai.minScore)
        .sort((a, b) => b.score - a.score);
      pick = scored[0]?.bet;
      // Games differ: for a fork, a seeded roll per faction and fork can make the persona take its second choice.
      if (pick?.kind === 'fork' && hash01(seed, `deviation:${pick.fork}`) < BALANCE.bets.ai.deviation) {
        pick = scored.find((entry) => entry.bet.fork === pick!.fork && entry.bet.id !== pick!.id)?.bet ?? pick;
      }
    }
    if (pick && chooseResearch(state, factionId, pick.id).ok) started.push(pick.id);
  }
  return started;
};
