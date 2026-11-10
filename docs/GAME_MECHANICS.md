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

### Research and technology

### Posture and research tracks

Each faction runs a standing posture: three integer shares summing to 100 (capability, safety, products). For labs these are frontier research, assurance research and product serving; governments reuse them as national program, oversight and diplomacy (which pays influence). At most 30 points can be reallocated per quarter, measured against the posture that ran last quarter. Defaults: OpenBrain 50/35/15, Nexus 60/15/25, DeepCent 65/20/15, US Executive 20/45/35, PRC Executive 40/25/35.

Research comes only from posture. Each quarter a faction produces `(8 + free compute x 0.9) x research multiplier` (x0.8 in a crisis); the capability and safety shares go into two pools. The capability track covers the capabilities, operations and hard-power branches; the safety track covers safety and policy. Each track has one research goal, always set (a default exists for every faction, the player included). Technology costs points from its track's pool, needs its prerequisites, and at most one technology per track unlocks automatically each quarter. The products share pays capital (influence for governments): `free compute x share x 0.10 x (1 + 0.25 x products)`.

Validation: each quarter a lab's assurance rises by `safety output x 0.6 x (1 - assurance/100) / (1 + 0.4 x generation)`. It is not paid from the pool, is slower when assurance is already high and at later generations, and is the main source of assurance. Governments get no validation.

Capabilities Sprint and Safety Sprint cost 5 capital and add 35% of that track's quarterly output this quarter (open sprints are scaled by the usual 0.9 openness factor, secret ones by 1.1). A safety sprint also counts toward validation. Open sprints diffuse a share to rivals' pool on the same track.

The five branches are capabilities, safety, operations, policy, and government hard power. Capability milestones lead from Foundation Model through Reliable Agent and Automated AI Research to the deployment-ready AGI breakthrough. Government milestones build evaluation authority, incident reporting, treaty verification, and a global safety backstop.

Completed technologies also grant practical perks. Scaling technologies improve the value of compute; agent technologies increase research efficiency and automation income; reasoning technologies improve research and compute efficiency but add inference upkeep. Safety technologies add evaluation, monitoring, and containment coverage. The exact dependency graph remains authoritative when a goal has several possible paths.

Public research receives a lower research multiplier but increases trust and can diffuse a portion of eligible research to other factions. Secret research receives a higher research multiplier and can increase capability, but it increases exposure, can be detected, and can breach certain agreements.

## Safety, incidents, and AGI deployment

Global safety is recalculated as a capability-weighted average of faction safety scores. Persistent institutional event effects are added through a global safety modifier, so they survive later recalculation and save/load.

Each laboratory has a safety deficit based on capability, operating products, reliable-agent autonomy, safety score, and its evaluation, monitoring, and containment coverage. In practical terms, scaling capability and products without matching controls increases the deficit. The stages are:

- Stable below 15 deficit.
- Warning when the deficit first becomes material.
- Incident after the warning persists while the deficit is at least 25.
- Crisis when a severe deficit escalates from an incident.

Incidents can reduce capital, trust, and public opinion; a major incident can withdraw a product. Investigate Safety Warning, Contain Incident, Safety Research, safety technologies, and a Safety Pause provide recovery routes. Separately, institutional crises such as low public confidence reduce research production and funding until the underlying condition recovers.

The AGI breakthrough technology sets `canDeployAgi`. A lab’s first Deploy AGI action announces a window and does not launch. The launch is scheduled two quarters later. A later Deploy AGI action after the window opens performs the actual launch. Announcing during a deployment pause is allowed; accelerating or actually launching during an active pause breaches it.

A lab's safety score is its Assurance: how well its current frontier system has been validated. Each time a lab unlocks a milestone technology (foundation model, reliable agent, AI researcher, AGI breakthrough) its assurance falls by 35% (5 points less per transfer technology owned, 10 points less for OpenBrain, never below 10%) and its public risk estimate is re-rolled.

Every terminal lab outcome requires an actual launch, and every launch is a gamble. The true catastrophe probability is `0.02 + 0.012 * (90 - assurance) + 0.004 * (60 - global safety)` (each gap counted only when positive, result between 2% and 90%). Nobody sees that number. Players and agents see a band around it, `low` to `high`, whose half-width is 20% less 3 points per evaluation or monitoring technology (minimum 3%; DeepCent adds 5%), shifted by a hidden bias so the true value is inside the band but not always at its centre. A launch resolves as one of three outcomes:

- Success: the lab wins, classified as safe AGI, dominant or public trust by the usual conditions, with no safety threshold.
- Contained failure: the game continues. The lab loses 10 capability, 25 trust and 20 capital and cannot launch again for four quarters; every lab loses 10 public opinion; governments gain 10 influence and four quarters of regulatory coverage over domestic labs; global safety gains a persistent +3.
- Catastrophe: the game ends and nobody wins.

While any deployment window is open, three moves become legal: Share Safety Work (a lab gives another lab +8 assurance for 6 capital, needs bilateral trust 40, and hands the recipient inspection-grade intelligence on itself), Seek Injunction (a government with jurisdiction and 60 influence delays the launch two quarters for 10 influence) and Sabotage Launch (an espionage variant that delays the launch one quarter on success, and adds 25 tension and costs 10 trust if detected).

## Agreements and diplomacy

Agreements require consent. An offer has no effect until the target accepts it, and active agreements are tracked by their two signatories and end turn.

| Agreement | Terms |
| --- | --- |
| Compute access | A government supplies up to 10 compute to a lab. The lab pays 3 capital per quarter and the government pays 2; the lab grants inspections and pauses deployment for the first two quarters. |
| Joint evaluation | Both parties pay 2 capital per quarter for three quarters, each gains safety, and both exchange verified intelligence. Secret research breaches it. |
| Deployment pause | Both parties gain safety while a two-quarter pause is active and permit inspections. Accelerating development or launching AGI breaches it. |
| Government license | A government licenses a lab in its jurisdiction for eight quarters (one license per lab). The lab gains 8 compute and 1 market access and must keep assurance at 60 or more (75 from generation 3), with one grace quarter after signing and after each generation change. Falling below the floor after grace, or launching with a risk band midpoint above 0.15, breaches it. A license is not a coalition partnership and does not count toward the alliance victory. |

Breaching an agreement ends it, removes any granted compute, costs the offender trust and influence, and reduces bilateral trust. Bilateral trust starts higher for domestic pairs than cross-border pairs, rises through cooperation, and is used by the alliance victory. The alliance list alone is not enough to win: only distinct active agreements and their bilateral trust count.

### Government moves

- **Export controls** (US Executive; requires owning the chip supply; target a foreign lab): for three quarters the target's compute builds and leases yield half. Costs 5 influence, adds 15 tension with the target, five-quarter cooldown.
- **State mobilisation** (PRC Executive): DeepCent gains 10 compute at once, PRC public opinion falls 5, and for two quarters DeepCent's posture is held at 70 capability or more (applies once the posture mechanic exists). Costs 6 capital, five-quarter cooldown.
- **Injunction** (R5): scripted governments file at most one injunction per target window, only when the visible band midpoint is above 0.25.

## Intelligence, map assets, and jurisdiction

Inspection, espionage, and publication create dated intelligence reports. Reports expire after their source-specific window, so observed capability, safety, compute, research targets, and deployment notices can become stale. Unverified safety is not treated as confirmed safety.

The map contains two compute corridors, an advanced chip supply, and US and China deployment markets. A laboratory has domestic access to its home government’s market. A foreign market requires an active joint-evaluation agreement. A government can regulate a domestic lab, a lab covered by an active agreement, or a foreign lab when it controls the chip asset and has at least 70 influence and 60 hard power. Regulatory coverage expires unless renewed.

These assets are mechanical sources of compute, market access, or jurisdiction. Map descriptions and diplomatic narration provide context; owning or accessing an asset is what changes the state.

## Events

The expanded event system contains 39 events across five categories: capability, safety, geopolitical, economic, and lab drama. Events are weighted and state-dependent. Capability events become more likely when behind, safety events become more likely when the safety deficit is high, economic events are weighted later, and geopolitical events become more likely as capability rises. Conditions, cooldowns, and faction type filter eligibility; lab-drama events are for laboratories and geopolitical briefs are for governments. An eligible turn can also produce no event.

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
| Governed transition | A laboratory launches successfully while holding an active license from government G and its band midpoint at launch is at most 0.10. The laboratory wins and G is the co-winner; for a government player this is a win. |
| Regulatory | At turn 32, a government has every laboratory at safety at least 70 and global safety at least 65. The government with the highest influence wins if the condition is met. |

The victory tracker shows each requirement separately. A missing deployment milestone keeps a lab path below 100%, even when its safety or reputation values are high.

## Loss conditions and recovery pressure

An AGI launch that resolves as a catastrophe (see launch risk above) ends the campaign with no winner; a contained failure does not. Other named loss conditions describe recoverable pressure in the current campaign model:

- Public-confidence crisis: trust below 20. Funding and research are impaired until confidence recovers.
- Competitive restructuring: a laboratory falls at least 50 capability points behind the strongest rival.
- Regulatory-authority crisis: a government has influence below 30 while a laboratory reaches capability 70 or higher.

Safety incidents and institutional crises provide intermediate consequences and recovery opportunities. The UI labels these states as crises so that a warning is not mistaken for a terminal loss.

Event prose, faction briefings, and GM narration explain why a result happened. They are flavor and guidance; the persisted campaign state, action definitions, event effects, agreement status, and victory thresholds are the implemented rules.
