import { div, el, span, button } from './base.js';
import type { ActionChoice, ActionDefinition, GameState, FactionState, Posture, PostureKey, ResearchTrack } from '../../core/types.js';
import {
  AGREEMENT_LABELS,
  AGREEMENT_TERMS,
  activeAgreements,
  ensureCampaignState,
  type Agreement,
  type AgreementKind,
} from '../../core/campaign.js';
import { BALANCE } from '../../core/constants.js';
import { POSTURE_KEYS, clampPostureShift, ensurePosture, normalizePosture, postureShift } from '../../core/posture.js';
import { getEconomyForecast, getResearchForecast } from '../../core/forecast.js';
import { getValidationGain, techTrack } from '../../core/research.js';
import { getResearchMilestone, getResearchPerks } from '../../core/researchStrategy.js';
import { getStartableBets } from '../../core/researchChoice.js';
import { isTechAvailableForFaction } from '../../core/techAccess.js';
import { describeActionPlan } from '../../core/actionRules.js';
import { TECH_TREE } from '../../data/techTree.js';

export type CampaignPanelOptions = {
  state: GameState;
  playerFactionId: string;
  allowedActions?: ActionDefinition[];
  playerOrders?: ActionChoice[];
  planPending?: boolean;
  planNote?: string;
  busy?: boolean;
};

export type CampaignPanelCallbacks = {
  onRetryDirective?: () => void;
  /** A research goal for either track; the tech's track decides which goal it replaces. */
  onResearchGoal?: (techId: string) => void;
  /** Commit a new posture (already clamped for display; the engine clamps again). */
  onPostureChange?: (posture: Posture) => void;
  onAgreementOffer?: (targetId: string, kind: AgreementKind) => void;
  onAgreementRespond?: (id: string, accept: boolean) => void;
  onWithdrawDeployment?: () => void;
};

const AGREEMENT_KINDS: AgreementKind[] = ['compute_access', 'joint_evaluation', 'deployment_pause', 'license'];
/** Kinds only a government can offer, and only to a lab. */
const GOVERNMENT_TO_LAB_KINDS: AgreementKind[] = ['compute_access', 'license'];

const safeRound = (value: number): string => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '0';
const nameFor = (state: GameState, id: string): string => state.factions[id]?.name ?? id;

const createTitle = (text: string, detail = ''): HTMLElement => {
  const wrap = div({ className: 'campaign-panel__title-row' });
  wrap.appendChild(span({ className: 'campaign-panel__title', text }));
  if (detail) wrap.appendChild(span({ className: 'campaign-panel__title-detail', text: detail }));
  return wrap;
};

const createStat = (label: string, value: string): HTMLElement => {
  const stat = div({ className: 'campaign-panel__stat' });
  stat.append(
    span({ className: 'campaign-panel__stat-label', text: label }),
    span({ className: 'campaign-panel__stat-value', text: value }),
  );
  return stat;
};

const makeSelect = (
  className: string,
  options: Array<{ value: string; label: string }>,
  value: string,
  disabled: boolean,
): HTMLSelectElement => {
  const select = el('select', { className }) as HTMLSelectElement;
  for (const option of options) {
    const item = el('option', { text: option.label }) as HTMLOptionElement;
    item.value = option.value;
    item.selected = option.value === value;
    select.appendChild(item);
  }
  select.disabled = disabled;
  return select;
};

const renderOrders = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks, faction: FactionState): HTMLElement => {
  const section = div({ className: 'campaign-panel__orders' });
  const orders = options.playerOrders ?? [];
  const failed = options.planNote?.includes('[AI Error]') || options.planNote?.startsWith('Needs revision:');
  section.appendChild(createTitle('Directive preview', options.planPending ? 'Preparing' : failed ? 'Needs revision' : orders.length ? 'Ready for review' : 'No orders queued'));
  section.appendChild(div({
    className: 'campaign-panel__plan-note',
    text: options.planNote ?? 'Describe what you want to achieve in your own words.',
  }));
  if (failed && callbacks.onRetryDirective) {
    const retry = button({ className: 'campaign-panel__button campaign-panel__retry', text: 'Retry interpretation' }) as HTMLButtonElement;
    retry.disabled = Boolean(options.busy || options.planPending);
    retry.addEventListener('click', callbacks.onRetryDirective);
    section.appendChild(retry);
  }
  if (!orders.length) return section;

  const preview = el('details', { className: 'campaign-panel__resolution-preview' });
  preview.appendChild(el('summary', { text: 'Review expected effects' }));
  const cards = div({ className: 'campaign-panel__order-cards' });
  for (const [index, order] of orders.entries()) {
    const plan = describeActionPlan(options.state, faction.id, order, orders.slice(0, index).some(prior => prior.actionId === order.actionId) ? 0.8 : 1);
    const card = div({ className: 'campaign-panel__order-card', dataset: { actionIndex: String(index) } });
    card.appendChild(createTitle(`Expected outcome ${index + 1}`, order.openness === 'secret' ? 'Private' : 'Open'));
    card.appendChild(div({ className: 'campaign-panel__order-name', text: plan.name }));
    const meta = div({ className: 'campaign-panel__order-meta' });
    if (order.targetFactionId) meta.appendChild(createStat('Target', nameFor(options.state, order.targetFactionId)));
    meta.append(createStat('Cost', plan.cost), createStat('Expected effect', plan.effect), createStat('Risk', plan.risk));
    if (plan.issue) meta.appendChild(createStat('Needs revision', plan.issue));
    card.appendChild(meta);
    cards.appendChild(card);
  }
  preview.appendChild(cards);
  preview.appendChild(div({ className: 'campaign-panel__research-plan', text: 'To change this plan, edit your directive above and prepare it again.' }));
  section.appendChild(preview);
  return section;
};

const POSTURE_LABELS: Record<'lab' | 'government', Record<PostureKey, string>> = {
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

const renderPosture = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks, faction: FactionState): HTMLElement => {
  ensurePosture(faction);
  const labels = POSTURE_LABELS[faction.type];
  const section = div({ className: 'campaign-panel__posture posture' });
  const limit = BALANCE.posture.inertia;
  const headroomOf = (posture: Posture): number => Math.max(0, limit - postureShift(faction.postureBase, posture));
  const title = createTitle('Posture', 'Standing allocation of compute');
  section.appendChild(title);
  const headroom = div({ className: 'posture__headroom' });
  section.appendChild(headroom);
  const rows = new Map<PostureKey, { slider: HTMLInputElement; value: HTMLElement }>();
  let shown: Posture = { ...faction.posture };
  const paint = (): void => {
    for (const key of POSTURE_KEYS) {
      const row = rows.get(key)!;
      row.slider.value = String(shown[key]);
      row.value.textContent = `${shown[key]}%`;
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
    section.appendChild(div({ className: 'posture__row', children: [span({ className: 'posture__label', text: labels[key] }), slider, value] }));
  }
  paint();
  section.appendChild(div({
    className: 'campaign-panel__research-plan',
    text: faction.type === 'lab'
      ? 'Capability and safety shares turn free compute into research each quarter; safety output also validates your frontier system (assurance). Products earn capital.'
      : 'National program and oversight shares turn free compute into research each quarter. Diplomacy earns influence.',
  }));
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
  // Research bets: a running project shows alone (a fork choice is locked); with none running, the bets that could be started.
  const running = forecast.targetId ? TECH_TREE.find((node) => node.id === forecast.targetId) : undefined;
  const startable = new Set(getStartableBets(faction, track).map((bet) => bet.id));
  const targetNodes = running
    ? [running]
    : TECH_TREE
      .filter((node) => isTechAvailableForFaction(node, faction) && startable.has(node.id) && techTrack(node) === track)
      .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  const block = div({ className: `campaign-panel__track campaign-panel__track--${track}`, dataset: { track } });
  block.appendChild(createTitle(TRACK_LABELS[track], `${safeRound(forecast.pool)} RP · +${safeRound(forecast.incomePerQuarter)} per quarter`));
  const selectClass = track === 'capability'
    ? 'campaign-panel__select campaign-panel__research-select'
    : 'campaign-panel__select campaign-panel__research-select--safety';
  const select = makeSelect(
    selectClass,
    [...(running ? [] : [{ value: '', label: targetNodes.length ? 'Choose research' : 'Nothing to choose' }]), ...targetNodes.map((node) => ({ value: node.id, label: `${node.name} · ${node.cost} RP · ${node.branch}` }))],
    forecast.targetId ?? '',
    Boolean(options.busy) || running !== undefined || targetNodes.length === 0,
  );
  select.addEventListener('change', () => { if (select.value) callbacks.onResearchGoal?.(select.value); });
  block.appendChild(div({ className: 'campaign-panel__field', children: [span({ text: 'Research project' }), select] }));
  const next = forecast.nextTechId ? TECH_TREE.find((node) => node.id === forecast.nextTechId) : undefined;
  const parts: string[] = [];
  if (next) parts.push(`${next.name} · ${forecast.nextTechCost} RP`);
  if (forecast.targetId) {
    parts.push(forecast.etaQuarters === null ? 'Out of reach at this posture' : `Done in ${forecast.etaQuarters} quarter${forecast.etaQuarters === 1 ? '' : 's'}`);
  } else {
    parts.push(targetNodes.length ? 'No project running: choose one' : 'Nothing left to research on this track');
  }
  if (track === 'safety' && faction.type === 'lab') {
    parts.push(`Validation: +${safeRound(getValidationGain(faction, forecast.incomePerQuarter))} assurance per quarter`);
  }
  block.appendChild(div({ className: 'campaign-panel__research-plan campaign-panel__track-eta', text: parts.join(' · ') }));
  return block;
};

const renderResearch = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks, faction: FactionState): HTMLElement => {
  const progress = getResearchMilestone(faction);
  const section = div({ className: 'campaign-panel__research' });
  section.appendChild(createTitle('Research and objectives', `${progress.index}/4 milestones`));
  section.appendChild(div({ className: 'campaign-panel__milestone', text: `Milestone: ${progress.label} · ${Math.round(progress.progress * 100)}% complete` }));
  const meter = div({ className: 'campaign-panel__meter' });
  meter.appendChild(div({ className: 'campaign-panel__meter-fill', attrs: { style: `width:${Math.round(progress.progress * 100)}%` } }));
  section.appendChild(meter);
  const stats = div({ className: 'campaign-panel__stats' });
  stats.append(
    createStat('Focus', faction.researchFocus ?? 'Adaptive'),
    createStat('Phase', campaignPhaseLabel(options.state)),
  );
  section.appendChild(stats);
  section.appendChild(renderTrack(options, callbacks, faction, 'capability'));
  section.appendChild(renderTrack(options, callbacks, faction, 'safety'));
  return section;
};

const campaignPhaseLabel = (state: GameState): string => {
  const campaign = ensureCampaignState(state);
  if (Object.values(campaign.factions).some((faction) => faction.deployment)) return 'Deployment window';
  if (state.turn >= 8) return 'Strategic competition';
  return 'Foundations';
};

const renderEconomy = (
  options: CampaignPanelOptions,
  faction: FactionState,
  onWithdrawDeployment?: () => void,
): HTMLElement => {
  const campaign = ensureCampaignState(options.state).factions[faction.id];
  const economy = getEconomyForecast(options.state, faction.id);
  const deployment = campaign.deployment;
  const section = div({ className: 'campaign-panel__economy' });
  section.appendChild(createTitle('Operating position'));
  const stats = div({ className: 'campaign-panel__stats' });
  stats.append(
    createStat('Net income', `${safeRound(campaign.netIncome)} / quarter`),
    createStat('Free compute', `${safeRound(economy.computeFree)} of ${safeRound(economy.computeTotal)}`),
    createStat(faction.type === 'government' ? 'Diplomacy yield' : 'Product yield', `${safeRound(economy.productIncome)} ${faction.type === 'government' ? 'influence' : 'capital'} / quarter`),
    createStat('Runway', campaign.runway === null ? 'Positive' : `${campaign.runway} quarters`),
    createStat('Products', String(campaign.products)),
    createStat('Projects', String(campaign.projects.length)),
    createStat('Leases', campaign.leases.length
      ? `${campaign.leases.length} · ${safeRound(campaign.leases.reduce((total, lease) => total + lease.compute, 0))} compute`
      : 'None'),
  );
  section.appendChild(stats);
  const safety = div({ className: `campaign-panel__safety campaign-panel__safety--${campaign.safety.stage}` });
  safety.textContent = `Safety deficit ${campaign.safety.debt} · ${campaign.safety.stage}`;
  section.appendChild(safety);
  const perks = getResearchPerks(faction);
  section.appendChild(div({
    className: 'campaign-panel__economy-note',
    text: `Research bets: safety deficit ${perks.safetyDeficitDelta >= 0 ? '+' : ''}${perks.safetyDeficitDelta}; incident chance x${perks.incidentChanceMult.toFixed(2)}; incident damage x${perks.incidentDamageMult.toFixed(2)}.`,
  }));
  if (campaign.leases.length) {
    section.appendChild(div({
      className: 'campaign-panel__economy-note',
      text: `Lease obligation: ${safeRound(campaign.leases.reduce((total, lease) => total + lease.upkeep, 0))} capital per quarter until the listed leases expire.`,
    }));
  }
  if (campaign.obligationUntil >= options.state.turn) {
    section.appendChild(div({
      className: 'campaign-panel__economy-note',
      text: `Sponsor obligation active through turn ${campaign.obligationUntil}.`,
    }));
  }
  if (campaign.crisis) {
    section.appendChild(div({
      className: 'campaign-panel__economy-note campaign-panel__economy-note--crisis',
      text: `${campaign.crisis.type} · ${campaign.crisis.turns} turn${campaign.crisis.turns === 1 ? '' : 's'} active`,
    }));
  }
  if (deployment) {
    const turns = Math.max(0, deployment.launchTurn - options.state.turn);
    const row = div({ className: 'campaign-panel__deployment' });
    row.appendChild(span({ text: deployment.status === 'launched' ? 'AGI launch recorded' : `Deployment countdown: ${turns} turn${turns === 1 ? '' : 's'}` }));
    if (deployment.status === 'preparing') {
      const withdraw = button({ className: 'campaign-panel__button campaign-panel__button--quiet', text: 'Withdraw window' }) as HTMLButtonElement;
      withdraw.disabled = Boolean(options.busy);
      withdraw.addEventListener('click', () => onWithdrawDeployment?.());
      row.appendChild(withdraw);
    }
    section.appendChild(row);
  }
  return section;
};

const agreementName = (state: GameState, agreement: Agreement, playerId: string): string => {
  const other = agreement.proposerId === playerId ? agreement.targetId : agreement.proposerId;
  return `${AGREEMENT_LABELS[agreement.kind]} with ${nameFor(state, other)}`;
};

const renderAgreements = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks): HTMLElement => {
  const campaign = ensureCampaignState(options.state);
  const player = options.state.factions[options.playerFactionId];
  const section = div({ className: 'campaign-panel__agreements' });
  section.appendChild(createTitle('Agreements', 'Terms and expiry'));
  const incoming = campaign.agreements.filter((agreement) => agreement.status === 'offered' && agreement.targetId === options.playerFactionId);
  const active = activeAgreements(options.state, options.playerFactionId);
  const outgoing = campaign.agreements.filter((agreement) => agreement.status === 'offered' && agreement.proposerId === options.playerFactionId);

  if (incoming.length) {
    section.appendChild(span({ className: 'campaign-panel__subheading', text: 'Offers requiring your decision' }));
    for (const offer of incoming) {
      const card = div({ className: 'campaign-panel__agreement-card' });
      card.append(
        span({ className: 'campaign-panel__agreement-name', text: agreementName(options.state, offer, options.playerFactionId) }),
        span({ className: 'campaign-panel__agreement-terms', text: AGREEMENT_TERMS[offer.kind] }),
      );
      const controls = div({ className: 'campaign-panel__agreement-controls' });
      const responses: Array<[string, boolean]> = [['Accept', true], ['Decline', false]];
      for (const [label, accept] of responses) {
        const action = button({ className: 'campaign-panel__button', text: label }) as HTMLButtonElement;
        action.disabled = Boolean(options.busy);
        action.addEventListener('click', () => callbacks.onAgreementRespond?.(offer.id, accept));
        controls.appendChild(action);
      }
      card.appendChild(controls);
      section.appendChild(card);
    }
  }

  if (active.length) {
    section.appendChild(span({ className: 'campaign-panel__subheading', text: 'Active terms' }));
    for (const agreement of active) {
      const card = div({ className: 'campaign-panel__agreement-card campaign-panel__agreement-card--active' });
      card.append(
        span({ className: 'campaign-panel__agreement-name', text: agreementName(options.state, agreement, options.playerFactionId) }),
        span({ className: 'campaign-panel__agreement-terms', text: `${AGREEMENT_TERMS[agreement.kind]} Expires after turn ${agreement.endTurn}.` }),
      );
      section.appendChild(card);
    }
  }

  if (outgoing.length) section.appendChild(span({ className: 'campaign-panel__subheading', text: 'Outgoing offers' }));
  for (const offer of outgoing) {
    section.appendChild(div({ className: 'campaign-panel__agreement-card', text: `${agreementName(options.state, offer, options.playerFactionId)} · Awaiting response` }));
  }

  if (player) {
    const targets = Object.values(options.state.factions).filter((faction) => faction.id !== player.id);
    const target = targets[0];
    const targetSelect = makeSelect('campaign-panel__select', targets.map((faction) => ({ value: faction.id, label: faction.name })), target?.id ?? '', Boolean(options.busy));
    const availableKinds = AGREEMENT_KINDS.filter((kind) => !GOVERNMENT_TO_LAB_KINDS.includes(kind) || (player.type === 'government' && target?.type === 'lab'));
    const kindSelect = makeSelect('campaign-panel__select', availableKinds.map((kind) => ({ value: kind, label: AGREEMENT_LABELS[kind] })), availableKinds[0] ?? '', Boolean(options.busy));
    const offerBtn = button({ className: 'campaign-panel__button campaign-panel__button--offer', text: 'Offer agreement' }) as HTMLButtonElement;
    offerBtn.disabled = Boolean(options.busy) || !target || !availableKinds.length;
    targetSelect.addEventListener('change', () => {
      const selectedTarget = options.state.factions[targetSelect.value];
      if (GOVERNMENT_TO_LAB_KINDS.includes(kindSelect.value as AgreementKind) && selectedTarget?.type !== 'lab') {
        kindSelect.value = availableKinds.find((kind) => kind !== 'compute_access') ?? '';
      }
      offerBtn.disabled = Boolean(options.busy)
        || !targetSelect.value
        || !kindSelect.value
        || (kindSelect.value === 'compute_access' && selectedTarget?.type !== 'lab');
    });
    offerBtn.addEventListener('click', () => {
      if (targetSelect.value && kindSelect.value) callbacks.onAgreementOffer?.(targetSelect.value, kindSelect.value as AgreementKind);
    });
    const offerForm = div({ className: 'campaign-panel__offer-form' });
    offerForm.append(
      div({ className: 'campaign-panel__field', children: [span({ text: 'Counterparty' }), targetSelect] }),
      div({ className: 'campaign-panel__field', children: [span({ text: 'Agreement' }), kindSelect] }),
      offerBtn,
    );
    section.appendChild(offerForm);
  }
  return section;
};

const collapsibleSection = (label: string, content: HTMLElement): HTMLElement => {
  const details = el('details', { className: 'campaign-panel__secondary' });
  details.appendChild(el('summary', { className: 'campaign-panel__secondary-summary', text: label }));
  details.appendChild(content);
  return details;
};

export const renderCampaignPanel = (options: CampaignPanelOptions, callbacks: CampaignPanelCallbacks = {}): HTMLElement => {
  const faction = options.state.factions[options.playerFactionId];
  const root = div({ className: 'campaign-panel' });
  if (!faction) {
    root.appendChild(div({ className: 'campaign-panel__empty', text: 'Campaign controls unavailable until a faction is selected.' }));
    return root;
  }
  root.appendChild(renderOrders(options, callbacks, faction));
  root.appendChild(renderPosture(options, callbacks, faction));
  root.appendChild(collapsibleSection('Research and objectives', renderResearch(options, callbacks, faction)));
  root.appendChild(collapsibleSection('Operating position', renderEconomy(options, faction, callbacks.onWithdrawDeployment)));
  root.appendChild(collapsibleSection('Agreements', renderAgreements(options, callbacks)));
  const style = document.createElement('style');
  style.textContent = CAMPAIGN_PANEL_STYLES;
  root.appendChild(style);
  return root;
};

export const CAMPAIGN_PANEL_STYLES = `
.campaign-panel { display:flex; flex-direction:column; gap:10px; }
.campaign-panel__secondary { display:block; }
.campaign-panel__secondary-summary { list-style:none; cursor:pointer; border:1px solid var(--glass-border, var(--line)); background:var(--glass-bg, rgba(13,20,31,.86)); border-radius:10px; padding:10px 12px; color:var(--text, #e9f1fb); font:600 10px var(--mono, 'IBM Plex Mono', monospace); letter-spacing:.08em; text-transform:uppercase; }
.campaign-panel__secondary-summary::-webkit-details-marker { display:none; }
.campaign-panel__secondary-summary::before { content:'+'; display:inline-block; width:16px; color:var(--accent, #66aaff); }
.campaign-panel__secondary[open] > .campaign-panel__secondary-summary { border-radius:10px 10px 0 0; border-bottom-color:transparent; }
.campaign-panel__secondary[open] > .campaign-panel__secondary-summary::before { content:'−'; }
.campaign-panel__orders, .campaign-panel__posture, .campaign-panel__research, .campaign-panel__economy, .campaign-panel__agreements { border:1px solid var(--glass-border, var(--line)); background:var(--glass-bg, rgba(13,20,31,.86)); border-radius:12px; padding:12px; color:var(--text, #e9f1fb); }
.campaign-panel__secondary > .campaign-panel__research, .campaign-panel__secondary > .campaign-panel__economy, .campaign-panel__secondary > .campaign-panel__agreements { border-top-left-radius:0; border-top-right-radius:0; }
.campaign-panel__title-row { display:flex; align-items:baseline; justify-content:space-between; gap:8px; margin-bottom:9px; }
.campaign-panel__title { font:600 11px var(--mono, 'IBM Plex Mono', monospace); letter-spacing:.08em; text-transform:uppercase; }
.campaign-panel__title-detail { color:var(--muted, #98a8bc); font:10px var(--mono, 'IBM Plex Mono', monospace); }
.campaign-panel__plan-note { border-left:2px solid var(--accent, #66aaff); padding:7px 9px; color:var(--muted, #98a8bc); font-size:11px; line-height:1.4; margin-bottom:9px; }
.campaign-panel__plan-note--pending { border-color:#e4b25e; color:#e4c98d; }
.campaign-panel__order-cards { display:grid; gap:8px; }
.campaign-panel__order-card { border:1px solid var(--glass-border, var(--line)); border-radius:8px; padding:10px; background:rgba(255,255,255,.035); }
.campaign-panel__order-name { font:600 13px var(--display, sans-serif); margin-bottom:8px; }
.campaign-panel__order-meta, .campaign-panel__stats { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:6px; }
.campaign-panel__order-meta .campaign-panel__stat:last-child { grid-column:1 / -1; }
.campaign-panel__stat { display:flex; flex-direction:column; gap:2px; min-width:0; }
.campaign-panel__stat-label, .campaign-panel__field > span, .campaign-panel__subheading { color:var(--muted, #98a8bc); font:9px var(--mono, 'IBM Plex Mono', monospace); letter-spacing:.06em; text-transform:uppercase; }
.campaign-panel__stat-value { font-size:11px; line-height:1.3; overflow-wrap:anywhere; }
.campaign-panel__resolution-preview { margin-top:9px; border-top:1px solid var(--glass-border, var(--line)); padding-top:7px; }
.campaign-panel__resolution-preview > summary { color:var(--muted, #98a8bc); cursor:pointer; font-size:10px; }
.campaign-panel__order-controls, .campaign-panel__offer-form { display:grid; gap:7px; margin-top:8px; }
.campaign-panel__field { display:grid; gap:4px; }
.campaign-panel__select { width:100%; border:1px solid var(--glass-border, var(--line)); border-radius:6px; background:rgba(7,12,20,.9); color:var(--text, #e9f1fb); padding:7px 8px; font:11px var(--body, sans-serif); }
.campaign-panel__select:disabled, .campaign-panel__button:disabled { opacity:.45; cursor:not-allowed; }
.campaign-panel__meter { height:5px; border-radius:99px; overflow:hidden; background:rgba(255,255,255,.1); margin:7px 0 10px; }
.campaign-panel__meter-fill { height:100%; background:var(--accent, #66aaff); }
.campaign-panel__milestone { color:var(--muted, #98a8bc); font-size:11px; }
.campaign-panel__research-plan { margin-top:8px; color:var(--muted, #98a8bc); font-size:10px; line-height:1.45; }
.campaign-panel__research-plan--empty { color:var(--text-3, #8292a6); }
.campaign-panel__safety { margin-top:9px; padding:7px 8px; border-radius:6px; font:10px var(--mono, 'IBM Plex Mono', monospace); color:#9fd9ba; background:rgba(90,190,137,.1); }
.campaign-panel__safety--warning, .campaign-panel__safety--incident { color:#e6c487; background:rgba(225,164,65,.12); }
.campaign-panel__safety--crisis { color:#f08d87; background:rgba(220,76,76,.13); }
.campaign-panel__economy-note { margin-top:7px; color:var(--muted, #98a8bc); font-size:10px; line-height:1.4; }
.campaign-panel__economy-note--crisis { color:#f08d87; }
.campaign-panel__deployment { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:9px; font-size:11px; }
.campaign-panel__button { border:1px solid var(--glass-border, var(--line)); border-radius:6px; background:rgba(255,255,255,.06); color:var(--text, #e9f1fb); padding:7px 9px; cursor:pointer; font:10px var(--mono, 'IBM Plex Mono', monospace); }
.campaign-panel__button--offer { margin-top:2px; border-color:rgba(94,174,255,.5); }
.campaign-panel__button--quiet { white-space:nowrap; }
.campaign-panel__subheading { display:block; margin:10px 0 6px; }
.campaign-panel__agreement-card { display:grid; gap:5px; border:1px solid var(--glass-border, var(--line)); border-radius:7px; padding:8px; margin-top:6px; }
.campaign-panel__agreement-card--active { border-color:rgba(86,207,151,.4); }
.campaign-panel__agreement-name { font-size:11px; font-weight:600; }
.campaign-panel__agreement-terms { color:var(--muted, #98a8bc); font-size:10px; line-height:1.4; }
.campaign-panel__agreement-controls { display:flex; gap:6px; }
.posture__row { display:grid; grid-template-columns:minmax(0,92px) minmax(0,1fr) 38px; align-items:center; gap:8px; margin-top:6px; }
.posture__label { color:var(--muted, #98a8bc); font:9px var(--mono, 'IBM Plex Mono', monospace); letter-spacing:.06em; text-transform:uppercase; }
.posture__value { text-align:right; font:11px var(--mono, 'IBM Plex Mono', monospace); }
.posture__slider { width:100%; accent-color:var(--accent, #66aaff); }
.posture__headroom { color:var(--muted, #98a8bc); font:10px var(--mono, 'IBM Plex Mono', monospace); margin-bottom:2px; }
.campaign-panel__track { border-top:1px solid var(--glass-border, var(--line)); margin-top:10px; padding-top:10px; }
`;
