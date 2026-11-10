import '../styles/hud.css';
import { icon } from '../icons.js';
import { factionSigil } from '../factionIdentity.js';
import { deltaTone, formatBandPercent, formatDelta, formatIncome, type DeltaTone } from '../hud/format.js';
import type { HudMetrics, ResourceModel } from '../hud/adapter.js';

interface Tile {
  id: string;
  label: string;
  iconName: string;
  value: string;
  sub?: string;
  subWarn?: boolean;
  delta: { text: string; direction: 'up' | 'down' | 'flat'; tone: DeltaTone } | null;
  meter?: number;
  tone?: 'warn' | 'danger' | 'ok';
  priority: 1 | 2;
  tip: string;
}

const round = (value: number): string => String(Math.round(value));

const delta = (now: number, before: number | undefined, digits = 0, higherIsBetter = true, suffix = ''): Tile['delta'] => {
  if (before === undefined) return null;
  const f = formatDelta(now - before, digits, suffix);
  return f ? { ...f, tone: deltaTone(f.direction, higherIsBetter) } : null;
};

const riskTone = (mid: number): Tile['tone'] => (mid >= 50 ? 'danger' : mid >= 25 ? 'warn' : 'ok');

export function buildTiles(model: ResourceModel, previous: HudMetrics | null): Tile[] {
  const gov = model.kind === 'government';
  const eco = model.economy;
  const m = previous ?? undefined;
  const runwayWarn = eco.netIncome < 0;
  const runwayText = eco.runway === null ? '' : eco.runway === 0 ? ' Capital runs out next quarter.' : ` At this rate it lasts ${eco.runway} more quarter${eco.runway === 1 ? '' : 's'}.`;

  const capitalSub = runwayWarn
    ? `${formatIncome(eco.netIncome)}${eco.runway !== null ? ` ${eco.runway}q left` : ''}`
    : formatIncome(eco.netIncome);

  const tiles: Tile[] = [
    {
      id: 'capital',
      label: 'Capital',
      iconName: 'chart',
      value: round(eco.capital),
      sub: capitalSub,
      subWarn: runwayWarn,
      tone: runwayWarn && (eco.runway ?? 99) <= 4 ? 'danger' : undefined,
      delta: delta(eco.capital, m?.capital),
      priority: 1,
      tip: `Money you can spend. Income arrives each quarter and upkeep for compute, products and security comes out of it. Net ${formatIncome(eco.netIncome)}.${runwayWarn ? runwayText : ''}`,
    },
    {
      id: 'compute',
      label: 'Compute',
      iconName: 'zap',
      value: round(eco.computeFree),
      sub: eco.computeLocked > 0 ? `${round(eco.computeLocked)} locked` : `of ${round(eco.computeTotal)}`,
      delta: delta(eco.computeFree, m?.computeFree),
      priority: 1,
      tip: `Computing power available each quarter. Research, products and training runs all draw on it; ${eco.computeLocked > 0 ? `${round(eco.computeLocked)} is locked in a training run until it ends` : 'compute locked in a training run is unavailable until the run ends'}. New data centres and leases raise it; upkeep and export controls lower it.`,
    },
    {
      id: 'capability',
      label: gov ? 'Program' : 'Capability',
      iconName: 'brain',
      value: model.capability.complete ? 'Gen 4' : `Gen ${model.capability.generation}`,
      meter: model.capability.complete ? 1 : model.capability.progress,
      delta: delta(model.capability.pct, m?.capabilityPct, 0, true, '%'),
      priority: 1,
      tip: gov
        ? `Your national program: generation ${model.capability.generation} of 4 (next: ${model.capability.nextLabel}). It advances as the research behind each milestone completes.`
        : `How far your frontier system has come: generation ${model.capability.generation} of 4 (next: ${model.capability.nextLabel}). A generation ships when its whole research chain is done; the bar shows progress toward the next.`,
    },
    {
      id: 'risk',
      label: model.risk.kind === 'rival' ? 'Rival risk' : 'Launch risk',
      iconName: 'flame',
      value: model.risk.band ? formatBandPercent(model.risk.band) : 'No intel',
      sub: model.risk.kind === 'rival' ? (model.risk.ownerName ?? undefined) : undefined,
      tone: model.risk.band ? riskTone(((model.risk.band.low + model.risk.band.high) / 2) * 100) : undefined,
      delta: model.metrics.riskMid === null ? null : delta(model.metrics.riskMid, m?.riskMid ?? undefined, 0, false),
      priority: 1,
      tip: model.risk.kind === 'own'
        ? 'Estimated chance that launching AGI now fails catastrophically, shown as a range because the true figure is uncertain. It falls as assurance rises and rises when global safety is weak.'
        : model.risk.kind === 'rival'
          ? `The most dangerous launch-risk range you can currently see, held by ${model.risk.ownerName}. Inspection or espionage reveals it; without intel a rival's risk is hidden.`
          : 'You have no fresh intelligence on any lab\'s launch risk. Inspections and espionage reveal each lab\'s range.',
    },
    {
      id: 'trust',
      label: 'Trust',
      iconName: 'handshake',
      value: round(model.trust),
      delta: delta(model.trust, m?.trust),
      priority: 2,
      tip: gov
        ? 'How far the public and partners believe you govern responsibly. It rises with visible oversight and falls with incidents.'
        : 'How far the public, partners and regulators believe you act responsibly. It rises with safe conduct and published work, and falls with incidents and reckless launches.',
    },
    {
      id: 'influence',
      label: 'Influence',
      iconName: 'globe',
      value: round(model.influence),
      delta: delta(model.influence, m?.influence),
      priority: 2,
      tip: 'Political weight with governments and partners. Diplomacy, agreements and licensing spend it; standing and treaties build it.',
    },
    {
      id: 'assurance',
      label: gov ? 'Oversight' : 'Assurance',
      iconName: 'shieldCheck',
      value: round(model.assurance),
      meter: Math.max(0, Math.min(1, model.assurance / 100)),
      delta: delta(model.assurance, m?.assurance),
      priority: 2,
      tip: gov
        ? 'How well your oversight institutions can check what labs build. Oversight research and mandates raise it.'
        : 'How well your current frontier system has been validated. Every new generation partly resets it. Safety research and evaluations raise it, and it sets your launch risk.',
    },
  ];
  return tiles;
}

const tileHtml = (tile: Tile): string => {
  const d = tile.delta;
  const deltaHtml = d
    ? `<span class="hud-tile__delta is-${d.direction} is-${d.tone}" aria-label="${d.direction === 'flat' ? 'unchanged' : d.direction === 'up' ? 'up' : 'down'} ${d.text} since last quarter">${d.text}</span>`
    : '';
  const sub = tile.sub ? `<span class="hud-tile__sub${tile.subWarn ? ' is-warn' : ''}">${tile.sub}</span>` : '';
  const meter = tile.meter !== undefined ? `<span class="hud-tile__meter"><span style="width:${Math.round(tile.meter * 100)}%"></span></span>` : '';
  return (
    `<div class="hud-tile${tile.tone ? ` is-${tile.tone}` : ''}" tabindex="0" role="group" data-metric="${tile.id}" data-priority="${tile.priority}" data-tip="${tile.tip.replace(/"/g, '&quot;')}" aria-label="${tile.label}: ${tile.value}. ${tile.tip.replace(/"/g, '&quot;')}">` +
    `<span class="hud-tile__label">${icon(tile.iconName)}${tile.label}</span>` +
    `<span class="hud-tile__row"><span class="hud-tile__value">${tile.value}</span>${deltaHtml}${sub}</span>` +
    meter +
    `</div>`
  );
};

let moreOpen = false;

/** Render the player's identity and resource tiles into the top bar. */
export function renderResourceBar(model: ResourceModel, previous: HudMetrics | null): void {
  const identity = document.getElementById('hudIdentity');
  if (identity) {
    identity.style.setProperty('--fc', model.color);
    identity.innerHTML =
      `<span class="hud-faction__sigil">${factionSigil(model.factionId, 20)}</span>` +
      `<span class="hud-faction__text"><span class="hud-faction__name">${model.name}</span>` +
      `<span class="hud-faction__kind">${model.kind === 'lab' ? 'Laboratory' : 'Government'}</span></span>`;
  }
  const bar = document.getElementById('resourceBar');
  if (!bar) return;
  const tiles = buildTiles(model, previous);
  const hidden = tiles.filter((t) => t.priority === 2).length;
  bar.classList.toggle('resource-bar--open', moreOpen);
  bar.innerHTML =
    tiles.map(tileHtml).join('') +
    `<button type="button" class="hud-more" aria-expanded="${moreOpen}" aria-controls="resourceBar" data-hud-more>` +
    `<span class="hud-more__label">${moreOpen ? 'Less' : `+${hidden}`}</span></button>`;
  if (!bar.dataset.bound) {
    bar.dataset.bound = '1';
    bar.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest('[data-hud-more]');
      if (!button) return;
      moreOpen = !moreOpen;
      bar.classList.toggle('resource-bar--open', moreOpen);
      button.setAttribute('aria-expanded', String(moreOpen));
      const label = button.querySelector('.hud-more__label');
      if (label) label.textContent = moreOpen ? 'Less' : `+${bar.querySelectorAll('.hud-tile[data-priority="2"]').length}`;
    });
  }
}
