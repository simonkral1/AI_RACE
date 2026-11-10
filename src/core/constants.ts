export const MAX_STAT = 100;
export const MIN_STAT = 0;

/**
 * @deprecated Launch is no longer gated by these thresholds (see BALANCE.risk and src/core/risk.ts).
 * Kept only because src/ai/llmDecision.ts still reads it for prompt text.
 */
export const SAFETY_THRESHOLDS = {
  faction: 85,
  global: 75,
};

export const ACTION_POINTS_PER_TURN = 2;
export const STARTING_RESEARCH_POINTS = 18;

export const OPENNESS_MULTIPLIERS = {
  open: {
    research: 0.9,
    trustDelta: 2,
    globalSafetyDelta: 1,
    safetyDelta: 0, // BALANCE.risk.faucets.openActionAssurance: open actions give no assurance
    capabilityDelta: 0,
  },
  secret: {
    research: 1.1,
    trustDelta: -3,
    globalSafetyDelta: -1,
    safetyDelta: -2,
    capabilityDelta: 1,
  },
};

export const DETECTION = {
  baseChance: 0.1,
  perExposure: 0.08,
  opsecFactor: 0.003,
  maxChance: 0.65,
};

export const ESPIONAGE = {
  baseSuccess: 0.35,
  opsecDefenseFactor: 0.004,
  opsecAttackFactor: 0.002,
};

export const TURN_START_YEAR = 2026;
export const TURN_START_QUARTER = 1;

// Game ends at turn 32 (2033 Q4) - 8 years of quarters
export const MAX_TURN = 32;

// Difficulty gates for decisive (non-deployment, non-time-limit) victories:
// dominant, public_trust, alliance, control.
// These must be earned, not stumbled into early or held for a single lucky turn.
export const EARLIEST_DECISIVE_TURN = 8;   // No decisive victory before 2028 (2 years in)
export const VICTORY_SUSTAIN_TURNS = 2;    // Condition must hold this many consecutive turns

// Government victory thresholds
export const GOVERNMENT_VICTORY = {
  allLabsSafeThreshold: 70,
  globalSafetyThreshold: 65,
};

/**
 * Every tunable number added by the v2 overhaul lives here, grouped by package.
 * Other packages add their own keys next to `risk`.
 */
export const BALANCE = {
  /** R3: assurance and launch risk (package E2). */
  risk: {
    /** Assurance a system needs before launch risk reaches its floor. */
    required: 90,
    /** point = base + assurance gap * perAssuranceGap + global-safety gap * perGlobalGap. */
    base: 0.02,
    perAssuranceGap: 0.012,
    globalSafetyFloor: 60,
    perGlobalGap: 0.004,
    pointMin: 0.02,
    pointMax: 0.90,
    /** Uncertainty band: half-width shrinks with evaluation and monitoring coverage. */
    bandHalfWidth: 0.20,
    bandHalfWidthPerPerk: 0.03,
    bandHalfWidthMin: 0.03,
    bandHalfWidthMax: 0.20,
    /** Extra half-width for DeepCent. */
    deepcentExtraHalfWidth: 0.05,
    /** How far riskBias (-1..1) shifts the band off the true value, as a share of the half-width. */
    biasShift: 0.6,
    /** Extra band width on each side for publication-grade intel on a rival. */
    publicationBandWiden: 0.08,
    /** Contained failure covers min(point * containedRatio, containedCeiling - point) above point. */
    containedRatio: 0.8,
    containedCeiling: 0.95,
    /** Assurance decay at each lab milestone unlock. */
    decay: {
      base: 0.35,
      perTransferTech: 0.05,
      openBrainBonus: 0.10,
      floor: 0.10,
      /** Techs that carry assurance work across a model generation. */
      transferTechs: ['safe_feature_steering', 'safe_scalable_oversight', 'safe_formal_verification', 'safe_corrigibility'] as readonly string[],
    },
    /** Contained launch failure. */
    contained: {
      capability: -10,
      trust: -25,
      capital: -20,
      labPublicOpinion: -10,
      governmentInfluence: 10,
      coverageQuarters: 4,
      relaunchCooldown: 4,
      globalSafetyModifier: 3,
    },
    /** AI launch policy: tolerance applies to the band value each persona uses. */
    policy: {
      openBrain: { tolerance: 0.06, uses: 'high' as 'high' | 'midpoint' },
      nexus: { tolerance: 0.20, uses: 'midpoint' as 'high' | 'midpoint' },
      deepcent: { tolerance: 0.12, uses: 'midpoint' as 'high' | 'midpoint' },
      rivalWindowBonus: 0.10,
    },
    /** R5: deployment-window moves. */
    window: {
      shareSafety: { assurance: 8, capitalCost: 6, minTrust: 40, cooldown: 2 },
      injunction: { delayQuarters: 2, influenceCost: 10, minInfluence: 60 },
      sabotage: { delayQuarters: 1, tension: 25, trustLoss: 10, cooldown: 2 },
      /** Scripted-AI trigger (band midpoint of the launching rival). Government triggers: `BALANCE.government`. */
      aiShareSafetyMinMidpoint: 0.20,
    },
    /** Incidental assurance faucets that were trimmed. */
    faucets: {
      openActionAssurance: 0,
      agreementAssurancePerQuarter: 1,
      publicationSpilloverCap: 1,
    },
  },
  /** R6: governments (package E4). */
  government: {
    /** License agreement: a government licenses a lab in its jurisdiction. */
    license: {
      /** Quarters a license runs before it must be renewed. */
      duration: 8,
      compute: 8,
      marketAccess: 1,
      /** Assurance the lab must keep (after the grace quarter). */
      assuranceFloor: 60,
      /** Floor from this generation (lab milestones unlocked) upward. */
      highGeneration: 3,
      highGenerationFloor: 75,
      /** Quarters after signing, and after a generation change, in which the floor is not enforced. */
      graceQuarters: 1,
      /** Launching with a band midpoint above this breaches the license. */
      breachMidpoint: 0.15,
      /** A launch that holds, with a band midpoint at or below this, is a governed transition. */
      governedMidpoint: 0.10,
      /** Scripted governments: first quarter to offer, domestic vs foreign trust needed, quarters before re-offering after a refusal. */
      aiOfferFromTurn: 1,
      aiForeignOfferTrust: 50,
      aiReofferAfter: 4,
      /** Scripted labs: bilateral trust needed to sign, extra trust for a foreign government, and how far below the floor a lab will sign. */
      aiAcceptTrust: 30,
      aiAcceptForeignTrust: 60,
      aiAcceptAssuranceMargin: 4,
    },
    /** Control victory: every lab licensed by, or under an injunction from, the government for this many consecutive quarters. */
    controlQuarters: 4,
    exportControls: { quarters: 3, yield: 0.5, tension: 15, influenceCost: 5, cooldown: 5, aiMinForeignCompute: 45 },
    mobilization: { quarters: 2, compute: 10, publicOpinion: -5, minCapability: 70, capitalCost: 6, cooldown: 5 },
    /** Scripted injunctions: only against a clearly dangerous visible band, once per target window, never against a lab under 0.10 holding the government's own license. */
    injunction: { aiMinMidpoint: 0.25, exemptMidpoint: 0.10 },
  },
};
