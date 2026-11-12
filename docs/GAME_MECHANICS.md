# AGI Race: game mechanics

AGI Race is a quarterly strategy game about building a capable AI system while keeping the organization, economy, and safety institutions strong enough to deploy it. Resolved actions, event choices, resources, and state thresholds determine results; narration explains them.

## How a turn works

Each turn advances the calendar by one quarter. The initial state is turn 0, 2026 Q1; the first advance resolves turn 1.

1. Write a plain-language directive such as “build safety capacity before scaling.” Press Prepare or Ctrl/⌘+Enter; Enter alone starts a new line.
2. The directive interpreter turns it into up to two supported actions for your faction. Review the expected effects before advancing; this read-only preview does not change the game state. There is no action dropdown, and a focused single action does not acquire a filler action.
3. Include targets, priorities, and public or secret constraints in your wording. Revise the directive to change its interpretation. Secret actions increase exposure and can be detected. Public research is more transparent but can diffuse useful research to rivals.
4. Advance the turn. The engine applies income, operating costs, agreements, player and AI actions, research disclosures, detection, technology unlocks, safety pressure, and victory checks.
5. Resolve any event shown for your faction. The owning faction resolves the choice once; an effect explicitly targeting all laboratories or all factions propagates once to each intended target. AI factions negotiate and act during the turn as well.

Advancing with a typed draft prepares it for review first. Advancing with no directive continues the economy, existing research goals, projects, and other factions' turns, without adding new player actions. If interpretation fails, revise or retry; the game does not silently substitute guessed orders.

The engine has two action slots per faction. Repeating an action in the same turn has diminishing returns. Invalid plans are rejected with a reason and do not grant their effects. The input is open-ended language, but it resolves through the implemented action rules; it cannot invent new mechanics.

## Map navigation

Drag to pan, scroll or pinch to zoom, or use the visible +, −, and Reset controls. With the map focused, arrow keys pan, +/− zoom, and 0 or R resets the view. The desktop map fits the world into the area beside the command rail so China is visible. On mobile, the command panel sits below the map. Selecting a faction keeps your camera position and opens its dossier; Write directive adds that faction to your draft, while Open channel opens diplomacy.

## Factions

| Faction | Role | Distinctive ability |
| --- | --- | --- |
| OpenBrain | US laboratory; open research and safety credibility | Open Research improves capability, safety research, trust, and influence. |
| Nexus Labs | US laboratory; aggressive commercial competition | Move Fast gives a large capability push while increasing exposure and reducing safety. |
| DeepCent | Chinese laboratory; state-backed scaling | State Resources provides compute and cybersecurity while creating a political obligation. |
| US Executive | Government; domestic regulation and coalition building | Executive Order gives strong inspection coverage within jurisdiction. |
| PRC Executive | Government; strategic support and hard-power policy | Strategic Initiative supports a target lab with compute, capital, cybersecurity, and capability. |

Faction names and descriptions in the briefing establish identity and play style. Their special actions, starting values, permissions, and technology access are the rules that affect play.

## Resources and scores

All resource values are bounded between 0 and 100.

| Value | What it does |
| --- | --- |
| Compute | Increases capability research; owned and leased capacity has operating costs. Products and research automation provide income. |
| Cybersecurity | Improves operations research, safety research, and resistance to espionage. |
| Capital | Pays for actions, projects, products, leases, agreements, and incident recovery. |
| Influence | Supports policy, alliances, regulation, and government victory conditions. |
| Trust | Affects income and public standing. Falling below 20 triggers a public-confidence crisis. |
| Capability score | Measures technical progress and contributes to the safety deficit and global-safety weighting. |
| Safety score | Measures the faction’s validated safety level. It is checked against deployment thresholds. |
| Safety culture | Improves the safety research base and can be strengthened by events and technology. |
| OpSec and exposure | OpSec improves defensive posture. Secret activity raises exposure; detection can cost trust, influence, safety, and public opinion. |
| Public opinion | Drifts with safety, trust, exposure, and capability risk. Low government opinion reduces influence income. |
| Security level | A 1–5 defensive level used by espionage and some technologies. |
| Hard power | Government capacity for enforceable regulation and the control victory. |

### Economy

At the start of each turn, owned compute projects that have matured are delivered. A Build Owned Compute action costs 12 capital and delivers 12 compute after two quarters; a faction can have two projects under construction. Lease Compute provides capacity immediately for three quarters, costs 4 capital to start, and carries 3 capital upkeep each quarter; two leases can be active. Unpaid operating costs can withdraw leased compute and reduce trust.

Launch Revenue Product costs 8 capital up front, adds trust, and counts toward the maximum of three operating products. Products produce recurring income based on market access, add operating cost, and increase safety pressure. Agreements, leases, compute, cybersecurity, and obligations can make net income negative even when headline income is positive. The current operating net income and runway are shown in the campaign state; institutional crises can deduct additional capital.

Scarcity (nothing should sit at 100). Lab capital income is `7.5 + 0.02 x trust + products x (1.8 + market access + perks) x product multiplier` plus the products share of posture. Compute upkeep is superlinear, `compute^1.25 x 0.026` (80 compute costs about 6.2 capital per quarter, 100 about 8.2), plus 0.03 per point of cybersecurity and 1.0 per product, plus leases (3 each) and agreements. A lab that builds, leases and runs three products without thought ends each quarter close to zero or below, before it pays for runs, builds or sprints. Trust, influence and cybersecurity also erode toward an anchor every quarter: trust loses 15% of what it holds above 45, influence 6% above 30, cybersecurity 8% above 70. Open actions give +1 trust each (they gave +2). All of these numbers are in `BALANCE.economy` in `src/core/constants.ts`.

### Training runs

A lab milestone (Foundation model, Reliable agent, AI researcher, Deployment-ready system) is not an instant purchase. Once the capability pool covers its cost it becomes eligible to run, and the run starts at the end of a quarter in which the lab has enough free compute and can pay the capital. The research points are spent when the run starts.

| Milestone | Free compute needed | Capital | Quarters | Compute locked |
| --- | --- | --- | --- | --- |
| Foundation model | 40 | 6 | 1 | 15 |
| Reliable agent | 55 | 12 | 2 | 25 |
| AI researcher | 70 | 20 | 2 | 35 |
| Deployment-ready system | 85 | 30 | 3 | 45 |

Training-run perks change the compute needed, capital and quarters (the final-run variants only for the Deployment-ready system); a run never needs more than 95 compute. While a run is under way its locked compute produces no research and no product income (`getFreeCompute` is total compute minus locked compute), but it still costs upkeep. The milestone is owned, and assurance decay and the risk-bias re-roll apply, when the run completes. A run cannot be cancelled. If the pool covers the cost but the run cannot start, `getCurrentProject(...).run` and `getResearchForecast(...)[track].run` say what is missing ("Waiting for 55 free compute (you have 48)", "Waiting for 12 capital (you have 5)"); the research board station and the research status widget show that text, or "Training run: 2 quarters left, 25 compute locked" while it runs. Governments' milestones stay instant.

A run on the Deployment-ready system becomes public one quarter after it starts (Staged release makes it public from its start), with a public log line. Every other run is learned only through fresh inspection or espionage intel (publication-grade intel does not show it). `getObservedFaction(...).trainingRun` carries what the observer may know, and the map and race strip read the same rule. The owner always sees its own run.

### Research and technology: research bets

The old 162-technology tree is gone. Research is a short list of 47 consequential decisions called research bets (data in `src/data/researchBets.ts`, pure rules in `src/core/researchBets.ts`, the choose-and-complete flow in `src/core/researchChoice.ts`). A lab makes roughly 12 to 15 of them in a campaign. Every bet has a one-sentence summary of what it gives and a one-sentence trade-off.

**Kinds of bet**

- **Milestones** gate generations. Labs: Foundation model (20 RP), Reliable agent (120), AI researcher (260) and the Deployment-ready system (500, it sets `canDeployAgi`). Governments: Model evaluation authority (40), Incident reporting mandate (90), Treaty verification protocols (160) and Global safety backstop (260). Each lab milestone is one generation and drops assurance. Lab milestones complete through a training run (see below); government milestones complete at the end of the quarter in which the pool covers the cost.
- **Forks** are three-way choices between milestones. Taking one closes the other two for the rest of the campaign and the next milestone needs any one of them. "How you build" (Scale, Agents, Reasoning), "How you automate" (Closed loop, Supervised automation, Open collaboration), "How you finish" (Crash program, Verified build, Staged release); for governments "How you govern" (Light touch, Hard enforcement). Fork costs are 60, 160, 240 and 60.
- **Bet lines** have three levels bought in order at 40, 90 and 160 RP. Lab assurance bets: Interpretability, Alignment, Control, Evaluations. Government bets: Oversight, Diplomacy, National program.
- **Strategic projects** are one-offs: Security I and II, Efficient inference, Datacenter engineering, Offensive cyber, Policy shop and the irreversible Open weights.

Bets and projects (not milestones or forks) need the faction's first milestone: Foundation model for a lab, Model evaluation authority for a government.

**Choosing.** There is one project per track at a time, and nothing is ever chosen for the player. A track with no project simply accumulates points until the player picks something (`chooseResearch`). A fork option locks in when it is chosen and cannot be cancelled; other projects can be (`cancelProject`, the pool is not refunded or spent). A project completes at the end of the quarter in which its track's pool covers the cost; the cost is paid from the pool and the rest carries over. Scripted factions choose through `src/ai/researchPolicy.ts` by persona, with a per-game seeded variation (a one in five chance, per fork, of taking the second choice). The passive balance policy picks nothing.

**Public choices.** Fork options and Open weights are public once taken: any observer can read them (`getPublicResearch`, and the `publicResearch` field of `getObservedFaction`). Everything else stays private.

**Tracks.** The capability track covers the capabilities, operations and hard-power branches (lab capability lane and ops projects; the government National program). The safety track covers safety and policy (assurance bets, Policy shop, Open weights, the whole government lane except the program).

**Perks** are persistent modifiers that every consumer reads through `aggregatePerks(owned ids)` (multipliers multiply, numbers add, flags OR). Where they take effect:

| Perk family | Where |
| --- | --- |
| Research output (`researchMult`, `researchMultWithAgreement`, `computeResearchBonus`) | Quarterly output and action research; Open collaboration's bonus applies only while the faction holds any active agreement; Scale makes free compute count 15% more |
| Product income (`productIncomePerProduct`, `productIncomeMult`), upkeep, compute upkeep | Economy breakdown (Agents +1 capital per product, Reasoning -20% and 2 upkeep, Efficient inference +40%, Security 1 per level, Datacenter engineering -15% compute upkeep) |
| Compute build yield | Matured owned compute projects (Datacenter engineering +50%) |
| Influence per quarter, agreement upkeep | Policy shop, Diplomacy; agreements cost 1 less (foreign partners 1 less again with Diplomacy I), never below zero |
| Safety deficit, incident chance and damage | Safety ladder: Agents +8 deficit and +20% incident chance (base chance 0.75 per eligible quarter), Control -20% damage per level |
| Assurance decay per milestone | `getDecayRate`: 35% plus the owned bets' deltas (Alignment -7 points per level, Supervised -10, Closed loop +10), OpenBrain 10 less, floor 10%; applied at each milestone unlock |
| Band half-width, staged release, licensed narrowing | `getLaunchRisk`: 20% plus deltas (Interpretability -5 per level, Closed loop +4, Supervised -3, Verified build -4), between 3% and 30%, DeepCent +5%; a staged release halves it; a government's Oversight narrows the bands of labs it licenses |
| Launch-risk delta, contained share, relaunch cooldown | Crash program +0.16 to the true risk. Control moves part of the catastrophe chance into contained failure (the band follows the lower catastrophe chance). Control III shortens the relaunch cooldown to two quarters |
| Half-of-band hint | `getLaunchRiskBand(...).half` is `'upper'` or `'lower'` for a lab with Interpretability III; the true value is never exposed |
| Validation speed, joint evaluations, `share_safety` | Alignment III and Evaluations speed validation; Evaluations II doubles joint-evaluation assurance; Evaluations III gives 14 assurance with Share Safety Work instead of 8 |
| Licence and foreign-market eligibility | A lab can be licensed only with Evaluations I, and counts a foreign government's market through a joint evaluation only with it |
| Espionage and sabotage | Security I and II multiply the success chance of covert action against the faction by 0.6 each; Offensive cyber adds 20 points of espionage success, one more quarter of sabotage delay, and +10 tension with every lab when detected |
| Rival spillover, one-off rival grant, secret bonus | Open collaboration gives every rival lab 30% of the lab's capability output each quarter; Open weights gives every rival lab 40 capability research once and removes the secret-research bonus (secret research is then neutral) |
| Government perks | Injunction cost and delay, export-control duration, licence acceptance by scripted labs, licence floor, one-off bilateral trust changes (Light touch, Hard enforcement), inspection-grade intel on licensed labs, alliance weight (Diplomacy III), National program grants |
| Training runs | `getTrainingRunPerks(faction)` aggregates the `run*`, `finalRun*`, `stagedRelease*` and `windowPublicEarlyQuarters` perks; `src/core/trainingRuns.ts` applies them (Scale +15 compute and +30% capital on every run, Reasoning -10 compute, Crash program -1 quarter and -10 compute on the final run, Verified build +50% capital and +10 assurance on its completion, Staged release makes the final run public from its start). Hosting a lab's run on government compute (`hostsLabTrainingCompute`) is stored but not used yet |

Decisions on points the data left open: bets need the first milestone; "per generation" decay deltas apply at each milestone unlock using the bets owned at that moment; multipliers stack multiplicatively; the government fork costs 60; Scale's capability applies at every lab milestone completed after it; Verified build's +10 assurance is applied when the final training run completes, and a staged release begins then: the band is halved until launch and the lab earns 6 extra capital per quarter for two quarters.

**Old saves** keep their owned technology ids as inert history. The four lab and four government milestones keep their ids and carry over, so a lab with Reliable agent starts at generation 2 and the next decisions are open bets from there. Old research goals are dropped.

### Posture and research tracks

Each faction runs a standing posture: three integer shares summing to 100 (capability, safety, products). For labs these are frontier research, assurance research and product serving; governments reuse them as national program, oversight and diplomacy (which pays influence). At most 30 points can be reallocated per quarter, measured against the posture that ran last quarter. Defaults: OpenBrain 50/35/15, Nexus 60/15/25, DeepCent 65/20/15, US Executive 20/45/35, PRC Executive 40/25/35.

Research comes only from posture. Each quarter a faction produces `(8 + free compute x 0.9 x (1 + compute bonus)) x research multiplier` (x0.8 in a crisis); the capability and safety shares go into two pools, which pay for the bets on their track. The products share pays capital (influence for governments): `free compute x share x 0.10 x (1 + 0.25 x products)` (labs multiply it by their product-income perks).

Validation: each quarter a lab's assurance rises by `safety output x 0.35 x (1 - assurance/100) x validation speed / (1 + 0.4 x generation)`. It is not paid from the pool, is slower when assurance is already high and at later generations, and is the main source of assurance. Governments get no validation.

Capabilities Sprint and Safety Sprint cost 5 capital and add 35% of that track's quarterly output this quarter (open sprints are scaled by the usual 0.9 openness factor, secret ones by 1.1, or 1.0 after Open weights). A safety sprint also counts toward validation. Open sprints diffuse a share to rivals' pool on the same track.

Public research receives a lower research multiplier but increases trust and can diffuse a portion of eligible research to other factions. Secret research receives a higher research multiplier and can increase capability, but it increases exposure, can be detected, and can breach certain agreements.

## Safety, incidents, and AGI deployment

Global safety is recalculated as a capability-weighted average of faction safety scores. Persistent institutional event effects are added through a global safety modifier, so they survive later recalculation and save/load.

Each laboratory has a safety deficit based on capability, operating products, reliable-agent autonomy, assurance and the research-bet deficit change (Agents add 8). In practical terms, scaling capability and products without matching assurance increases the deficit. The stages are:

- Stable below 15 deficit.
- Warning when the deficit first becomes material.
- Incident after the warning persists while the deficit is at least 25, with probability 0.75 per eligible quarter times the research-bet incident multiplier (Agents x1.2).
- Crisis when a severe deficit escalates from an incident.

Incidents can reduce capital, trust, and public opinion (Control cuts the damage); a major incident can withdraw a product. Investigate Safety Warning, Contain Incident, Safety Research, safety technologies, and a Safety Pause provide recovery routes. Separately, institutional crises such as low public confidence reduce research production and funding until the underlying condition recovers.

The Deployment-ready system milestone sets `canDeployAgi`. A lab’s first Deploy AGI action announces a window and does not launch. The launch is scheduled two quarters later. A later Deploy AGI action after the window opens performs the actual launch. Announcing during a deployment pause is allowed; accelerating or actually launching during an active pause breaches it.

A lab's safety score is its Assurance: how well its current frontier system has been validated. Each time a lab unlocks a milestone technology (foundation model, reliable agent, AI researcher, AGI breakthrough) its assurance falls by 35% (changed by the bets it owns: Alignment 7 points less per level, Supervised automation 10 less, Closed loop 10 more; OpenBrain 10 less; never below 10%) and its public risk estimate is re-rolled.

Every terminal lab outcome requires an actual launch, and every launch is a gamble. The true catastrophe probability is `0.02 + 0.012 * (90 - assurance) + 0.004 * (60 - global safety)` (each gap counted only when positive, result between 2% and 90%). Nobody sees that number. Players and agents see a band around it, `low` to `high`, whose half-width is 20% changed by the research bets (Interpretability narrows it 5 points per level, Closed loop widens it 4; between 3% and 30%; DeepCent adds 5%), shifted by a hidden bias so the true value is inside the band but not always at its centre. A launch resolves as one of three outcomes:

- Success: the lab wins, classified as safe AGI, dominant or public trust by the usual conditions, with no safety threshold.
- Contained failure: the game continues. The lab loses 10 capability, 25 trust and 20 capital and cannot launch again for four quarters; every lab loses 10 public opinion; governments gain 10 influence and four quarters of regulatory coverage over domestic labs; global safety gains a persistent +3.
- Catastrophe: the game ends and nobody wins.

While any deployment window is open, three moves become legal: Share Safety Work (a lab gives another lab +8 assurance, or +14 with Evaluations III, for 6 capital, needs bilateral trust 40, and hands the recipient inspection-grade intelligence on itself), Seek Injunction (a government with jurisdiction and 60 influence delays the launch two quarters for 10 influence) and Sabotage Launch (an espionage variant that delays the launch one quarter on success, and adds 25 tension and costs 10 trust if detected).

## Agreements and diplomacy

Agreements require consent. An offer has no effect until the target accepts it, and active agreements are tracked by their two signatories and end turn.

| Agreement | Terms |
| --- | --- |
| Compute access | A government supplies up to 10 compute to a lab. The lab pays 3 capital per quarter and the government pays 2; the lab grants inspections and pauses deployment for the first two quarters. |
| Joint evaluation | Both parties pay 2 capital per quarter for three quarters, each gains safety, and both exchange verified intelligence. Secret research breaches it. |
| Deployment pause | Both parties gain safety while a two-quarter pause is active and permit inspections. Accelerating development or launching AGI breaches it. |
| Government license | A government licenses a lab in its jurisdiction for eight quarters (one license per lab); only a lab with Evaluations I is eligible. The lab gains 8 compute and 1 market access and must keep assurance at 60 or more (75 from generation 3), with one grace quarter after signing and after each generation change. Falling below the floor after grace, or launching with a risk band midpoint above 0.15, breaches it. A license is not a coalition partnership and does not count toward the alliance victory. |

Breaching an agreement ends it, removes any granted compute, costs the offender trust and influence, and reduces bilateral trust. Bilateral trust starts higher for domestic pairs than cross-border pairs, rises through cooperation, and is used by the alliance victory. The alliance list alone is not enough to win: only distinct active agreements and their bilateral trust count.

### Government moves

- **Export controls** (US Executive; requires owning the chip supply; target a foreign lab): for three quarters the target's compute builds and leases yield half. Costs 5 influence, adds 15 tension with the target, five-quarter cooldown.
- **State mobilisation** (PRC Executive): DeepCent gains 10 compute at once, PRC public opinion falls 5, and for two quarters DeepCent's posture is held at 70 capability or more (applies once the posture mechanic exists). Costs 6 capital, five-quarter cooldown.
- **Injunction** (R5): scripted governments file at most one injunction per target window, only when the visible band midpoint is above 0.25.

## Intelligence, map assets, and jurisdiction

Inspection, espionage, and publication create dated intelligence reports. Reports expire after their source-specific window, so observed capability, safety, compute, research targets, and deployment notices can become stale. Unverified safety is not treated as confirmed safety.

The map contains two compute corridors, an advanced chip supply, and US and China deployment markets, plus five contested regions (next section). A laboratory has domestic access to its home government’s market. A foreign market requires an active joint-evaluation agreement. A government can regulate a domestic lab, a lab covered by an active agreement, or a foreign lab when it controls the chip asset and has at least 70 influence and 60 hard power. Regulatory coverage expires unless renewed.

These assets are mechanical sources of compute, market access, or jurisdiction. Map descriptions and diplomatic narration provide context; owning or accessing an asset is what changes the state.

## Contested regions

Five places between the blocs are contested assets: Taiwan's chip fabs (`taiwan_fabs`), Dutch lithography (`netherlands_litho`), Gulf sovereign compute (`gulf_compute`), the EU market (`eu_market`) and the Indian market (`india_market`). Each has an alignment from -100 (PRC bloc) to +100 (US bloc), starting at +35, +45, +5, +25 and -5. The US bloc is OpenBrain, Nexus Labs and the US Executive; the PRC bloc is DeepCent and the PRC Executive. The map tints a region by its alignment, and its asset owner follows the lean.

**Drift.** Each quarter every region moves toward the bloc whose factions have more influence and trust (a weighted mean per faction, governments counting 1.5 times; fabs and lithography weigh influence more, markets trust more), at 0.1 points per point of gap. A bloc's incidents, exposures and detected espionage or sabotage that quarter push regions 2, 2 and 3 points each away from it (at most 6). Each lab holding the Open weights bet pulls every region 2 points toward its bloc. Seeded noise of up to 2.5 points is added, drift further from neutral is slowed by up to half, and the total is capped at 6 points per quarter, so a region changes hands over several quarters. A public log line is written when a region crosses 15 ("India now leans toward the PRC bloc"), 55 (firmly aligned) or back to non-aligned.

**Effects.** Fab and lithography alignment scale a bloc's compute build and lease yield from 0.7 (both at -100 toward the bloc) to 1.2 (both at +100), the two averaged. A contested market counts toward a lab's market access when it is aligned to the lab's bloc by 30 or more, or when it leans (15 or more) toward the bloc of a government holding an active licence over the lab. While the Gulf is aligned to a bloc by 20 or more, that bloc's compute leases cost 2 less capital per quarter. The economy forecast lists each effect (`regionEffects`); the region and asset cards on the map show them for the player.

**Moves.** `court_region` (any faction; target a region by asset id or name) costs 6 capital or 6 influence (labs pay capital first, governments influence first), moves the region 8 points toward your bloc (10 at trust 50, 12 at trust 70) and is always public. `pressure_region` (governments only) costs 8 influence, moves the region 12 points toward your bloc and adds 10 tension with the other bloc's government. Neither can target a region already at 90 toward your bloc, and a faction cannot act on the same region again for two quarters. Scripted factions use them sparingly: a government at most once every four quarters, labs once every four quarters per lab in their bloc, only on regions between -60 and +45 toward their bloc, preferring those closest to 20.

**Events.** Four expanded events are about one region each and carry its asset id for the map: Taiwan Strait chip supply shock (governments; every lab loses compute), EU AI Act enforcement (labs; EU access needs 45 or 60 assurance for six quarters, or closes for four if you withdraw), Gulf sovereign compute deal and Indian data-localisation law. Every choice moves the region toward or away from the choosing faction's bloc.

All numbers are in `BALANCE.regions`. Final region control (which bloc each region leans toward at game end) is recorded per run by the simulator and printed by `npm run sim`.

## Gamemaster rulings

A quarter can be resolved by ruling instead of by chosen moves (engine side in `src/core/adjudication/`; the agents that write rulings are a separate package). Each faction states an intent in plain language. A gamemaster rules on all of them together and returns a `QuarterRuling`: one ruling per faction (verdict `succeeded`, `partly`, `failed`, `backfired` or `impossible`; what that faction learns; an optional public narrative), plus world effects and situation changes. The gamemaster picks the kind and size of each consequence; the engine bounds it, applies it and keeps hidden things hidden.

**Vocabulary.** Effects are one of: resource (compute, capital, trust, influence, cybersecurity), stat (opsec, safety culture, hard power, public opinion, exposure), assurance, research pool (a share of that track's quarterly output; it never completes a research bet), tension and bilateral trust between two factions, region alignment, intel (publication, inspection or espionage grade), agreement (propose, breach, end), project (compute build, lease or product, through the engine's own rules and costs), launch delay, training-run delay, situation (open, update, close), global safety, and follow-up (a note for a later quarter). Nothing in the vocabulary touches capability score, owned research bets or milestones, training-run completion, the hidden launch risk, the launch roll or victory. An effect that names such a thing, or an unknown faction, region, agreement or situation, is rejected by `validateQuarterRuling` with a plain-language reason and dropped if applied anyway.

**Odds.** Where an outcome is uncertain a ruling states a check: a chance from 0 to 1 and the effects of success and of failure. The engine rolls each check with the seeded generator, in order, so a game replays exactly. The record keeps the stated chance and the roll.

**Caps** (`BALANCE.adjudication`). One effect may change a resource by at most 12 compute, 15 capital, 10 trust or influence, 8 cybersecurity; a stat by 4 to 10 (exposure 4); assurance by 8; a research pool by 40% of a quarter's output; tension by 25; bilateral trust by 20; a region by 15; global safety by 2; a delay by 2 quarters. Per faction per quarter, counted on the faction the effect lands on: resource gains 30 and losses 36, stat gains 16 and losses 20, assurance 8 each way, research pool 40% of output, at most 2 projects, 2 agreement changes and 2 delays, 3 follow-ups. World totals per quarter: tension 50, trust 40, regions 30, global safety 2. A ruling holds at most 12 sure effects and 4 checks (6 effects per branch). `clampQuarterRuling` brings a ruling inside these and reports each change; applying a ruling enforces them again on what actually happens.

**Situations.** `campaign.situations` holds named ongoing circumstances: title, description, the factions involved, who can see them, effects applied every quarter (at half the usual per-faction allowance), and an optional end turn. A situation waits one quarter after it opens, then ticks once a quarter from `resolveTurn`, and closes itself at its end turn. At most six are open at once. They are saved, and old saves load with none.

**Visibility.** A faction's narrative is written to the log for that faction only. A ruling with no public narrative is secret: the log lines the engine writes while applying it go only to the factions it involved. Situations are visible to everyone, or to the listed factions and the ones they concern.

**Record.** `state.rulings` keeps the last six quarters: each faction's intent, summary, verdict, narrative, the stated odds and rolls, the effects that were applied (in words) and what was clamped or skipped, plus due follow-up notes. It is saved compactly.

**Precedents.** `buildPrecedents(state, factionId)` writes short plain-language lines from the action definitions and `BALANCE` for the gamemaster to calibrate against, such as "Leasing compute: about 12 compute for 4 capital up front and 3 capital a quarter". They are examples, not a menu. `resolveTurn` with chosen moves is unchanged and remains the simulator's path.

## Events

The expanded event system contains 42 events across five categories: capability, safety, geopolitical, economic, and lab drama. Events are weighted and state-dependent. Capability events become more likely when behind, safety events become more likely when the safety deficit is high, economic events are weighted later, and geopolitical events become more likely as capability rises. Conditions, cooldowns, and faction type filter eligibility; lab-drama events are for laboratories and geopolitical briefs are for governments. An eligible turn can also produce no event.

The campaign selector includes appropriate opening events from the legacy event set. It records the selected event with its event ID, turn, and faction ID, uses the latest occurrence for cooldowns, and persists pending events across saves. Event effects can change resources, scores, operating stats, research, exposure, or persistent global safety.

The Whistleblower event is a three-stage laboratory chain that requires a safety deficit of at least 15. The first choice is Audit, Disclose, or Conceal. The selected branch produces a follow-up event on a later turn and then a final outcome event. Audit can build safety and institutional review; disclosure can build trust and influence; concealment can produce escalating trust, safety, and capital damage. The later choices determine the delayed outcome, so the first choice does not resolve the whole chain.

## Victory conditions

Non-deployment victories are checked after turn 8 and must be sustained for two consecutive turns. Government regulatory victory is assessed at the campaign deadline, turn 32.

| Victory | Requirements |
| --- | --- |
| Safe AGI | A laboratory has the AGI capability, completes the two-quarter window, actually launches, and the launch holds. |
| Dominant | A laboratory has capability at least 85, a lead of at least 20% over the strongest rival, the AGI capability, actually launches after its window, and the launch holds. |
| Public trust | A laboratory has the AGI capability, capability at least 80, three operating products, access to two markets, trust at least 95, actually launches after its window, and the launch holds. |
| Alliance | A government has influence at least 85, at least three distinct partners with active agreements, and bilateral trust at least 50 with each. |
| Control | A government has influence at least 90, hard power at least 60, and every laboratory holds an active license from it (or is covered by an injunction it imposed) for four consecutive quarters. Regulatory coverage alone no longer counts. |
| Governed transition | A laboratory launches successfully while holding an active license from government G, G owns Model evaluation authority (it can test the model), and the lab's band midpoint at launch is at most 0.10. The laboratory wins and G is the co-winner; for a government player this is a win. A government that never built that capacity shares nothing. |
| Regulatory | At turn 32, a government has every laboratory at safety at least 70 and global safety at least 65. The government with the highest influence wins if the condition is met. |

The victory tracker shows each requirement separately. A missing deployment milestone keeps a lab path below 100%, even when its safety or reputation values are high.

## Loss conditions and recovery pressure

An AGI launch that resolves as a catastrophe (see launch risk above) ends the campaign with no winner; a contained failure does not. Other named loss conditions describe recoverable pressure in the current campaign model:

- Public-confidence crisis: trust below 20. Funding and research are impaired until confidence recovers.
- Competitive restructuring: a laboratory falls at least 50 capability points behind the strongest rival.
- Regulatory-authority crisis: a government has influence below 30 while a laboratory reaches capability 70 or higher.

Safety incidents and institutional crises provide intermediate consequences and recovery opportunities. The UI labels these states as crises so that a warning is not mistaken for a terminal loss.

Event prose, faction briefings, and GM narration explain why a result happened. They are flavor and guidance; the persisted campaign state, action definitions, event effects, agreement status, and victory thresholds are the implemented rules.

## Balance (package E5)

`npm run balance -- --runs 200` checks the ten targets in Plans/OVERHAUL_V2.md section 6 against scripted policies. The numbers it was tuned with, all in `BALANCE` (`src/core/constants.ts`) or `src/data/researchBets.ts`: validation `0.35` per output; lab base income `7.5` and product income `1.8`; OpenBrain and Nexus start with 68 and 72 compute and capital; OpenBrain's default posture is 55/30/15 and Nexus's 55/20/25; Agents +10% and Closed loop +22% research output; Crash program +0.16 launch risk; Verified build costs 50% more for the final run instead of a quarter more time. Scripted launch tolerance (band midpoint): OpenBrain 0.12, Nexus 0.22, DeepCent 0.22, so Nexus's early lead is paid for in catastrophe, and OpenBrain's patience in being second to launch.
