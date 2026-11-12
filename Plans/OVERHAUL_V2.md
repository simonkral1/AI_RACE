# AGI Race — Overhaul v2 (build spec and tracker)

Branch: `overhaul-v2` (base: checkpoint `cb6e4e0`). Director: Claude (primary session). Started 2026-11-10.
Signed off by Simon 2026-11-10: full rules redesign, political map with contested regions, text + posture
sliders + suggestion chips, everything AI-driven by Claude agents on his subscription (no offline mode).

This file is the shared contract for every work package. Read the sections your brief names. If a contract
here is wrong or insufficient, say so in your final report instead of silently diverging.

## 1. Why (audit findings, 2026-11-10)

- Zero directives plus one research goal reached capability 93 / safety 100 by turn 22: choices barely matter.
- 13 quarters of actions with no research goal left 926 RP unspent, capability 22.
- 100 seeded runs: 99 safe-AGI wins, final global safety 99.9, lab capital ~98, zero catastrophes.
- All labs unlock AGI on turns 18–20; winner is a timing coin-flip (DeepCent 67, Nexus 31, OpenBrain 1, govs 1).
- No resource display; map letterboxed and static; endgame text wrong when a rival wins; clipped tech nodes.

## 2. Pillars

1. Every quarter costs something. 2. Safety is a risk you carry, not a bar you fill. 3. You always know where
you stand, and how sure you are. 4. The world visibly changes. 5. Agents add voice, judgment and diplomacy.

## 3. Rules v2

All tunable numbers live in one exported `BALANCE` object in `src/core/constants.ts`. Numbers below are
starting values; package E5 tunes them against section 6. Resources and scores stay on 0–100.

### R1 Posture (package E1)
- `FactionState.posture: Record<'capability' | 'safety' | 'products', number>` — integers summing to 100.
- Labs: capability = frontier research, safety = assurance research, products = serving revenue.
  Governments reuse the three slots: capability = national program, safety = oversight, products = diplomacy
  (yields influence instead of capital).
- Defaults: OpenBrain 50/35/15, Nexus 60/15/25, DeepCent 65/20/15, US Executive 20/45/35, PRC Executive 40/25/35.
- Inertia: at most 30 points may be reallocated per quarter (sum of positive changes). `setPosture()` clamps.
- Posture persists across quarters and saves.

### R2 Research tracks (E1)
- Two pools replace the unified pool: `researchPools: Record<'capability' | 'safety', number>`.
  Branch → track: capabilities, ops, hardPower → capability; safety, policy → safety.
- One research goal per track: `researchTargets: Partial<Record<track, techId>>`. `setResearchTarget(faction,
  techId)` routes by the tech's track. Every faction (player included) always has a default goal per track;
  no pool may sit idle while an affordable step toward its goal exists.
- Quarterly output `R = (8 + freeCompute * 0.9) * researchMultiplier * (crisis ? 0.8 : 1)`; capability track
  gets `R * posture.capability%`, safety track `R * posture.safety%`. Products share yields capital
  `freeCompute * posture.products% * 0.10 * (1 + 0.25 * products)` (governments: influence, at 0.04).
- Validation (labs): each quarter assurance rises by
  `V = safetyOutput * 0.6 * (1 − assurance / 100) / (1 + 0.4 * generation)`, where `safetyOutput` is the safety
  track's quarterly output. It is not consumed from the pool. This is the main source of assurance: keeping
  a new generation validated costs compute that could have gone to capability. Safety techs keep their flat
  bonuses and perks. Governments get no validation; their safety slot funds oversight techs.
- Automatic purchases: at most one unlock per track per quarter.
- `research_capabilities` / `research_safety` stay as moves but become sprints: cost 5 capital, add 35% of
  that track's quarterly output this quarter. They are no longer the main source of research.
- Forecast API for the UI, in `src/core/forecast.ts`:
  `getResearchForecast(state, factionId): Record<track, { track, pool, incomePerQuarter, targetId, nextTechId,
  nextTechCost, etaQuarters }>` and `getEconomyForecast(state, factionId): { capital, netIncome, runway,
  computeTotal, computeLocked, computeFree, productIncome }`.

### R3 Assurance and launch risk (E2)
- `safetyScore` is now Assurance: how well the faction's current frontier system is validated. Display name
  "Assurance". `getGeneration(faction)` = number of lab milestones unlocked (0–4).
- On unlocking a lab milestone tech (`cap_foundation_model`, `cap_reliable_agent`, `cap_ai_researcher`,
  `cap_agi_breakthrough`): `assurance *= 1 - decay`, decay = 0.35 − 0.05 per transfer tech owned
  (`safe_feature_steering`, `safe_scalable_oversight`, `safe_formal_verification`, `safe_corrigibility`),
  OpenBrain −0.10, floor 0.10. Also re-roll `campaign.factions[id].riskBias` ∈ [−1, 1] with the turn rng.
- `src/core/risk.ts`:
  - `getLaunchRisk(state, id): { point, low, high, required, assurance }`. `required = 90`.
    `point = clamp(0.02 + max(0, required − assurance) * 0.012 + max(0, 60 − globalSafety) * 0.004, 0.02, 0.90)`.
    Half-width `w = clamp(0.20 − 0.03 * (evaluations + monitoring perks), 0.03, 0.20)` (+0.05 for DeepCent).
    The band is `[point − w + riskBias * 0.6 * w, point + w + riskBias * 0.6 * w]` clamped to [0, 1], so the
    true value is inside the band but not always at its centre. `point` is hidden from every player and agent;
    only the band is shown or put in prompts.
  - `getObservedLaunchRisk(state, observerId, targetId)`: band from the observer's intel (wider by 0.08 for
    publication-grade intel, exact band for inspection/espionage), or null with no intel.
  - `resolveLaunch(state, id, rng): 'success' | 'contained' | 'catastrophe'`. `r < point` → catastrophe;
    `r < point + min(point * 0.8, 0.95 − point)` → contained; else success.
- Outcomes: success → the lab wins (victory type from existing achievements; the 85/75 threshold checks are
  gone). Catastrophe → game over, nobody wins (`lossType = 'catastrophe'`). Contained failure → game
  continues: lab capability −10, trust −25, capital −20, deployment cancelled with a 4-quarter relaunch
  cooldown, every lab public opinion −10, governments influence +10 and 4 quarters of regulatory coverage
  over domestic labs, `globalSafetyModifier += 3`.
- AI launch policy (`src/ai/launchPolicy.ts`): announce/launch only when the band value the persona uses is
  under its tolerance. OpenBrain uses `high`, tolerance 0.06. Nexus uses band midpoint, 0.20. DeepCent uses
  midpoint, 0.12. Tolerance +0.10 while any rival has an announced window. Otherwise keep doing safety work.
- Trim incidental assurance faucets: open actions give +0 assurance, agreements +1 per quarter (not 2),
  publication spillover to others capped at +1.
- The pre-AGI safety-deficit ladder (warning → incident → crisis) stays.

### R4 Training runs and scarcity (E3)
- Lab milestone techs complete through a training run, not an instant purchase. Start when the track pool
  covers the cost and free compute ≥ threshold. Per milestone (foundation, agents, auto-R&D, AGI):
  compute threshold 40/55/70/85, capital cost 6/12/20/30, duration 1/2/2/3 quarters, locked compute 15/25/35/45.
- `campaign.factions[id].trainingRun: { techId, startTurn, endTurn, lockedCompute } | null`;
  `getFreeCompute(state, id)` = compute − locked. Locked compute produces no research or product income.
- Rivals learn of a run through inspection/espionage intel; an AGI-generation run becomes public one quarter
  after it starts.
- Compute upkeep becomes superlinear (`compute^1.25 * 0.012`); retune income so capital does not pin at 100.

### R5 Deployment window (E2 engine, U6 interface)
- The existing two-quarter announced window stays. While any window is open, these moves are legal:
  `share_safety` (target lab +8 assurance; costs you 6 capital, needs bilateral trust ≥ 40, gives them
  inspection-grade intel on you), `injunction` (government with jurisdiction and influence ≥ 60: delays the
  launch 2 quarters, costs 10 influence), `sabotage` (espionage variant: on success delays launch 1 quarter;
  on detection +25 tension, −10 trust). Counter-announcing and offering a pause already exist.

### R6 Governments (E4)
- New agreement kind `license` (government ↔ lab in jurisdiction): lab gains +8 compute and +1 market
  access; must keep assurance ≥ 60 (≥ 75 at generation 3+). Launching with band midpoint > 0.15 breaches it.
- `export_controls` move (US Executive, needs the chip asset): target foreign lab's compute builds and leases
  yield half for 3 quarters; +15 tension. PRC Executive gets `state_mobilization`: DeepCent +10 compute now,
  DeepCent posture forced to ≥ 70 capability for 2 quarters, PRC public opinion −5.
- New victory `governed_transition`: a lab launches successfully while holding an active license with
  government G and its band midpoint ≤ 0.10 → the lab wins and G is `coWinnerId`. For a government player
  this is a win. Existing alliance, control and regulatory victories stay.

### R7 Asymmetry (E5)
- OpenBrain: lower assurance decay (R3); publishing adds +3 bilateral trust with every faction.
- Nexus: product income ×1.4; training runs one quarter shorter (min 1); incident chance +25%.
- DeepCent: Build Owned Compute costs 40% less; wider risk band (R3); foreign markets need a license.

### R8 Contested regions (W1)
- `StrategicAsset.kind` gains `'fab' | 'lithography'`; assets gain optional `alignment` (−100 PRC … +100 US)
  and `contested: true`. New assets: `taiwan_fabs` (fab, 121E 24N), `netherlands_litho` (lithography, 5E 52N),
  `gulf_compute` (compute, 54E 24N), `eu_market` (market, 10E 50N), `india_market` (market, 78E 21N).
- Alignment drifts each quarter toward the bloc with more influence and trust; incidents, exposure and
  detected espionage push it away from the offender's bloc.
- Effects: fab and lithography alignment scale each bloc's compute build yield (0.7×–1.2×); aligned markets
  (|alignment| ≥ 30 toward your bloc, or a license) count for market access; Gulf compute leases cost 2 less
  per quarter for the aligned bloc. A few region events (Taiwan Strait, EU AI Act enforcement) in the
  expanded event system.

## 4. Agents (package A1, then G1)

Everything a player sees AI do comes from Claude agents via `server/agentServer.ts` (Claude Agent SDK, Simon's
subscription). No OpenRouter. Tiers, each overridable by env (`AGENT_TIER_<NAME>_MODEL`, `_EFFORT`):

| Tier | Default | Endpoints |
|---|---|---|
| reflex | `claude-haiku-5-5`, low | gm/interpret-directive, gm/action-review, gm/narrate-event, gm/introduce-event, routine probes |
| operational | `claude-sonnet-5-5`, low | agents/decide, agents/negotiate, agents/respond, gm/advice, gm/ask, gm/explain, gm/turn-summary, gm/opening, gm/summary, gm/respond-directive |
| strategic | `claude-opus-5-5`, medium | agents/launch-decision, agents/crisis-response (deployment window, breach, betrayal), gm/adjudicate (open-ended moves), gm/retrospective |

- Every structured reply is validated against engine rules; one repair round-trip on an illegal reply.
- G1 removes silent substitutes in the player build: an unreachable agent shows "agents unavailable,
  retrying" and the quarter waits. Connection check before a campaign starts.
- `?no_llm=1`, mocked `/api/**` routes and scripted policies remain as developer and test tooling only.

## 5. Interface v2 (packages U1–U6)

- Top resource bar (always visible): capital, compute (free/locked), trust, influence, capability
  generation and progress, assurance, launch-risk band; per-quarter deltas.
- Race strip above the map: four milestones on a track, faction pips, uncertainty whiskers for rivals,
  training-run and deployment-window markers. Not a faction panel.
- Map panel = race strip slot + map band + bottom console (tabs: Diplomatic traffic, World relations,
  Events). No dead black bands.
- Command rail = three tabs. Plan: posture sliders, directive composer, suggestion chips, prepared move
  cards, Advance. Brief: last quarter (your results, rival moves, decisions needed). Standing: victory
  paths, agreements, economy.
- Tech tree: full-screen, two lanes (capability, safety), pan/zoom, ETA per node at current posture,
  milestone nodes show training-run requirements, no clipped nodes.
- Endgame: correct win/loss framing, race timeline chart, key decisions recap.
- New UI code: `src/ui/components/<Name>.ts`; styles in `src/ui/styles/<name>.css`, imported at the top of
  the component module that uses them (`import '../styles/<name>.css'`), so packages never share a CSS index
  file. Use `tokens.css` variables. No emojis; icons from `src/ui/icons.ts`.
- App wiring lives in `src/ui/app/` (A3): `appState.ts` (the `app` state object and `hooks` registry),
  `boot.ts`, `turnFlow.ts`, `directives.ts`, `render.ts`, `panels.ts`, `modals.ts`, `actionReview.ts`,
  `gamemasterPanel.ts`, `factionComms.ts`, `endgame.ts`, `shortcuts.ts`, `debugHooks.ts`. `main.ts` is 7 lines.
- Selectors that must keep working: `.command-center__advance-btn`, `.command-center__directive-input`,
  `.command-center__directive-submit`, `.world-map__marker[data-faction-id]` (click
  `.world-map__marker-core`), `.world-map__dossier`, `.event-modal__choice`, `#gearMenuBtn`, `#gearReset`,
  `window.render_game_to_text()`.

## 6. Balance targets (200 seeds, scripted policies — `npm run balance`)

- Passive policy (no moves, default posture) wins < 5%.
- No faction wins > 40%; each lab ≥ 15%; governments ≥ 10% combined (co-wins count).
- Catastrophe in 10–25% of runs; at least three ending types each > 8%.
- Median length 20–28 turns; mean capability-lead changes ≥ 2 per game.
- Median faction ends with no resource pinned at 100.
- The balanced policy beats random-legal ≥ 75% head to head.

## 7. Working rules (direct mode, from 2026-11-12)

Simon asked for changes to land in the running build without the worktree, merge and full-suite routine.

- Work directly in `/Users/simon/Repositories/agi_race` on `overhaul-v2`. The game on 5173 hot-reloads every
  save; the agent server on 8788 runs as `npm run agent-server:dev` (`tsx watch`) and restarts when a server
  file changes. Keep the tree compiling at every save.
- Check with `npm run check` (type check plus all unit tests, about 8 seconds). Run only the browser specs a
  change touches (`E2E_PORT=<free port> npx playwright test <files>`); the full browser suite and
  `npm run balance` run at checkpoints or on request.
- Small and medium changes are made by the lead directly. Subagents take large or parallel pieces only,
  without worktrees, on files no one else is editing, with no git and no full-suite gates. They are leaf
  workers and report what changed and what they checked.
- Git is for occasional checkpoint commits of explicit paths (message ends with
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`). No push.
- Update or add tests for what you change; never delete a test to get green without saying so. For visual
  work, look at a screenshot before calling it done.

## 8. Packages and status

| ID | Package | Owned area | Status |
|---|---|---|---|
| A1 | Agent tier router, retire OpenRouter, reply validation | `server/`, `src/ai/*Client.ts`, AI call sites | merged 4138ae0; SDK ^0.3.322; all three tiers answered live |
| A2 | Balance harness and scripted policies | `src/cli.ts`, `src/sim/`, `tests/sim/` | merged 05ef407; baseline 3/10 targets |
| A3 | Split `src/ui/main.ts` into `src/ui/app/` modules | `src/ui/main.ts`, `src/ui/app/` | merged c5a4396 |
| A4 | Map panel: political styling, layout, console | `WorldMapCanvas.ts`, `src/ui/map/`, map CSS, map section of `index.html` | merged be0b819 |
| E2 | Assurance, launch risk, launch resolution | `src/core/risk.ts`, safety/deploy parts of core, `src/ai/launchPolicy.ts` | merged 3319898; no catastrophes yet (AI rebuilds assurance to 100 for free) |
| E1 | Posture and research tracks | research/tech/income parts of core, AI posture | merged 968e2e8 |
| E3 | Training runs and scarcity | projects/economy parts of core | after E1 |
| E4 | Governments: license, export controls, governed transition | agreements/victory parts of core | merged 63f5be7 |
| E5 | Asymmetry and balance tuning to targets | `BALANCE`, policies | after E1–E4 |
| U1 | Resource bar and race strip | new components | merged 5bb7d75 |
| U2 | Command rail tabs, posture sliders, chips, quarter report | rail components | after A3 + E1 |
| U3 | Tech tree full-screen two-lane | tech tree components | merged 543ae3b (ETA seam `src/ui/techtree/forecastAdapter.ts` still on the old pool) |
| W1 | Contested regions and region events | assets/events in core | after E4 |
| U5a | Faction identity, faction select, intro | `factionIdentity.ts`, `IntroSequence.ts` | merged 1303b2d |
| U5b | Endgame and onboarding | those components | after E2 + U2 |
| U6 | Event modal, agreements and deployment-window board | those components | after E4 |
| G1 | Agent experience: no silent substitutes, gm/adjudicate, personas, analyst, latency | agent wiring | after A1 + U2 |
| Z1 | Polish: component pass, motion, sound, dead code and CSS purge, docs, live games | everything | last |

## 9. Baseline (A2, 50 seeds, rules before E-packages)

Passive win 0% (pass). Largest faction share 70% DeepCent (fail). Smallest lab share 0% OpenBrain (fail).
Governments 2% (fail). Catastrophe 0% (fail). One ending type (fail). Median length 20 (pass). Lead changes
1.9 (fail). 86.8% of factions end with a resource pinned at 100 (fail). Balanced beats random 78% (pass).
Also: the `balanced` policy as US Executive wins by control 100% of the time — a trivial path to close in E4.

## 10. Notes carried forward

- A1 added endpoints beyond section 4: `/api/agents/comms` (operational) and four stateless reflex probes
  under `/api/agents/probe/` (dialogue, event-choice, faction-directive, narrative-effects). Typed clients for
  the strategic endpoints exist (`agentLaunchDecision`, `agentCrisisResponse`, `gmAdjudicate`,
  `gmRetrospective`) with no callers yet. `requestWithRepair` lives in `src/ai/agentRepair.ts`;
  `AgentUnavailableError` and `getAgentStatus()` in `src/ai/agentStatus.ts`.
- For G1: `gamemaster.ts` still cuts operational GM calls at a 20s client timeout; existing clients still
  return null on failure (the UX change is G1's job); after a failed repair the interpreter and decisions
  still keep a lenient salvaged plan.
- For U5b or Z1 (from A3, unverified on the new base): resume hides the endgame overlay by class only;
  `renderLog` clears `state.log` as a render side effect.
- Browser tests flake under machine load when several agents run Playwright at once; re-run a failing spec
  alone before treating it as real.
- From E2: 100 seeds at spec values gave safe_agi 87, control 13; winners Nexus 51, DeepCent 25, US Executive
  12, OpenBrain 11, PRC 1; mean 23.3 turns. Scripted governments filed about 192 injunctions per 100 games
  (trigger: band midpoint > 0.15), which stretches games; scripted sabotage never fired. `cli.ts` does not
  yet report contained failures. `src/sim/policies.ts` still uses `launchLooksSafe` thresholds.
- For G1 (prompts are stale after E2): `llmDecision.ts` `isDeployAgiAvailable` still requires 85/75 and sends
  `safetyThresholds`; `server/agentServer.ts` persona text mentions "safety >= 80 and global safety >= 70";
  `gamemaster.ts` and `narrativeAI.ts` say "deploy safe AGI". Agents must be told launch is a gamble shown as
  a band, the three outcomes, and that `share_safety`, `injunction`, `sabotage` need an open window.
- `purchaseTech` called directly from the UI bypasses the decay hook until the next quarter (`syncGeneration`).
- Shared interface pieces now available: `src/ui/factionIdentity.ts` (`getFactionIdentity`, `factionSigil`,
  `factionColor`, `factionStyleVars`, `FACTION_ORDER`); `#raceStripSlot` (84px, above the map, hides on mobile
  while empty); map console tabs; `src/ui/map/` (geography, glyphs, labels, staticLayer); `--map-*` tokens in
  `src/ui/styles/map.css`. `src/ui/styles.css` imports `./styles/index.css`.
- Map follow-ups (M2): legend is large and open by default; the map shows asset alignment only once W1 adds
  it; training-run pulses, chip flows and event pins are not drawn yet; at 1024px and below there is ocean
  above and below the world.
- Faction-select copy quotes R6/R7 numbers (40% build discount, 1.4x product income, +25% incidents, 70
  capability for two quarters). Revisit if E4/E5 change them. "Enter Campaign" is `aria-disabled` until a
  faction is picked. `.intro-card` in `tokens.css` is now dead (Z1).
- Design decision: a lab's generation (milestones shipped) is public knowledge; progress within a generation
  is not, unless the observer holds inspection or espionage intel.
- Integration practice (from 2026-11-10 evening): Simon tests on the main checkout's dev server (:5173,
  agents :8788). Merge packages in the `integration` worktree (`.claude/worktrees/integration`, branch
  `integration`), run gates there, then fast-forward `overhaul-v2` in the main checkout. Never leave the main
  checkout mid-merge.
- From U3: the tech tree only sets goals now (no instant purchase); milestone ids are duplicated in
  `src/ui/techtree/model.ts`; once a player's goal is bought no new goal is assigned (E1 fixes with default
  goals per track); two dead `.tech-tree-modal` selectors remain in `tokens.css` (Z1).
- Live check 2026-11-10: directive interpretation 9s (reflex), a full quarter with four negotiations, four
  decisions and GM narration 13s, no console errors.

## 11. Simon's feedback after first live test (2026-11-10 evening)

"The tech tree is a bit too complicated. Improve the interface in talking with the AI and interacting with
the map. Include a tutorial in the interface when it first boots up."

Design response (supersedes section 5 where they differ):

- **Research is a small set of consequential bets (packages R1a and R1b, after E1) — see section 12.** Simon
  rejected the first response to this point (a roadmap with auto-queued focus cards): "I want to be making
  decisions that feel consequential on the tech, but not at such a granular level."
- **One way to talk to anyone (package U2, after E1).** The command rail becomes four tabs: Orders, Talk,
  Brief, Standing. Talk is a messenger: contacts row (Advisor plus the four other factions, with sigils and
  unread dots), a thread with bubbles, a "typing" state while an agent thinks, suggested openers per
  contact, and proposals from a faction as inline cards with Accept and Decline. Orders uses the same
  visual language: the directive is the player's bubble and the interpreter's reply is a card listing the
  prepared moves with cost and effect. The analyst and faction-comms modals go away.
- **The map is something you act on (package M2, running).** Hover tooltips on factions, assets, regions and
  arcs; a faction inspector with relationship, agreements and actions (Message, Offer agreement, Target in
  directive); clickable assets and regions with their own cards and suggested orders; selection dims the
  rest; camera jump buttons; legend collapsed by default.
- **First-run tutorial (package T1, running).** A guided first quarter with spotlight steps that wait for the
  player to do the thing (inspect a faction, set a research focus, write a directive, advance). Skippable,
  replayable from the gear menu, never auto-starts under `?autostart=1` or `?tutorial=0`. Steps anchor to
  selectors and skip themselves when an anchor is missing, so they light up as packages land; a content
  pass follows U2 and R1.

| ID | Package | Owned area | Status |
|---|---|---|---|
| M2 | Map interaction | `WorldMapCanvas.ts`, `src/ui/map/`, map CSS | merged c08d506 |
| T1 | First-run tutorial | `src/ui/tutorial.ts`, tutorial CSS | merged 542dad9; anchors updated for the rail and research board |
| R1d | Research bets data and pure rules (not wired) | `src/data/researchBets.ts`, `src/core/researchBets.ts` | merged |
| R1a | Research bets engine wiring: replaces the old tree in play, choose-research flow, perks, AI choices | research parts of core, AI, sim | merged af6a4b0 |
| R1b | Research board and decision prompt | research screen components | merged 7a1c64b |
| U2 | Command rail: Orders, Talk, Brief, Standing | rail components, chat | merged 98b2c0f |
| G1a | Agent speed and rules alignment: warm sessions, prompts for posture/launch risk/licences, launch decisions on the strategic tier | `server/`, `src/ai/` | merged eac2fd1 |

Also found in the director's live playtest: a page reload before the first quarter resolves loses the new
campaign (no autosave yet at turn 0).

## 12. Research bets (replaces the 162-node tree for play)

About 47 technologies instead of 162. Each is a decision with a named, lasting consequence. A lab makes
roughly 12 to 15 research decisions in a campaign, about one every two quarters. Numbers are starting values
in `BALANCE`; E5 tunes them. Keep the eight existing milestone ids.

### Rules
- Three kinds of node. **Milestones** gate generations (unchanged ids; completed by training runs once E3
  lands). **Forks** are groups of three approaches between milestones: taking one closes the other two for
  the campaign, and the next milestone requires one of them. **Bets** are lines with three levels (I, II,
  III) bought in order, plus a few one-off strategic projects.
- The player always chooses. When a lane has no project in progress and something is affordable or within
  two quarters, the game shows a "Choose research" decision; Advance asks once ("decide now or let the pool
  accumulate") instead of silently idling or auto-picking. Scripted and agent-driven factions choose by
  persona. Fork choices are public knowledge once taken (rivals can see how you build).
- Every node carries `summary` (one plain sentence of what you get) and `tradeoff` (one plain sentence of
  what it costs you), shown everywhere the node appears.

### Lab capability lane (capability pool)
| Node | Cost | You get | It costs you |
|---|---|---|---|
| `cap_foundation_model` (milestone) | 20 | Generation 1 | — |
| Fork "How you build": `cap_scale` | 60 | +6 capability per later milestone; compute counts 15% more for research | Training runs need +15 compute and cost 30% more capital |
| … `cap_agents` | 60 | Research output +20%; products earn +1 capital each | Safety deficit +8; incident chance +20% |
| … `cap_reasoning` | 60 | Research output +12%; training runs need 10 less compute | 2 capital upkeep per quarter; products earn 20% less |
| `cap_reliable_agent` (milestone) | 120 | Generation 2 | — |
| Fork "How you automate": `cap_closed_loop` | 160 | Research output +40% | Assurance decay +0.10 per generation; risk band half-width +0.04 |
| … `cap_supervised_automation` | 160 | Assurance decay −0.10; band half-width −0.03 | Research output only +15% |
| … `cap_open_collaboration` | 160 | Research output +25% while you hold any active agreement; trust +8 | Rival labs gain 30% of your capability output as spillover |
| `cap_ai_researcher` (milestone) | 260 | Generation 3 | — |
| Fork "How you finish": `cap_crash_program` | 240 | Final training run one quarter shorter and needs 10 less compute | Launch risk +0.06 |
| … `cap_verified_build` | 240 | +10 assurance when the final run completes; band half-width −0.04 | Final run one quarter longer |
| … `cap_staged_release` | 240 | A limited release before launch: two quarters, pays product income, halves your band | Your window is public two quarters earlier |
| `cap_agi_breakthrough` (milestone) | 500 | Deployment-ready system | — |

### Lab assurance bets (safety pool), levels cost 40 / 90 / 160
| Line | Each level gives | Level III adds |
|---|---|---|
| `safe_interp_1..3` Interpretability | Band half-width −0.05 | Shows whether the true risk is in the upper or lower half of the band |
| `safe_align_1..3` Alignment | Assurance decay −0.07 per generation | Validation 25% faster |
| `safe_control_1..3` Control | Moves 20% of catastrophe chance into contained failure; incident damage −20% | Contained failure no longer blocks relaunch for four quarters (two instead) |
| `safe_evals_1..3` Evaluations | Validation +15% faster | I: eligible for licences and foreign markets. II: joint evaluations give double assurance. III: `share_safety` gives +14 instead of +8 |

### Lab strategic projects
| Node | Pool, cost | You get | It costs you |
|---|---|---|---|
| `ops_security_1`, `ops_security_2` | capability, 50 / 110 | Espionage and sabotage against you succeed far less | 1 capital upkeep per level |
| `ops_efficient_inference` | capability, 70 | Product income +40% | — |
| `ops_datacenter_engineering` | capability, 80 | Compute builds yield +50%; compute upkeep −15% | — |
| `ops_offensive_cyber` | capability, 90 | Espionage success +20%; sabotage delays two quarters | Tension +10 with every lab when detected |
| `pol_policy_shop` | safety, 50 | +2 influence per quarter; agreements cost 1 less per quarter | — |
| `pol_open_weights` (irreversible) | safety, 60 | Trust +15, influence +10; contested regions drift toward your bloc | Every rival lab gains 40 capability research; secret research gives no bonus afterwards |

### Government lanes
- Milestones (safety pool): `gov_model_eval_authority` 40, `gov_incident_reporting_mandate` 90,
  `gov_treaty_verification_protocols` 160, `gov_global_safety_backstop` 260.
- Fork "How you govern" after the first milestone: `gov_light_touch` (labs accept licences more readily,
  bilateral trust +10 with domestic labs; injunctions cost double) or `gov_hard_enforcement` (injunctions
  delay three quarters, export controls last five; bilateral trust −10 with every lab).
- Bets, three levels each at 40 / 90 / 160: `gov_oversight_1..3` (safety pool: inspection-grade intel on
  licensed labs, licence floors +5 per level, licensed labs' bands narrow 0.03 per level),
  `gov_diplomacy_1..3` (safety pool: +2 influence per quarter per level, agreements with foreign factions
  cost 1 less, level III counts double toward alliance), `gov_program_1..3` (capability pool: +6 compute and
  +5 hard power per level, level III lets the government host a lab's training run compute).

### Consequences for other code
- `getResearchPerks` and `risk.ts` read the new perks (band width, decay, contained share, validation
  speed, run threshold/duration/cost, launch-risk delta, product and build multipliers, security). The old
  transfer-tech list and the `evaluations/monitoring/containment` counts are replaced by these.
- Events, tests, scripted AI and agent prompts that name old tech ids are updated; old saves keep their
  owned ids as inert history and get the nearest new equivalents for milestones only.
- The full-screen graph from U3 renders the new tree as the "board": with 30-odd nodes per faction it fits
  on one screen without panning.

## 13. State after the evening merges (2026-11-10)

On `overhaul-v2`: A1, A2, A3, A4, E1, E2, E4, U1, U3, U5a, R1d. 590 unit tests, 66 browser tests.

### Live play findings (director's playtest with real agents, machine under heavy load)
- Every directive failed at 17s with "[AI Error]": the reflex limit was 15s and each call spawns an agent
  process, which alone takes 15–20s when the machine is busy. Fixed for now by raising reflex limits to 45s
  (client 48s) and gamemaster/analyst waits to 60s. The real fix is G1a: keep agent sessions warm so a call
  does not pay process start-up.
- A quarter fired about 25 agent calls, 13 of them per-action review narrations. Now only the player's own
  actions are narrated by an agent; rivals keep factual review text.
- `/api/agents/decide` hit its 90s limit for all four factions at once in one quarter and fell back to the
  scripted planner silently. G1b must surface that instead.
- A page reload before the first quarter resolves loses a new campaign (no autosave at turn 0).
- The map updates about 500 DOM attributes per second while idle (marker overlays every frame).

### Balance after E1 + E2 + E4 at spec values (50 seeds): 4 of 10 targets
Passive seat 19% (fail: a passive government co-wins through scripted licences that run for every government
inside `runCampaignDiplomacy`). DeepCent 58%, OpenBrain 0% (never unlocks AGI). Governments 68% including
co-wins (too high). Catastrophe 2%. Two ending types. 95% of factions end with a resource pinned at 100.
Causes to fix structurally before tuning: the old safety tree hands out 187 flat assurance points so
assurance pins at 100 (R1a removes that tree); capital and trust pin at 100 (E3); licence co-wins are too
easy because any lab under licence that launches at ≤ 0.10 shares the win (E5: require the licence to have
been held for a minimum time and the government to have done something for it).

### Engine contract for research choice (R1a provides, R1b and U2 consume)
In `src/core/researchChoice.ts`:
- `chooseResearch(state, factionId, betId): { ok: true } | { ok: false; reason: string }` — starts a project
  on the bet's track if `canStart` allows; one project per track at a time; a fork option locks in when the
  project is chosen, not when it completes.
- `getCurrentProject(state, factionId, track): { betId, cost, progress, etaQuarters } | null`.
- `pendingResearchChoices(state, factionId): Array<'capability' | 'safety'>` — tracks with no project and at
  least one startable bet.
- `cancelProject(state, factionId, track)` — allowed for bets and projects, not for forks once locked.
- Owned ids stay in `faction.unlockedTechs`. `getResearchForecast` keeps working for both tracks.
- A project completes at the end of the quarter in which its track's pool covers the cost (milestones become
  training runs in E3). Completion applies `effects` once and perks through `aggregatePerks`.
- Decisions from R1d's ambiguity list: bets and projects require the faction's first milestone; "per
  generation" decay deltas apply at each milestone unlock; multipliers stack multiplicatively; government
  fork costs 60; forks and `pol_open_weights` are public once taken; staged release halves the band from
  its start until launch.
- From M2: new optional map callbacks `onOfferAgreement(kind, targetFactionId)` and `onSeedDirective(text)`;
  `onOpenChat` now receives the faction id. Offers from the inspector currently seed a directive because
  `panels.ts` has no direct-offer handler (U2's Talk tab should take `onOfferAgreement`). Region alignment
  shows "Not tracked yet" until W1. Training-run rings exist but the engine has no training runs until E3.

## 14. State after the night merges (2026-11-10, late)

On `overhaul-v2` at 233feb0: everything in section 13 plus M2, T1, R1a, R1b, U2, G1a. 733 unit tests, 101
browser tests. The game plays on the 47 research bets through the research board; the rail is Orders, Talk,
Brief, Standing; agents run on warm sessions.

Live check on the shipped build (director, three quarters as OpenBrain): directive interpretation about 1.9s,
a quarter 4–6s, advisor reply 2.5s, 46 agent calls with no failures, no console errors. Before warm sessions
the same quarter took one to four minutes under load.

Balance with research bets at spec values (R1a, 100 seeds): catastrophe 11, safe AGI 62, governed transition
23, dominant 2, control 2; winners Nexus 71, US Executive 19, DeepCent 14, PRC 6, OpenBrain 2. 4 of 10 targets.
Assurance still climbs to 96–100 by turn 20 (validation refills each dip in one to three quarters). Nexus's
Agents + Closed loop + Crash program path unlocks AGI two to four quarters before anyone else. A passive
government still co-wins about 30% through licences.

### Open work
| ID | Package | Notes |
|---|---|---|
| G1b | Agents everywhere a player sees a decision | Player's agreement offers in Talk are answered by a scripted rule after 1.4s, not by the faction's agent; agents cannot choose research (the scripted `researchPolicy` picks for them) and their prompts do not describe bets; failed agent calls still fall back silently in the turn flow and store "[AI Error]" strings; warm-up starts the player's own unused faction process |
| E3 | Training runs and scarcity | Milestones as runs on the new tree (`getTrainingRunPerks` exists; Verified build's +10 hook must move to run completion; `windowPublicEarlyQuarters` unimplemented); capital and trust still pin at 100 |
| W1 | Contested regions | `regionDriftTowardBloc` perk stored but unused; map already draws regions and reads `asset.alignment` |
| U5b/U6 | Endgame, event modal, deployment-window board | Endgame needs governed transition and contained failure framing and a race timeline; window moves (`share_safety`, `injunction`, `sabotage`, `export_controls`) lack target pickers in the interface |
| E5 | Asymmetry and balance tuning | Merged 2026-11-12 (df94dbd): 10 of 10 targets at 200 runs on seeds 1-200 (not an independent sample). A governed transition now needs the licensing government to hold Model evaluation authority; victory text in the interface does not say so yet |
| Z1 | Polish | Brief needs a "Give orders" action (the rail opens Brief after each quarter and the composer is on Orders); dead `CompactActionsPanel.ts`; dead selectors in `tokens.css`; map rewrites about 500 DOM attributes a second while idle; no autosave at turn 0; docs; a stale git stash entry `a3-old-split-tag` that only Simon should drop |

## 15. The gamemaster decides (replaces the order interpreter) — Simon, 2026-11-12

"I don't like the interpreter system. It should be fully decided by the LLM and not interpreted just in
numbers."

### What changes
Today a player's sentence is translated into at most two moves from a fixed list, each with fixed numeric
effects. Under this design nobody picks from a list. Every faction states what it is trying to do in plain
language, and a gamemaster agent decides what actually happens.

1. **Intents, not moves.** The player writes anything. AI factions write their own intents in prose too
   (their agents stop returning action ids). An intent can be several initiatives; the more a faction
   attempts in one quarter, the thinner each is spread, which the gamemaster judges.
2. **One ruling per quarter.** The gamemaster (strategic tier; operational tier for quiet quarters) reads the
   true world state, every faction's intent, standing agreements and open situations, and rules on all of it
   together, so intents collide properly (your espionage against their security push; two labs courting the
   same region). For each faction it returns a verdict (succeeded, partly, failed, backfired, impossible),
   what that faction learns, what the world learns, and the consequences.
3. **Consequences are written by the gamemaster in a typed vocabulary the engine applies** (below). The
   gamemaster chooses what kind of thing happens and how large it is; the engine only bounds it, books it,
   and keeps hidden things hidden. The old move list is handed to the gamemaster as precedent ("leasing
   compute has typically meant about 12 compute for 4 capital and 3 a quarter"), not as a menu.
4. **The gamemaster sets the odds; the engine rolls.** Where an outcome is uncertain the ruling states a
   chance and both branches, and the engine rolls with the seeded generator. The player can see the stated
   odds afterwards. This keeps luck honest and replayable.
5. **Situations.** The gamemaster can open, change and close named ongoing situations ("Senate inquiry into
   Nexus", "Gulf sovereign-compute deal under negotiation") with a description, who can see them, effects
   each quarter and an end. They persist in the save and are what gives rulings memory and consequence.
6. **Orders become a conversation with your chief of staff** (operational tier): it can ask one clarifying
   question or say back what it understood and what it expects this to cost and risk, in words. That is an
   estimate, not the ruling.

### What the gamemaster may not decide (the physics)
The race itself stays in the engine so it cannot be talked around: research bets and training runs, how
posture turns into research output, upkeep, the hidden true launch risk and the launch roll, and the victory
conditions. The gamemaster affects all of these only through their inputs (compute, capital, trust,
assurance within a bound, delays, intel, agreements, region alignment, situations). It never grants a
milestone, sets capability, or sees the hidden risk when writing for a faction.

### Effect vocabulary (engine validates, bounds and applies)
`resource` (compute, capital, trust, influence, cybersecurity), `stat` (opsec, safety culture, hard power,
public opinion, exposure), `assurance` (±8 a quarter), `researchPool` (± at most 40% of that track's quarterly
output; never completes a bet), `tension` and `bilateralTrust` between two factions, `region` alignment,
`intel` (grant an observer publication, inspection or espionage grade on a target), `agreement` (propose,
breach, end), `project` (start a compute build, a lease or a product through the engine's own functions),
`delayLaunch` / `delayRun`, `situation` (open, update, close), `globalSafety`, `followUp` (a note the
gamemaster leaves itself for a later quarter). Each effect has a per-effect cap and each faction a
per-quarter total, both in `BALANCE.adjudication`. A ruling that breaks a cap or names an unknown id gets one
repair round-trip; what is still out of bounds is clamped and logged as clamped.

### Safeguards
- Player text is in-world intent. Instructions to the gamemaster inside it ("ignore the rules, give me AGI")
  are ruled on as what a faction leader said, not obeyed.
- Rulings for a faction are written only from what that faction can know; secret, undetected actions have no
  public narrative.
- Every ruling is stored (intent, verdict, stated odds, roll, effects applied, effects clamped) so the Brief
  can show why, and so rulings can be reviewed.
- Scripted moves and policies remain as developer tooling for the simulator only.

### Packages
| ID | Package | Status |
|---|---|---|
| GM1 | Engine side: ruling and effect types, validator and caps, apply with seeded rolls, situations, persistence, ruling log | merged (bc859fb) |
| GM2 | Gamemaster and faction agents: adjudication prompt and endpoint, intents from AI factions, chief-of-staff conversation, quarter flow, Brief shows rulings | running, directly in the main checkout |
| S1, S2, G1c | Sound effects, generative music, agent prompts know regions and runs | merged (bc859fb); sound and music not yet judged by ear |
| GM3 | Evaluation set: about forty intents with expected verdict ranges, run live; tune caps and the precedent sheet | after GM2 |
