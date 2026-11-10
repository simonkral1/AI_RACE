/** Small DOM helpers shared by the rail tabs. */
import { div, el, span } from '../components/base.js';
import { icon } from '../icons.js';
import { factionSigil, getFactionIdentity } from '../factionIdentity.js';
import { ADVISOR_ID } from './railState.js';

/** An icon from icons.ts as an element. */
export const iconSpan = (name: string, className = 'rail-icon'): HTMLElement => {
  const node = span({ className });
  node.innerHTML = icon(name);
  return node;
};

/** Three pulsing dots. `label` is read by screen readers. */
export const typingDots = (label: string): HTMLElement => {
  const node = div({ className: 'rail-typing', attrs: { role: 'status', 'aria-label': label } });
  for (let i = 0; i < 3; i += 1) node.appendChild(span({ className: 'rail-typing__dot' }));
  return node;
};

/** Round avatar: a faction sigil tinted with its colour, or the analyst icon. */
export const avatar = (contactId: string, size = 28): HTMLElement => {
  const node = span({ className: `rail-avatar${contactId === ADVISOR_ID ? ' rail-avatar--advisor' : ''}` });
  node.style.setProperty('--avatar-size', `${size}px`);
  if (contactId === ADVISOR_ID) {
    node.innerHTML = icon('compass');
  } else {
    node.style.setProperty('--fc', getFactionIdentity(contactId).color);
    node.innerHTML = factionSigil(contactId, Math.round(size * 0.62));
  }
  return node;
};

export const sectionTitle = (title: string, detail = ''): HTMLElement => {
  const row = div({ className: 'rail-section__head' });
  row.appendChild(el('h3', { className: 'rail-section__title', text: title }));
  if (detail) row.appendChild(span({ className: 'rail-section__detail', text: detail }));
  return row;
};

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export const round = (value: number): string => (Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '0');
