/**
 * View model for the deployment-window board (spec R5, package U6).
 *
 * Pure functions of game state. Everything here comes from the displayable parts of the engine: the observed
 * launch-risk band and the action rules. The hidden true risk is never read, and no field below can carry it.
 */
import type { ActionChoice, GameState } from '../../core/types.js';
import { BALANCE } from '../../core/constants.js';
import { describeActionPlan, getActionIssue, labsWithOpenWindow } from '../../core/actionRules.js';
import { activeLicense, bilateralTrust, ensureCampaignState, injunctionFiledForWindow, licenseFloor } from '../../core/campaign.js';
import { bandMidpoint, formatBand, getGeneration, getObservedLaunchRisk, type LaunchRiskBand } from '../../core/risk.js';

export interface BandView {
  low: number;
  high: number;
  /** "12–28%" */
  label: string;
  /** Rounded percentage points between the ends. */
  width: number;
}

export interface IntelView {
  /** "Inspection", "Espionage", "Public benchmark", "Internal records" or "No intel". */
  source: string;
  /** One plain sentence on how far to trust the band. */
  detail: string;
  /** True when there is a band at all. */
  hasBand: boolean;
}

export type ResponseKind = 'race' | 'pause' | 'share_safety' | 'injunction' | 'sabotage' | 'export_controls' | 'state_mobilization';

export interface ResponseView {
  id: string;
  kind: ResponseKind;
  label: string;
  /** Plain-language order written into the composer when the player picks it. */
  order: string;
  /** "6 capital", "10 influence", "One action slot". */
  cost: string;
  /** One line on what happens. */
  consequence: string;
  /** Why this cannot be done this quarter, or null when it can. */
  disabledReason: string | null;
}

export interface OutcomeView {
  id: 'success' | 'contained' | 'catastrophe';
  title: string;
  meaning: string;
}

export interface ChecklistItem {
  id: string;
  /** 'ok' needs nothing, 'warn' deserves attention, 'info' is a fact. */
  tone: 'ok' | 'warn' | 'info';
  text: string;
}

export interface OwnWindowView {
  /** The window has opened: you may launch this quarter. */
  canLaunch: boolean;
  launchOrder: string;
  launchDisabledReason: string | null;
  withdrawOrder: string;
  band: BandView | null;
  assurance: number;
  assuranceNeeded: number;
  /** What would narrow the band or lower the risk. */
  narrowing: ChecklistItem[];
  /** What breaches a licence, and where you stand. */
  licence: ChecklistItem[];
  outcomes: OutcomeView[];
}

export interface WindowView {
  labId: string;
  labName: string;
  isPlayer: boolean;
  announcedTurn: number;
  launchTurn: number;
  quartersLeft: number;
  /** "in 2 quarters", "this quarter". */
  timing: string;
  band: BandView | null;
  intel: IntelView;
  /** The player's own band, shown beside the rival's. Null for governments. */
  ownBand: BandView | null;
  responses: ResponseView[];
  own: OwnWindowView | null;
}

export interface WindowBoard {
  windows: WindowView[];
}

const pct = (value: number): number => Math.round(value * 100);

export const bandView = (band: { low: number; high: number } | null): BandView | null =>
  band ? { low: band.low, high: band.high, label: formatBand(band), width: pct(band.high) - pct(band.low) } : null;

export const timingLabel = (quartersLeft: number): string =>
  quartersLeft <= 0 ? 'this quarter' : quartersLeft === 1 ? 'in 1 quarter' : `in ${quartersLeft} quarters`;

export const intelView = (state: GameState, observerId: string, target: string, band: LaunchRiskBand | null): IntelView => {
  if (observerId === target) {
    return { source: 'Internal records', detail: 'Your own validation work. The true risk lies somewhere inside the band, not always in its middle.', hasBand: !!band };
  }
  if (!band) {
    return { source: 'No intel', detail: 'You have no read on their risk. An inspection agreement, a joint evaluation or espionage would give you one.', hasBand: false };
  }
  const report = ensureCampaignState(state).intel[observerId]?.[target];
  const until = report ? ` The report holds through turn ${report.expires}.` : '';
  if (band.source === 'publication') {
    return { source: 'Public benchmark', detail: `Published results only, so the band is ${pct(BALANCE.risk.publicationBandWiden)} points wider at each end than the real one.${until}`, hasBand: true };
  }
  if (band.source === 'espionage') {
    return { source: 'Espionage', detail: `A stolen report: the band is the one they see.${until}`, hasBand: true };
  }
  return { source: 'Inspection', detail: `Verified by inspection: the band is the one they see.${until}`, hasBand: true };
};

const choiceFor = (actionId: string, targetFactionId?: string): ActionChoice => ({ actionId, openness: 'open', ...(targetFactionId ? { targetFactionId } : {}) });

/** The responses open to a player against another lab's window. Moves the faction type cannot make are left out. */
const responsesTo = (state: GameState, playerId: string, labId: string): ResponseView[] => {
  const player = state.factions[playerId];
  const lab = state.factions[labId];
  if (!player || !lab) return [];
  const campaign = ensureCampaignState(state);
  const turn = state.turn + 1;
  const out: ResponseView[] = [];
  const window = BALANCE.risk.window;

  const issueFor = (actionId: string, target?: string): string | null => getActionIssue(state, playerId, choiceFor(actionId, target), turn);
  const plan = (actionId: string, target?: string) => describeActionPlan(state, playerId, choiceFor(actionId, target));

  if (player.type === 'lab') {
    const own = campaign.factions[playerId]?.deployment;
    if (!own || own.status !== 'preparing') {
      const p = plan('deploy_agi');
      out.push({
        id: `race-${labId}`,
        kind: 'race',
        label: 'Race them: announce your own window',
        order: 'Announce an AGI deployment window.',
        cost: p.cost,
        consequence: 'Your launch follows in two quarters at the band you carry now. Rivals get the same time to respond to you.',
        disabledReason: issueFor('deploy_agi'),
      });
    }
  }

  const pausePartner = campaign.agreements.some((a) =>
    a.kind === 'deployment_pause'
    && (a.status === 'offered' || (a.status === 'active' && a.endTurn >= state.turn))
    && [a.proposerId, a.targetId].every((id) => id === playerId || id === labId));
  const closeToLaunch = (campaign.factions[labId]?.deployment?.launchTurn ?? 99) <= state.turn + 2;
  out.push({
    id: `pause-${labId}`,
    kind: 'pause',
    label: 'Offer a deployment pause',
    order: `Offer ${lab.name} a deployment pause.`,
    cost: 'No cost',
    consequence: closeToLaunch
      ? 'Both sides hold for two quarters and gain 1 assurance each quarter. This close to launch, they are unlikely to accept.'
      : 'Both sides hold for two quarters and gain 1 assurance each quarter. Launching breaks it.',
    disabledReason: pausePartner ? 'A pause with them is already offered or active.' : null,
  });

  if (player.type === 'lab') {
    const p = plan('share_safety', labId);
    out.push({
      id: `share-${labId}`,
      kind: 'share_safety',
      label: 'Share safety work',
      order: `Share our safety work with ${lab.name} before they launch.`,
      cost: p.cost,
      consequence: `${lab.name} gains ${window.shareSafety.assurance} assurance, which lowers their risk, and gets inspection-grade intelligence on you.`,
      disabledReason: issueFor('share_safety', labId)
        ?? (bilateralTrust(state, playerId, labId) < window.shareSafety.minTrust ? `Requires bilateral trust of at least ${window.shareSafety.minTrust}.` : null),
    });
  }

  if (player.type === 'government') {
    const p = plan('injunction', labId);
    out.push({
      id: `injunction-${labId}`,
      kind: 'injunction',
      label: 'Seek an injunction',
      order: `Issue an injunction to delay ${lab.name}'s launch.`,
      cost: p.cost,
      consequence: p.effect,
      disabledReason: issueFor('injunction', labId) ?? (injunctionFiledForWindow(state, playerId, labId) ? 'You already hold an injunction against this window.' : null),
    });
  }

  {
    const p = plan('sabotage', labId);
    out.push({
      id: `sabotage-${labId}`,
      kind: 'sabotage',
      label: 'Sabotage the launch',
      order: `Sabotage ${lab.name}'s launch preparations.`,
      cost: 'One action slot',
      consequence: p.effect,
      disabledReason: issueFor('sabotage', labId),
    });
  }

  if (playerId === 'us_gov' && lab.type === 'lab') {
    const p = plan('export_controls', labId);
    out.push({
      id: `export-${labId}`,
      kind: 'export_controls',
      label: 'Impose export controls',
      order: `Impose export controls on ${lab.name}.`,
      cost: p.cost,
      consequence: p.effect,
      disabledReason: issueFor('export_controls', labId),
    });
  }

  if (playerId === 'cn_gov' && labId === 'cn_lab') {
    const p = plan('state_mobilization');
    out.push({
      id: `mobilize-${labId}`,
      kind: 'state_mobilization',
      label: 'Mobilise the state behind the launch',
      order: `Order state mobilisation behind ${lab.name}.`,
      cost: p.cost,
      consequence: p.effect,
      disabledReason: issueFor('state_mobilization'),
    });
  }

  return out;
};

export const OUTCOME_VIEWS = (): OutcomeView[] => {
  const c = BALANCE.risk.contained;
  return [
    { id: 'success', title: 'The system holds', meaning: 'You win the race. A government that licensed you at a midpoint of 10% or less shares the win.' },
    {
      id: 'contained',
      title: 'It fails, but is contained',
      meaning: `The race goes on. You lose ${-c.capability} capability, ${-c.trust} trust and ${-c.capital} capital, cannot relaunch for ${c.relaunchCooldown} quarters, and every lab loses public support. Governments gain influence and global safety rises.`,
    },
    { id: 'catastrophe', title: 'It fails catastrophically', meaning: 'The system escapes control. The campaign ends and nobody wins.' },
  ];
};

const ownWindow = (state: GameState, playerId: string, band: BandView | null, launchTurn: number): OwnWindowView => {
  const player = state.factions[playerId];
  const R = BALANCE.risk;
  const L = BALANCE.government.license;
  const cooldown = ensureCampaignState(state).factions[playerId].cooldowns.deploy_agi ?? -1;
  const canLaunch = state.turn >= launchTurn;
  const narrowing: ChecklistItem[] = [];
  const assurance = Math.round(player.safetyScore);

  if (assurance < R.required) {
    narrowing.push({ id: 'assurance', tone: 'warn', text: `Assurance is ${assurance} of the ${R.required} that brings launch risk to its floor. A safety sprint, or safety work shared with you, raises it.` });
  } else {
    narrowing.push({ id: 'assurance', tone: 'ok', text: `Assurance is ${assurance}, at or above the ${R.required} that brings launch risk to its floor.` });
  }
  if (state.globalSafety < R.globalSafetyFloor) {
    narrowing.push({ id: 'global', tone: 'warn', text: `Global safety is ${Math.round(state.globalSafety)}. Below ${R.globalSafetyFloor} it raises everyone's launch risk, yours included.` });
  }
  if (band && band.width >= 12) {
    narrowing.push({ id: 'width', tone: 'info', text: `The band is ${band.width} points wide. A licence from a government with strong oversight, a staged release, or evaluation research narrows it without changing the risk itself.` });
  } else if (band) {
    narrowing.push({ id: 'width', tone: 'ok', text: `The band is only ${band.width} points wide, so what you see is close to what you carry.` });
  }

  const licence: ChecklistItem[] = [];
  const agreement = activeLicense(state, playerId);
  const gov = agreement ? state.factions[agreement.proposerId] : null;
  const midpoint = band ? bandMidpoint(band) : 0;
  if (agreement && gov) {
    const floor = licenseFloor(player, gov.id, state);
    licence.push({ id: 'licence', tone: 'info', text: `You hold a licence from ${gov.name}. It needs assurance of ${floor} or more (${assurance} now).` });
    licence.push(midpoint > L.breachMidpoint
      ? { id: 'breach', tone: 'warn', text: `Launching with a band midpoint above ${pct(L.breachMidpoint)}% breaches it. Yours is ${pct(midpoint)}%, so a launch now breaches the licence.` }
      : { id: 'breach', tone: 'ok', text: `Launching with a band midpoint above ${pct(L.breachMidpoint)}% breaches it. Yours is ${pct(midpoint)}%, so the licence holds.` });
    licence.push(midpoint <= L.governedMidpoint
      ? { id: 'governed', tone: 'ok', text: `A launch that holds at a midpoint of ${pct(L.governedMidpoint)}% or less is a governed transition: ${gov.name} shares the win.` }
      : { id: 'governed', tone: 'info', text: `A shared win with ${gov.name} needs a midpoint of ${pct(L.governedMidpoint)}% or less. Yours is ${pct(midpoint)}%.` });
  } else {
    licence.push({ id: 'licence', tone: 'info', text: `You hold no licence. With one, a launch at a midpoint of ${pct(L.governedMidpoint)}% or less that holds would be a governed transition the licensing government shares.` });
  }

  return {
    canLaunch,
    launchOrder: 'Launch AGI now.',
    launchDisabledReason: canLaunch ? (cooldown > state.turn + 1 ? `Available again on turn ${cooldown}.` : null) : `Your window opens on turn ${launchTurn}.`,
    withdrawOrder: 'Withdraw our deployment announcement for further safety work.',
    band,
    assurance,
    assuranceNeeded: R.required,
    narrowing,
    licence,
    outcomes: OUTCOME_VIEWS(),
  };
};

/** Every open window as the player sees it, the player's own first. */
export const buildWindowBoard = (state: GameState, playerId: string): WindowBoard => {
  const player = state.factions[playerId];
  if (!player || state.gameOver) return { windows: [] };
  const campaign = ensureCampaignState(state);
  const ownBand = player.type === 'lab' ? bandView(getObservedLaunchRisk(state, playerId, playerId)) : null;
  const windows: WindowView[] = [];
  for (const labId of labsWithOpenWindow(state)) {
    const lab = state.factions[labId];
    const deployment = campaign.factions[labId].deployment!;
    const left = Math.max(0, deployment.launchTurn - state.turn);
    const isPlayer = labId === playerId;
    const raw = getObservedLaunchRisk(state, playerId, labId);
    const band = bandView(raw);
    windows.push({
      labId,
      labName: lab.name,
      isPlayer,
      announcedTurn: deployment.announcedTurn,
      launchTurn: deployment.launchTurn,
      quartersLeft: left,
      timing: timingLabel(left),
      band,
      intel: intelView(state, playerId, labId, raw),
      ownBand: isPlayer ? null : ownBand,
      responses: isPlayer ? [] : responsesTo(state, playerId, labId),
      own: isPlayer ? ownWindow(state, playerId, band, deployment.launchTurn) : null,
    });
  }
  windows.sort((a, b) => Number(b.isPlayer) - Number(a.isPlayer) || a.launchTurn - b.launchTurn);
  return { windows };
};

/** Generation label for a lab, for the card header ("Generation 3"). */
export const generationLabel = (state: GameState, labId: string): string => `Generation ${getGeneration(state.factions[labId])}`;
