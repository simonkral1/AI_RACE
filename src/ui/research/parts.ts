/**
 * Shared pieces of the research screens: the option card and the confirmation dialog.
 * Used by the board, the advance prompt and the status widget.
 */

import { icon } from '../icons.js';
import { factionName, factionSigil } from '../factionIdentity.js';
import { div, el, span } from '../components/base.js';
import { pushKeyLayer } from './keys.js';
import { quartersText, type OptionView, type TrackStatus } from './viewModel.js';

export type CardVariant = 'board' | 'compact' | 'prompt';

export const tagFor = (o: OptionView): string => {
  if (o.state === 'owned') return o.kind === 'fork' ? 'Chosen' : 'Done';
  if (o.state === 'building') return o.kind === 'fork' ? 'Chosen, building' : 'Building';
  if (o.state === 'closed') return 'Closed';
  if (o.state === 'locked') return 'Locked';
  return o.busyWith ? 'Track busy' : 'Available now';
};

const shortQuarters = (n: number | null): string => (n === null ? 'no income' : n <= 1 ? '1 qtr' : `${n} qtrs`);

/** Right-hand label of a card header: what matters most about its state. */
const metaFor = (o: OptionView): string => {
  if (o.state === 'owned' || o.state === 'building' || o.state === 'closed') return tagFor(o);
  if (o.state === 'locked') return `${o.cost} RP`;
  return o.busyWith ? `${o.cost} RP` : `${o.cost} RP, ${shortQuarters(o.eta)}`;
};

/** One sentence about cost and timing, for places with room (prompt, confirmation). */
export const costLine = (o: OptionView): string => {
  switch (o.state) {
    case 'owned': return 'Done';
    case 'building': return `${o.cost} RP, building now`;
    case 'closed': return `Closed: you took ${o.closedBy ?? 'another option'}`;
    case 'locked': return `${o.cost} RP. ${o.lockedReason ?? 'Locked'}`;
    default:
      if (o.busyWith) return `${o.cost} RP. Track busy with ${o.busyWith}`;
      return `${o.cost} RP, ${quartersText(o.eta)}`;
  }
};

export interface CardOptions {
  variant?: CardVariant;
  /** Show which rivals took this option. */
  rivals?: boolean;
  /** Repeat the lock reason on the card (fork options skip it: the fork header says it once). */
  reason?: boolean;
  onActivate?: (o: OptionView) => void;
}

/** One option as a card: name, state, what you get, what it costs you, cost and ETA, numbers. */
export function optionCard(o: OptionView, options: CardOptions = {}): HTMLButtonElement {
  const variant = options.variant ?? 'board';
  const card = el('button', {
    className: `rb-opt rb-opt--${o.state} rb-opt--${variant} rb-opt--${o.kind}${o.canChoose ? ' is-choosable' : ''}`,
    dataset: { betId: o.id, state: o.state, kind: o.kind },
    attrs: { type: 'button', 'aria-disabled': String(!o.canChoose && !o.taken) },
  });

  const head = span({ className: 'rb-opt__head' });
  head.append(span({ className: 'rb-opt__name', text: o.name }));
  const meta = span({ className: 'rb-opt__meta' });
  if (o.state === 'locked') meta.insertAdjacentHTML('beforeend', icon('lock'));
  else if (o.state === 'closed') meta.insertAdjacentHTML('beforeend', icon('x'));
  else if (o.state === 'owned') meta.insertAdjacentHTML('beforeend', icon('check'));
  meta.append(document.createTextNode(metaFor(o)));
  head.append(meta);
  card.append(head);

  const get = span({ className: 'rb-opt__row' });
  get.append(span({ className: 'rb-opt__label', text: 'You get' }), span({ className: 'rb-opt__text', text: o.summary }));
  card.append(get);

  if (o.kind !== 'milestone' && (o.tradeoff || variant !== 'compact')) {
    const lose = span({ className: 'rb-opt__row rb-opt__row--cost' });
    lose.append(
      span({ className: 'rb-opt__label', text: 'It costs you' }),
      span({ className: 'rb-opt__text', text: o.tradeoff ?? 'Only the research cost.' }),
    );
    card.append(lose);
  }

  if (variant === 'prompt' && o.perks.length) {
    const nums = el('ul', { className: 'rb-opt__nums' });
    for (const line of o.perks) nums.append(el('li', { text: line }));
    card.append(nums);
  }

  if (variant === 'prompt') {
    card.append(span({ className: 'rb-opt__foot', text: costLine(o) }));
  } else if (options.reason !== false && (o.state === 'locked' || o.state === 'closed' || o.busyWith)) {
    const why = o.state === 'locked' ? o.lockedReason : o.state === 'closed' ? `Closed: you took ${o.closedBy}` : `Busy with ${o.busyWith}`;
    card.append(span({ className: 'rb-opt__foot', text: why ?? '' }));
  }

  if (options.rivals && o.rivals.length) {
    const row = span({ className: 'rb-opt__rivals' });
    row.append(span({ className: 'rb-opt__rivals-label', text: 'Rivals' }));
    for (const id of o.rivals) {
      const chip = span({ className: 'rb-rival', html: factionSigil(id, 14, { tint: true }) });
      chip.append(document.createTextNode(factionName(id)));
      row.append(chip);
    }
    card.append(row);
  }

  card.addEventListener('click', () => options.onActivate?.(o));
  return card;
}

export interface ConfirmContext {
  trackName: string;
  status: TrackStatus;
}

interface DialogLine {
  label: string;
  text: string;
  tone?: 'cost' | 'commit';
}

function openDialog(host: HTMLElement, opts: {
  title: string;
  lines: DialogLine[];
  numbers?: string[];
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const layer = div({ className: 'rb-confirm', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title } });
    const box = div({ className: 'rb-confirm__box' });
    box.append(el('h3', { className: 'rb-confirm__title', text: opts.title }));
    for (const line of opts.lines) {
      const row = div({ className: `rb-confirm__row${line.tone ? ` rb-confirm__row--${line.tone}` : ''}` });
      row.append(span({ className: 'rb-confirm__label', text: line.label }), span({ className: 'rb-confirm__text', text: line.text }));
      box.append(row);
    }
    if (opts.numbers?.length) {
      const nums = el('ul', { className: 'rb-confirm__nums', attrs: { 'aria-label': 'In numbers' } });
      for (const n of opts.numbers) nums.append(el('li', { text: n }));
      box.append(nums);
    }
    const actions = div({ className: 'rb-confirm__actions' });
    const cancel = el('button', { className: 'rb-btn', text: opts.cancelLabel, attrs: { type: 'button' }, dataset: { action: 'cancel' } });
    const ok = el('button', { className: `rb-btn rb-btn--primary${opts.danger ? ' rb-btn--danger' : ''}`, text: opts.confirmLabel, attrs: { type: 'button' }, dataset: { action: 'confirm' } });
    actions.append(cancel, ok);
    box.append(actions);
    layer.append(box);
    host.append(layer);

    let done = false;
    const finish = (value: boolean): void => {
      if (done) return;
      done = true;
      pop();
      layer.remove();
      resolve(value);
    };
    const pop = pushKeyLayer({
      onKey: (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          (document.activeElement === ok ? cancel : ok).focus();
        }
      },
    });
    cancel.addEventListener('click', () => finish(false));
    ok.addEventListener('click', () => finish(true));
    layer.addEventListener('click', (e) => {
      if (e.target === layer) finish(false);
    });
    ok.focus();
  });
}

/** States the commitment plainly and resolves true when the player confirms. */
export function confirmChoice(host: HTMLElement, o: OptionView, ctx: ConfirmContext): Promise<boolean> {
  const lines: DialogLine[] = [{ label: 'You get', text: o.summary }];
  if (o.kind !== 'milestone') lines.push({ label: 'It costs you', text: o.tradeoff ?? 'Only the research cost.', tone: 'cost' });
  lines.push({ label: 'Research', text: `${o.cost} RP from the ${ctx.trackName.toLowerCase()} pool, ${quartersText(o.eta)} at +${Math.round(ctx.status.income)} per quarter.` });
  lines.push({ label: 'Commitment', text: o.commitment, tone: 'commit' });
  return openDialog(host, {
    title: `Start ${o.name}?`,
    lines,
    numbers: o.perks,
    confirmLabel: o.kind === 'fork' ? `Commit to ${o.name}` : o.irreversible ? 'Start, permanently' : 'Start research',
    cancelLabel: 'Not now',
    danger: o.kind === 'fork' || o.irreversible,
  });
}

export function confirmCancel(host: HTMLElement, name: string, trackName: string): Promise<boolean> {
  return openDialog(host, {
    title: `Cancel ${name}?`,
    lines: [{ label: 'Effect', text: `Your ${trackName.toLowerCase()} track becomes free and you can choose something else.` }],
    confirmLabel: 'Cancel project',
    cancelLabel: 'Keep it',
  });
}

export const progressBar = (value: number, max: number): HTMLElement => {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0;
  const bar = div({ className: 'rb-bar', attrs: { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct } });
  const fill = div({ className: 'rb-bar__fill' });
  fill.style.width = `${pct}%`;
  bar.append(fill);
  return bar;
};
