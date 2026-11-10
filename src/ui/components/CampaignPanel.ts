/**
 * Campaign controls used by the command rail: compute posture (Orders), and the economy, agreements and
 * research tracks (Standing). Each function returns one self-contained block; the rail decides where it goes.
 */
import '../styles/rail.css';
import { div, el, span, button } from './base.js';
import type { GameState, FactionState, Posture, PostureKey, ResearchTrack } from '../../core/types.js';
import {
  AGREEMENT_LABELS,
  AGREEMENT_TERMS,
  activeAgreements,
  ensureCampaignState,
  type Agreement,
} from '../../core/campaign.js';
import { BALANCE } from '../../core/constants.js';
import { POSTURE_KEYS, clampPostureShift, ensurePosture, normalizePosture, postureShift } from '../../core/posture.js';
import { getEconomyForecast, getResearchForecast } from '../../core/forecast.js';
import { getValidationGain, techTrack } from '../../core/research.js';
import { getResearchMilestone } from '../../core/researchStrategy.js';
import { getStartableBets } from '../../core/researchChoice.js';
import { renderResearchStatus } from '../research/status.js';
import { isTechAvailableForFaction } from '../../core/techAccess.js';
import { TECH_TREE } from '../../data/techTree.js';
import { plural, round, sectionTitle } from '../rail/dom.js';

export type CampaignPanelOptions = {
  state: GameState;
  playerFactionId: string;
  busy?: boolean;
};

export type CampaignPanelCallbacks = {
  /** A research goal for either track; the tech's track decides which goal it replaces. */
  onResearchGoal?: (techId: string) => void;
  /** Commit a new posture (already clamped for display; the engine clamps again). */
  onPostureChange?: (posture: Posture) => void;
  onWithdrawDeployment?: () => void;
};

const nameFor = (state: GameState, id: string): string => state.factions[id]?.name ?? id;

const stat = (label: string, value: string, tone: '' | 'good' | 'warn' | 'bad' = ''): HTMLElement => {
  const node = div({ className: `rail-stat${tone ? ` rail-stat--${tone}` : ''}` });
  node.append(span({ className: 'rail-stat__label', text: label }), span({ className: 'rail-stat__value', text: value }));
  return node;
};

export const POSTURE_LABELS: Record<'lab' | 'government', Record<PostureKey, string>> = {
  lab: { capability: 'Capability', safety: 'Safety', products: 'Products' },
  government: { capability: 'National program', safety: 'Oversight', products: 'Diplomacy' },
};

/** Move one slider; the other two share what is left in proportion to their current values. */
const redistributePosture = (current: Posture, key: PostureKey, value: number): Posture => {
  const others = POSTURE_KEYS.filter((other) => other !== key);
  const rest = 100 - value;
  const sum = others.reduce((total, other) => total + current[other], 0);
  const next = { ...current, [key]: value } as Posture;
  for (const other of others) next[other] = sum > 0 ? current[other] / sum * rest : rest / others.length;
  return normalizePosture(next, current);
};

/** Compact posture: a stacked bar, three sliders and the reallocation budget line. */
export const renderPostureSection = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks): HTMLElement => {
  const faction = options.state.factions[options.playerFactionId];
  const section = div({ className: 'rail-posture posture' });
  if (!faction) return section;
  ensurePosture(faction);
  const labels = POSTURE_LABELS[faction.type];
  const limit = BALANCE.posture.inertia;
  const headroomOf = (posture: Posture): number => Math.max(0, limit - postureShift(faction.postureBase, posture));

  const head = div({ className: 'rail-section__head' });
  head.appendChild(el('h3', { className: 'rail-section__title', text: 'Compute posture' }));
  head.appendChild(span({ className: 'rail-section__detail', text: 'Where your free compute goes' }));
  section.appendChild(head);
  const headroom = div({ className: 'posture__headroom' });

  const bar = div({ className: 'posture__bar', attrs: { 'aria-hidden': 'true' } });
  const segments = new Map<PostureKey, HTMLElement>();
  for (const key of POSTURE_KEYS) {
    const seg = div({ className: `posture__seg posture__seg--${key}` });
    segments.set(key, seg);
    bar.appendChild(seg);
  }
  section.appendChild(bar);

  const rows = new Map<PostureKey, { slider: HTMLInputElement; value: HTMLElement }>();
  let shown: Posture = { ...faction.posture };
  const paint = (): void => {
    for (const key of POSTURE_KEYS) {
      const row = rows.get(key)!;
      row.slider.value = String(shown[key]);
      row.value.textContent = `${shown[key]}%`;
      row.slider.style.setProperty('--fill', `${shown[key]}%`);
      segments.get(key)!.style.flexBasis = `${shown[key]}%`;
    }
    headroom.textContent = `Reallocation left this quarter: ${headroomOf(shown)} of ${limit} points`;
  };
  for (const key of POSTURE_KEYS) {
    const slider = el('input', {
      className: 'posture__slider',
      dataset: { key },
      attrs: { type: 'range', min: 0, max: 100, step: 1, 'aria-label': `${labels[key]} share of compute` },
    }) as HTMLInputElement;
    slider.disabled = Boolean(options.busy);
    const value = span({ className: 'posture__value' });
    rows.set(key, { slider, value });
    slider.addEventListener('input', () => {
      shown = clampPostureShift(faction.postureBase, redistributePosture(shown, key, Number(slider.value)));
      paint();
    });
    slider.addEventListener('change', () => callbacks.onPostureChange?.({ ...shown }));
    section.appendChild(div({
      className: 'posture__row',
      children: [span({ className: `posture__label posture__label--${key}`, text: labels[key] }), slider, value],
    }));
  }
  section.appendChild(headroom);
  paint();
  return section;
};

const TRACK_LABELS: Record<ResearchTrack, string> = { capability: 'Capability track', safety: 'Safety track' };

const renderTrack = (
  options: CampaignPanelOptions,
  callbacks: CampaignPanelCallbacks,
  faction: FactionState,
  track: ResearchTrack,
): HTMLElement => {
  const forecast = getResearchForecast(options.state, faction.id)[track];
  // Research bets: a running project shows alone (a fork choice is locked); with none running, the bets that
  // could be started. The research board is the main way to choose; this select is the quick route.
  const running = forecast.targetId ? TECH_TREE.find((node) => node.id === forecast.targetId) : undefined;
  const startable = new Set(getStartableBets(faction, track).map((bet) => bet.id));
  const targetNodes = running
    ? [running]
    : TECH_TREE
      .filter((node) => isTechAvailableForFaction(node, faction) && startable.has(node.id) && techTrack(node) === track)
      .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  const block = div({ className: `rail-track rail-track--${track}`, dataset: { track } });
  const head = div({ className: 'rail-track__head' });
  head.append(
    span({ className: 'rail-track__name', text: TRACK_LABELS[track] }),
    span({ className: 'rail-track__pool', text: `${round(forecast.pool)} points · +${round(forecast.incomePerQuarter)} a quarter` }),
  );
  block.appendChild(head);
  const select = el('select', {
    className: `rail-select ${track === 'capability' ? 'campaign-panel__research-select' : 'campaign-panel__research-select--safety'}`,
    attrs: { 'aria-label': `${TRACK_LABELS[track]} research project` },
  }) as HTMLSelectElement;
  if (!running) {
    const placeholder = el('option', { text: targetNodes.length ? 'Choose research' : 'Nothing to choose' }) as HTMLOptionElement;
    placeholder.value = '';
    placeholder.selected = true;
    select.appendChild(placeholder);
  }
  for (const node of targetNodes) {
    const option = el('option', { text: `${node.name} · ${node.cost} points` }) as HTMLOptionElement;
    option.value = node.id;
    option.selected = node.id === (forecast.targetId ?? '');
    select.appendChild(option);
  }
  select.disabled = Boolean(options.busy) || running !== undefined || targetNodes.length === 0;
  select.addEventListener('change', () => { if (select.value) callbacks.onResearchGoal?.(select.value); });
  block.appendChild(select);

  const next = forecast.nextTechId ? TECH_TREE.find((node) => node.id === forecast.nextTechId) : undefined;
  const parts: string[] = [];
  if (next) parts.push(`Next: ${next.name}, ${forecast.nextTechCost} points`);
  if (forecast.targetId) {
    parts.push(forecast.etaQuarters === null ? 'Out of reach at this posture' : `Done in ${plural(forecast.etaQuarters, 'quarter')}`);
  } else {
    parts.push(targetNodes.length ? 'No project running: choose one' : 'Nothing left to research here');
  }
  if (track === 'safety' && faction.type === 'lab') {
    parts.push(`Validation +${round(getValidationGain(faction, forecast.incomePerQuarter))} assurance a quarter`);
  }
  block.appendChild(div({ className: 'rail-note', text: parts.join('. ') + '.' }));
  return block;
};

/** The two research tracks. `#researchStatusSlot` holds the research status widget (current projects, decision badge). */
export const renderResearchSection = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks): HTMLElement => {
  const faction = options.state.factions[options.playerFactionId];
  const section = div({ className: 'rail-research' });
  const statusSlot = div({ id: 'researchStatusSlot', className: 'rail-research__slot' });
  section.appendChild(statusSlot);
  if (!faction) return section;
  renderResearchStatus(statusSlot, options.state, faction.id);
  const progress = getResearchMilestone(faction);
  section.appendChild(sectionTitle('Research', `${progress.index} of 4 milestones`));
  const meter = div({ className: 'rail-meter', attrs: { role: 'img', 'aria-label': `${progress.label}: ${Math.round(progress.progress * 100)}% complete` } });
  meter.appendChild(div({ className: 'rail-meter__fill', attrs: { style: `width:${Math.round(progress.progress * 100)}%` } }));
  section.append(div({ className: 'rail-note', text: `Next milestone: ${progress.label}, ${Math.round(progress.progress * 100)}% complete.` }), meter);
  section.appendChild(renderTrack(options, callbacks, faction, 'capability'));
  section.appendChild(renderTrack(options, callbacks, faction, 'safety'));
  return section;
};

/** Income, upkeep, runway, products, leases and projects, plus the safety stage and any launch window. */
export const renderEconomySection = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks): HTMLElement => {
  const faction = options.state.factions[options.playerFactionId];
  const section = div({ className: 'rail-economy' });
  if (!faction) return section;
  const campaign = ensureCampaignState(options.state).factions[faction.id];
  const economy = getEconomyForecast(options.state, faction.id);
  const deployment = campaign.deployment;
  const gov = faction.type === 'government';
  const net = economy.netIncome;

  section.appendChild(sectionTitle('Economy'));
  const grid = div({ className: 'rail-stats' });
  grid.append(
    stat('Capital', round(economy.capital)),
    stat('Net income', `${net >= 0 ? '+' : ''}${round(net)} a quarter`, net < 0 ? 'bad' : 'good'),
    stat('Runway', economy.runway === null ? 'Not falling' : plural(economy.runway, 'quarter'), economy.runway !== null && economy.runway <= 3 ? 'bad' : ''),
    stat('Free compute', economy.computeLocked > 0
      ? `${round(economy.computeFree)} of ${round(economy.computeTotal)} (${round(economy.computeLocked)} locked)`
      : `${round(economy.computeFree)} of ${round(economy.computeTotal)}`),
    stat(gov ? 'Diplomacy yield' : 'Product yield', `${round(economy.productIncome)} ${gov ? 'influence' : 'capital'} a quarter`),
    stat('Products', String(campaign.products)),
    stat('Projects', String(campaign.projects.length)),
    stat('Leases', campaign.leases.length
      ? `${campaign.leases.length}, ${round(campaign.leases.reduce((total, lease) => total + lease.compute, 0))} compute`
      : 'None'),
  );
  section.appendChild(grid);

  const stage = campaign.safety.stage;
  if (stage !== 'stable') {
    section.appendChild(div({
      className: `rail-callout rail-callout--${stage === 'warning' ? 'warn' : 'bad'}`,
      text: `Safety ${stage}: deficit ${Math.round(campaign.safety.debt)}. ${stage === 'warning' ? 'Act before it becomes an incident.' : 'Fix it before it costs you more.'}`,
    }));
  }
  if (campaign.leases.length) {
    section.appendChild(div({
      className: 'rail-note',
      text: `Leases cost ${round(campaign.leases.reduce((total, lease) => total + lease.upkeep, 0))} capital a quarter until they expire.`,
    }));
  }
  if (campaign.obligationUntil >= options.state.turn) {
    section.appendChild(div({ className: 'rail-note', text: `A sponsor obligation runs through turn ${campaign.obligationUntil}.` }));
  }
  if (campaign.crisis) {
    section.appendChild(div({
      className: 'rail-callout rail-callout--bad',
      text: `${campaign.crisis.type}, ${plural(campaign.crisis.turns, 'quarter')} active.`,
    }));
  }
  if (deployment) {
    const turns = Math.max(0, deployment.launchTurn - options.state.turn);
    const row = div({ className: 'rail-deployment' });
    row.appendChild(span({ text: deployment.status === 'launched' ? 'Launch recorded.' : `Launch window open: ${plural(turns, 'quarter')} left.` }));
    if (deployment.status === 'preparing') {
      const withdraw = button({ className: 'rail-btn rail-btn--quiet', text: 'Withdraw window' }) as HTMLButtonElement;
      withdraw.disabled = Boolean(options.busy);
      withdraw.addEventListener('click', () => callbacks.onWithdrawDeployment?.());
      row.appendChild(withdraw);
    }
    section.appendChild(row);
  }
  return section;
};

const agreementTitle = (state: GameState, agreement: Agreement, playerId: string): string => {
  const other = agreement.proposerId === playerId ? agreement.targetId : agreement.proposerId;
  return `${AGREEMENT_LABELS[agreement.kind]} with ${nameFor(state, other)}`;
};

/** Agreements in force with time remaining, and how many offers are waiting in Talk. */
export const renderAgreementsSection = (options: CampaignPanelOptions): HTMLElement => {
  const state = options.state;
  const playerId = options.playerFactionId;
  const campaign = ensureCampaignState(state);
  const section = div({ className: 'rail-agreements' });
  const active = activeAgreements(state, playerId);
  const incoming = campaign.agreements.filter((a) => a.status === 'offered' && a.targetId === playerId).length;
  const outgoing = campaign.agreements.filter((a) => a.status === 'offered' && a.proposerId === playerId).length;
  section.appendChild(sectionTitle('Agreements', active.length ? plural(active.length, 'in force') : ''));
  if (!active.length) {
    section.appendChild(div({ className: 'rail-empty', text: 'No agreements in force. Offer one from Talk.' }));
  }
  for (const agreement of active) {
    const left = Math.max(0, agreement.endTurn - state.turn + 1);
    const card = el('details', { className: 'rail-agreement' });
    const summary = el('summary', { className: 'rail-agreement__summary' });
    summary.append(
      span({ className: 'rail-agreement__name', text: agreementTitle(state, agreement, playerId) }),
      span({ className: 'rail-agreement__left', text: `${plural(left, 'quarter')} left` }),
    );
    card.append(summary, div({ className: 'rail-note', text: AGREEMENT_TERMS[agreement.kind] }));
    section.appendChild(card);
  }
  if (incoming || outgoing) {
    const parts = [incoming ? `${plural(incoming, 'offer')} waiting for your answer` : '', outgoing ? `${plural(outgoing, 'offer')} waiting for a reply` : ''].filter(Boolean);
    section.appendChild(div({ className: 'rail-note', text: `${parts.join('. ')}. Open Talk to answer.` }));
  }
  return section;
};
