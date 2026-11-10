# Campaign design implementation

Implemented 6 September 2026 from [the design review](GAME_DESIGN_REVIEW.md), with three Luna agents handling research/AI, events/victory rules, and campaign UI under integration review.

## What changed

| Review area | Implemented behavior | Main code |
| --- | --- | --- |
| Campaign progression | Four actual research milestones, campaign phases, a public two-quarter deployment window, withdrawal, and one set of launch safety rules. Simultaneous actions use seeded initiative. | `core/researchStrategy.ts`, `core/campaign.ts`, `core/victoryConditions.ts`, `core/engine.ts` |
| Strategic research | Persistent explicit goals fund prerequisites and save RP for expensive projects. At most one unlock per quarter; completed player goals stop spending. Scaling depends on compute, agents generate recurring automation income, and reasoning improves research with inference upkeep. | `core/tech.ts`, `core/researchStrategy.ts`, `data/techTree.ts` |
| Economy and commitments | Owned compute completes after two quarters; leases expire and charge upkeep. Up to three products earn recurring market income and create safety exposure. Costs are checked before benefits, repeat actions have diminishing returns, and special abilities have cooldowns or obligations. | `core/actionRules.ts`, `core/campaign.ts`, `data/actions.ts` |
| Continuing safety | A visible safety deficit responds to capabilities, products, autonomy, and controls. Warnings can escalate to incidents and crises. Evaluations reduce deficit, monitoring adds reaction time, and containment reduces damage. Investigation, containment, and a pause are explicit interventions. | `core/campaign.ts`, `core/researchStrategy.ts`, `core/engine.ts` |
| Enforceable diplomacy | Compute access/audit, joint evaluation, and deployment-pause offers require consent. Terms, payments, inspection intelligence, duration, breach penalties, and expiry are modeled. Bilateral trust is separate from public reputation. Chat requests can create inspectable written offers. | `core/campaign.ts`, `ui/main.ts`, `ui/components/CampaignPanel.ts` |
| Factions and map | Publication obligations, investor deadlines, state sponsorship, legitimacy pressure, domestic jurisdiction, chip export leverage, and verified market access connect factions to five map assets. | `core/campaign.ts`, `ui/components/WorldMapCanvas.ts` |
| Reviewable turns | Open-ended directives are interpreted before advancement into up to two supported actions, with a read-only preview of targets, disclosure, cost, effects, and risks. Revise the wording to change the plan. The engine records execution results; prose does not mutate game state. Late narration uses a snapshot and cannot overwrite a newer turn. | `ui/main.ts`, `core/actionRules.ts`, `ai/narrativeAI.ts` |
| Events across turns | The expanded event selector is active, with faction filters, cooldowns, persisted pending events, exactly-once resolution, and a three-stage whistleblower chain that follows audit/disclosure/concealment choices. | `core/campaignEvents.ts`, `data/eventsExpanded.ts` |
| Consistent intelligence | Dossiers, frontier rows, AI prompts, analyst advice, and journals respect dated observations. Publications reveal benchmarks; inspections/espionage verify safety and research goals. Private operations and research logs keep their audience across saves. | `core/intelligence.ts`, `core/campaign.ts`, `ai/llmDecision.ts`, `ai/gamemaster.ts` |

## Corrected rules

- All lab endings require an actual launch, faction safety 85, and global safety 75. Dominance and public-trust outcomes require their additional achievements; an unexecuted announcement cannot win.
- Government influence thresholds fit the 0–100 range. Coalition progress counts actual trusted agreement partners; control requires current coverage of every lab. Regulatory victory uses the same 70/65 thresholds and turn-32 deadline everywhere.
- Espionage success/detection and proactive communication probabilities use correctly ordered clamps.
- Unaffordable actions grant no benefits, and two-card validation reserves the shared budget and project limits.
- Negative research bases remain costs instead of gaining production bonuses.
- Narrative effects cannot spend saved research or modify resolved outcomes.
- Global safety event contributions persist through recalculation and save/load.
- AI normalization validates faction-specific actions, legal targets, jurisdiction, cooldowns, and shared costs.
- Collapse, obsolescence, and loss of regulatory authority are recoverable institutional crises with funding consequences.
- Expiring/breached agreements remove resource grants, treaty membership, inspection terms, and residual alliance benefits when no other contract remains.

## Player flow

Updated 7 September: the open-ended directive composer is pinned below the quarter controls. Prepare the text, review its expected effects, and revise the wording when needed; action dropdowns and preset map actions have been removed. Research, operating position, and agreements expand on demand. Interpretation failures require a revised directive or retry and block advancement of that directive. A quarter without a directive continues ongoing commitments and the economy without adding default player orders.

The map projects geography into the area beside the command rail, keeping China visible. Drag, wheel/pinch, keyboard, and visible zoom/reset controls navigate the map; selecting a faction preserves the camera and offers a contextual freeform draft.

Existing saves retain their version and receive optional campaign defaults. Research commitments, agreements, intelligence, event chains, pending event choices, private journal audiences, and victory watches are persisted.

## Validation scope

Unit coverage includes agreement consent/expiry/breach, action affordability, construction/lease timing, product income, safety escalation and mitigation, deployment windows, fair simultaneous launches, research saving/completion, private intelligence, and persistence. Browser coverage includes freeform preparation and read-only effects, no-directive quarters, draft preservation, research autosave, construction, written agreement terms, rival uncertainty, and desktop/mobile layouts. Deterministic simulations include economy, campaign diplomacy, and faction-appropriate events.

Live Claude narration, negotiation, and agent decisions were not exercised in this pass. Browser checks use `no_llm=1` or mocked AI responses; simulation win rates describe the fallback policies, not human play or live agents. Coalition/control pacing and late-game cash reserves remain useful targets for human playtesting; reaching every ending in a random batch is not required for a path to be legal.


## Final checks and balance snapshot

- TypeScript: `npx tsc --noEmit` passes.
- Unit tests: 23 files, 374 tests pass.
- Browser tests: all 39 pass (31 player/campaign-flow tests and 8 endgame tests).
- Production build passes. Vite retains the existing browser-externalization warning for the server-side `child_process` import in `llmClient.ts`.
- Smoke playtest: all 6 scenarios pass, including eight quarters and three event decisions.
- `npm run sim -- --turns 24 --seed 101` completes with a DeepCent safe-AGI victory.
- Final batch: `npm run sim -- --turns 32 --seed 1 --runs 100` produces 99 safe-AGI victories and 1 government control victory, averaging 20.4 turns. No run reaches capability 95 by turn 8. Planning validation replaces 215 rejected candidates out of 19,732 accepted-plan action slots (1.1%).

Final faction winners: DeepCent 67, Nexus Labs 31, OpenBrain 1, US Executive 1. This is a fallback-policy benchmark with deterministic event choices; it does not establish balanced human win rates. All three lab paths can win, but DeepCent's state funding/scaling policy is favored and government coalition victories were absent. The design now supports differentiated investment and verified government objectives; additional human playtesting should tune their relative strength.

Late capability costs are distributed across Superhuman Coder (180 RP), Agent Swarms (180), AI Research Automation (280), Recursive Self-Improvement (400), and Superintelligence (700). Earlier research costs remain unchanged. AI doctrines prioritize reasoning for OpenBrain, agents for Nexus, and scaling for DeepCent; explicit player goals remain authoritative.

## 7 September interface validation

- 375 unit tests pass, including single-action interpretation without filler.
- 34 existing game/endgame browser tests, 8 campaign tests, and 3 map tests pass across the targeted runs. Coverage includes preparation without advancing, editing and retry, draft preservation, no-directive turns, contextual map drafting, zoom/pan/reset, camera persistence, and 1440/1280/1024/390px layouts.
- TypeScript and production build pass; the existing `child_process` externalization warning remains.
- The bundled web-game client completed a deterministic quarter; its screenshot and text state were inspected. Full browser screenshots also verify the composer, effect preview, and China visibility.
- A live interpretation check was blocked before execution by automatic approval review because it would transmit the test game state and directive to the configured AI provider. Live inference remains unverified; deterministic and mocked checks completed.
