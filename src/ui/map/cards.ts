/**
 * cards.ts: DOM builders for the map's faction inspector, asset and region
 * cards, and hover tooltips. Content comes from `intel.ts`; nothing here
 * reads game state.
 */
import { AGREEMENT_LABELS, type AgreementKind } from '../../core/campaign.js';
import { factionSigil, getFactionIdentity } from '../factionIdentity.js';
import { icon as svgIcon } from '../icons.js';
import { alignmentRgb } from './geography.js';
import { assetGlyphSvg, type AssetKind } from './glyphs.js';
import { MAX_GENERATION, quartersLeft, type AgreementFact, type FactionFacts, type MapCard } from './intel.js';

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const row = (label: string, value: string, note?: string): HTMLElement => {
  const r = make('div', 'world-map__dossier-stat');
  r.append(make('span', 'world-map__dossier-stat-label', label));
  const v = make('span', 'world-map__dossier-stat-value', value);
  if (note) v.append(make('span', 'world-map__dossier-stat-note', ` ${note}`));
  r.append(v);
  return r;
};

const section = (title: string, className = ''): HTMLElement => {
  const s = make('section', `world-map__dossier-section ${className}`.trim());
  s.append(make('div', 'world-map__dossier-section-title', title));
  return s;
};

const button = (className: string, label: string, onClick: () => void): HTMLButtonElement => {
  const b = make('button', className, label);
  b.type = 'button';
  b.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  return b;
};

const closeButton = (label: string, onClose: () => void): HTMLButtonElement => {
  const b = make('button', 'world-map__dossier-close');
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.innerHTML = svgIcon('x');
  b.addEventListener('click', (event) => {
    event.stopPropagation();
    onClose();
  });
  return b;
};

// ---------------------------------------------------------------------------
// Faction inspector
// ---------------------------------------------------------------------------

export interface InspectorOptions {
  facts: FactionFacts;
  color: string;
  actionsEnabled: boolean;
  targetActions: Array<{ id: string; name: string }>;
  /** Active agreements of the whole player faction, shown on the self summary. */
  ownAgreements: AgreementFact[];
  /** Pair focus from clicking an arc: the other side and the latest message between them, if any. */
  pair: { aName: string; bName: string; tension: number; latest: string | null; extraMessage: { id: string; name: string } | null } | null;
  onClose: () => void;
  onMessage?: (factionId: string) => void;
  onTarget: (actionId: string, factionId: string) => void;
  onOffer?: (kind: AgreementKind, factionId: string) => void;
}

const agreementRow = (a: AgreementFact): HTMLElement => {
  const r = make('div', 'world-map__agreement');
  r.title = a.terms;
  r.append(make('span', 'world-map__agreement-name', a.label), make('span', 'world-map__agreement-left', quartersLeft(a.quartersLeft)));
  return r;
};

export const buildInspector = (options: InspectorOptions): HTMLElement => {
  const { facts, color } = options;
  const identity = getFactionIdentity(facts.id);
  const root = make('aside', 'world-map__dossier world-map__dossier--hud world-map__inspector');
  root.dataset.factionId = facts.id;
  root.style.setProperty('--fc', color);
  root.setAttribute('aria-label', `${facts.name} inspector`);
  // Hidden until docked so it never flashes over its own marker
  root.style.visibility = 'hidden';

  const header = make('div', 'world-map__dossier-header');
  const sigil = make('span', 'world-map__dossier-sigil');
  sigil.innerHTML = factionSigil(facts.id, 22);
  const titles = make('div', 'world-map__dossier-titles');
  titles.append(make('div', 'world-map__dossier-title', facts.name));
  titles.append(make('div', 'world-map__dossier-subtitle', facts.isPlayer ? `${identity.kindLabel} · you` : identity.kindLabel));
  header.append(sigil, titles, closeButton('Close inspector', options.onClose));
  root.append(header);

  const body = make('div', 'world-map__dossier-body');
  root.append(body);

  // What you know
  const know = section(facts.isPlayer ? 'Your position' : 'What you know', 'world-map__dossier-stats');
  for (const fact of facts.know) {
    if (facts.isPlayer && (fact.label === 'Research goal' || fact.label === 'Deployment') && fact.value === 'Unknown') continue;
    know.append(row(fact.label, fact.value));
  }
  know.append(row('Intel', facts.intelSource, `· ${facts.intelAge}`));
  body.append(know);

  // Generation and launch risk (labs only)
  if (facts.generation !== null && facts.launchRisk) {
    const launch = section('Generation and launch risk');
    launch.append(row('Generation', `${facts.generation} of ${MAX_GENERATION}`));
    launch.append(
      row(
        'Launch risk',
        facts.launchRisk.text,
        facts.launchRisk.known ? `· ${facts.launchRisk.source}` : '· no fresh intel',
      ),
    );
    body.append(launch);
  }

  // Living layer
  const { live } = facts;
  if (live.trainingRun || live.deploymentIn !== null) {
    const status = section('Under way');
    if (live.trainingRun) {
      const left = live.trainingRun.turnsLeft;
      status.append(row('Training run', left === null ? 'In progress' : left === 0 ? 'Finishing' : `${left} ${left === 1 ? 'quarter' : 'quarters'} left`));
    }
    if (live.deploymentIn !== null) {
      status.append(row('Launch window', live.deploymentIn === 0 ? 'Opens now' : `Opens in ${live.deploymentIn} ${live.deploymentIn === 1 ? 'quarter' : 'quarters'}`));
    }
    body.append(status);
  }

  if (facts.isPlayer) {
    const agreements = section('Active agreements');
    if (options.ownAgreements.length) options.ownAgreements.forEach((a) => agreements.append(agreementRow(a)));
    else agreements.append(make('div', 'world-map__dossier-empty', 'None in force.'));
    body.append(agreements);
    body.append(make('div', 'world-map__dossier-hint', 'Select a rival on the map to message them, target them or offer an agreement.'));
    return root;
  }

  // Relationship
  if (facts.relationship) {
    const rel = section('Your relationship');
    rel.append(row('Tension', String(Math.round(facts.relationship.tension)), `· ${facts.relationship.tensionWord.toLowerCase()}`));
    rel.append(row('Bilateral trust', facts.relationship.trustBand, `· ${Math.round(facts.relationship.trust)}`));
    if (facts.relationship.agreements.length) facts.relationship.agreements.forEach((a) => rel.append(agreementRow(a)));
    else rel.append(row('Agreements', 'None in force'));
    body.append(rel);
  }

  // Pair focus from an arc click
  if (options.pair) {
    const pair = section(`${options.pair.aName} and ${options.pair.bName}`, 'world-map__dossier-pair');
    pair.append(row('Tension', String(Math.round(options.pair.tension)), `· ${options.pair.tension < 15 ? 'calm' : options.pair.tension < 35 ? 'wary' : options.pair.tension < 60 ? 'tense' : 'hostile'}`));
    if (options.pair.latest) pair.append(make('div', 'world-map__dossier-quote', options.pair.latest));
    const extra = options.pair.extraMessage;
    if (extra && options.onMessage && options.actionsEnabled) {
      const onMessage = options.onMessage;
      const b = button('world-map__dossier-action-btn world-map__dossier-action-btn--chat', `Message ${extra.name}`, () => onMessage(extra.id));
      b.dataset.actionId = 'message-other';
      pair.append(b);
    }
    body.append(pair);
  }

  // Actions
  if (options.actionsEnabled) {
    const actions = make('div', 'world-map__dossier-actions');
    actions.append(make('div', 'world-map__dossier-actions-title', 'Actions'));
    const buttons = make('div', 'world-map__dossier-action-row');
    if (options.onMessage) {
      const onMessage = options.onMessage;
      const b = button('world-map__dossier-action-btn world-map__dossier-action-btn--chat', 'Message', () => onMessage(facts.id));
      b.dataset.actionId = 'message';
      buttons.append(b);
    }
    for (const action of options.targetActions) {
      const b = button('world-map__dossier-action-btn', action.name, () => options.onTarget(action.id, facts.id));
      b.dataset.actionId = action.id;
      buttons.append(b);
    }
    actions.append(buttons);

    if (options.onOffer || facts.offers.length) {
      const offerTitle = make('div', 'world-map__dossier-actions-subtitle', 'Offer agreement');
      actions.append(offerTitle);
      if (facts.offers.length && options.onOffer) {
        const onOffer = options.onOffer;
        const list = make('div', 'world-map__dossier-offer-list');
        for (const kind of facts.offers) {
          const b = button('world-map__dossier-action-btn world-map__dossier-action-btn--offer', AGREEMENT_LABELS[kind], () => onOffer(kind, facts.id));
          b.dataset.agreementKind = kind;
          list.append(b);
        }
        actions.append(list);
      } else {
        actions.append(make('div', 'world-map__dossier-empty', 'Nothing can be offered to them right now.'));
      }
    }
    root.append(actions);
  }
  return root;
};

// ---------------------------------------------------------------------------
// Asset and region cards
// ---------------------------------------------------------------------------

export interface CardOptions {
  card: MapCard;
  color: string;
  actionsEnabled: boolean;
  onClose: () => void;
  onOrder: (text: string) => void;
  /** Tracked regions: open this contact in the Talk tab. */
  onTalk?: (contactId: string) => void;
  /** Tracked regions: open Orders with the composer seeded with this opening. */
  onOrdersAbout?: (seed: string) => void;
}

export const buildCard = (options: CardOptions): HTMLElement => {
  const { card, color } = options;
  const root = make('aside', `world-map__card world-map__dossier--hud world-map__card--${card.kind}`);
  root.dataset.cardKind = card.kind;
  root.dataset.cardId = card.id;
  root.style.setProperty('--fc', color);
  root.setAttribute('aria-label', `${card.title}, ${card.subtitle}`);
  root.style.visibility = 'hidden';

  const header = make('div', 'world-map__dossier-header');
  const glyph = make('span', 'world-map__dossier-sigil world-map__dossier-sigil--glyph');
  if (card.kind === 'asset' && card.ownerId) {
    const kind = card.subtitle.split(' · ')[0].toLowerCase();
    glyph.innerHTML = assetGlyphSvg((['compute', 'chips', 'market', 'fab', 'lithography'].includes(kind) ? kind : 'compute') as AssetKind);
  } else {
    glyph.innerHTML = svgIcon('globe');
  }
  const titles = make('div', 'world-map__dossier-titles');
  titles.append(make('div', 'world-map__dossier-title', card.title), make('div', 'world-map__dossier-subtitle', card.subtitle));
  header.append(glyph, titles, closeButton('Close card', options.onClose));
  root.append(header);

  const body = make('div', 'world-map__dossier-body');
  const facts = make('section', 'world-map__dossier-section world-map__dossier-stats');
  facts.append(row(card.kind === 'asset' ? 'Controlled by' : 'Alignment', card.control));
  if (card.alignment !== null) {
    const [r, g, b] = alignmentRgb(card.alignment);
    const meter = make('div', 'world-map__alignment');
    meter.setAttribute('aria-hidden', 'true');
    const pin = make('span', 'world-map__alignment-pin');
    pin.style.left = `${50 + Math.max(-100, Math.min(100, card.alignment)) / 2}%`;
    pin.style.background = `rgb(${r}, ${g}, ${b})`;
    const blocs = card.region?.blocs ?? { low: 'PRC', high: 'US' };
    meter.append(make('span', 'world-map__alignment-end', blocs.low), make('span', 'world-map__alignment-track'), make('span', 'world-map__alignment-end', blocs.high));
    meter.querySelector('.world-map__alignment-track')?.append(pin);
    facts.append(meter);
  }
  body.append(facts);

  const gives = section('What it gives');
  gives.append(make('div', 'world-map__dossier-copy', card.gives));
  if (card.note) gives.append(make('div', 'world-map__dossier-copy world-map__dossier-copy--muted', card.note));
  body.append(gives);

  if (card.region) {
    const wants = section('What they want', 'world-map__region-wants');
    wants.append(make('div', 'world-map__dossier-copy', card.region.wants));
    body.append(wants);
    if (card.region.recent) {
      const recent = section('Latest here', 'world-map__region-recent');
      recent.append(make('div', 'world-map__dossier-copy', card.region.recent));
      body.append(recent);
    }
  }
  root.append(body);

  if (options.actionsEnabled && card.region) {
    const { talk, orders } = card.region;
    const actions = make('div', 'world-map__dossier-actions');
    const list = make('div', 'world-map__dossier-offer-list');
    if (options.onTalk) {
      const onTalk = options.onTalk;
      const b = button('world-map__dossier-action-btn world-map__dossier-action-btn--chat world-map__dossier-action-btn--region-talk', talk.label, () => onTalk(talk.contactId));
      b.dataset.regionAction = 'talk';
      list.append(b);
    }
    if (options.onOrdersAbout) {
      const onOrdersAbout = options.onOrdersAbout;
      const b = button('world-map__dossier-action-btn world-map__dossier-action-btn--region-orders', orders.label, () => onOrdersAbout(orders.seed));
      b.dataset.regionAction = 'orders';
      list.append(b);
    }
    actions.append(list);
    root.append(actions);
  } else if (options.actionsEnabled && card.orders.length) {
    const actions = make('div', 'world-map__dossier-actions');
    actions.append(make('div', 'world-map__dossier-actions-title', 'Suggested orders'));
    const list = make('div', 'world-map__dossier-offer-list');
    card.orders.forEach((text, index) => {
      const b = button('world-map__dossier-action-btn world-map__dossier-action-btn--order', text, () => options.onOrder(text));
      b.dataset.orderIndex = String(index);
      list.append(b);
    });
    actions.append(list);
    root.append(actions);
  }
  return root;
};

// ---------------------------------------------------------------------------
// Tooltips
// ---------------------------------------------------------------------------

export interface TooltipContent {
  title: string;
  /** Muted line under the title. */
  kind?: string;
  lines: string[];
  color?: string;
}

const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

export const factionTooltip = (facts: FactionFacts, color: string): TooltipContent => {
  const identity = getFactionIdentity(facts.id);
  const lines: string[] = [];
  const get = (label: string): string => facts.know.find((f) => f.label === label)?.value ?? '';
  if (facts.isPlayer) {
    lines.push(`Capability ${get('Capability')}`, `Assurance ${get('Assurance')}`);
  } else {
    lines.push(`Capability ${get('Capability')} · ${facts.intelSource.toLowerCase()}`);
    if (facts.relationship) lines.push(`Tension with you ${Math.round(facts.relationship.tension)} · ${facts.relationship.tensionWord.toLowerCase()}`);
  }
  if (facts.live.deploymentIn !== null) lines.push(`Launch window in ${facts.live.deploymentIn}Q`);
  else if (facts.live.trainingRun) lines.push('Training run under way');
  else if (facts.generation !== null) lines.push(`Generation ${facts.generation} of ${MAX_GENERATION}`);
  return { title: facts.name, kind: facts.isPlayer ? `${identity.kindLabel} · you` : identity.kindLabel, lines: lines.slice(0, 3), color };
};

export const cardTooltip = (card: MapCard, color: string): TooltipContent => {
  const lines = [card.kind === 'asset' ? `Controlled by ${card.control}` : card.control, clip(card.gives.split('. ')[0].replace(/\.$/, ''), 86)];
  return { title: card.title, kind: card.subtitle, lines, color };
};

export const arcTooltip = (
  kind: 'comms' | 'tension' | 'alliance',
  names: [string, string],
  detail: { tension?: number; message?: string; intent?: string; agreement?: string },
): TooltipContent => {
  const title = `${names[0]} and ${names[1]}`;
  if (kind === 'comms') {
    const lines = [detail.intent ?? 'Diplomatic message'];
    if (detail.message) lines.push(`“${clip(detail.message, 120)}”`);
    return { title, kind: 'Diplomatic traffic', lines, color: '#5fd4ff' };
  }
  if (kind === 'alliance') {
    return { title, kind: 'Alliance', lines: [detail.agreement ?? 'Aligned on safety and compute'], color: '#39e69a' };
  }
  const t = Math.round(detail.tension ?? 0);
  return {
    title,
    kind: 'Tension',
    lines: [`Tension ${t} · ${t < 15 ? 'calm' : t < 35 ? 'wary' : t < 60 ? 'tense' : 'hostile'}`],
    color: '#ff6b5e',
  };
};

export const fillTooltip = (el: HTMLElement, content: TooltipContent): void => {
  el.replaceChildren();
  el.style.setProperty('--fc', content.color ?? '#5fd4ff');
  el.append(make('div', 'world-map__tooltip-title', content.title));
  if (content.kind) el.append(make('div', 'world-map__tooltip-kind', content.kind));
  for (const line of content.lines) el.append(make('div', 'world-map__tooltip-line', line));
};
