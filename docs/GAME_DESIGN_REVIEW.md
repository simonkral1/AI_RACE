# AGI Race — game design review

Reviewed 6 September 2026, against the current working tree.

## Main recommendation

Build the game around a race to deploy under uncertainty, with players making commitments that other factions can exploit, support, or disrupt. The strongest existing ingredients are the shared safety problem, asymmetric labs and governments, publication spillovers, and conversational diplomacy.

The next development pass should make those ingredients interact. There is already substantial content: 162 active technology definitions, 10 events in the current gameplay selector, and 39 additional events in the expanded system. More content will have less impact than making the current choices consequential and understandable.

## Evidence and limits

Reviewed the turn engine, state and resource rules, victory conditions, active technology and action data, both event systems, AI decisions and diplomacy, narrative effects, and the main player flow.

Ran 100 seeded simulations (seeds 1–100), using `decideActionsHeuristic` for all five factions and `resolveTurn` for up to 32 turns. These isolated engine simulations exclude browser events, diplomacy, narrative effects, player-directed research, and live LLM decisions. They diagnose the baseline mechanics; they are not a measurement of live-game win rates.

Results:

| Outcome | Runs |
| --- | ---: |
| OpenBrain soft-power victory | 94 |
| OpenBrain safe-AGI victory | 4 |
| Stalemate | 2 |

At turn 8, mean capability was 99.3 for OpenBrain, 99.4 for Nexus Labs, and 99.8 for DeepCent. Mean safety was 52.8, 16.6, and 10.6 respectively. Government hard power already averaged 99.7 and 97.8.

In seed 1, OpenBrain won a soft-power victory on turn 11 without the AGI unlock. This suggests that early score saturation and the alternative victory path can overwhelm the intended AGI race. AI policy and automatic purchasing contribute to these results, so changes should be tested separately rather than attributing everything to faction starting stats.

## 1. Give the campaign a clear progression and ending

**Current issue.** Capability is capped at 100, while many technologies continue to add capability after the cap. The frontier display labels 100 as the AGI threshold even though deployment depends on a separate technology unlock. Governments appear on the same race despite having different objectives. A dominance victory requires twice the runner-up's capability, making it impossible once the runner-up exceeds 50 under the normal cap.

**Suggested design.** Separate demonstrated capability milestones from deployment readiness. Use a small set of meaningful milestones, such as reliable agents, automated AI research, and a deployment-ready general system. Show the missing milestone and a research estimate instead of a capability bar that fills long before AGI.

Structure the campaign around three phases:

- Opening: establish infrastructure, research specialization, and relationships.
- Middle: compete over deployment markets, restricted resources, and safety standards.
- Endgame: a lab announces a credible deployment window, triggering inspections, negotiations, countermeasures, and the launch decision.

Make soft power an advantage in that endgame—market access, legitimacy, coalition support—or require a concrete world-changing achievement to complete its victory. A trust threshold alone currently provides a route around the central safety dilemma. Preserve a visible victory countdown so rivals have an opportunity to respond.

Sources: [victory thresholds](../src/core/victoryConditions.ts), [frontier display](../src/ui/components/ExpandedCommandCenter.ts), [turn resolution](../src/core/engine.ts).

## 2. Make technology change what players can do

**Current issue.** Research actions feed one shared pool. Automatic purchasing scans capabilities first, then safety, operations, hard power, and policy. It buys the first affordable eligible technology instead of selecting a strategic research target. An AI faction choosing Safety Research can therefore buy capability technologies: in a one-action opening probe, OpenBrain gained 15 capability and only the generic +1 safety from openness.

Most technology effects are additive stat changes. For example, AI Research Automation adds capability; it does not establish an automation system. Expensive technologies can also be delayed by continual spending on cheaper available nodes.

**Suggested design.** Keep a shared research currency if it improves usability, but let every faction commit to a research target and save toward it. Give AI factions a persistent research plan that follows their objectives. A safety directive should explain whether it generates research currency or directly improves safety.

Make the existing paths mechanically distinct:

- Scaling: expensive compute commitments and large capability jumps, with infrastructure dependence.
- Agents: recurring automation benefits, coupled to monitoring and autonomy risk.
- Reasoning: more efficient use of models, with inference costs and evaluation requirements.
- Interpretability: better information about failure modes.
- Alignment: reduced risk for particular deployments.
- Governance: credible audits, certifications, and treaty verification.

Use a handful of transformational technologies per path. Retain smaller upgrades where they support a deliberate build. A completed technology should sometimes unlock a new action, change an operating cost, or create a new strategic vulnerability.

Sources: [shared research pool](../src/core/research.ts), [automatic purchases](../src/core/tech.ts), [active technology definitions](../src/data/techTree.ts).

## 3. Introduce real economic commitments and remove dominant actions

**Current issue.** Hardware Partnership provides 12 compute for 6 capital; Build Compute provides 8 for 10, with the same permissions and no implemented partnership dependency. DeepCent's State Resources adds compute, cybersecurity, and research without a capital cost. Repeating an action boosts its second execution by 25%, rewarding repeated use of strong actions. Capital costs are deducted and clamped rather than checked for affordability.

**Suggested design.** Give infrastructure choices different consequences. Owned compute could take two quarters to build but provide secure capacity; rented capacity could arrive immediately but require recurring payments and be vulnerable to withdrawal or export restrictions. State support should create obligations to the government.

Separate spendable money from capacity and reputation. Add a modest operating budget so infrastructure and deployed products require support. Replace unlimited product-launch income with products that generate recurring revenue and create deployment exposure. Show net income and funding runway.

Treat repeat actions as an explicit concentration decision: a bounded boost with a cost, vulnerability, or diminishing return. Special abilities should have an investment requirement, cooldown, or persistent obligation that expresses faction identity.

Sources: [actions](../src/data/actions.ts), [income, payment, and concentration rules](../src/core/engine.ts).

## 4. Make safety a continuing strategic problem

**Current issue.** Global safety is a capability-weighted average of faction safety scores. Catastrophe is checked on AGI deployment against fixed thresholds. This creates a threshold-management problem and allows a strong average to obscure the specific risk posed by a dangerous lab. Safety can also be gained through the generic openness bonus on actions unrelated to technical safety.

**Suggested design.** Introduce a derived safety deficit between a faction's deployed capabilities and its validated controls. Higher autonomy or broader deployment should increase exposure; evaluations, monitoring, and containment should address different causes. Keep a single readable headline risk indicator, with its causes available on inspection.

Make consequences escalate: anomalous behavior, a warning, a contained incident, institutional pressure, and a possible major failure. Players should have opportunities to investigate, slow deployment, negotiate, or conceal a problem. Uncertainty should be bounded and explained, with meaningful interventions before terminal outcomes.

Open research should have benefits tied to the information shared. Publishing safety methods can help everyone become safer; publishing capability methods can speed the race. A shared pool currently makes both kinds of publication interchangeable research currency for recipients.

Sources: [global safety](../src/core/stats.ts), [publication spillovers](../src/core/engine.ts), [deployment outcomes](../src/core/victoryConditions.ts).

## 5. Turn diplomacy into enforceable agreements

**Current issue.** Consent-based alliance formation and persistent faction conversations are strong foundations. However, the engine's alliance benefit is primarily +0.5 trust per sufficiently peaceful ally per turn. The alliance victory counts high-trust factions rather than actual agreements. Other diplomatic intents influence subsequent AI prompts but do not define enforceable commitments.

**Suggested design.** Start with three concrete agreements: compute access, joint safety evaluation, and a temporary deployment pause. Each should record signatories, obligations, duration, benefits, verification, and breach consequences. Chat should produce an offer the player can inspect and accept.

For example, a government offers a lab access to compute for three quarters in exchange for audit access and a two-quarter deployment pause. The lab benefits immediately but exposes information and gives up timing flexibility. A rival can offer competing terms; an undisclosed training run can constitute a breach.

Separate public reputation from bilateral trust. A lab can be popular while distrusted by a particular government. Government victory should measure an achieved and maintained order: verified coverage, real treaty participation, or control over actual infrastructure.

Sources: [negotiation](../src/ai/negotiation.ts), [alliance consent](../src/ui/main.ts), [alliance benefits](../src/core/engine.ts), [alliance victory](../src/core/victoryConditions.ts).

## 6. Give factions structural differences, and give the map strategic meaning

**Current issue.** Factions differ in starting statistics, AI personalities, and one special action. Many actions remain broadly interchangeable. Governments can regulate any lab without modeled jurisdiction, and hard power principally grows and contributes to research generation. The map functions as a faction and relationship interface; geography is not represented in the core rules.

**Suggested design.** Give each faction an ongoing constraint:

| Faction | Proposed source of advantage | Proposed recurring constraint |
| --- | --- | --- |
| OpenBrain | Publication network and safety credibility | Openness requirements and governance commitments |
| Nexus Labs | Fast deployment and commercial execution | Investor deadlines and accumulated safety deficit |
| DeepCent | State infrastructure and protected funding | Political directives and external access restrictions |
| US Executive | Domestic market and chip-access leverage | Institutional approval and limits on direct control |
| PRC Executive | Coordinated industrial investment | Domestic legitimacy and international access tradeoffs |

Prototype a few strategic assets on the existing map: a compute cluster, a chip supplier, and a deployment market. Ownership, contracts, and jurisdiction should connect those assets to actions. Preserve the current map and command-center architecture; prove that geography creates interesting decisions before adding a large territory system.

Sources: [faction templates](../src/data/factions.ts), [government actions and hard power](../src/core/engine.ts), [map component](../src/ui/components/WorldMapCanvas.ts), [game state](../src/core/types.ts).

## 7. Preserve natural-language play while making execution reviewable

**Current issue.** Locked directives are interpreted only after Advance Quarter is pressed, and the interpreted actions then proceed to execution. A separate narrative-effects pass can apply additional changes after the engine resolves actions and evaluates victory. It can also spend the player's research automatically. Turn narration receives a fresh d20 roll after outcomes are already resolved.

**Suggested design.** Interpret a directive into two visible action cards before commitment. Each card should show its target, disclosure policy, costs, expected effects, and known risks, with a way to correct the interpretation. This can preserve the directive-first interface without restoring a large dropdown planner.

Use one resolution sequence: accepted plan, validated costs and targets, resolved outcomes, resulting state, then narration. Flexible narrative actions can remain, but their bounded mechanical effects should enter the same plan and resolution rules. Narration should explain actual variance from that resolution.

For the quarter review, prioritize three answers: what your plan achieved, what rivals changed, and what needs a decision now. Keep detailed action reviews optional, as the current flow already allows. Prepare AI plans during the planning phase where practical and invalidate them when relevant information changes; stream optional prose after the turn is playable.

Sources: [directive interpretation and turn flow](../src/ui/main.ts), [narrative effects](../src/ai/narrativeAI.ts), [analyst uncertainty narration](../src/ai/gamemaster.ts).

## 8. Activate the existing event system, then add consequences across turns

**Current issue.** The main game calls the legacy `selectEvent`, which selects from 10 events. The 39 expanded events include state conditions and cooldowns but are not selected by that path. Current events are generally immediate choices with immediate deltas. Every faction receives choices from the same selected event.

**Suggested design.** Integrate the expanded selector with faction-appropriate targeting and persisted event history. Then turn a few events into short chains: an early commitment changes the follow-up options, rewards, or obligations several quarters later.

For example, a whistleblower report offers an internal audit, disclosure, or concealment. An audit delays work but produces evidence; disclosure earns credibility while informing rivals; concealment creates a later exposure risk. Store the actual promise or unresolved incident, so the follow-up reflects what happened.

Distinguish global crises from faction-specific incidents. Resolve a global effect once per intended decision, with deliberate rules for collective participation, rather than accidentally multiplying it through every faction's choice.

Sources: [current event entry point](../src/ui/main.ts), [legacy and expanded selectors](../src/data/events.ts), [expanded event data](../src/data/eventsExpanded.ts).

## 9. Make intelligence consistent and useful

**Current issue.** Rival dossiers show bands, while the frontier display shows exact capability and AI decision prompts include exact rival statistics. Espionage steals research but does not establish a richer intelligence state.

**Suggested design.** Define the information each faction knows. Public benchmarks, detected facilities, treaty inspections, and intelligence operations should reveal different facts with dates and confidence. A successful operation could reveal a research target, verify safety claims, or expose a deployment window. AI should plan using its own information state.

Keep uncertainty legible: distinguish confirmed facts, estimates, and claims. Inspection and information sharing can then become valuable diplomatic concessions. Defer elaborate deception mechanics until the basic information model is reliable.

Sources: [dossier disclosure](../src/ui/components/WorldMapCanvas.ts), [frontier telemetry](../src/ui/components/ExpandedCommandCenter.ts), [AI decision inputs](../src/ai/llmDecision.ts), [espionage](../src/core/engine.ts).

## Confirmed rule problems to correct before balancing

| Problem | Evidence | Why it matters |
| --- | --- | --- |
| Government alliance and control victories require 130 influence | `victoryConditions.ts:55,58`; resource mutations cap at 100 in `stats.ts:20` | These paths are unreachable through normal resource updates. |
| Deployment readiness has conflicting thresholds | AI uses 70/60; frontier display uses 80/70; safe victory requires 85/75 | A lab at 80 safety and 70 global safety meets neither the safe victory nor catastrophe check. Its deployment has no defined terminal outcome. |
| Regulatory victory has two rule sets | `victoryConditions.ts:49` uses 70/65; the engine's time-limit path uses 60/55 from `constants.ts` | The displayed goal can disagree with the actual ending. |
| Espionage probability clamps have reversed arguments | `engine.ts:173,201,509`; helper signature is `(value, min, max)` | Success and detection probabilities collapse to constants rather than reflecting defenses. |
| Actions grant benefits without checking affordability | `engine.ts:322` applies deltas directly | A zero-capital opening probe still built 18 compute through two build actions, ending at zero capital. |
| Negative research bases receive positive generation bonuses | `engine.ts:98` and `stats.ts:40`; Open Source Release starts at -5 | The apparent research penalty can become a positive research gain. |
| Narrative effects can automatically spend the player's saved research | `narrativeAI.ts:373` applies automatic purchases to every faction | An empty effects result spent all 40 saved RP in a probe and bought four capability technologies. |
| Direct global-safety event changes are overwritten | `eventEffects.ts:70`, followed by `main.ts:1664` | A +5 global-safety event went from 23.8 to 28.8, then immediately back to 23.8 after the UI's recomputation. |
| AI action normalization omits special-action constraints | `llmDecision.ts:9,135,175` | It offers other factions' special abilities and removes targets from Executive Order and Strategic Initiative. The engine then rejects or cannot fully execute those decisions. |
| Non-catastrophe losses only produce warnings | `engine.ts:690` | Collapse, obsolescence, and coup are presented as losses but do not remove factions or impose a modeled recovery state. Define them as crises with consequences, or implement their advertised terminal behavior. |

For the espionage probe, 2,000 identically seeded trials at security level 1 and 2,000 at level 5 produced identical results: 1,699 successful thefts and 1,908 detections in each set, even with opsec and cybersecurity also changed from 0 to 100.

## Suggested implementation order

1. **Establish trustworthy rules:** unify outcome thresholds; fix probabilities, costs, AI action validation, and narrative/event resolution; ensure each advertised victory is reachable.
2. **Improve the central turn:** preview interpreted actions, preserve explicit research choices, give AI a research plan, and show milestone-based race progress.
3. **Prototype one strategic interaction:** a compute-access agreement with an audit obligation, one safety incident chain, and a deployment countdown. Test this as a complete short scenario.
4. **Expand from evidence:** integrate the remaining suitable events, deepen faction constraints, and extend map assets only where they create distinct decisions.

Evaluate changes with strategy diversity and player comprehension: which plans win, when scores saturate, how often rivals can respond to a lead, whether treaties affect actions, and whether players can explain the outcome of their own directive. Add simulation coverage for the browser's event and diplomatic mechanics before treating large simulation batches as full-game balance evidence.
