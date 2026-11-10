import { div, span, el, button } from './base.js';
import { icon as svgIcon } from '../icons.js';
import { renderInlineMarkdown } from '../utils/markdownLite.js';
import { renderMiniVictoryBars } from './VictoryTracker.js';
import { renderCampaignPanel } from './CampaignPanel.js';
import { calculateVictoryProgress } from '../../core/victoryConditions.js';
import { EARLIEST_DECISIVE_TURN, VICTORY_SUSTAIN_TURNS } from '../../core/constants.js';
import { formatBand, getLaunchRiskBand } from '../../core/risk.js';
import { getObservedFaction } from '../../core/intelligence.js';
import { getResearchMilestone } from '../../core/researchStrategy.js';
import type {
  ActionDefinition,
  ActionChoice,
  GameState,
  FactionState,
} from '../../core/types.js';
import type { AgreementKind } from '../../core/campaign.js';

export interface ExpandedCommandCenterOptions {
  /** Current game state */
  gameState: GameState;
  /** Currently selected player faction ID */
  playerFactionId: string;
  /** Whether the campaign has started */
  campaignStarted: boolean;
  /** Pending event (if any) */
  hasPendingEvent: boolean;
  /** Pending event count */
  pendingEventCount: number;
  /** Current directive text */
  directiveText: string;
  /** Full simulation log for in-panel review */
  fullLogEntries?: string[];
  /** Narrative timeline entries */
  narrativeFeed?: string[];
  /** Strategic situations (AI-generated) */
  situations?: StrategicSituation[];
  /** Latest evaluated actions for prominent display */
  actionDossier?: ActionDossierEntry[];
  /** Number of pending action-review entries */
  pendingActionReviewCount?: number;
  /** Locked directives queued for next turn */
  lockedDirectives?: string[];
  /** Allowed actions for current faction */
  allowedActions?: ActionDefinition[];
  /** Unread inbound faction comms count */
  commsUnreadCount?: number;
  playerOrders?: ActionChoice[];
  planPending?: boolean;
  planNote?: string;
  busy?: boolean;
}

export interface StrategicSituation {
  id: string;
  title: string;
  description: string;
  urgency: 'low' | 'medium' | 'high';
  potentialResponses: {
    id: string;
    title: string;
    description: string;
  }[];
}

export interface ActionDossierEntry {
  actorName: string;
  title: string;
  openness: 'open' | 'secret';
  source?: 'llm' | 'error' | 'deterministic';
  summary: string;
  intel: string;
}

export interface ExpandedCommandCenterCallbacks {
  onAdvanceTurn: () => void;
  onDirectiveSubmit: (text: string) => void;
  onEditLockedDirective?: (index: number) => void;
  onRemoveLockedDirective?: (index: number) => void;
  onOpenTechTree: () => void;
  onOpenGamemaster: () => void;
  onOpenFactionChat: () => void;
  onOpenActionReview?: () => void;
  onEventClick: () => void;
  onReset: () => void;
  onStats: () => void;
  onHelp: () => void;
  onSuggestedAction?: (responseText: string) => void;
  onDirectiveChange?: (text: string) => void;
  onRetryDirective?: () => void;
  onResearchGoal?: (techId: string) => void;
  onPostureChange?: (posture: import('../../core/types.js').Posture) => void;
  onAgreementOffer?: (targetId: string, kind: AgreementKind) => void;
  onAgreementRespond?: (id: string, accept: boolean) => void;
  onWithdrawDeployment?: () => void;
}

function createSectionHeader(title: string): HTMLElement {
  const header = div({ className: 'command-center__section-header' });
  const titleSpan = span({
    className: 'command-center__section-title',
    text: title,
  });
  header.appendChild(titleSpan);
  return header;
}

function formatTurnDate(year: number, quarter: number): string {
  return `${year} Q${quarter}`;
}

function formatTurnNumber(turn: number, maxTurns: number = 32): string {
  return `Turn ${turn + 1}/${maxTurns}`;
}

function getAdvanceButtonText(
  campaignStarted: boolean,
  hasPendingEvent: boolean,
  gameOver: boolean
): string {
  if (!campaignStarted) return 'Select Faction';
  if (hasPendingEvent) return 'Resolve Event';
  if (gameOver) return 'Campaign Ended';
  return 'Advance Quarter';
}

const FACTION_RACE_COLORS: Record<string, string> = {
  us_lab_a: '#3f7f5f',
  us_lab_b: '#b75f48',
  cn_lab: '#3f6fa6',
  us_gov: '#7f5d9f',
  cn_gov: '#a1702b',
};

type ReadinessStatus = 'ready' | 'tracking' | 'lagging';

function percentTowards(value: number, target: number): number {
  if (target <= 0) return 0;
  return Math.max(0, Math.min(100, (value / target) * 100));
}

function getReadinessStatus(value: number, target: number): ReadinessStatus {
  if (value >= target) return 'ready';
  const ratio = target <= 0 ? 0 : value / target;
  if (ratio >= 0.75) return 'tracking';
  return 'lagging';
}

function createReadinessItem(
  label: string,
  valueText: string,
  progress: number,
  status: ReadinessStatus,
): HTMLElement {
  const item = div({
    className: `command-center__agi-readiness-item command-center__agi-readiness-item--${status}`,
  });

  const row = div({ className: 'command-center__agi-readiness-row' });
  row.appendChild(span({
    className: 'command-center__agi-readiness-label',
    text: label,
  }));
  row.appendChild(span({
    className: 'command-center__agi-readiness-value',
    text: valueText,
  }));
  item.appendChild(row);

  const meter = div({ className: 'command-center__agi-readiness-meter' });
  meter.appendChild(div({
    className: 'command-center__agi-readiness-fill',
    attrs: { style: `width: ${progress.toFixed(1)}%;` },
  }));
  item.appendChild(meter);
  return item;
}

function getFactionRaceColor(faction: FactionState, isPlayer: boolean): string {
  if (isPlayer) return 'var(--accent)';
  const mapped = FACTION_RACE_COLORS[faction.id];
  if (mapped) return mapped;
  return faction.type === 'lab' ? '#b4634f' : '#78649a';
}

function createAgiFrontierMap(state: GameState, playerFactionId: string): HTMLElement {
  const section = div({ className: 'command-center__agi-map' });
  section.appendChild(createSectionHeader('Research Frontier'));

  const factions = Object.values(state.factions);
  const playerFaction = state.factions[playerFactionId];
  if (!playerFaction || factions.length === 0) {
    section.appendChild(div({
      className: 'command-center__agi-map-summary',
      text: 'Faction telemetry unavailable.',
    }));
    return section;
  }

  const milestone = getResearchMilestone(playerFaction);
  const statusLine = playerFaction.type === 'government'
    ? `Governance objective: ${milestone.label}. ${milestone.index}/4 institutional milestones complete.`
    : `Research milestone: ${milestone.label}. ${milestone.index}/4 deployment milestones complete.`;
  section.appendChild(div({
    className: 'command-center__agi-map-summary',
    text: statusLine,
  }));

  const milestoneStrip = div({ className: 'command-center__agi-milestones' });
  const milestones = playerFaction.type === 'government'
    ? ['Evaluation authority', 'Incident reporting', 'Treaty verification', 'Safety backstop']
    : ['Foundation model', 'Reliable agents', 'Automated AI research', 'Deployment-ready system'];
  for (const [index, label] of milestones.entries()) {
    milestoneStrip.appendChild(div({
      className: 'command-center__agi-milestone',
      attrs: { style: `left: ${(index / (milestones.length - 1)) * 100}%;` },
      children: [
        span({ className: 'command-center__agi-milestone-tick', text: '|' }),
        span({ className: 'command-center__agi-milestone-label', text: label }),
      ],
    }));
  }
  section.appendChild(milestoneStrip);

  const raceList = div({ className: 'command-center__agi-race-list' });
  for (const raceFaction of factions) {
    const isPlayer = raceFaction.id === playerFactionId;
    const observed = isPlayer ? null : getObservedFaction(state, playerFactionId, raceFaction.id);
    const raceMilestone = isPlayer ? getResearchMilestone(raceFaction) : null;
    const progress = raceMilestone ? raceMilestone.progress * 100 : 0;

    const row = div({
      className: `command-center__agi-race-row${isPlayer ? ' command-center__agi-race-row--player' : ''}`,
    });
    row.style.setProperty('--race-color', getFactionRaceColor(raceFaction, isPlayer));

    const label = div({ className: 'command-center__agi-race-label' });
    label.appendChild(span({
      className: 'command-center__agi-race-name',
      text: raceFaction.name,
    }));
    if (isPlayer) {
      label.appendChild(span({
        className: 'command-center__agi-race-you',
        text: 'YOU',
      }));
    }
    if (raceFaction.canDeployAgi && isPlayer) {
      label.appendChild(span({
        className: 'command-center__agi-race-breakthrough',
        text: 'DEPLOYMENT READY',
      }));
    }
    row.appendChild(label);

    const track = div({ className: 'command-center__agi-race-track' });
    track.appendChild(div({
      className: 'command-center__agi-race-fill',
      attrs: { style: `width: ${progress.toFixed(1)}%;` },
    }));
    track.appendChild(span({
      className: `command-center__agi-race-marker${raceMilestone?.progress === 1 ? ' command-center__agi-race-marker--breakthrough' : ''}`,
      attrs: { style: `left: ${progress.toFixed(1)}%;` },
    }));
    row.appendChild(track);

    row.appendChild(span({
      className: 'command-center__agi-race-value',
      text: isPlayer
        ? `${raceMilestone?.index ?? 0}/4`
        : `${raceFaction.type === 'government' ? 'Governance' : 'Research'}: ${observed?.researchTarget ?? 'Unknown goal'}`,
    }));
    raceList.appendChild(row);
  }
  section.appendChild(raceList);

  const readiness = div({ className: 'command-center__agi-readiness' });
  const unlockProgress = playerFaction.canDeployAgi
    ? 100
    : milestone.progress * 100;
  readiness.appendChild(createReadinessItem(
    'Deployment milestone',
    `${milestone.index}/4`,
    unlockProgress,
    milestone.progress >= 1 ? 'ready' : milestone.progress >= 0.5 ? 'tracking' : 'lagging',
  ));

  if (playerFaction.type === 'lab') {
    const risk = getLaunchRiskBand(state, playerFaction.id);
    readiness.appendChild(createReadinessItem(
      'Assurance',
      `${Math.round(risk.assurance)}/${risk.required}`,
      percentTowards(risk.assurance, risk.required),
      getReadinessStatus(risk.assurance, risk.required),
    ));

    readiness.appendChild(createReadinessItem(
      'Launch risk (catastrophe)',
      formatBand(risk),
      Math.max(0, 100 - risk.high * 100),
      risk.high <= 0.15 ? 'ready' : risk.high <= 0.35 ? 'tracking' : 'lagging',
    ));
  }
  section.appendChild(readiness);

  return section;
}

function generateStrategicSituations(
  faction: FactionState,
  state: GameState
): StrategicSituation[] {
  const situations: StrategicSituation[] = [];

  if (faction.type === 'lab') {
    const researchLeverage = faction.capabilityScore + faction.safetyScore;
    if (researchLeverage >= 40) {
      situations.push({
        id: 'research-disclosure',
        title: 'Research Disclosure Strategy',
        description: 'Decide what becomes a public paper versus private lab know-how. Public work can improve soft power but also accelerates rivals.',
        urgency: faction.resources.trust < 45 ? 'high' : 'medium',
        potentialResponses: [
          { id: 'paper', title: 'Publish as Paper', description: 'Signal openness and improve field coordination' },
          { id: 'private', title: 'Keep Private', description: 'Retain proprietary edge with lower transparency' },
          { id: 'deploy', title: 'Pair with Deployment', description: 'Ship products while controlling disclosure cadence' },
        ],
      });
    }

    // Safety vs Capability Trade-off
    const safetyGap = faction.capabilityScore - faction.safetyScore;
    if (safetyGap > 15) {
      situations.push({
        id: 'safety-deficit',
        title: 'Safety Deficit',
        description: `Your capability outpaces safety by ${Math.round(safetyGap)} points. Regulators are watching.`,
        urgency: safetyGap > 25 ? 'high' : 'medium',
        potentialResponses: [
          { id: 'pause', title: 'Safety Pause', description: 'Focus on alignment this quarter' },
          { id: 'parallel', title: 'Parallel Track', description: 'Split resources evenly' },
        ],
      });
    }

    // Trust issues
    if (faction.resources.trust < 40) {
      situations.push({
        id: 'trust-crisis',
        title: 'Soft-Power Crisis',
        description: `Soft power at ${Math.round(faction.resources.trust)}%. A scandal could trigger crackdown.`,
        urgency: faction.resources.trust < 25 ? 'high' : 'medium',
        potentialResponses: [
          { id: 'open', title: 'Open Research', description: 'Publish openly to rebuild soft power' },
          { id: 'pr', title: 'PR Campaign', description: 'Invest in positive messaging' },
        ],
      });
    }

    // Compute shortage
    if (faction.resources.compute < 30) {
      situations.push({
        id: 'compute-shortage',
        title: 'Compute Crunch',
        description: `Only ${Math.round(faction.resources.compute)} compute units. Training runs are limited.`,
        urgency: 'medium',
        potentialResponses: [
          { id: 'build', title: 'Build Infrastructure', description: 'Invest in datacenter capacity' },
          { id: 'efficient', title: 'Efficiency Focus', description: 'Research compute-efficient methods' },
        ],
      });
    }

    // Cybersecurity weakness for labs
    if (faction.resources.cybersecurity < 50) {
      situations.push({
        id: 'cyber-gap',
        title: 'Cybersecurity Gap',
        description: `Cybersecurity at ${Math.round(faction.resources.cybersecurity)}. Breach and espionage risks are rising.`,
        urgency: faction.resources.cybersecurity < 30 ? 'high' : 'medium',
        potentialResponses: [
          { id: 'hardening', title: 'Security Hardening', description: 'Upgrade defensive controls and auditing' },
          { id: 'workforce', title: 'Cyber Workforce', description: 'Expand cyber operations capacity' },
        ],
      });
    }
  }

  // Government-specific situations
  if (faction.type === 'government') {
    // Low influence situation
    if (faction.resources.influence < 40) {
      situations.push({
        id: 'influence-waning',
        title: 'Waning Influence',
        description: `Influence at ${Math.round(faction.resources.influence)}%. Your regulatory power is diminishing.`,
        urgency: faction.resources.influence < 25 ? 'high' : 'medium',
        potentialResponses: [
          { id: 'regulate', title: 'New Regulations', description: 'Assert authority through policy' },
          { id: 'cooperate', title: 'Industry Partnership', description: 'Build collaborative relationships' },
        ],
      });
    }

    // Labs racing ahead
    const labFactions = Object.values(state.factions).filter(f => f.type === 'lab');
    const maxLabCapability = Math.max(...labFactions.map(f => f.capabilityScore));
    if (maxLabCapability > 50 && faction.capabilityScore < maxLabCapability * 0.5) {
      situations.push({
        id: 'falling-behind',
        title: 'Technological Gap',
        description: `Private labs are racing ahead. Your oversight capability is limited.`,
        urgency: 'high',
        potentialResponses: [
          { id: 'invest', title: 'National AI Program', description: 'Increase government AI investment' },
          { id: 'monitor', title: 'Enhanced Monitoring', description: 'Strengthen oversight mechanisms' },
        ],
      });
    }

    // International tension - compute from total capability scores
    const totalCapability = Object.values(state.factions).reduce((sum, f) => sum + f.capabilityScore, 0);
    const tensionLevel = totalCapability > 140 ? 'critical' : totalCapability > 90 ? 'high' : 'moderate';
    if (tensionLevel === 'high' || tensionLevel === 'critical') {
      situations.push({
        id: 'geopolitical-risk',
        title: 'Geopolitical Tensions',
        description: `International AI competition is escalating. Cooperation is breaking down.`,
        urgency: tensionLevel === 'critical' ? 'high' : 'medium',
        potentialResponses: [
          { id: 'diplomacy', title: 'Diplomatic Outreach', description: 'Pursue international agreements' },
          { id: 'compete', title: 'Strategic Competition', description: 'Prioritize national advantage' },
        ],
      });
    }
  }

  // Global safety concern
  if (state.globalSafety < 50) {
    situations.push({
      id: 'global-risk',
      title: 'Rising Global Risk',
      description: `Global safety at ${Math.round(state.globalSafety)}%. The field is moving faster than safety.`,
      urgency: state.globalSafety < 35 ? 'high' : 'medium',
      potentialResponses: [
        { id: 'coalition', title: 'Safety Coalition', description: 'Coordinate with other factions' },
        { id: 'research', title: 'Safety Research', description: 'Prioritize alignment work' },
      ],
    });
  }

  return situations.slice(0, 3);
}

function createSituationsSection(
  situations: StrategicSituation[],
  onSuggestedAction?: (text: string) => void,
  busy = false,
): HTMLElement {
  const section = div({ className: 'command-center__situations' });

  section.appendChild(createSectionHeader('Strategic Situations'));

  if (situations.length === 0) {
    const empty = div({
      className: 'command-center__situations-empty',
      text: 'No immediate concerns. Consider your long-term goals.',
    });
    section.appendChild(empty);
    return section;
  }

  const list = div({ className: 'command-center__situations-list' });

  for (const situation of situations) {
    const card = div({
      className: `command-center__situation-card command-center__situation-card--${situation.urgency}`,
    });

    const cardHeader = div({ className: 'command-center__situation-header' });
    const titleSpan = span({
      className: 'command-center__situation-title',
      text: situation.title,
    });
    const urgencySpan = span({
      className: `command-center__situation-urgency command-center__situation-urgency--${situation.urgency}`,
      text: situation.urgency.toUpperCase(),
    });
    cardHeader.appendChild(titleSpan);
    cardHeader.appendChild(urgencySpan);

    const cardDesc = div({
      className: 'command-center__situation-desc',
      text: situation.description,
    });

    card.appendChild(cardHeader);
    card.appendChild(cardDesc);

    list.appendChild(card);
  }

  section.appendChild(list);
  return section;
}

function createDossierCard(
  entry: ActionDossierEntry,
  emphasized = false,
): HTMLElement {
  const card = div({
    className: `command-center__dossier-card${emphasized ? ' command-center__dossier-card--player' : ''}`,
  });
  const header = div({ className: 'command-center__dossier-card-header' });
  header.appendChild(span({ className: 'command-center__dossier-actor', text: entry.actorName }));
  header.appendChild(span({
    className: `command-center__dossier-tag command-center__dossier-tag--${entry.openness}`,
    text: entry.openness === 'open' ? 'OPEN' : 'PRIVATE',
  }));
  if (entry.source) {
    const sourceText =
      entry.source === 'llm'
        ? 'LLM'
        : entry.source === 'deterministic'
          ? 'MECHANICS'
          : 'AI ERROR';
    header.appendChild(span({
      className: `command-center__dossier-source command-center__dossier-source--${entry.source}`,
      text: sourceText,
    }));
  }

  card.appendChild(header);
  card.appendChild(div({ className: 'command-center__dossier-title', text: entry.title }));
  card.appendChild(div({ className: 'command-center__dossier-summary', text: entry.summary }));
  card.appendChild(div({ className: 'command-center__dossier-intel', text: entry.intel }));
  return card;
}

function createTurnReviewSection(
  dossier: ActionDossierEntry[],
  pendingCount: number,
  playerFactionName: string,
  fullLogEntries: string[],
  onOpenActionReview?: () => void,
): HTMLElement {
  const section = div({ className: 'command-center__turn-review' });
  section.appendChild(createSectionHeader('Turn Review'));

  const hasReview = dossier.length > 0;
  section.appendChild(div({
    className: 'command-center__dossier-intro',
    text: hasReview
      ? pendingCount > 0
        ? `${pendingCount} action outcomes captured from the latest turn.`
        : 'Latest turn outcomes are synced. Review your execution first, then rival moves.'
      : 'Advance a quarter to generate action-by-action review.',
  }));

  if (!hasReview) {
    section.appendChild(div({
      className: 'command-center__dossier-empty',
      text: 'No turn review entries yet.',
    }));
  } else {
    const playerEntries = dossier.filter((entry) => entry.actorName === playerFactionName);
    const externalPool = dossier.filter((entry) => entry.actorName !== playerFactionName);
    const externalEntries = [
      ...externalPool.filter((entry) => entry.openness === 'open'),
      ...externalPool.filter((entry) => entry.openness !== 'open'),
    ].slice(0, 4);

    const laneWrap = div({ className: 'command-center__review-lanes' });

    const playerLane = div({ className: 'command-center__review-lane' });
    playerLane.appendChild(div({
      className: 'command-center__directive-subtitle',
      text: 'Your Actions',
    }));
    if (playerEntries.length === 0) {
      playerLane.appendChild(div({
        className: 'command-center__directive-empty',
        text: 'No player action entries available for this turn.',
      }));
    } else {
      const list = div({ className: 'command-center__dossier-list' });
      for (const entry of playerEntries.slice(0, 4)) {
        list.appendChild(createDossierCard(entry, true));
      }
      playerLane.appendChild(list);
    }
    laneWrap.appendChild(playerLane);

    const externalLane = div({ className: 'command-center__review-lane' });
    externalLane.appendChild(div({
      className: 'command-center__directive-subtitle',
      text: 'Key External Events',
    }));
    if (externalEntries.length === 0) {
      externalLane.appendChild(div({
        className: 'command-center__directive-empty',
        text: 'No rival action highlights yet.',
      }));
    } else {
      const list = div({ className: 'command-center__dossier-list' });
      for (const entry of externalEntries) {
        list.appendChild(createDossierCard(entry));
      }
      externalLane.appendChild(list);
    }
    laneWrap.appendChild(externalLane);
    section.appendChild(laneWrap);
  }

  if (hasReview && onOpenActionReview) {
    const reviewBtn = button({
      className: 'command-center__dossier-review-btn',
      text: 'Open Detailed Action Cards',
    }) as HTMLButtonElement;
    reviewBtn.addEventListener('click', onOpenActionReview);
    section.appendChild(reviewBtn);
  }

  const logSection = div({ className: 'command-center__review-log command-center__log' });
  logSection.appendChild(div({
    className: 'command-center__directive-subtitle',
    text: 'Recent Outcomes',
  }));
  const recentList = el('ul', { className: 'command-center__log-list' });
  const recentEntries = fullLogEntries.slice(-6).reverse();
  if (recentEntries.length === 0) {
    recentList.appendChild(el('li', {
      className: 'command-center__log-item command-center__log-item--empty',
      text: 'No logged outcomes yet.',
    }));
  } else {
    for (const entry of recentEntries) {
      recentList.appendChild(el('li', {
        className: 'command-center__log-item',
        text: entry,
      }));
    }
  }
  logSection.appendChild(recentList);

  const fullLogDetails = el('details', { className: 'command-center__review-log-details' });
  const summary = el('summary', {
    className: 'command-center__review-log-summary',
    text: `Full Log (${fullLogEntries.length})`,
  });
  fullLogDetails.appendChild(summary);
  const fullList = el('ul', { className: 'command-center__log-list command-center__review-log-full' });
  const cappedFullEntries = fullLogEntries.slice(-120).reverse();
  if (cappedFullEntries.length === 0) {
    fullList.appendChild(el('li', {
      className: 'command-center__log-item command-center__log-item--empty',
      text: 'No full-log entries yet.',
    }));
  } else {
    for (const entry of cappedFullEntries) {
      fullList.appendChild(el('li', {
        className: 'command-center__log-item',
        text: entry,
      }));
    }
  }
  fullLogDetails.appendChild(fullList);
  logSection.appendChild(fullLogDetails);
  section.appendChild(logSection);
  return section;
}

function createDirectiveLockerPanel(
  lockedDirectives: string[],
  callbacks: ExpandedCommandCenterCallbacks,
  busy = false,
): HTMLElement {
  const panel = div({ className: 'command-center__directive-locker' });
  panel.appendChild(createSectionHeader('Your Directives'));

  const lockedSection = div({ className: 'command-center__directive-group' });
  lockedSection.appendChild(div({
    className: 'command-center__directive-subtitle',
    text: 'Locked Directives',
  }));

  if (!lockedDirectives.length) {
    lockedSection.appendChild(div({
      className: 'command-center__directive-empty',
      text: 'Write your intentions above. Include any targets, conditions, or trade-offs.',
    }));
  } else {
    const lockedList = div({ className: 'command-center__directive-locked-list' });
    lockedDirectives.forEach((directive, index) => {
      const card = div({ className: 'command-center__directive-locked-card' });
      const header = div({ className: 'command-center__directive-locked-header' });
      header.appendChild(span({
        className: 'command-center__directive-locked-slot',
        text: `Directive ${index + 1}`,
      }));
      header.appendChild(span({
        className: 'command-center__directive-locked-tag',
        text: 'LOCKED IN',
      }));
      card.appendChild(header);
      card.appendChild(div({
        className: 'command-center__directive-locked-text',
        text: directive,
      }));

      const controls = div({ className: 'command-center__directive-locked-controls' });
      const changeBtn = button({
        className: 'command-center__directive-locked-btn',
        text: 'Change',
      }) as HTMLButtonElement;
      changeBtn.disabled = busy;
      changeBtn.addEventListener('click', () => callbacks.onEditLockedDirective?.(index));
      controls.appendChild(changeBtn);

      const removeBtn = button({
        className: 'command-center__directive-locked-btn command-center__directive-locked-btn--danger',
        text: 'Remove',
      }) as HTMLButtonElement;
      removeBtn.disabled = busy;
      removeBtn.addEventListener('click', () => callbacks.onRemoveLockedDirective?.(index));
      controls.appendChild(removeBtn);

      card.appendChild(controls);
      lockedList.appendChild(card);
    });
    lockedSection.appendChild(lockedList);
  }
  panel.appendChild(lockedSection);

  return panel;
}

function createVictorySection(state: GameState, factionId: string): HTMLElement {
  const section = div({ className: 'command-center__victory' });

  section.appendChild(createSectionHeader('How You Win'));

  // Mini bars: all paths at a glance.
  const bars = renderMiniVictoryBars(state, factionId);
  bars.className = 'command-center__victory-bars';
  section.appendChild(bars);

  // Primary objective: the path you're closest to, with an explicit checklist so
  // it's clear exactly what's still missing.
  const progress = calculateVictoryProgress(state, factionId).filter((p) => !p.isWarning);
  const primary = progress.slice().sort((a, b) => b.progress - a.progress)[0];

  if (primary) {
    const detail = div({ className: 'command-center__victory-detail' });

    const head = div({ className: 'command-center__victory-detail-head' });
    head.appendChild(span({ className: 'command-center__victory-detail-label', text: `Closest: ${primary.label}` }));
    head.appendChild(span({ className: 'command-center__victory-detail-pct', text: `${primary.progress}%` }));
    detail.appendChild(head);

    const reqs = primary.subRequirements ?? primary.requirements.map((text) => ({ text, met: false }));
    const list = div({ className: 'command-center__victory-reqs' });
    for (const req of reqs) {
      const row = div({ className: `command-center__victory-req ${req.met ? 'is-met' : 'is-unmet'}` });
      row.appendChild(span({ className: 'command-center__victory-req-mark', text: req.met ? '✓' : '○' }));
      row.appendChild(span({ className: 'command-center__victory-req-text', text: req.text }));
      list.appendChild(row);
    }
    detail.appendChild(list);
    section.appendChild(detail);
  }

  // Difficulty status: turn-gate before the decisive window, or the live sustain
  // countdown once someone is on the brink.
  const watch = state.victoryWatch;
  if (watch) {
    const isPlayer = watch.factionId === factionId;
    const who = isPlayer ? 'You are' : `${state.factions[watch.factionId]?.name ?? 'A rival'} is`;
    const note = div({
      className: `command-center__victory-note ${isPlayer ? 'is-good' : 'is-bad'}`,
      text: `${who} holding a decisive lead — ${watch.turns}/${VICTORY_SUSTAIN_TURNS} turns. ${isPlayer ? 'Sustain it to win.' : 'Disrupt it before they lock the win.'}`,
    });
    section.appendChild(note);
  } else if (state.turn < EARLIEST_DECISIVE_TURN) {
    const note = div({
      className: 'command-center__victory-note',
      text: `Decisive wins (dominance, soft power, alliance, control) unlock at turn ${EARLIEST_DECISIVE_TURN}. Then the lead must be held ${VICTORY_SUSTAIN_TURNS} turns.`,
    });
    section.appendChild(note);
  } else {
    const note = div({
      className: 'command-center__victory-note',
      text: `A decisive lead must be held ${VICTORY_SUSTAIN_TURNS} consecutive turns to win.`,
    });
    section.appendChild(note);
  }

  return section;
}

function createStatItem(label: string, value: string): HTMLElement {
  const statDiv = div({ className: 'command-center__stat' });
  const labelSpan = span({
    className: 'command-center__stat-label',
    text: label,
  });
  const valueSpan = span({
    className: 'command-center__stat-value',
    text: value,
  });
  statDiv.appendChild(labelSpan);
  statDiv.appendChild(valueSpan);
  return statDiv;
}

function createFactionStats(faction: FactionState): HTMLElement {
  const section = div({ className: 'command-center__faction-stats' });
  section.appendChild(createSectionHeader(faction.name));

  const stats = div({ className: 'command-center__stats-grid' });
  stats.appendChild(createStatItem('Capital', String(Math.round(faction.resources.capital))));
  stats.appendChild(createStatItem('Safety', String(Math.round(faction.safetyScore))));
  stats.appendChild(createStatItem('Soft Power', `${Math.round(faction.resources.trust)}%`));
  stats.appendChild(createStatItem('Compute', String(Math.round(faction.resources.compute))));
  stats.appendChild(createStatItem('Hard Power', String(Math.round(faction.hardPower))));
  section.appendChild(stats);

  return section;
}

function createDirectiveInput(
  directiveText: string,
  onSubmit: (text: string) => void,
  busy = false,
  onChange?: (text: string) => void,
): HTMLElement {
  const section = div({ className: 'command-center__directive' });

  const label = span({
    className: 'command-center__directive-label',
    text: 'Your Directive',
  });
  section.appendChild(label);

  const inputWrapper = div({ className: 'command-center__directive-wrapper' });

  const input = el('textarea', {
    className: 'command-center__directive-input',
  }) as HTMLTextAreaElement;
  input.rows = 3;
  input.setAttribute('aria-label', 'Your open-ended directive');
  input.placeholder = 'What do you want to achieve this quarter? Include targets, priorities, and any conditions.';
  input.value = directiveText;
  input.disabled = busy;

  const submitBtn = button({
    className: 'command-center__directive-submit',
  });
  submitBtn.textContent = 'Prepare';
  submitBtn.title = 'Prepare directive';
  submitBtn.setAttribute('aria-label', 'Prepare directive');
  submitBtn.disabled = busy;

  const handleSubmit = () => {
    const text = input.value.trim();
    if (text) {
      onSubmit(text);
      input.value = '';
    }
  };

  submitBtn.addEventListener('click', handleSubmit);
  input.addEventListener('input', () => onChange?.(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleSubmit();
    }
  });

  inputWrapper.appendChild(input);
  inputWrapper.appendChild(submitBtn);
  section.appendChild(inputWrapper);

  return section;
}

function createActionButton(
  icon: string,
  text: string,
  className: string,
  onClick: () => void
): HTMLButtonElement {
  const btn = button({ className }) as HTMLButtonElement;
  const iconSpan = span({ className: 'command-center__action-icon' });
  iconSpan.innerHTML = icon;
  btn.appendChild(iconSpan);
  btn.appendChild(document.createTextNode(` ${text}`));
  btn.addEventListener('click', onClick);
  return btn;
}

function createActionButtons(
  hasPendingEvent: boolean,
  pendingEventCount: number,
  pendingActionReviewCount: number,
  commsUnreadCount: number,
  callbacks: ExpandedCommandCenterCallbacks,
  busy = false,
): HTMLElement {
  const row = div({ className: 'command-center__actions' });

  // Tech Tree button
  const techBtn = createActionButton(
    svgIcon('flask'),
    'Tech Tree (T)',
    'command-center__action-btn command-center__action-btn--tech',
    callbacks.onOpenTechTree
  );
  techBtn.disabled = busy;
  row.appendChild(techBtn);

  // Gamemaster button
  const gmBtn = createActionButton(
    svgIcon('compass'),
    'Analyst',
    'command-center__action-btn command-center__action-btn--gamemaster',
    callbacks.onOpenGamemaster
  );
  gmBtn.disabled = busy;
  row.appendChild(gmBtn);

  // Faction comms button
  const chatBtn = createActionButton(
    svgIcon('satellite'),
    'Faction Comms',
    'command-center__action-btn command-center__action-btn--comms',
    callbacks.onOpenFactionChat
  );
  chatBtn.disabled = busy;
  if (commsUnreadCount > 0) {
    const countSpan = span({
      className: 'command-center__comms-count',
      text: String(commsUnreadCount),
    });
    chatBtn.appendChild(document.createTextNode(' '));
    chatBtn.appendChild(countSpan);
  }
  row.appendChild(chatBtn);

  if (pendingActionReviewCount > 0 && callbacks.onOpenActionReview) {
    const reviewBtn = button({
      className: 'command-center__action-btn command-center__action-btn--review',
    }) as HTMLButtonElement;
    reviewBtn.disabled = busy;
    const iconSpan = span({ className: 'command-center__action-icon' });
    iconSpan.innerHTML = svgIcon('clipboard');
    const countSpan = span({
      className: 'command-center__event-count',
      text: String(pendingActionReviewCount),
    });
    reviewBtn.appendChild(iconSpan);
    reviewBtn.appendChild(document.createTextNode(' Review '));
    reviewBtn.appendChild(countSpan);
    reviewBtn.addEventListener('click', callbacks.onOpenActionReview);
    row.appendChild(reviewBtn);
  }

  // Events badge (if pending)
  if (hasPendingEvent) {
    const eventBtn = button({
      className: 'command-center__action-btn command-center__action-btn--event',
    }) as HTMLButtonElement;
    eventBtn.disabled = busy;
    const iconSpan = span({ className: 'command-center__action-icon' });
    iconSpan.innerHTML = svgIcon('zap');
    const countSpan = span({
      className: 'command-center__event-count',
      text: String(pendingEventCount),
    });
    eventBtn.appendChild(iconSpan);
    eventBtn.appendChild(document.createTextNode(' Events '));
    eventBtn.appendChild(countSpan);
    eventBtn.addEventListener('click', callbacks.onEventClick);
    row.appendChild(eventBtn);
  }

  return row;
}

function createNarrativeTimeline(entries: string[]): HTMLElement {
  const section = div({ className: 'command-center__narrative' });
  section.appendChild(createSectionHeader('Turn Narrative'));

  const list = el('ol', { className: 'command-center__narrative-list' });
  const visible = entries.slice(0, 10);

  if (visible.length === 0) {
    const emptyItem = el('li', {
      className: 'command-center__narrative-item command-center__narrative-item--empty',
    });
    emptyItem.textContent = 'Advance a quarter to see narrated outcomes.';
    list.appendChild(emptyItem);
  } else {
    for (const entry of visible) {
      const item = el('li', { className: 'command-center__narrative-item' });
      item.innerHTML = renderInlineMarkdown(entry);
      list.appendChild(item);
    }
  }

  section.appendChild(list);
  return section;
}

export function renderExpandedCommandCenter(
  options: ExpandedCommandCenterOptions,
  callbacks: ExpandedCommandCenterCallbacks
): HTMLElement {
  const {
    gameState,
    playerFactionId,
    campaignStarted,
    hasPendingEvent,
    pendingEventCount,
    situations: providedSituations,
  } = options;

  const faction = gameState.factions[playerFactionId];
  if (!faction) {
    return div({ className: 'command-center', text: 'No faction selected' });
  }

  // Generate situations if not provided
  const situations = providedSituations ?? generateStrategicSituations(faction, gameState);

  const container = div({ className: 'command-center' });

  // Compact turn header bar: date left, turn number center, advance button right
  const turnBar = div({ className: 'command-center__turn-bar' });

  const turnDate = span({
    className: 'command-center__turn-date',
    text: formatTurnDate(gameState.year, gameState.quarter),
  });
  turnBar.appendChild(turnDate);

  const turnNumber = span({
    className: 'command-center__turn-number',
    text: formatTurnNumber(gameState.turn),
  });
  turnBar.appendChild(turnNumber);

  // Advance button inline in the turn bar
  const buttonText = getAdvanceButtonText(campaignStarted, hasPendingEvent, gameState.gameOver);
  const isDisabled = !campaignStarted || gameState.gameOver || Boolean(options.busy) || Boolean(options.planPending);
  const advanceBtn = el('button', {
    className: 'command-center__advance-btn',
  }) as HTMLButtonElement;
  advanceBtn.textContent = buttonText;
  advanceBtn.disabled = isDisabled;
  turnBar.appendChild(advanceBtn);

  container.appendChild(turnBar);
  container.appendChild(createDirectiveInput(
    options.directiveText || '', callbacks.onDirectiveSubmit, options.busy, callbacks.onDirectiveChange,
  ));

  // Main content area (2-column: situations + right sidebar)
  const mainContent = div({ className: 'command-center__main' });

  // Left column: Situations (the main game content)
  const leftCol = div({ className: 'command-center__left-col' });
  leftCol.appendChild(createDirectiveLockerPanel(
    options.lockedDirectives ?? [],
    callbacks,
    options.busy,
  ));
  leftCol.appendChild(renderCampaignPanel({
    state: gameState,
    playerFactionId,
    allowedActions: options.allowedActions,
    playerOrders: options.playerOrders,
    planPending: options.planPending,
    planNote: options.planNote,
    busy: options.busy,
  }, {
    onRetryDirective: callbacks.onRetryDirective,
    onResearchGoal: callbacks.onResearchGoal,
    onPostureChange: callbacks.onPostureChange,
    onAgreementOffer: callbacks.onAgreementOffer,
    onAgreementRespond: callbacks.onAgreementRespond,
    onWithdrawDeployment: callbacks.onWithdrawDeployment,
  }));
  leftCol.appendChild(createTurnReviewSection(
    options.actionDossier ?? [],
    options.pendingActionReviewCount ?? 0,
    faction.name,
    options.fullLogEntries ?? [],
    callbacks.onOpenActionReview,
  ));
  leftCol.appendChild(createAgiFrontierMap(gameState, playerFactionId));
  leftCol.appendChild(createSituationsSection(situations, callbacks.onSuggestedAction, options.busy));
  mainContent.appendChild(leftCol);

  // Right column: Stats + Victory (tighter)
  const rightCol = div({ className: 'command-center__right-col' });
  rightCol.appendChild(createFactionStats(faction));
  rightCol.appendChild(createVictorySection(gameState, playerFactionId));
  mainContent.appendChild(rightCol);

  container.appendChild(mainContent);

  // Action bar at bottom
  container.appendChild(createActionButtons(
    hasPendingEvent,
    pendingEventCount,
    options.pendingActionReviewCount ?? 0,
    options.commsUnreadCount ?? 0,
    callbacks,
    options.busy,
  ));

  // Narrative timeline
  container.appendChild(createNarrativeTimeline(options.narrativeFeed || []));

  return container;
}

export const EXPANDED_COMMAND_CENTER_STYLES = `
/* Expanded Command Center - v3 Intelligence Briefing Layout */
.command-center {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

/* Turn Bar — compact single row */
.command-center__turn-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
  background: transparent;
}

.command-center__turn-date {
  font-family: var(--serif, 'IBM Plex Serif', Georgia, serif);
  font-size: 28px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -0.02em;
  line-height: 1;
}

.command-center__turn-number {
  font-size: 11px;
  color: var(--text-3, var(--muted));
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  letter-spacing: 0.04em;
}

.command-center__advance-btn {
  margin-left: auto;
  padding: 10px 24px;
  background: var(--accent);
  border: none;
  border-radius: var(--radius-sm);
  color: white;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  cursor: pointer;
  transition: background 0.1s;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  white-space: nowrap;
}

.command-center__advance-btn:hover:not(:disabled) {
  background: var(--accent-bright);
}

.command-center__advance-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* Main content — the command center lives in a ~408px right rail, so its
   sections stack in ONE scrollable column. Stats + victory (right-col)
   render first as the at-a-glance dashboard; directives and situations
   follow below. */
.command-center__main {
  display: flex;
  flex-direction: column;
  gap: 0;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.command-center__left-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  position: relative;
}

.command-center__right-col {
  order: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.03);
  flex-shrink: 0;
}

.command-center__directive-locker {
  border: 1px solid var(--line);
  background: var(--panel, #fff);
  padding: 14px;
}

.command-center__directive-group {
  margin-bottom: 12px;
}

.command-center__directive-subtitle {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--text-3, var(--muted));
  margin-bottom: 6px;
}

.command-center__directive-empty {
  border: 1px dashed var(--line);
  padding: 8px 10px;
  font-size: 12px;
  color: var(--text-3, var(--muted));
}

.command-center__directive-locked-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.command-center__directive-locked-card {
  border: 1px solid var(--line);
  background: var(--panel-soft, #f8f6f2);
  padding: 8px 10px;
}

.command-center__directive-locked-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.command-center__directive-locked-header > * {
  white-space: nowrap;
}

.command-center__directive-locked-slot {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3, var(--muted));
}

.command-center__directive-locked-tag {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #1d5a3d;
  background: rgba(29, 90, 61, 0.12);
  padding: 2px 6px;
}

.command-center__directive-locked-text {
  font-size: 13px;
  line-height: 1.4;
  color: var(--ink);
  margin-bottom: 6px;
}

.command-center__directive-locked-controls {
  display: flex;
  gap: 6px;
}

.command-center__directive-locked-btn {
  border: 1px solid var(--line);
  background: #fff;
  color: var(--ink);
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  padding: 5px 8px;
  cursor: pointer;
}

.command-center__directive-locked-btn--danger {
  color: var(--danger, #8b2020);
}

.command-center__directive-available-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.command-center__directive-available-tag {
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.9);
  color: var(--text-2, #4a4a4a);
  padding: 4px 7px;
  font-size: 10px;
}

.command-center__directive-available-tag--targeted {
  border-color: rgba(122, 60, 18, 0.35);
  color: #7a3c12;
  background: rgba(122, 60, 18, 0.08);
}

.command-center__agi-map {
  border: 1px solid var(--line);
  background: var(--panel-soft, #f8f6f2);
  padding: 14px 14px 12px;
}


.command-center__agi-map-summary {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-3, var(--muted));
  margin-bottom: 10px;
}

.command-center__agi-milestones {
  position: relative;
  height: 28px;
  margin: 0 6px 8px;
  border-top: 1px dashed rgba(0, 0, 0, 0.2);
}

.command-center__agi-milestone {
  position: absolute;
  top: -10px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.command-center__agi-milestone-tick {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 10px;
  color: var(--text-4, #8a847d);
  line-height: 1;
}

.command-center__agi-milestone-label {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 8px;
  letter-spacing: 0.04em;
  color: var(--text-4, #8a847d);
  text-transform: uppercase;
  white-space: nowrap;
}

.command-center__agi-race-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}

.command-center__agi-race-row {
  display: grid;
  grid-template-columns: 130px 1fr 36px;
  gap: 8px;
  align-items: center;
}

.command-center__agi-race-row--player {
  background: rgba(22, 71, 52, 0.08);
  border: 1px solid rgba(22, 71, 52, 0.2);
  padding: 6px 8px;
}

.command-center__agi-race-label {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.command-center__agi-race-name {
  font-size: 11px;
  color: var(--ink);
  font-weight: 600;
}

.command-center__agi-race-you {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 8px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  font-weight: 700;
}

.command-center__agi-race-breakthrough {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 8px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #325b89;
  background: rgba(50, 91, 137, 0.1);
  padding: 1px 4px;
}

.command-center__agi-race-track {
  position: relative;
  height: 8px;
  background: rgba(0, 0, 0, 0.08);
  border: 1px solid rgba(0, 0, 0, 0.12);
  overflow: visible;
}

.command-center__agi-race-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: var(--race-color);
  opacity: 0.58;
}

.command-center__agi-race-marker {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  color: var(--race-color);
  font-size: 11px;
  line-height: 1;
  text-shadow: 0 0 3px rgba(0, 0, 0, 0.2);
}

.command-center__agi-race-marker--breakthrough {
  color: #1f4f7d;
}

.command-center__agi-race-value {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 11px;
  text-align: right;
  color: var(--ink);
}

.command-center__agi-readiness {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.command-center__agi-readiness-item {
  border: 1px solid var(--line);
  padding: 6px 8px;
  background: rgba(255, 255, 255, 0.7);
}

.command-center__agi-readiness-item--ready {
  border-color: rgba(29, 88, 62, 0.35);
}

.command-center__agi-readiness-item--tracking {
  border-color: rgba(109, 82, 24, 0.28);
}

.command-center__agi-readiness-item--lagging {
  border-color: rgba(130, 36, 36, 0.24);
}

.command-center__agi-readiness-row {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  margin-bottom: 4px;
}

.command-center__agi-readiness-label {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 8px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-3, var(--muted));
}

.command-center__agi-readiness-value {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  color: var(--ink);
}

.command-center__agi-readiness-meter {
  height: 5px;
  background: rgba(0, 0, 0, 0.08);
}

.command-center__agi-readiness-fill {
  height: 100%;
  background: var(--accent);
}

/* Custom scrollbar */
.command-center__left-col::-webkit-scrollbar,
.command-center__right-col::-webkit-scrollbar {
  width: 3px;
}
.command-center__left-col::-webkit-scrollbar-track,
.command-center__right-col::-webkit-scrollbar-track {
  background: transparent;
}
.command-center__left-col::-webkit-scrollbar-thumb,
.command-center__right-col::-webkit-scrollbar-thumb {
  background: rgba(0, 0, 0, 0.12);
}

/* Section Headers */
.command-center__section-header {
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line);
}

.command-center__section-title {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  font-weight: 600;
  color: var(--text-3, var(--muted));
  text-transform: uppercase;
  letter-spacing: 0.14em;
}

/* Strategic Situations — the main game content */
.command-center__situations {
  flex: 1;
}

.command-center__dossier {
  margin-bottom: 14px;
}

.command-center__turn-review {
  border: 1px solid var(--line);
  background: var(--panel-soft, #f8f6f2);
  padding: 14px;
}

.command-center__review-lanes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 10px;
}

.command-center__review-lane {
  min-width: 0;
}

.command-center__dossier-intro {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-3, var(--muted));
  margin-bottom: 8px;
}

.command-center__dossier-review-btn {
  border: 1px solid var(--accent);
  background: rgba(22, 71, 52, 0.08);
  color: var(--accent);
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 10px;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  font-weight: 700;
  padding: 8px 10px;
  margin-bottom: 10px;
  cursor: pointer;
}

.command-center__dossier-review-btn:hover {
  background: rgba(22, 71, 52, 0.14);
}

.command-center__dossier-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.command-center__dossier-card {
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  background: rgba(255, 255, 255, 0.64);
  padding: 10px 12px;
}

.command-center__dossier-card--player {
  border-left-color: #1f5a40;
  background: rgba(31, 90, 64, 0.08);
}

.command-center__dossier-card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 4px;
}

.command-center__dossier-actor {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3, var(--muted));
}

.command-center__dossier-tag {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  font-weight: 700;
  padding: 2px 6px;
}

.command-center__dossier-tag--open {
  color: #1f5a40;
  background: rgba(31, 90, 64, 0.1);
}

.command-center__dossier-tag--secret {
  color: #7a3c12;
  background: rgba(122, 60, 18, 0.1);
}

.command-center__dossier-source {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  font-weight: 700;
  padding: 2px 6px;
  border: 1px solid var(--line);
}

.command-center__dossier-source--llm {
  color: #1f4f7d;
  background: rgba(31, 79, 125, 0.1);
}

.command-center__dossier-source--deterministic {
  color: #1e4b35;
  background: rgba(30, 75, 53, 0.1);
}

.command-center__dossier-source--error {
  color: #8b2020;
  background: rgba(139, 32, 32, 0.12);
}

.command-center__dossier-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}

.command-center__dossier-summary {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.35;
  color: #3f3b35;
}

.command-center__dossier-intel {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--line);
  font-size: 11px;
  color: #59544d;
}

.command-center__dossier-empty {
  border: 1px dashed var(--line);
  padding: 10px;
  font-size: 12px;
  color: var(--text-3, var(--muted));
}

.command-center__review-log {
  margin-top: 4px;
  padding: 10px;
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.72);
  max-height: 280px;
}

.command-center__review-log-details {
  margin-top: 8px;
  border-top: 1px dashed var(--line);
  padding-top: 8px;
}

.command-center__review-log-summary {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent);
  cursor: pointer;
  user-select: none;
}

.command-center__review-log-full {
  margin-top: 8px;
  max-height: 180px;
  overflow-y: auto;
}

.command-center__situations-empty {
  padding: 32px 20px;
  text-align: center;
  color: var(--muted);
  font-size: 14px;
}

.command-center__situations-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.command-center__situation-card {
  background: var(--panel, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 20px 24px;
  transition: border-color 0.1s;
  position: relative;
}

.command-center__situation-card:hover {
  border-color: rgba(0, 0, 0, 0.12);
}

.command-center__situation-card--high {
  border-left: 3px solid var(--danger, #8b2020);
}

.command-center__situation-card--medium {
  border-left: 3px solid var(--warning, #8b6914);
}

.command-center__situation-card--low {
  border-left: 3px solid var(--green-mid, #2d5a42);
}

.command-center__situation-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.command-center__situation-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--ink);
}

.command-center__situation-urgency {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 1px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.command-center__situation-urgency--high {
  background: var(--danger-bg, rgba(139, 32, 32, 0.06));
  color: var(--danger, #8b2020);
}

.command-center__situation-urgency--medium {
  background: var(--warning-bg, rgba(139, 105, 20, 0.06));
  color: var(--warning, #8b6914);
}

.command-center__situation-urgency--low {
  background: var(--green-bg, rgba(26, 58, 42, 0.06));
  color: var(--green-mid, #2d5a42);
}

.command-center__situation-desc {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.6;
}

.command-center__situation-responses {
  display: flex;
  gap: 8px;
  margin-top: 12px;
  flex-wrap: wrap;
}

.command-center__response-btn {
  padding: 7px 14px;
  font-size: 12px;
  font-weight: 500;
  background: var(--panel, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  color: var(--text-2, #4a4a4a);
  cursor: pointer;
  transition: all 0.1s;
}

.command-center__response-btn:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
}

/* Faction Stats — right sidebar */
.command-center__faction-stats {
  padding: 16px;
  border-bottom: 1px solid var(--line);
}

.command-center__stats-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;
}

.command-center__stat {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  background: var(--panel, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
}

.command-center__stat-label {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 8px;
  font-weight: 600;
  color: var(--text-3, var(--muted));
  text-transform: uppercase;
  letter-spacing: 0.1em;
}

.command-center__stat-value {
  font-size: 18px;
  font-weight: 700;
  color: var(--ink);
  font-family: var(--mono, 'IBM Plex Mono', monospace);
}

/* Victory Progress — right sidebar */
.command-center__victory {
  padding: 16px;
}

.command-center__victory-bars {
  margin-top: 8px;
  flex-direction: column;
  gap: 6px;
}

/* Ensure mini-bar text is readable on the dark command-center shell
   (VictoryTracker's own styles fall back to near-black). */
.command-center__victory .victory-mini-bars__label {
  color: var(--ink);
}
.command-center__victory .victory-mini-bars__pct {
  color: var(--muted);
}
.command-center__victory .victory-mini-bars__bar {
  background: var(--surface-inset, rgba(140, 170, 200, 0.12));
}

/* Primary-objective checklist */
.command-center__victory-detail {
  margin-top: 12px;
  padding: 10px 12px;
  background: var(--surface-inset, rgba(140, 170, 200, 0.08));
  border-radius: var(--radius-sm, 3px);
  border-left: 2px solid var(--accent-safety);
}

.command-center__victory-detail-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 8px;
}

.command-center__victory-detail-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: var(--ink);
}

.command-center__victory-detail-pct {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 12px;
  font-weight: 600;
  color: var(--accent-safety);
}

.command-center__victory-reqs {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.command-center__victory-req {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 11px;
  line-height: 1.35;
}

.command-center__victory-req-mark {
  flex-shrink: 0;
  font-weight: 700;
  width: 12px;
  text-align: center;
}

.command-center__victory-req.is-met .command-center__victory-req-mark {
  color: var(--accent-safety);
}

.command-center__victory-req.is-met .command-center__victory-req-text {
  color: var(--ink);
}

.command-center__victory-req.is-unmet .command-center__victory-req-mark {
  color: var(--muted);
}

.command-center__victory-req.is-unmet .command-center__victory-req-text {
  color: var(--muted);
}

/* Difficulty / sustain status note */
.command-center__victory-note {
  margin-top: 10px;
  padding: 8px 10px;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--muted);
  background: var(--surface-inset, rgba(140, 170, 200, 0.06));
  border-radius: var(--radius-sm, 3px);
}

.command-center__victory-note.is-good {
  color: var(--ink);
  border-left: 2px solid var(--accent-safety);
  background: rgba(58, 154, 106, 0.12);
}

.command-center__victory-note.is-bad {
  color: var(--ink);
  border-left: 2px solid var(--danger);
  background: var(--danger-bg, rgba(217, 79, 61, 0.14));
}

/* Action Bar — bottom of command center */
.command-center__actions {
  display: flex;
  gap: 0;
  border-top: 1px solid var(--line);
  flex-shrink: 0;
}

.command-center__action-btn {
  flex: 1;
  padding: 12px 16px;
  background: transparent;
  border: none;
  border-right: 1px solid var(--line);
  border-radius: 0;
  color: var(--text-3, var(--muted));
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
  transition: all 0.1s;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.command-center__action-btn:last-child {
  border-right: none;
}

.command-center__action-btn:hover {
  background: var(--panel, #fff);
  color: var(--accent);
}

.command-center__action-btn--tech:hover {
  color: var(--accent);
}

.command-center__action-btn--event {
  color: var(--danger);
}

.command-center__action-btn--event:hover {
  background: var(--danger-bg, rgba(139, 32, 32, 0.06));
}

.command-center__action-btn--review {
  color: var(--accent);
}

.command-center__action-btn--review:hover {
  background: rgba(22, 71, 52, 0.08);
}

.command-center__action-icon {
  font-size: 15px;
}

.command-center__event-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  background: var(--danger);
  color: white;
  border-radius: 1px;
  font-size: 9px;
  font-weight: 700;
}

.command-center__comms-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  background: var(--accent);
  color: white;
  border-radius: 1px;
  font-size: 9px;
  font-weight: 700;
}

/* Action bar background */
.command-center__actions {
  background: var(--bg-warm, #eae7e1);
}

/* Directive Input */
.command-center__directive {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 32px;
  border-top: 1px solid var(--line);
  flex-shrink: 0;
  background: var(--bg-warm, #eae7e1);
}

.command-center__directive-label {
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  font-size: 9px;
  font-weight: 600;
  color: var(--text-3, var(--muted));
  text-transform: uppercase;
  letter-spacing: 0.1em;
  white-space: nowrap;
}

.command-center__directive-wrapper {
  display: flex;
  flex: 1;
  gap: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--panel, #fff);
}

.command-center__directive-input {
  flex: 1;
  padding: 8px 12px;
  border: none;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
  font-family: var(--font, 'IBM Plex Sans', sans-serif);
  outline: none;
}

.command-center__directive-input::placeholder {
  color: var(--text-4, #aaa);
}

.command-center__directive-submit {
  padding: 8px 14px;
  background: var(--accent);
  border: none;
  color: white;
  font-size: 14px;
  cursor: pointer;
  transition: background 0.1s;
}

.command-center__directive-submit:hover {
  background: var(--accent-bright);
}

/* Narrative timeline */
.command-center__narrative {
  padding: 12px 32px;
  flex-shrink: 0;
  border-top: 1px solid var(--line);
  max-height: 170px;
  overflow-y: auto;
}

.command-center__narrative-list {
  margin: 0;
  padding-left: 20px;
  display: grid;
  gap: 6px;
}

.command-center__narrative-item {
  font-size: 11px;
  color: var(--ink);
  line-height: 1.45;
  font-family: var(--mono, 'IBM Plex Mono', monospace);
}

.command-center__narrative-item--empty {
  list-style: none;
  margin-left: -20px;
  color: var(--text-4, #aaa);
  font-style: italic;
}

/* Recent Log */
.command-center__log {
  padding: 12px 32px;
  flex-shrink: 0;
  border-top: 1px solid var(--line);
  max-height: 120px;
  overflow-y: auto;
}

.command-center__log-list {
  list-style: none;
  padding: 0;
  margin: 0;
}

.command-center__log-item {
  font-size: 11px;
  color: var(--muted);
  padding: 3px 0;
  border-bottom: 1px solid var(--line);
  font-family: var(--mono, 'IBM Plex Mono', monospace);
}

.command-center__log-item:last-child {
  border-bottom: none;
}

.command-center__log-item--empty {
  color: var(--text-4, #aaa);
  font-style: italic;
}

/* Footer */
.command-center__footer {
  display: flex;
  gap: 0;
  border-top: 1px solid var(--line);
  flex-shrink: 0;
}

.command-center__footer-btn {
  flex: 1;
  padding: 8px;
  background: transparent;
  border: none;
  border-right: 1px solid var(--line);
  color: var(--text-4, #aaa);
  font-size: 10px;
  font-family: var(--mono, 'IBM Plex Mono', monospace);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  cursor: pointer;
  transition: all 0.1s;
}

.command-center__footer-btn:last-child {
  border-right: none;
}

.command-center__footer-btn:hover {
  background: var(--panel, #fff);
  color: var(--ink);
}

/* Responsive */
@media (max-width: 768px) {
  .command-center__turn-date {
    font-size: 18px;
  }

  .command-center__agi-race-row {
    grid-template-columns: 100px 1fr 30px;
  }

  .command-center__agi-milestone-label {
    font-size: 7px;
  }

  .command-center__agi-readiness {
    grid-template-columns: 1fr;
  }

  .command-center__review-lanes {
    grid-template-columns: 1fr;
  }
}

/* Keep the legacy command-center surfaces in the same dark glass language as
   the campaign controls. These overrides are scoped to this component so the
   global stylesheet remains the final application layer. */
.command-center .command-center__actions,
.command-center .command-center__directive,
.command-center .command-center__footer {
  background: var(--glass-bg, rgba(13, 20, 31, .86));
  border-color: var(--glass-border, var(--line));
}
.command-center .command-center__turn-review,
.command-center .command-center__directive-locker,
.command-center .command-center__agi-map,
.command-center .command-center__faction-stats,
.command-center .command-center__victory,
.command-center .command-center__situation-card,
.command-center .command-center__review-log,
.command-center .command-center__victory-detail,
.command-center .command-center__dossier-card {
  background: var(--glass-bg, rgba(13, 20, 31, .86));
  border-color: var(--glass-border, var(--line));
  color: var(--text, #e9f1fb);
}
.command-center .command-center__directive-wrapper {
  background: rgba(7, 12, 20, .72);
  border-color: var(--glass-border, var(--line));
}
.command-center .command-center__directive-input { color: var(--text, #e9f1fb); }
.command-center .command-center__directive-locked-card,
.command-center .command-center__directive-empty,
.command-center .command-center__response-btn,
.command-center .command-center__dossier-review-btn {
  background: rgba(255, 255, 255, .045);
  border-color: var(--glass-border, var(--line));
  color: var(--text, #e9f1fb);
}
.command-center .command-center__action-btn:hover,
.command-center .command-center__footer-btn:hover { background: rgba(255, 255, 255, .08); color: var(--text, #e9f1fb); }

.panel--command-center .command-center__directive { display:flex; flex-direction:column; align-items:stretch; gap:8px; padding:14px 20px; flex-shrink:0; background:rgba(10,16,26,.88); border-bottom:1px solid var(--glass-border); }
.panel--command-center .command-center__directive-wrapper { display:flex; align-items:stretch; gap:8px; width:100%; }
.panel--command-center .command-center__directive-input { width:100%; min-height:84px; max-height:170px; height:auto; resize:vertical; padding:10px 12px; border-radius:8px !important; line-height:1.5; font-size:13px; font-family:var(--body); }
.panel--command-center .command-center__directive-submit { width:auto; height:auto; padding:10px; border-radius:8px; align-self:stretch; font-size:11px; }
`;
