/**
 * How an event looks: its category band (icon, colour, name) and, when the story is tied to a place or an
 * asset on the map, a location line. Pure helpers, no DOM.
 */
import { regionLabel } from '../../core/regions.js';
import type { EventCategory } from '../../data/eventsExpanded.js';
import type { EventDefinition, EventEffect } from '../../data/events.js';
import { humanLabel } from '../../core/effectFormatter.js';

export interface CategoryLook {
  label: string;
  /** Icon name in icons.ts. */
  icon: string;
  /** Hex colour of the band. */
  colour: string;
}

export const CATEGORY_LOOK: Record<EventCategory | 'general', CategoryLook> = {
  capability: { label: 'Capability', icon: 'zap', colour: '#e0705f' },
  safety: { label: 'Safety', icon: 'shield', colour: '#4db87e' },
  geopolitical: { label: 'Geopolitical', icon: 'globe', colour: '#4a9be0' },
  economic: { label: 'Economic', icon: 'chart', colour: '#e0a040' },
  lab_drama: { label: 'Lab drama', icon: 'users', colour: '#a77ad8' },
  general: { label: 'Event', icon: 'compass', colour: '#2fa8d0' },
};

export const categoryLook = (event: Pick<EventDefinition, 'category'>): CategoryLook =>
  CATEGORY_LOOK[event.category ?? 'general'] ?? CATEGORY_LOOK.general;

/** Places and assets an event can be about, matched in its title and text. */
const PLACES: Array<[RegExp, string]> = [
  [/\btaiwan\b|\btsmc\b/i, 'Taiwan, chip fabrication'],
  [/\bshanghai\b/i, 'Shanghai compute cluster'],
  [/\bvirginia\b/i, 'Virginia compute corridor'],
  [/\bnetherlands\b|\basml\b|lithograph/i, 'Netherlands, lithography'],
  [/\bgulf\b|\buae\b|\bsaudi\b/i, 'Gulf compute'],
  [/\bindia\b/i, 'India'],
  [/\beu\b|\beuropean\b|\bbrussels\b/i, 'European Union'],
  [/chip supply|semiconductor|export control/i, 'Advanced chip supply'],
  [/\bbeijing\b|\bchina\b|\bchinese\b/i, 'China'],
  [/\bsilicon valley\b|\bbay area\b/i, 'Bay Area'],
  [/\bwashington\b|\bcongress\b|\bwhite house\b/i, 'Washington'],
];

/** The place or asset an event is tied to, or null for an event that is about no particular place. */
export const eventLocation = (event: Pick<EventDefinition, 'title' | 'description'> & { assetId?: string }): string | null => {
  // Region events carry the asset they concern; everything else is inferred from the text.
  if (event.assetId) return regionLabel(event.assetId);
  const text = `${event.title}. ${event.description}`;
  for (const [pattern, name] of PLACES) {
    if (pattern.test(text)) return name;
  }
  return null;
};

/** Lower-case a label for running text, leaving acronyms such as OPSEC alone. */
const lower = (text: string): string => (text === text.toUpperCase() ? text : text.toLowerCase());

const forWhom = (target: string): string => (target === 'all_labs' ? "every lab's" : "every faction's");

interface Part { kind: 'gain' | 'lose' | 'other'; amount: number; label: string; text: string }

const partOf = (effect: EventEffect): Part | null => {
  if (effect.kind === 'regionGate') {
    return { kind: 'other', amount: 0, label: '', text: `access to the ${regionLabel(effect.assetId)} market needs ${effect.minAssurance} assurance for ${effect.quarters} quarters` };
  }
  if (!('delta' in effect) || !effect.delta) return null;
  const delta = effect.delta;
  const amount = Math.abs(delta);
  const rises = delta > 0 ? 'rises' : 'falls';
  switch (effect.kind) {
    case 'globalSafety':
      return { kind: 'other', amount, label: '', text: `global safety ${rises} by ${amount}` };
    case 'exposure':
      return { kind: 'other', amount, label: '', text: `your exposure ${rises} by ${amount}` };
    case 'region': {
      const toward = effect.bias === 'us' ? 'the US bloc' : effect.bias === 'prc' ? 'the PRC bloc' : 'your bloc';
      return { kind: 'other', amount, label: '', text: `${regionLabel(effect.assetId)} moves ${amount} ${delta > 0 ? 'toward' : 'away from'} ${toward}` };
    }
    default: {
      const label = effect.kind === 'score'
        ? (effect.key === 'capabilityScore' ? 'capability' : 'assurance')
        : effect.kind === 'research'
          ? `${lower(humanLabel(effect.branch))} points`
          : lower(humanLabel(effect.key));
      if (effect.kind !== 'research' && effect.target !== 'faction') {
        return { kind: 'other', amount, label, text: `${forWhom(effect.target)} ${label} ${rises} by ${amount}` };
      }
      return { kind: delta > 0 ? 'gain' : 'lose', amount, label, text: '' };
    }
  }
};

const join = (parts: string[]): string => (parts.length <= 1 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
const capital = (text: string): string => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}.` : '');

/** One effect as a short clause ("you gain 8 capability"), or '' for an effect with nothing to say. */
export const effectClause = (effect: EventEffect): string => {
  const part = partOf(effect);
  if (!part) return '';
  if (part.kind === 'other') return part.text;
  return `you ${part.kind} ${part.amount} ${part.label}`;
};

/**
 * What a choice does, in words: what you gain, what you lose, then what changes around you.
 * "You gain 8 capability and 3 trust. You lose 5 compute. Global safety rises by 2."
 */
export const consequenceSentence = (effects: EventEffect[]): string => {
  const parts = effects.map(partOf).filter((p): p is Part => p !== null);
  if (!parts.length) return 'Nothing changes right away.';
  const list = (kind: Part['kind']): string[] => parts.filter((p) => p.kind === kind).map((p) => `${p.amount} ${p.label}`);
  const gains = list('gain');
  const losses = list('lose');
  const others = parts.filter((p) => p.kind === 'other').map((p) => p.text);
  return [
    gains.length ? capital(`you gain ${join(gains)}`) : '',
    losses.length ? capital(`you lose ${join(losses)}`) : '',
    others.length ? capital(join(others)) : '',
  ].filter(Boolean).join(' ');
};
