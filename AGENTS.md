# AGI Race Agent Handoff

There is one way to play: prose intents, agents for every faction, a gamemaster ruling. There is no offline or scripted mode.

Last updated: 2026-09-07

Update (2026-09-06): Campaign design implementation.
  - Read `docs/GAME_DESIGN_IMPLEMENTATION.md` for the design-to-code map and test scope.
  - Core commitments/economy/safety/diplomacy live in `src/core/campaign.ts`;
    public observations and journal filtering live in `src/core/intelligence.ts`.
  - `src/core/actionRules.ts` validates plans and drives card previews.
  - Persistent research goals buy at most one prerequisite per quarter. Clearing or
    completing the player's goal stops automatic purchases; narration is prose-only.
  - Expanded events and persisted chains use `src/core/campaignEvents.ts`.
  - Every lab ending requires an actual launch after a two-quarter announcement,
    with canonical safety 85/75. Government regulatory deadline/thresholds: 32, 70/65.
  - New UI: `.campaign-panel__order-card`, `.campaign-panel__research-select`,
    `.campaign-panel__secondary` (collapsible), `.campaign-panel__agreements`.

Update (2026-07-05): Graphics overhaul (Pax Historia-inspired).
  - All emojis removed from the UI. Icons come from `src/ui/icons.ts` (stroke SVG,
    currentColor, `icon(name)` / `iconEl(name)`); outcome ids map via `OUTCOME_ICON`.
    Do NOT add emojis to player-facing UI.
  - One cohesive dark frosted-glass theme: modal/overlay cards remap to dark glass
    in `tokens.css` (the old always-light "paper" overlay context is gone).
    Glass tokens: `--glass-bg`, `--glass-border`, `--glass-blur`; radius scale is
    4/8/12/16/20px.
  - Layout: full-bleed map with a floating command rail
    (`.panel--command-center`, 416px, absolute right). Map markers clamp left of
    the rail (`RAIL_SAFE` in WorldMapCanvas.ts); right-side HUD cards
    (dossier, world relations) sit at `right: 452px` on wide screens.
  - Typography: Space Grotesk display face (`--display`) for headings/wordmark,
    IBM Plex Sans body, IBM Plex Mono data; loaded via Google Fonts in index.html.
  - The overhaul cascade layer lives at the END of styles.css — keep it last.

Update (2026-06-11): UI overhaul on branch `ui-overhaul`.
  - Command center decluttered: removed vestigial Geopolitical Map section (duplicated canvas world map). Remaining sections: turn bar (advance button), directive locker + locked directives, turn review / action dossier, AGI frontier race, strategic situations, faction stats, victory progress, directive input, action bar (tech/analyst/comms/events), narrative timeline.
  - Tech tree now renders as a left-to-right tier graph (BranchScreen.ts) with SVG bezier-curve connectors between prerequisite nodes. Locked/available/owned edges use distinct styles. Layout uses calcGridLayout which minimises line crossings.
  - Capabilities branch has 3 explicit sub-paths: Scaling (long_context → compute_optimal_training → world_models), Agents (tool_use → unreliable_agent → coding_automation → reliable_agent → agent_swarms), Reasoning (chain_of_thought → inference_time_compute → extended_reasoning). All three converge at superhuman_coder.
  - Safety branch has 3 explicit sub-paths: Interpretability (basic_interp → sparse_autoencoders → circuit_analysis → feature_steering), Alignment (rlhf → constitutional_ai → cot_monitoring → value_alignment), Governance (evals_framework → red_teaming → adversarial_robustness → staged_deployment). All converge at scalable_oversight.
  - IntroSequence rewritten as 4 narrative beats + 1 optional mechanics beat (techno-thriller tone). Faction selection screen adds 1-2 sentence descriptions per faction (identity, playstyle, special ability, victory path).

Update (2026-06-10): The central screen is a cinematic canvas satellite map
(`src/ui/components/WorldMapCanvas.ts`, NASA Blue Marble textures in `public/assets/`; the older SVG
`WorldMap.ts` is unused). Layout is `layout--three-col`: factions | map | command center. Turns run a
negotiation phase (`src/ai/negotiation.ts`) before AI decisions. AI factions are persistent Claude agents:
`server/agentServer.ts` (`npm run agent-server`, port 8788, claude-sonnet-4-6 at low effort, one resumed
session per faction per game) with browser client `src/ai/agentClient.ts`. Alliances are consent-based:
`propose_alliance` messages and the player's "Propose Alliance" dossier button route through
`/api/agents/respond` (the target's agent accepts/declines); AI factions cannot take the unilateral
`form_alliance` action. `npx tsc --noEmit` passes.

Update (2026-06-12 P6.0): GM narration migrated off OpenRouter onto the Claude Agent SDK.
`server/agentServer.ts` now also serves `/api/gm/*` endpoints with a persistent GM session per game.
`src/ai/gmClient.ts` is the browser client. (`server/llmProxy.ts` has since been deleted; see the LLM section.)
Dev workflow is now two processes: `npm run dev` + `npm run agent-server`.
Quick full check: `node scripts/verify_map_setup.mjs` (needs Vite :5173 + agent-server :8788; live turns
take ~1-2 min because Sonnet agents think).

This file is the fast-start context for future coding agents working in this repo.
For full chronology, also read `progress.md` from top to bottom.

TODO (2026-04-24): Re-scan for new workflows after the next script/package changes; no net-new commands were discovered in this run.

## Current Product State

- Game type: turn-based AGI strategy simulation with 5 factions (3 labs, 2 governments).
- Start flow:
  - `/` opens the multi-step intro briefing (`IntroSequence`) before faction selection.
  - `/?autostart=1` skips intro and starts immediately.
- Initial canonical game state (from `createInitialState()`):
  - `year=2026`, `quarter=1`, `turn=0`, `gameOver=false`
  - 5 factions loaded from templates
  - `globalSafety` computed at startup (do not hardcode)
- Player-facing control center is the expanded command center (not the old dashboard/orders layout).

## UI Contract (Use These Selectors)

Use these selectors in tests and automation:

- World map (central screen): `.world-map__svg`
- Map faction markers: `.world-map__marker[data-faction-id]` (click the inner `.world-map__marker-core`)
- Map dossier: `.world-map__dossier`, target actions `.world-map__dossier-action-btn[data-action-id]`
- Diplomacy feed: `.world-map__feed-item` / `.world-map__feed-message`
- Comms arcs: `.world-map__arc--comms` (tension: `--tension`, alliance: `--alliance`)
- Advance turn: `.command-center__advance-btn`
- Directive input: `.command-center__directive-input`
- Directive submit: `.command-center__directive-submit`
- Tech modal trigger: `.command-center__action-btn--tech`
- Event choices: `.event-modal__choice`
- Gear menu reset path: `#gearMenuBtn` then `#gearReset`
- Game state hook: `window.render_game_to_text()`

Avoid legacy selectors unless you confirm they still exist:

- `#nextTurn`
- `.global-dashboard__btn--advance`
- `.event-panel__choice` / `#eventPanel`
- `.orders` legacy assumptions

## LLM and Agents

Every AI call in the game goes through one server, `server/agentServer.ts` (`npm run agent-server`, port 8788),
which runs the Claude Agent SDK on Simon's Claude subscription. There is no OpenRouter path and no API key.
The browser reaches it through the Vite proxy (`/api/agents`, `/api/gm`).

- `src/ai/agentClient.ts` → `/api/agents/*`: faction agents (`intent`, `negotiate`, `respond`, `comms`, `region-talk`, `region-open`), the
  strategic `launch-decision`, and stateless reflex `probe/<task>` calls used by
  `dialogueAI`, `eventAI` and `narrativeAI`. Each faction is one warm session per game (see "Warm sessions").
- `src/ai/gmClient.ts` → `/api/gm/*`: the Gamemaster (warm analyst session plus a reflex lane per game, rolling
  history capped by `GM_MAX_HISTORY_EVENTS`), including the strategic `rule-quarter` and the operational `chief-of-staff`. The GM
  game id follows `newAgentGame()`.
- `src/ai/agentStatus.ts`: `AgentUnavailableError` (network, HTTP error, timeout, server-reported timeout or agent
  error) versus `AgentInvalidReplyError` (the agent answered with something unusable), and `getAgentStatus()`
  (last success/failure per tier). The established client functions still return `null` on any failure; the strict functions throw.
- `src/ai/agentRepair.ts`: `requestWithRepair(call, validate)` sends the validator's message back to the same
  session once and asks for corrected JSON. Wired into the intent, ruling, chief-of-staff and region replies.
  The server also schema-checks every structured reply before returning it.
- Prompts follow the rules in `BALANCE`: `server/gameRules.ts` builds the rules text in every faction persona;
  `src/ai/agentContext.ts` builds the state sections (posture, research, own launch band, rivals, window moves,
  governments); `src/ai/launchPrompt.ts` builds the strategic launch question. Agents see only the launch-risk
  band, never the true value. A lab that can announce or launch is asked `agentLaunchDecision` first
  (`askLaunchDecision` in `llmDecision.ts`; one retry, then the quarter pauses on that faction, see below; the
  failure is recorded in `getAgentStatus().strategic`).
- **Agents decide everything the player sees (G1b).** The agent
  is the only source; nothing is substituted by a script.
  - Offers: an agreement offered in Talk, or from the map inspector (`onOfferAgreement` -> `offerAgreementFromMap`), is a
    pending card. `src/ai/offerConsent.ts` sends the written terms, the faction's situation and the conversation to
    `agents/respond`; the reply `{accept, reply}` lands in the thread and the agreement forms only on accept. A failed
    call shows Retry in the thread; advancing withdraws an unanswered offer (`withdrawUnansweredOffers`).
  - Research: the decide prompt carries `researchChoices` (`src/ai/researchChoices.ts`): for each idle track the startable
    bets with `summary`, `tradeoff`, cost and ETA, the rule that a fork closes its siblings and is public, and rivals'
    public commitments. The reply may carry `research: { capability?: betId; safety?: betId }`, validated with
    `whyCannotStart` (one repair round-trip) and applied with `chooseResearch` by `applyDecisionOutcome`. A track the
    agent leaves out stays idle.
  - Failures pause, they do not substitute: `src/ai/agentRetry.ts` (`runAgentStep`) retries once, then `AgentWait`
    shows "Waiting for <faction>'s reply" with Retry / "Continue without them this quarter" until the player chooses.
    "Without them" means no actions, no posture change, no research started, no diplomatic message, and the log says so.
    Covered: intents (including the strategic launch question), negotiation, alliance consent.
    `negotiateForFaction(..., true)` and `requestAllianceConsent(..., true)` throw
    `AgentStepFailure` instead of using a scripted exchange. The analyst never blocks:
    `createGamemaster({ agentsOnly: true })` throws instead of returning template text, `requestAnalystText` retries once,
    then the Brief shows "The analyst summary did not arrive" with Retry (`app.analystRetries`). No `[AI Error]` text is
    stored or shown. Scripted inbound
    messages (`proactiveComms`) and decorative dialogue fallbacks are off in the player build.
  - Connection check: `boot.ensureAgentsReachable` calls `/api/agents/health` before a new or resumed campaign; if it
    fails the start screen says so and offers Retry. `warmAgents(gameId, factionIds)` starts only the AI factions.
- **Rulings (GM2; Plans/OVERHAUL_V2.md section 15).** A quarter is not resolved from chosen moves: the player's orders and each faction's intent are prose and one ruling resolves them.
  - Flow in `turnFlow.advance()` (`runRulingQuarter`): negotiation and alliance consent as before; then every AI faction states an
    intent (`agents/intent`, operational, in parallel; a lab that can launch is asked the strategic launch question first and
    its `deploy_agi` goes to the engine as a launch choice); offers are answered by the targets' agents; the player's intent is
    the Orders text verbatim (`composePlayerIntent`: first message, then "The leader then added: ..." for each clarification);
    then one ruling call, then `resolveQuarterByRuling(state, ruling, rng, { playerFactionId, intents, choices, diplomacy })`.
    A failed intent or ruling uses `runAgentStep`/`AgentWait` (Retry, or "Continue without them": no initiative, or an empty
    ruling for the gamemaster). No scripted substitute.
  - Prompts (`src/ai/rulingPrompts.ts`): `buildIntentPrompt` (what the faction may know, its precedents from `buildPrecedents`,
    the situations it can see, due follow-ups), `buildRulingPrompt` (true world state in compact form, every intent verbatim,
    open situations, due follow-ups, standing agreements, the precedent sheet per faction, the `BALANCE.adjudication` caps; each
    lab's launch band is the band it sees, never the true risk or `riskBias`), `buildChiefOfStaffRequest`. System prompts live in
    `server/rulingPrompts.ts` (gamemaster, chief of staff, the intent task line).
  - Endpoints: `/api/agents/intent` (operational) replies `{ intent, posture?, research?, offers? }` (`INTENT_SCHEMA`);
    `/api/gm/rule-quarter` (strategic) and `/api/gm/rule-quarter-quiet` (operational) reply a `QuarterRuling`
    (`QUARTER_RULING_SCHEMA`); `/api/gm/chief-of-staff` (operational) replies `{ plan, expectation, question?, posture?, offers?,
    launch? }` (`CHIEF_OF_STAFF_SCHEMA`). The gamemaster (`gmrule:<game>`) and the chief of staff (`cos:<game>`) have their own warm
    sessions and system prompts. Quiet quarters (`isQuietQuarter`: no launch window, no crisis-stage lab, no situation due) use the
    operational endpoint by default; `?quiet_gm=strategic` or `localStorage agi_race_quiet_gm=strategic` sends every quarter to the
    strategic tier (`src/ai/rulingSettings.ts`; there is no settings screen yet).
  - Repair loop (`src/ai/rulingFlow.ts`, `requestQuarterRuling`): `validateQuarterRuling` problems go back once to the same session
    (`requestWithRepair`), then `clampQuarterRuling`; what was clamped is added to the player's record in the Brief. A faction the
    gamemaster forgot gets a plain "no ruling" entry. If the repair call itself fails the first reply is clamped.
  - Orders tab: a conversation with the chief of staff (`src/ai/chiefOfStaff.ts`, `RailOrders`). Any length of text; the reply
    restates the plan, says in words what it will likely cost and risk, and may ask one question. A posture asked for in words still
    applies through `setPosture`; agreement offers written in orders still go to the other faction's agent; `launch: true` makes
    the player's own `deploy_agi` launch choice (the gamemaster cannot rule on launching). A chief of staff that fails shows Retry
    and never holds the quarter.
  - Brief (`briefModel.buildBrief`, `RailBrief`): the player's verdict, narrative, each check with its stated chance and whether it
    came off, the applied effects as chips, a quiet note when something was bounded; rivals' public narratives only; the world line
    and the situations the player can see (what they do each quarter, when they end). A ruled quarter has no per-action review
    items. `render_game_to_text()` gains `intent`, `lastRuling` and `situations`;
  - Regions as actors (`src/data/regionProfiles.ts` holds the five profiles, the one-sentence "wants" line and the contact ids
    `region:<assetId>`; `server/regionPersonas.ts` builds each persona from them). Talk lists them under "Regions" after the
    factions; `/api/agents/region-talk` (reply) and `/api/agents/region-open` (a region writes first) are operational, one warm
    session per game and region. A representative is given only public facts (`regionKnowledge` in `src/ai/regionTalk.ts`: stance
    in words, public moves on it, public narratives, situations visible to all, generation, public trust, announced windows) and
    never `riskBias`, opsec or exposure, private narratives or other parties' messages. There is no scripted reply: a failure
    shows the Retry card. Nothing a region says is applied by the engine: the ruling request has a `regionTalk` section (each
    stance in words and the player-region conversation since the last ruling, verbatim, capped at `REGION_TALK_CAP`) and the
    gamemaster prompt has a "REGIONS ARE ACTORS" paragraph. After a ruled quarter at most one region writes first (alignment moved
    5 or more, or a public situation opened there; `maybeRegionSpeaksFirst`, silent on failure). The map region card has Talk and
    Give orders buttons, the wants line and the latest event; regions show a marker for a move of 3 or more last quarter and an
    unread dot (`regionLife.ts`). `render_game_to_text().regions` lists id, label, alignment, lean, unread and movedLastQuarter.
### Dev workflow — two processes

```
npm run dev           # Vite :5173
npm run agent-server  # Faction agents + GM :8788
```

### Model tiers (`server/tiers.ts`)

| Tier | Default | Timeout | Endpoints |
|------|---------|---------|-----------|
| `reflex` | `claude-haiku-5-5`, low | 30s | gm/narrate-event, introduce-event, agents/probe/* |
| `operational` | `claude-sonnet-5-5`, low | 45s gm / 90s agents | agents/intent, negotiate, respond, comms, region-talk, region-open; gm/chief-of-staff, rule-quarter-quiet, advice, ask, explain, opening, summary |
| `strategic` | `claude-opus-5-5`, medium | 120s | agents/launch-decision, gm/rule-quarter |

Override per tier with `AGENT_TIER_<NAME>_MODEL`, `AGENT_TIER_<NAME>_EFFORT` (`low`..`max`) and
`AGENT_TIER_<NAME>_TIMEOUT_MS`. The older `AGENT_SERVER_MODEL`/`AGENT_SERVER_EFFORT`/`AGENT_SERVER_TIMEOUT_MS`
(faction agents) and `GM_MODEL`/`GM_EFFORT`/`GM_TIMEOUT_MS` (GM) still work as fallbacks for the operational tier.
`GET /api/agents/health` reports the resolved tier table. See `.env.example`.

The tier models need a recent bundled Claude Code CLI: `@anthropic-ai/claude-agent-sdk` must be `^0.3.322` or newer
(0.3.170 answers `claude-opus-5-5` with "Claude Code 2.1.170 does not support this model"). Run `npm install` after pulling.

### Warm sessions (`server/warmSessions.ts`)

A call used to spawn a fresh `claude` process (3s unloaded, 15-30s on a busy machine). The server now keeps one
long-lived process per session key through the SDK's streaming input mode (`query({ prompt: <async iterable> })`)
and sends it successive user messages. Keys per game: `game:faction` (five), `gm:game` (analyst: operational and
strategic), `gmfast:game` (GM reflex calls: narration), `probe:game:0|1` (stateless
probes, fresh conversation every 24 turns).

- Model and effort are switched per call with `Query.setModel()` / `applyFlagSettings({ effortLevel })`, so one
  faction session answers operational and strategic calls.
- Streaming input cannot change `outputFormat` per message, so structured replies are requested in the prompt text,
  parsed and schema-checked on the server, with one repair turn in the same session. Replies stay `{ output }`.
- Queue: at most `AGENT_MAX_CONCURRENCY` turns run at once (default 4), one per session. Priority 0 = the player is
  waiting (orders conversation, ask, advice, comms), 1 = the quarter is waiting (intent, negotiate,
  launch-decision, ...), 2 = background narration and probes. Waiting items age (`AGENT_QUEUE_AGING_MS`).
- Per-call timeout (tier timeout) interrupts the turn and keeps the process; a fresh process gets
  `AGENT_STARTUP_GRACE_MS` extra on its first turn. A process that dies is restarted with `resume` (the agent keeps
  its memory), then clean. Idle processes close after `AGENT_SESSION_IDLE_MS` (10 min) and resume on next use;
  at most `AGENT_MAX_LIVE_SESSIONS` (10) live at once. `POST /api/agents/reset` stops and forgets a game;
  `POST /api/agents/warm` starts a game's processes ahead of use (the client calls it from `newAgentGame()`).
- `GET /api/agents/health` includes `pool` (live sessions, queue, process starts, calls).

Server replies are `{ output }` (faction) or `{ content }` (GM, plus `output` for structured endpoints). On failure
the payload is null with `error`: `timeout`, `agent_error` or `invalid_reply`.

## Test Status Snapshot (2026-07-04)

- All gates green as of the 2026-07-04 UI/UX overhaul pass:
  - `npm test -- --run` — 16 files, 337/337 passing
  - `npx playwright test` — 34/34 passing (game.spec.ts + endgame.spec.ts)
  - `npx tsc --noEmit` — clean
  - `npm run build` — succeeds
- The two former `#factionList` e2e tests were rewritten for the map-based
  faction UI (markers + dossier) after the left faction panel was removed.

## Operational Commands

- Start Vite dev server:
  - `npm run dev`
- Run gameplay suites once:
  - `npx playwright test tests/e2e/game.spec.ts tests/e2e/endgame.spec.ts --reporter=list`
- Run all E2E specs:
  - `npm run test:e2e`
- Run all tests (unit + E2E):
  - `npm run test:all`
- Watch unit tests:
  - `npm run test:watch`
- Preview production build locally:
  - `npm run preview`

## Where to Continue Work

Short-term recommended focus:

2. Fix currently failing non-E2E suites.
3. Preserve command-center + intro-sequence architecture while extending game depth.
