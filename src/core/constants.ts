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
    trustDelta: 1, // was 2: every open action no longer adds two trust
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
    /** Uncertainty band: base half-width; research bets change it (`bandHalfWidthDelta`), within these limits. */
    bandHalfWidth: 0.20,
    bandHalfWidthMin: 0.03,
    bandHalfWidthMax: 0.30,
    /** Extra half-width for DeepCent. */
    deepcentExtraHalfWidth: 0.05,
    /** How far riskBias (-1..1) shifts the band off the true value, as a share of the half-width. */
    biasShift: 0.6,
    /** Extra band width on each side for publication-grade intel on a rival. */
    publicationBandWiden: 0.08,
    /** Contained failure covers min(point * containedRatio, containedCeiling - point) above point. */
    containedRatio: 0.8,
    containedCeiling: 0.95,
    /** Assurance decay at each lab milestone unlock; research bets add `assuranceDecayDelta` (R1a). */
    decay: {
      base: 0.35,
      openBrainBonus: 0.10,
      floor: 0.10,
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
      openBrain: { tolerance: 0.12, uses: 'midpoint' as 'high' | 'midpoint' },
      nexus: { tolerance: 0.22, uses: 'midpoint' as 'high' | 'midpoint' },
      deepcent: { tolerance: 0.22, uses: 'midpoint' as 'high' | 'midpoint' },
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
  /** R1a: research bets (Plans/OVERHAUL_V2.md section 12). Perk values themselves live in src/data/researchBets.ts. */
  bets: {
    /**
     * Chance per eligible quarter that a safety deficit turns into an incident. It was certain before bets existed;
     * `incidentChanceMult` (Agents +20%) needs room to grow, so the base is below 1. Capped at 1 after the multiplier.
     */
    incidentBaseChance: 0.75,
    /** Staged release (cap_staged_release): starts when the deployment-ready system is complete. */
    stagedRelease: { quarters: 2, incomePerQuarter: 6 },
    /** Scripted labs' licence acceptance: each 1.0 of `licenceAcceptanceBonus` lowers the trust needed by `trustPerBonus` points and adds `gainPerBonus` to the gain side of the decision. */
    licenceAcceptance: { trustPerBonus: 100, gainPerBonus: 10 },
    /** Scripted research choices (src/ai/researchPolicy.ts). */
    ai: {
      /** Seeded per-faction, per-bet variation added to a persona's weight, in score points (plus or minus). */
      jitter: 12,
      /** A bet scoring below this is not started (keeps thin personas thin). */
      minScore: 25,
      /** Chance, per faction and fork, that a scripted faction takes its second-choice option (seeded, so a game is consistent). */
      deviation: 0.2,
      /** Added to safety bets for a lab whose assurance has fallen well below what a launch needs. */
      assuranceBoost: 20,
      /** Capability gap to the best rival at which DeepCent prefers Open collaboration (it is behind). */
      openCollabGap: 10,
    },
  },
  /** R1: posture, the standing allocation of compute (package E1). Integers summing to 100. */
  posture: {
    /** Starting posture per faction: capability / safety / products. */
    defaults: {
      us_lab_a: { capability: 55, safety: 30, products: 15 },
      us_lab_b: { capability: 55, safety: 20, products: 25 },
      cn_lab: { capability: 65, safety: 20, products: 15 },
      us_gov: { capability: 20, safety: 45, products: 35 },
      cn_gov: { capability: 40, safety: 25, products: 35 },
    } as Record<string, { capability: number; safety: number; products: number }>,
    /** Used for a faction id with no entry above (custom or legacy factions). */
    fallbackLab: { capability: 50, safety: 30, products: 20 },
    fallbackGovernment: { capability: 30, safety: 35, products: 35 },
    /** At most this many points may be reallocated per quarter (sum of increases). */
    inertia: 30,
  },
  /** R2: research tracks, validation and sprints (package E1). */
  research: {
    /** Quarterly output R = (base + freeCompute * perCompute) * researchMultiplier * (crisis ? crisisMultiplier : 1). */
    base: 8,
    perCompute: 0.9,
    crisisMultiplier: 0.8,
    /** Products share: freeCompute * share * perCompute * (1 + productBonus * products); capital for labs, influence for governments. */
    products: {
      labYield: 0.10,
      governmentYield: 0.04,
      productBonus: 0.25,
    },
    /** Validation (labs): V = safetyOutput * perOutput * (1 - assurance / 100) / (1 + generationDrag * generation). */
    validation: {
      perOutput: 0.35,
      generationDrag: 0.4,
    },
    /** research_capabilities / research_safety: pay capital, add a share of that track's quarterly output. */
    sprint: {
      capitalCost: 5,
      share: 0.35,
    },
    /** Automatic purchases per track per quarter. */
    autoUnlocksPerTrack: 1,
    /** Forecast horizon: ETAs beyond this many quarters are reported as null. */
    etaHorizon: 99,
    /** Scripted-AI posture policy (src/ai/posturePolicy.ts). */
    ai: {
      /** Points shifted toward safety after a milestone drops assurance, and while the launch band is above tolerance. */
      assuranceShift: 15,
      bandShift: 15,
      /** Points shifted toward capability when this far behind the best rival (capability score). */
      behindGap: 15,
      behindShift: 12,
      /** Products share is cut to this floor when capital is healthy enough to spare it. */
      productsFloor: 10,
      richCapital: 70,
    },
  },
  /** R4: quarterly capital arithmetic (package E3). Resources must not saturate: the lab that does not manage capital runs short. */
  economy: {
    labBaseIncome: 7.5,
    labTrustIncome: 0.02,
    /** Capital per operating product before market access and perks. */
    productIncome: 1.8,
    govBaseIncome: 6,
    govInfluenceIncome: 0.025,
    /** Compute upkeep = compute ^ exponent * coefficient (superlinear). */
    computeUpkeepExponent: 1.25,
    computeUpkeepCoefficient: 0.026,
    cybersecurityUpkeep: 0.03,
    productUpkeep: 1.0,
    hardPowerUpkeep: 0.025,
    /**
     * Resource drift. Above its anchor, trust and influence erode each quarter by this share of the excess
     * (scrutiny, rivals and lapsing goodwill), so they have to be earned again instead of piling up to 100.
     */
    trustAnchor: 45,
    trustDrift: 0.15,
    influenceAnchor: 30,
    influenceDrift: 0.06,
    /** Cybersecurity erodes above this level (attackers adapt) by `cyberDrift` of the excess each quarter. */
    cyberAnchor: 70,
    cyberDrift: 0.08,
    /** Scripted labs sprint research every quarter once capital passes this (plus the capital a run needs). */
    aiSurplusCapital: 55,
  },
  /** R4: training runs (package E3). A lab milestone completes through a run, not an instant purchase. */
  runs: {
    /** Per lab milestone: free compute needed to start, capital paid at the start, quarters, compute locked while it runs. */
    milestones: {
      cap_foundation_model: { threshold: 40, capital: 6, duration: 1, locked: 15 },
      cap_reliable_agent: { threshold: 55, capital: 12, duration: 2, locked: 25 },
      cap_ai_researcher: { threshold: 70, capital: 20, duration: 2, locked: 35 },
      cap_agi_breakthrough: { threshold: 85, capital: 30, duration: 3, locked: 45 },
    } as Record<string, { threshold: number; capital: number; duration: number; locked: number }>,
    /** No run needs more free compute than this: compute is capped at 100, and Scale's +15 on the final run's 85 would otherwise ask for all of it. */
    maxThreshold: 95,
    /** An AGI-generation run becomes public this many quarters after it starts (Staged release: `windowPublicEarlyQuarters` earlier). */
    publicAfterQuarters: 1,
    /** Scripted AI: spare compute above a run's threshold that a lab keeps free before it adds products or leases that would eat into it. */
    aiComputeMargin: 5,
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
  /** R8: contested regions (package W1). Alignment runs -100 (PRC) to +100 (US). */
  regions: {
    /** Starting alignment per contested asset. */
    start: { taiwan_fabs: 35, netherlands_litho: 45, gulf_compute: 5, eu_market: 25, india_market: -5 } as Record<string, number>,
    /** The quarterly tick never moves a region by more than this (moves and events come on top). */
    maxDriftPerQuarter: 6,
    /** Pull toward the bloc with more influence and trust: points per point of strength gap; strength is a weighted mean per faction. */
    pull: { perPoint: 0.1, influenceWeight: 0.5, trustWeight: 0.5, governmentWeight: 1.5 },
    /** Seeded random movement per region per quarter, plus or minus this many points (before the cap). */
    noise: 2.5,
    /** Drift further from neutral is slowed by this share at |alignment| 100, so regions rarely pin. */
    resistance: 0.5,
    /** Points a region moves away from an offender's bloc per public failure that quarter, and the most one bloc can cause. */
    shock: { incident: 2, exposure: 2, espionage: 3, cap: 6 },
    /** Points per quarter toward its bloc from each lab holding the Open weights bet (`regionDriftTowardBloc`). */
    openWeightsPull: 2,
    /** Alignment toward a bloc at which a region "leans" and is "firmly aligned". */
    lean: 15,
    firm: 55,
    effects: {
      /** Compute build and lease yield multiplier at alignment -100 and +100 toward the lab's bloc (fab and lithography averaged). */
      yieldMin: 0.7,
      yieldMax: 1.2,
      /** A market counts toward market access at this alignment toward the lab's bloc, or when it leans (`lean`) toward the bloc of a government licensing the lab. */
      marketAlignment: 30,
      /** Gulf compute leases cost this much less per quarter at this alignment toward the lab's bloc. */
      gulfLeaseDiscount: 2,
      gulfLeaseAlignment: 20,
    },
    /** court_region: any faction pays capital or influence and moves a region toward its own bloc. */
    court: { cost: 6, shift: 8, midTrust: 50, midTrustBonus: 2, highTrust: 70, highTrustBonus: 4, cooldown: 2, maxAlignment: 90 },
    /** pressure_region: governments only; larger shift, raises tension with the other bloc's government. */
    pressure: { influenceCost: 8, shift: 12, tension: 10, cooldown: 2, maxAlignment: 90 },
    /** Scripted use: a government acts at most once every `governmentEvery` quarters; labs every `labEvery` quarters times the number of labs in their bloc (so blocs get equal numbers of moves). */
    ai: { fromTurn: 3, governmentEvery: 4, labEvery: 4, labMinCapital: 45, pressureMinInfluence: 45, minAlignment: -60, maxAlignment: 45, targetAlignment: 20, secondChoice: 0.35 },
  },
  /**
   * Gamemaster rulings (package GM1, Plans/OVERHAUL_V2.md section 15). The gamemaster chooses what happens and how
   * big it is; these numbers bound it. Anchors: the precedent moves (a lease is 12 compute, a build 12, a subsidy 6
   * capital, an executive order -10 compute) must fit inside one effect, and two or three of them inside one quarter.
   */
  adjudication: {
    /** Largest absolute change one effect may make. */
    perEffect: {
      resource: { compute: 12, capital: 15, trust: 10, influence: 10, cybersecurity: 8 } as Record<string, number>,
      stat: { opsec: 8, safetyCulture: 6, hardPower: 5, publicOpinion: 10, exposure: 4 } as Record<string, number>,
      assurance: 8,
      /** Share of a track's quarterly output a research-pool effect may add or take. */
      researchPoolShare: 0.4,
      tension: 25,
      bilateralTrust: 20,
      region: 15,
      globalSafety: 2,
      delayLaunch: 2,
      delayRun: 2,
      projectScale: { min: 0.5, max: 1.5 },
    },
    /** Totals per faction per quarter, counted on the faction the effect lands on. Gains and losses are counted apart. */
    perFactionQuarter: {
      resourceGain: 30, resourceLoss: 36,
      statGain: 16, statLoss: 20,
      assuranceGain: 8, assuranceLoss: 8,
      /** Sum of absolute shares across both tracks. */
      researchPoolShare: 0.4,
      projects: 2,
      agreements: 2,
      delays: 2,
      followUps: 3,
    },
    /** Totals for effects that belong to no one faction, per quarter. */
    world: { tension: 50, bilateralTrust: 40, region: 30, globalSafety: 2 },
    /** Structure limits so a ruling stays readable. */
    limits: {
      effectsPerRuling: 12, checksPerRuling: 4, effectsPerBranch: 6, worldEffects: 8,
      openSituations: 6, situationEffects: 4, situationScale: 0.5, followUpQuarters: 8,
      narrativeChars: 1200, noteChars: 400, intentChars: 800, titleChars: 80,
    },
    /** Quarters of ruling records kept in the save. */
    logQuarters: 6,
    /** Closed situations stay in the save this many quarters. */
    closedSituationQuarters: 8,
  },
};
