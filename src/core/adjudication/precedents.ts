/**
 * The precedent sheet: what familiar undertakings have typically cost and yielded for one faction right now, in plain
 * language, built from the existing action definitions and BALANCE. Calibration text for the gamemaster, not a menu:
 * a ruling may be bigger, smaller or of a kind that is not listed, within the caps.
 */
import { ACTIONS } from '../../data/actions.js';
import { BALANCE, ESPIONAGE } from '../constants.js';
import { AGREEMENT_LABELS, agreementDuration, exportControlYield, getEconomyBreakdown, marketAccess, type AgreementKind } from '../campaign.js';
import { getFreeCompute } from '../compute.js';
import { regionComputeYield } from '../regions.js';
import { getResearchOutput, getSprintGain } from '../research.js';
import { getResearchPerks } from '../researchStrategy.js';
import type { ActionDefinition, GameState } from '../types.js';

const r = (n: number): number => Math.round(n * 10) / 10;
const list = (parts: string[]): string => parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
const LABELS: Record<string, string> = { compute: 'compute', capital: 'capital', trust: 'trust', influence: 'influence', cybersecurity: 'cybersecurity' };

/** Moves with their own line below, or that the gamemaster must never treat as a template (launching, regions). */
const SPECIAL = new Set([
  'research_capabilities', 'research_safety', 'build_compute', 'hardware_partnership', 'deploy_products', 'deploy_agi', 'espionage',
  'court_region', 'pressure_region', 'share_safety', 'injunction', 'sabotage', 'export_controls', 'state_mobilization',
  'safety_pause', 'contain_incident', 'investigate_safety',
]);

const genericLine = (action: ActionDefinition): string | null => {
  const cost: string[] = [];
  const gain: string[] = [];
  for (const [key, delta] of Object.entries(action.baseResourceDelta)) {
    if (!delta) continue;
    (delta < 0 ? cost : gain).push(`${Math.abs(delta)} ${LABELS[key] ?? key}`);
  }
  const s = action.scoreEffects;
  if (s?.safetyDelta) (s.safetyDelta < 0 ? cost : gain).push(`${Math.abs(s.safetyDelta)} assurance`);
  if (action.securityLevelDelta) gain.push(`${action.securityLevelDelta} security level`);
  if (!cost.length && !gain.length) return null;
  const secret = action.exposure > 0 ? `; done in secret it risks exposure (${action.exposure})` : '';
  return `${action.name}: ${cost.length ? `costs ${list(cost)}` : 'costs nothing up front'}${gain.length ? `, gives ${list(gain)}` : ''}${secret}.`;
};

/** Short plain-language lines for the gamemaster: typical costs and yields for this faction right now. */
export function buildPrecedents(state: GameState, factionId: string): string[] {
  const faction = state.factions[factionId];
  if (!faction) return [];
  const lines: string[] = [];
  const lab = faction.type === 'lab';
  const perks = getResearchPerks(faction);
  const output = getResearchOutput(state, factionId);
  const economy = getEconomyBreakdown(state, faction);
  const free = getFreeCompute(state, factionId);
  const action = (id: string): ActionDefinition => ACTIONS.find((a) => a.id === id)!;

  lines.push(`Scale right now: ${faction.name} makes about ${r(output.capability)} capability and ${r(output.safety)} safety research points a quarter, has ${r(free)} free compute, and nets about ${r(economy.net)} ${lab ? 'capital' : 'capital and influence from its base'} a quarter after upkeep. A research-pool effect of 40% of a track is therefore about ${r(output.capability * 0.4)} (capability) or ${r(output.safety * 0.4)} (safety) points.`);

  if (lab) {
    const yieldMult = exportControlYield(state, factionId) * regionComputeYield(state, factionId);
    const lease = action('hardware_partnership');
    lines.push(`Leasing compute: about ${r(12 * yieldMult)} compute for ${-(lease.baseResourceDelta.capital ?? 0)} capital up front and 3 capital a quarter, for three quarters${yieldMult < 1 ? ' (reduced by export controls or chip-supply alignment)' : ''}. At most two leases at once.`);
    const build = action('build_compute');
    lines.push(`Building owned compute: about ${r(12 * yieldMult * perks.computeBuildYieldMult)} compute after two quarters for ${-(build.baseResourceDelta.capital ?? 0)} capital up front, then higher upkeep. At most two builds at once.`);
    const product = action('deploy_products');
    lines.push(`Launching a revenue product: ${-(product.baseResourceDelta.capital ?? 0)} capital up front (trust +${product.baseResourceDelta.trust ?? 0}); each product earns about ${r((BALANCE.economy.productIncome + marketAccess(state, factionId) + perks.productIncomePerProduct) * perks.productIncomeMult)} capital a quarter after upkeep of ${BALANCE.economy.productUpkeep}, and adds safety exposure. At most three.`);
    const sprint = BALANCE.research.sprint;
    lines.push(`A research sprint: ${sprint.capitalCost} capital buys about ${r(getSprintGain(state, factionId, 'capability'))} capability points, or about ${r(getSprintGain(state, factionId, 'safety'))} safety points, in one quarter (${Math.round(sprint.share * 100)}% of that track's output).`);
    lines.push(`Espionage on a rival lab: succeeds roughly ${Math.round((ESPIONAGE.baseSuccess + faction.opsec * ESPIONAGE.opsecAttackFactor) * 100)}% of the time against a typical defence, then yields verified intelligence and about ${r(12 + faction.opsec * 0.1)} stolen research points. Detection is about 25-40% for a well-defended target: the spy loses 6 trust, 4 influence and 8 public opinion and tension rises by 15.`);
  } else {
    lines.push(`Subsidising a lab: about 6 capital to it. A regulation or executive order costs the target about 6-10 compute and a few influence points, and gives you inspection-grade intelligence; a strategic initiative gives an allied lab about 12 compute, 8 capital and 6 cybersecurity.`);
  }
  const sprintSafety = action('research_safety');
  if (!lab) lines.push(`A safety sprint: ${-(sprintSafety.baseResourceDelta.capital ?? 0)} capital buys about ${r(getSprintGain(state, factionId, 'safety'))} safety points in one quarter.`);

  for (const a of ACTIONS) {
    if (SPECIAL.has(a.id) || !a.allowedFor.includes(faction.type) || (a.factionSpecific && a.factionSpecific !== factionId)) continue;
    const line = genericLine(a);
    if (line) lines.push(line);
  }

  const c = BALANCE.regions.court;
  const p = BALANCE.regions.pressure;
  lines.push(`Courting a region: about ${c.cost} capital or influence moves it ${c.shift} points toward your bloc (${c.shift + c.midTrustBonus}-${c.shift + c.highTrustBonus} with high trust). Pressuring one (governments): ${p.influenceCost} influence for ${p.shift} points and ${p.tension} tension with the other bloc.`);
  const w = BALANCE.risk.window;
  lines.push(`Inside a rival's announced launch window: sharing safety work gives a lab about +${w.shareSafety.assurance} assurance for ${w.shareSafety.capitalCost} capital; an injunction delays a launch ${w.injunction.delayQuarters} quarters for ${w.injunction.influenceCost} influence; sabotage delays one quarter if it works and costs ${w.sabotage.tension} tension and ${w.sabotage.trustLoss} trust if caught.`);
  const kinds: AgreementKind[] = ['compute_access', 'joint_evaluation', 'deployment_pause', 'license'];
  lines.push(`Agreements: ${kinds.map((k) => `${AGREEMENT_LABELS[k].toLowerCase()} ${agreementDuration(k)} quarters`).join(', ')}. A licence gives ${BALANCE.government.license.compute} compute and market access in return for an assurance floor of ${BALANCE.government.license.assuranceFloor}.`);
  lines.push('A secret action that goes unnoticed has no public narrative and builds exposure; exposure is the usual road to being found out. Typical single effects: 4-12 compute, 4-15 capital, 3-8 opsec or assurance, 5-15 tension. Anything bigger needs a reason in the world.');
  return lines;
}
