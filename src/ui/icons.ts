// icons.ts — Unified stroke icon system (graphics overhaul).
// Every pictograph in the UI comes from here: inline SVG, stroke-based,
// currentColor, 24px viewBox. No emojis, anywhere.

const SVG_OPEN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const wrap = (name: string, body: string): string =>
  `${SVG_OPEN} class="ic ic--${name}">${body}</svg>`;

export const ICON_SVG: Record<string, string> = {
  // ── Actions / navigation ────────────────────────────────────────────────
  flask: wrap('flask', '<path d="M10 2v6.3L4.6 17.6A2 2 0 0 0 6.4 21h11.2a2 2 0 0 0 1.8-3.4L14 8.3V2"/><path d="M8.5 2h7"/><path d="M7 15h10"/>'),
  compass: wrap('compass', '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2.2 5.3-5.3 2.2 2.2-5.3z"/>'),
  satellite: wrap('satellite', '<path d="M13 7 9 3 3 9l4 4"/><path d="m17 11 4 4-6 6-4-4"/><path d="m8 12 4 4"/><path d="m16 8 1.5-1.5"/><path d="M21 3a6 6 0 0 0-6 6"/>'),
  clipboard: wrap('clipboard', '<rect x="5" y="4" width="14" height="18" rx="2"/><path d="M9 4a2 2 0 0 1 6 0"/><path d="M9 11h6"/><path d="M9 15h6"/>'),
  zap: wrap('zap', '<path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z"/>'),
  send: wrap('send', '<path d="m21.5 2.5-10 10"/><path d="M21.5 2.5 15 21.5l-3.5-9-9-3.5z"/>'),
  gear: wrap('gear', '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5h.1a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  x: wrap('x', '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
  check: wrap('check', '<path d="M20 6 9 17l-5-5"/>'),
  chevronsDown: wrap('chevrons-down', '<path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/>'),
  clock: wrap('clock', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>'),

  // ── Victory / defeat outcomes ───────────────────────────────────────────
  brain: wrap('brain', '<path d="M12 4.5a2.5 2.5 0 0 0-4.96-.46 2.5 2.5 0 0 0-1.98 3 2.5 2.5 0 0 0-1.32 4.24 3 3 0 0 0 .34 5.58 2.5 2.5 0 0 0 2.96 3.08A2.5 2.5 0 0 0 12 19.5z"/><path d="M12 4.5a2.5 2.5 0 0 1 4.96-.46 2.5 2.5 0 0 1 1.98 3 2.5 2.5 0 0 1 1.32 4.24 3 3 0 0 1-.34 5.58 2.5 2.5 0 0 1-2.96 3.08A2.5 2.5 0 0 1 12 19.5z"/><path d="M12 4.5v15"/>'),
  crown: wrap('crown', '<path d="m3 8 4.5 3.5L12 5l4.5 6.5L21 8l-1.5 10.5h-15z"/><path d="M5 21h14"/>'),
  handshake: wrap('handshake', '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>'),
  scroll: wrap('scroll', '<path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>'),
  globe: wrap('globe', '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a13.9 13.9 0 0 1 3.5 9 13.9 13.9 0 0 1-3.5 9 13.9 13.9 0 0 1-3.5-9A13.9 13.9 0 0 1 12 3"/>'),
  lock: wrap('lock', '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  flame: wrap('flame', '<path d="M12 22c4.4 0 7-2.9 7-7 0-3-1.8-5.6-3.5-7.5-.9-1-2-2-2.5-3.5-.6 1.8-1.5 3-2.8 4.4C8.3 10.5 5 13 5 15.5 5 19.4 7.6 22 12 22z"/><path d="M12 22c-2 0-3-1.2-3-3s1.5-2.7 3-5c1.5 2.3 3 3.2 3 5s-1 3-3 3z"/>'),
  trendingDown: wrap('trending-down', '<path d="m3 7 6 6 4-4 8 8"/><path d="M21 13v4h-4"/>'),
  swords: wrap('swords', '<path d="M3 3l9.5 9.5"/><path d="M13 3 3 13"/><path d="m16.5 16.5 2 2"/><path d="M21 3l-8 8"/><path d="m5.5 16.5-2 2"/><path d="M14.5 12.5 19 17l-2 2-4.5-4.5"/><path d="M9.5 12.5 5 17l2 2 4.5-4.5"/>'),
  shieldCheck: wrap('shield-check', '<path d="M12 22s8-3.5 8-10V5l-8-3-8 3v7c0 6.5 8 10 8 10"/><path d="m9 12 2 2 4-4"/>'),

  // ── Branches ────────────────────────────────────────────────────────────
  shield: wrap('shield', '<path d="M12 22s8-3.5 8-10V5l-8-3-8 3v7c0 6.5 8 10 8 10"/>'),
  landmark: wrap('landmark', '<path d="M3 21h18"/><path d="M5 21V10"/><path d="M19 21V10"/><path d="M9 21v-7"/><path d="M15 21v-7"/><path d="m12 3 9 6H3z"/>'),

  // ── GM / misc ───────────────────────────────────────────────────────────
  target: wrap('target', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>'),
  book: wrap('book', '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>'),
  chart: wrap('chart', '<path d="M3 3v18h18"/><path d="M8 17V9"/><path d="M13 17V5"/><path d="M18 17v-6"/>'),
  users: wrap('users', '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 5a3.5 3.5 0 0 1 0 7"/><path d="M17.5 14.5a6.5 6.5 0 0 1 4 5.5"/>'),
  link: wrap('link', '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
};

/** Outcome id → icon name (victories, defeats, stalemate). */
export const OUTCOME_ICON: Record<string, string> = {
  safe_agi: 'brain',
  dominant: 'crown',
  public_trust: 'handshake',
  regulatory: 'scroll',
  alliance: 'globe',
  control: 'lock',
  governed_transition: 'handshake',
  catastrophe: 'flame',
  obsolescence: 'trendingDown',
  collapse: 'chevronsDown',
  coup: 'swords',
  stalemate: 'clock',
};

/** Get raw SVG markup for an icon name. */
export const icon = (name: string): string => ICON_SVG[name] ?? '';

/** Get an HTMLElement wrapping the icon (span.icon-wrap). */
export const iconEl = (name: string, className = ''): HTMLElement => {
  const span = document.createElement('span');
  span.className = `icon-wrap ${className}`.trim();
  span.innerHTML = icon(name);
  return span;
};
