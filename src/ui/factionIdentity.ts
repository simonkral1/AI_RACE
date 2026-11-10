/**
 * factionIdentity — one source of truth for how each faction looks and reads.
 *
 * Dependency-free on purpose: resource bar, race strip, map, faction select and
 * endgame all import from here. Colours match the political map palette
 * (`FACTION_MAP_COLORS` in WorldMapCanvas.ts). Numbers in the copy come from
 * Plans/OVERHAUL_V2.md (R1 posture defaults, R6 governments, R7 asymmetry).
 */

export type FactionKind = 'lab' | 'government';
export type FactionDifficulty = 'Standard' | 'Advanced';
export type PostureSlot = 'capability' | 'safety' | 'products';

export interface PostureSplit {
  capability: number;
  safety: number;
  products: number;
}

export interface FactionIdentity {
  id: string;
  name: string;
  /** Two or three letters for dense UI (race strip, map pips). */
  shortName: string;
  kind: FactionKind;
  /** "Laboratory" or "Government". */
  kindLabel: string;
  /** Hex, identical to the map colour for this faction. */
  color: string;
  /** CSS custom property name carrying the colour, set by `factionStyleVars`. */
  colorVar: string;
  tagline: string;
  /** Two sentences: who they are. */
  summary: string;
  playstyle: string;
  strengths: string[];
  risks: string[];
  howToWin: string;
  difficulty: FactionDifficulty;
  /** Default compute posture (spec R1); integers summing to 100. */
  posture: PostureSplit;
  /** What the three posture slots mean for this kind of faction. */
  postureLabels: Record<PostureSlot, string>;
  trait: { name: string; description: string };
}

const LAB_POSTURE_LABELS: Record<PostureSlot, string> = {
  capability: 'Capability',
  safety: 'Safety',
  products: 'Products',
};

const GOV_POSTURE_LABELS: Record<PostureSlot, string> = {
  capability: 'National program',
  safety: 'Oversight',
  products: 'Diplomacy',
};

export const FACTION_ORDER: readonly string[] = [
  'us_lab_a',
  'us_lab_b',
  'cn_lab',
  'us_gov',
  'cn_gov',
];

export const FACTION_IDENTITIES: Record<string, FactionIdentity> = {
  us_lab_a: {
    id: 'us_lab_a',
    name: 'OpenBrain',
    shortName: 'OB',
    kind: 'lab',
    kindLabel: 'Laboratory',
    color: '#4da3ff',
    colorVar: '--faction-us_lab_a',
    tagline: 'The careful frontier lab',
    summary:
      'An American lab with the strongest safety reputation and the most public trust. It publishes, and it expects the world to keep it honest.',
    playstyle: 'Steady, transparent, safety-led. A lower-variance path with less room for error on speed.',
    strengths: [
      'Highest safety culture and strong starting trust',
      'Loses less assurance with each new generation',
      'Publishing builds trust with every faction',
    ],
    risks: [
      'Starts with less compute and capital than Nexus',
      'Openness helps rivals catch up',
      'Waiting for a narrow risk range can cost the race',
    ],
    howToWin:
      'Launch a validated system with a tight risk range before a rival does, ideally under a government licence.',
    difficulty: 'Standard',
    posture: { capability: 50, safety: 35, products: 15 },
    postureLabels: LAB_POSTURE_LABELS,
    trait: {
      name: 'Open research',
      description:
        'Assurance decays more slowly when a new generation ships, and every publication adds 3 bilateral trust with every faction.',
    },
  },
  us_lab_b: {
    id: 'us_lab_b',
    name: 'Nexus Labs',
    shortName: 'NX',
    kind: 'lab',
    kindLabel: 'Laboratory',
    color: '#b78aff',
    colorVar: '--faction-us_lab_b',
    tagline: 'Move fast, ship first',
    summary:
      'An American challenger with the deepest pockets and a product-first culture. It treats safety debt as something to manage, not avoid.',
    playstyle: 'Aggressive and commercial. Fast to the frontier, and more exposed when something breaks.',
    strengths: [
      'Largest starting compute and capital',
      'Product income runs 40% higher',
      'Training runs finish one quarter sooner',
    ],
    risks: [
      'Incident chance is 25% higher',
      'Starts with less assurance and safety culture than OpenBrain',
      'Moving first leaves less time to validate',
    ],
    howToWin:
      'Reach each generation first and fund the lead with product revenue, then launch while rivals are still validating.',
    difficulty: 'Standard',
    posture: { capability: 60, safety: 15, products: 25 },
    postureLabels: LAB_POSTURE_LABELS,
    trait: {
      name: 'Move fast',
      description:
        'Products earn 40% more, and training runs take one quarter less (never under one). Incident chance rises by 25%.',
    },
  },
  cn_lab: {
    id: 'cn_lab',
    name: 'DeepCent',
    shortName: 'DC',
    kind: 'lab',
    kindLabel: 'Laboratory',
    color: '#ff6b5e',
    colorVar: '--faction-cn_lab',
    tagline: 'State-backed scale',
    summary:
      'A Chinese lab with state backing, strong cybersecurity and a long reach into hardware. It works in the dark and builds fast.',
    playstyle: 'Industrial and secretive. Cheap compute, hard to read from outside, and shut out of some markets.',
    strengths: [
      'Owned compute costs 40% less to build',
      'Highest cybersecurity among labs, hard to spy on',
      'Starts with 75 compute',
    ],
    risks: [
      'Wider launch-risk band: you know less about your own system',
      'Foreign markets need a licence',
      'Lowest safety culture and public opinion among labs',
    ],
    howToWin:
      'Outbuild rivals on compute, reach the AGI generation first and launch with a risk range you can live with.',
    difficulty: 'Standard',
    posture: { capability: 65, safety: 20, products: 15 },
    postureLabels: LAB_POSTURE_LABELS,
    trait: {
      name: 'Industrial scale',
      description:
        'Build Owned Compute costs 40% less. The launch-risk band is wider, and foreign markets need a licence.',
    },
  },
  us_gov: {
    id: 'us_gov',
    name: 'US Executive',
    shortName: 'US',
    kind: 'government',
    kindLabel: 'Government',
    color: '#53e0a6',
    colorVar: '--faction-us_gov',
    tagline: 'Set the rules of the race',
    summary:
      'The American executive branch builds no frontier model of its own. It holds influence, licensing power and the chip supply chain.',
    playstyle: 'Indirect. You shape the race through licences, controls and coalitions rather than by training models.',
    strengths: [
      'Highest starting influence and trust',
      'Can license domestic labs and set their terms',
      'Export controls cut rival compute builds',
    ],
    risks: [
      'Almost no compute of your own',
      'A licence is only as good as the lab\'s assurance',
      'You win only when someone else launches well',
    ],
    howToWin:
      'Keep a licensed lab on a validated path so it launches with a narrow risk range, or build an alliance or control position.',
    difficulty: 'Advanced',
    posture: { capability: 20, safety: 45, products: 35 },
    postureLabels: GOV_POSTURE_LABELS,
    trait: {
      name: 'Licensing and export controls',
      description:
        'License labs in your jurisdiction (compute and market access in exchange for assurance standards). With the chip asset, export controls halve a foreign lab\'s compute yield for three quarters.',
    },
  },
  cn_gov: {
    id: 'cn_gov',
    name: 'PRC Executive',
    shortName: 'PRC',
    kind: 'government',
    kindLabel: 'Government',
    color: '#ffb84d',
    colorVar: '--faction-cn_gov',
    tagline: 'Mobilise the state',
    summary:
      'Beijing\'s central authority pursues technological self-reliance and holds levers no private lab has. It can redirect a whole sector at once.',
    playstyle: 'Directive and strategic. You commit national resources to a champion and accept the political cost.',
    strengths: [
      'Strongest security apparatus',
      'State mobilisation: DeepCent gains compute at once',
      'High starting influence',
    ],
    risks: [
      'No frontier lab of your own',
      'Mobilisation costs public opinion at home',
      'Public opinion starts low',
    ],
    howToWin:
      'Back DeepCent to a validated launch, or secure a control or alliance position before the window closes.',
    difficulty: 'Advanced',
    posture: { capability: 40, safety: 25, products: 35 },
    postureLabels: GOV_POSTURE_LABELS,
    trait: {
      name: 'State mobilisation',
      description:
        'Once, DeepCent gains 10 compute and is held to 70 percent capability posture for two quarters. Public opinion in China falls by 5.',
    },
  },
};

const FALLBACK: FactionIdentity = {
  id: 'unknown',
  name: 'Unknown faction',
  shortName: '??',
  kind: 'lab',
  kindLabel: 'Faction',
  color: '#9aaab8',
  colorVar: '--faction-unknown',
  tagline: '',
  summary: '',
  playstyle: '',
  strengths: [],
  risks: [],
  howToWin: '',
  difficulty: 'Standard',
  posture: { capability: 34, safety: 33, products: 33 },
  postureLabels: LAB_POSTURE_LABELS,
  trait: { name: '', description: '' },
};

/** Identity for a faction id; a neutral placeholder for unknown ids. */
export const getFactionIdentity = (id: string): FactionIdentity => FACTION_IDENTITIES[id] ?? FALLBACK;

/** All five identities in display order (labs first, then governments). */
export const listFactionIdentities = (): FactionIdentity[] =>
  FACTION_ORDER.map((id) => FACTION_IDENTITIES[id]);

export const factionColor = (id: string): string => getFactionIdentity(id).color;

export const factionName = (id: string): string => getFactionIdentity(id).name;

export const factionShortName = (id: string): string => getFactionIdentity(id).shortName;

/**
 * Inline style declaration that exposes the faction colour as `--fc` (and the
 * long-form variable) so CSS can tint a subtree: `style="${factionStyleVars(id)}"`.
 */
export const factionStyleVars = (id: string): string => {
  const f = getFactionIdentity(id);
  return `--fc:${f.color};${f.colorVar}:${f.color}`;
};

/**
 * Sigils: 24px viewBox, 1.75 stroke, round caps, currentColor — the same recipe as
 * icons.ts, so they sit beside it without looking foreign.
 *  OpenBrain      open aperture (a ring with a gap and a core)
 *  Nexus Labs     double chevron (forward motion)
 *  DeepCent       stacked layers (scale)
 *  US Executive   pediment over three columns (institution)
 *  PRC Executive  square seal with centring ticks (central authority)
 */
const SIGIL_BODY: Record<string, string> = {
  us_lab_a: '<path d="M17.66 6.34A8 8 0 1 0 20 12"/><circle cx="12" cy="12" r="2.2"/>',
  us_lab_b: '<path d="m5 5 7 7-7 7"/><path d="m12 5 7 7-7 7"/>',
  cn_lab: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
  us_gov: '<path d="m3 9 9-5.5L21 9z"/><path d="M6 12v6"/><path d="M12 12v6"/><path d="M18 12v6"/><path d="M3.5 21h17"/>',
  cn_gov: '<rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M12 4v5"/><path d="M12 15v5"/><path d="M4 12h5"/><path d="M15 12h5"/>',
  unknown: '<circle cx="12" cy="12" r="8"/>',
};

/**
 * Sigil as inline SVG markup, `size` px square (default 24). Colour follows
 * `currentColor`; pass `{ tint: true }` to colour it with the faction colour.
 */
export const factionSigil = (id: string, size = 24, options: { tint?: boolean } = {}): string => {
  const f = getFactionIdentity(id);
  const body = SIGIL_BODY[f.id] ?? SIGIL_BODY.unknown;
  const colour = options.tint ? `color:${f.color};` : '';
  return (
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" ` +
    `stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ` +
    `class="faction-sigil faction-sigil--${f.id}" style="${colour}">${body}</svg>`
  );
};
