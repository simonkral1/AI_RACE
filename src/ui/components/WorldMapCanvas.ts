import type { GameState, FactionState } from '../../core/types.js';
import { icon as svgIcon } from '../icons.js';
import type { NegotiationExchange } from '../../ai/negotiation.js';
import { type AgreementKind, ensureCampaignState } from '../../core/campaign.js';
import { FACTION_ORDER } from '../factionIdentity.js';
import {
  CONTESTED_REGIONS,
  WORLD_H,
  alignmentLabel,
  alignmentRgb,
  getWorldGeometry,
  projectWorld,
  regionAlignments,
  regionForAsset,
  type ContestedRegionId,
  type WorldGeometry,
} from '../map/geography.js';
import { ASSET_GLYPHS, ASSET_KINDS, assetGlyphSvg, drawAssetGlyph, glyphSpec } from '../map/glyphs.js';
import {
  arcTooltip,
  buildCard,
  buildInspector,
  cardTooltip,
  factionTooltip,
  fillTooltip,
  type TooltipContent,
} from '../map/cards.js';
import {
  agreementDirective,
  agreementFacts,
  assetCard,
  factionFacts,
  liveFacts,
  pairTension,
  regionCard,
  type MapCard,
} from '../map/intel.js';
import { layoutLabels, type LabelItem, type PlacedLabel, type Rect, type Side } from '../map/labels.js';
import { DEFAULT_THEME, readMapTheme, renderStaticLayer, type Glow, type MapTheme } from '../map/staticLayer.js';

/**
 * WorldMapCanvas: the political "situation room" map (canvas 2D).
 *
 * Layout: a map band (canvas + DOM overlays) above a bottom console with tabs
 * for diplomatic traffic, world relations and events. The base map (ocean,
 * countries, bloc tints, contested-region hatching, glows) is rendered to an
 * offscreen canvas and only redrawn when the camera or state changes; each
 * frame draws animated overlays on top (arcs, markers, labels). DOM overlays
 * provide the dossier, legend and accessible marker hit areas (which also
 * keep test selectors stable).
 */

export type MapTargetAction = {
  id: string;
  name: string;
};

export type WorldMapProps = {
  state: GameState;
  playerFactionId: string;
  selectedFactionId: string | null;
  negotiations: NegotiationExchange[];
  targetActions: MapTargetAction[];
  campaignStarted: boolean;
  /** Per region: points its alignment moved over the last resolved quarter (+ toward the US bloc) and unread messages from its representative. */
  regionFlags?: Partial<Record<ContestedRegionId, { move: number; unread: number }>>;
};

export type WorldMapCallbacks = {
  onSelectFaction: (factionId: string | null) => void;
  onTargetAction: (actionId: string, targetFactionId: string) => void;
  /** "Message": open a channel to this faction. */
  onOpenChat?: (factionId: string) => void;
  /** "Offer agreement": the player picked an agreement kind legal for this pair. */
  onOfferAgreement?: (kind: AgreementKind, targetFactionId: string) => void;
  /** Suggested orders on asset and region cards: seed the directive composer with plain language. */
  onSeedDirective?: (text: string) => void;
  /** "Talk to <representative>" on a region card: open that contact in the Talk tab. */
  onTalkToRegion?: (contactId: string) => void;
};

// ---------------------------------------------------------------------------
// Static data
// ---------------------------------------------------------------------------

const FACTION_GEO: Record<string, { lon: number; lat: number; prefer: Side }> = {
  us_lab_a: { lon: -122.4, lat: 37.8, prefer: 'left' },   // OpenBrain, San Francisco
  us_lab_b: { lon: -97.7, lat: 30.3, prefer: 'below' },   // Nexus Labs, Austin
  us_gov: { lon: -77.0, lat: 38.9, prefer: 'right' },     // US Executive, Washington DC
  cn_lab: { lon: 120.2, lat: 30.3, prefer: 'right' },     // DeepCent, Hangzhou
  cn_gov: { lon: 116.4, lat: 39.9, prefer: 'left' },      // PRC Executive, Beijing
};

// Bright palette tuned for the dark political backdrop
export const FACTION_MAP_COLORS: Record<string, string> = {
  us_lab_a: '#4da3ff',
  us_lab_b: '#b78aff',
  cn_lab: '#ff6b5e',
  us_gov: '#53e0a6',
  cn_gov: '#ffb84d',
};

const INTENT_LABELS: Record<string, string> = {
  propose_alliance: 'Alliance proposal',
  coordinate_safety: 'Safety coordination',
  offer_cooperation: 'Cooperation offer',
  warn: 'Warning',
  demand: 'Demand',
  probe: 'Probe',
  alliance_formed: 'Alliance formed',
  alliance_declined: 'Alliance declined',
};

const escapeHtmlWM = (t: string): string =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const tensionKeyFor = (a: string, b: string): string => [a, b].sort().join(':');
const LEGEND_STORAGE_KEY = 'agi-race:map-legend';

const hexToRgb = (hex: string): string => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '216, 230, 255';
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
};

type AssetView = {
  id: string;
  name: string;
  kind: string;
  ownerId: string;
  region?: string;
  longitude: number;
  latitude: number;
  description: string;
  alignment?: number;
  contested?: boolean;
};

const assetsOf = (state: GameState): AssetView[] =>
  ensureCampaignState(state).assets as unknown as AssetView[];

// ---------------------------------------------------------------------------
// Singleton instance (survives re-renders; main.ts calls mountWorldMap often)
// ---------------------------------------------------------------------------

type View = { cx: number; cy: number; zoom: number };
type ConsoleTab = 'traffic' | 'relations' | 'events';

type Dock = { x: number; y: number; w: number; h: number; wide: boolean; natural: number; outside?: boolean };

type Pt = { x: number; y: number };
type ArcKind = 'tension' | 'alliance' | 'comms';
type ArcDef = {
  kind: ArcKind;
  a: string;
  b: string;
  bow: number;
  pa: Pt;
  pb: Pt;
  tension?: number;
  exchange?: NegotiationExchange;
};
type HoverTarget =
  | { kind: 'faction'; id: string }
  | { kind: 'asset'; id: string }
  | { kind: 'region'; id: ContestedRegionId }
  | { kind: 'arc'; id: string };
type CardSel = { kind: 'asset'; id: string } | { kind: 'region'; id: ContestedRegionId };
type PairFocus = { a: string; b: string };

type Instance = {
  root: HTMLElement;
  band: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  staticCanvas: HTMLCanvasElement;
  staticKey: string;
  hitLayer: HTMLElement;
  hudLayer: HTMLElement;
  legendEl: HTMLElement;
  tooltipEl: HTMLElement;
  hover: HoverTarget | null;
  /** Asset or region card currently open (faction selection lives in props). */
  card: CardSel | null;
  pair: PairFocus | null;
  arcs: ArcDef[];
  regionAnchors: Map<ContestedRegionId, Pt>;
  assetPos: Map<string, Pt>;
  hitCtx: CanvasRenderingContext2D | null;
  lastFrame: { w: number; h: number; ox: number; oy: number; s: number } | null;
  dossierEl: HTMLElement | null;
  dossierSizes: { normal: { w: number; h: number }; wide: { w: number; h: number } } | null;
  dossierDock: Dock | null;
  cameraControls: HTMLElement;
  consoleEl: HTMLElement;
  consoleTabs: HTMLElement;
  consoleBody: HTMLElement;
  statusEl: HTMLElement;
  props: WorldMapProps;
  callbacks: WorldMapCallbacks;
  view: View;
  targetView: View;
  homed: boolean;
  raf: number;
  dayImg: HTMLImageElement;
  dayReady: boolean;
  geometry: WorldGeometry | null;
  theme: MapTheme;
  resizeObserver: ResizeObserver;
  destroyed: boolean;
  lastPropsKey: string;
};

let instance: Instance | null = null;
let activeTab: ConsoleTab = 'traffic';

export const resetWorldMapView = (): void => {
  if (!instance) return;
  const rect = instance.canvas.getBoundingClientRect();
  instance.targetView = homeView(rect.width || 1000, rect.height || 600);
  instance.homed = true;
};

// Home view: fit the longitudes that matter (US west coast to eastern China)
// into the area beside the command rail, so every faction HQ is on screen.
const HOME_LON_MIN = -138;
const HOME_LON_MAX = 150;
const MAP_RAIL_SAFE = 452;

/** Width available to the map before the floating command rail begins. */
const mapViewportWidth = (width: number): number =>
  width > 980 ? Math.max(320, width - MAP_RAIL_SAFE) : width;

const homeView = (w: number, _h: number): View => {
  const usableW = mapViewportWidth(w);
  const span = (HOME_LON_MAX - HOME_LON_MIN) / 360;
  const pad = usableW < 600 ? 22 : 40;
  const scale = (usableW - pad * 2) / span;
  return {
    cx: (HOME_LON_MIN + HOME_LON_MAX) / 2 / 360 + 0.5,
    cy: projectWorld(0, 24).y,
    zoom: Math.max(1, scale / usableW),
  };
};

const factionLabel = (faction: FactionState, canvasWidth: number): string => {
  if (canvasWidth >= 640) return faction.name;
  const medium: Record<string, string> = {
    us_lab_a: 'OpenBrain',
    us_lab_b: 'Nexus',
    us_gov: 'US Gov',
    cn_lab: 'DeepCent',
    cn_gov: 'PRC Gov',
  };
  return medium[faction.id] ?? faction.name;
};

// ---------------------------------------------------------------------------
// Mount / update
// ---------------------------------------------------------------------------

export const mountWorldMap = (
  container: HTMLElement,
  props: WorldMapProps,
  callbacks: WorldMapCallbacks,
): void => {
  if (instance && !instance.destroyed && container.contains(instance.root)) {
    instance.props = props;
    instance.callbacks = callbacks;
    syncOverlays(instance);
    return;
  }

  if (instance) {
    destroyInstance(instance);
    instance = null;
  }

  const root = document.createElement('div');
  root.className = 'world-map world-map--cinematic';

  const band = document.createElement('div');
  band.className = 'world-map__band';
  root.appendChild(band);

  const canvas = document.createElement('canvas');
  canvas.className = 'world-map__canvas';
  band.appendChild(canvas);

  const hitLayer = document.createElement('div');
  hitLayer.className = 'world-map__hit-layer';
  band.appendChild(hitLayer);

  const hudLayer = document.createElement('div');
  hudLayer.className = 'world-map__hud-layer';
  band.appendChild(hudLayer);

  const cameraControls = document.createElement('div');
  cameraControls.className = 'world-map__camera-controls';
  band.appendChild(cameraControls);

  const statusEl = document.createElement('div');
  statusEl.className = 'world-map__status';
  band.appendChild(statusEl);

  const consoleEl = document.createElement('div');
  consoleEl.className = 'world-map__console';
  const consoleTabs = document.createElement('div');
  consoleTabs.className = 'world-map__console-tabs';
  consoleTabs.setAttribute('role', 'tablist');
  const consoleBody = document.createElement('div');
  consoleBody.className = 'world-map__console-body';
  consoleEl.append(consoleTabs, consoleBody);
  root.appendChild(consoleEl);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    container.replaceChildren(root);
    return;
  }

  const dayImg = new Image();
  const initial = homeView(1000, 600);

  const inst: Instance = {
    root,
    band,
    canvas,
    ctx,
    staticCanvas: document.createElement('canvas'),
    staticKey: '',
    hitLayer,
    hudLayer,
    legendEl: buildLegend(),
    tooltipEl: document.createElement('div'),
    hover: null,
    card: null,
    pair: null,
    arcs: [],
    regionAnchors: new Map(),
    assetPos: new Map(),
    hitCtx: document.createElement('canvas').getContext('2d'),
    lastFrame: null,
    dossierEl: null,
    dossierSizes: null,
    dossierDock: null,
    cameraControls,
    consoleEl,
    consoleTabs,
    consoleBody,
    statusEl,
    props,
    callbacks,
    view: { ...initial },
    targetView: { ...initial },
    homed: true,
    raf: 0,
    dayImg,
    dayReady: false,
    geometry: null,
    theme: DEFAULT_THEME,
    resizeObserver: new ResizeObserver(() => resizeCanvas(inst)),
    destroyed: false,
    lastPropsKey: '',
  };

  dayImg.onload = () => { inst.dayReady = true; inst.staticKey = ''; };
  dayImg.src = '/assets/earth-day.jpg';

  try {
    inst.geometry = getWorldGeometry();
  } catch {
    inst.geometry = null;
  }

  inst.tooltipEl.className = 'world-map__tooltip';
  inst.tooltipEl.setAttribute('role', 'tooltip');
  inst.tooltipEl.id = 'worldMapTooltip';
  inst.tooltipEl.hidden = true;
  hudLayer.append(inst.legendEl, inst.tooltipEl);
  attachInteractions(inst);
  createCameraControls(inst);
  inst.resizeObserver.observe(band);

  container.replaceChildren(root);
  inst.theme = readMapTheme(root);
  resizeCanvas(inst);
  syncOverlays(inst);

  const loop = (): void => {
    if (inst.destroyed) return;
    drawFrame(inst);
    inst.raf = requestAnimationFrame(loop);
  };
  inst.raf = requestAnimationFrame(loop);

  instance = inst;
};

const destroyInstance = (inst: Instance): void => {
  inst.destroyed = true;
  cancelAnimationFrame(inst.raf);
  inst.resizeObserver.disconnect();
  inst.root.remove();
};

const resizeCanvas = (inst: Instance): void => {
  const rect = inst.band.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  inst.canvas.width = Math.round(rect.width * dpr);
  inst.canvas.height = Math.round(rect.height * dpr);
  inst.canvas.style.width = `${rect.width}px`;
  inst.canvas.style.height = `${rect.height}px`;
  inst.staticKey = '';
  inst.dossierDock = null;
  inst.dossierSizes = null;
  inst.band.style.setProperty('--map-usable', `${viewWidth(rect.width)}px`);
  if (inst.homed) {
    const home = homeView(rect.width, rect.height);
    inst.view = { ...home };
    inst.targetView = { ...home };
  }
};

// ---------------------------------------------------------------------------
// View math
// ---------------------------------------------------------------------------

const viewWidth = (width: number): number => mapViewportWidth(width);

const viewScale = (inst: Instance, width: number): number => width * inst.view.zoom;

const worldToScreen = (inst: Instance, wx: number, wy: number, w: number, h: number): { x: number; y: number } => {
  const usableW = viewWidth(w);
  const s = viewScale(inst, usableW);
  return {
    x: (wx - inst.view.cx) * s + usableW / 2,
    y: (wy - inst.view.cy) * s + h / 2,
  };
};

const screenToWorld = (inst: Instance, sx: number, sy: number, w: number, h: number): { x: number; y: number } => {
  const usableW = viewWidth(w);
  const s = viewScale(inst, usableW);
  return {
    x: (sx - usableW / 2) / s + inst.view.cx,
    y: (sy - h / 2) / s + inst.view.cy,
  };
};

const clampView = (view: View, w: number, h: number): void => {
  view.zoom = Math.min(14, Math.max(1, view.zoom));
  const usableW = viewWidth(w);
  const s = usableW * view.zoom;
  const halfW = (usableW / 2) / s;
  view.cx = Math.min(1 - halfW, Math.max(halfW, view.cx));
  if (s * WORLD_H <= h) {
    // Whole world height fits: centre it; ocean fills the rest of the band
    view.cy = WORLD_H / 2;
  } else {
    const halfH = (h / 2) / s;
    view.cy = Math.min(WORLD_H - halfH, Math.max(halfH, view.cy));
  }
};

const panByPixels = (inst: Instance, dx: number, dy: number, rect: DOMRect): void => {
  inst.homed = false;
  const s = viewScale(inst, viewWidth(rect.width));
  inst.targetView.cx -= dx / s;
  inst.targetView.cy -= dy / s;
  inst.view.cx -= dx / s;
  inst.view.cy -= dy / s;
  clampView(inst.targetView, rect.width, rect.height);
  clampView(inst.view, rect.width, rect.height);
};

const zoomAt = (inst: Instance, factor: number, sx: number, sy: number, rect: DOMRect): void => {
  inst.homed = false;
  const before = screenToWorld(inst, sx, sy, rect.width, rect.height);
  inst.targetView.zoom *= factor;
  clampView(inst.targetView, rect.width, rect.height);
  const s = viewScale(inst, viewWidth(rect.width)) * (inst.targetView.zoom / inst.view.zoom);
  const usableW = viewWidth(rect.width);
  inst.targetView.cx = before.x - (sx - usableW / 2) / s;
  inst.targetView.cy = before.y - (sy - rect.height / 2) / s;
  clampView(inst.targetView, rect.width, rect.height);
};

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

const factionOrder = (inst: Instance): string[] => {
  const ids = Object.keys(inst.props.state.factions);
  return [...FACTION_ORDER.filter((id) => ids.includes(id)), ...ids.filter((id) => !FACTION_ORDER.includes(id))];
};

const selectFaction = (inst: Instance, factionId: string | null): void => {
  inst.card = null;
  inst.pair = null;
  hideTooltip(inst);
  inst.callbacks.onSelectFaction(factionId);
  syncOverlays(inst);
};

const selectCard = (inst: Instance, card: CardSel): void => {
  const hadFaction = inst.props.selectedFactionId !== null;
  inst.card = card;
  inst.pair = null;
  hideTooltip(inst);
  if (hadFaction) inst.callbacks.onSelectFaction(null);
  syncOverlays(inst);
};

/** Clicking an arc selects the pair: the inspector shows the side that is not you. */
const selectPair = (inst: Instance, a: string, b: string): void => {
  const player = inst.props.playerFactionId;
  const focus = a === player ? b : b === player ? a : a;
  inst.card = null;
  inst.pair = { a, b };
  hideTooltip(inst);
  inst.callbacks.onSelectFaction(focus);
  syncOverlays(inst);
};

const clearSelection = (inst: Instance): void => {
  const had = inst.props.selectedFactionId !== null || inst.card !== null || inst.pair !== null;
  inst.card = null;
  inst.pair = null;
  hideTooltip(inst);
  if (inst.props.selectedFactionId !== null) inst.callbacks.onSelectFaction(null);
  if (had) syncOverlays(inst);
};

// ---------------------------------------------------------------------------
// Hit testing and tooltips
// ---------------------------------------------------------------------------

const distanceToSegment = (p: Pt, a: Pt, b: Pt): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

const arcPoint = (arc: ArcDef, t: number): Pt => {
  const cp = arcControlPoint(arc.pa, arc.pb, arc.bow);
  const u = 1 - t;
  return {
    x: u * u * arc.pa.x + 2 * u * t * cp.x + t * t * arc.pb.x,
    y: u * u * arc.pa.y + 2 * u * t * cp.y + t * t * arc.pb.y,
  };
};

const ARC_PRIORITY: Record<ArcKind, number> = { comms: 0, alliance: 0.5, tension: 1 };
const arcId = (arc: ArcDef): string => `${arc.kind}:${arc.a}:${arc.b}`;

const hitArc = (inst: Instance, x: number, y: number): ArcDef | null => {
  let best: ArcDef | null = null;
  let bestScore = Infinity;
  const p = { x, y };
  for (const arc of inst.arcs) {
    let d = Infinity;
    let prev = arc.pa;
    for (let i = 1; i <= 24; i++) {
      const next = arcPoint(arc, i / 24);
      d = Math.min(d, distanceToSegment(p, prev, next));
      prev = next;
    }
    const score = d + ARC_PRIORITY[arc.kind];
    if (d <= 7 && score < bestScore) {
      best = arc;
      bestScore = score;
    }
  }
  return best;
};

const hitRegion = (inst: Instance, x: number, y: number): ContestedRegionId | null => {
  const frame = inst.lastFrame;
  const geometry = inst.geometry;
  const ctx = inst.hitCtx;
  if (!frame || !geometry || !ctx) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  ctx.setTransform(dpr * frame.s, 0, 0, dpr * frame.s, dpr * frame.ox, dpr * frame.oy);
  let found: ContestedRegionId | null = null;
  for (const region of CONTESTED_REGIONS) {
    if (ctx.isPointInPath(geometry.regions[region.id], x * dpr, y * dpr)) {
      found = region.id;
      break;
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return found;
};

const factionColor = (id: string): string => FACTION_MAP_COLORS[id] ?? '#d8e6ff';

const tooltipFor = (inst: Instance, target: HoverTarget): TooltipContent | null => {
  const { state, playerFactionId } = inst.props;
  const name = (id: string): string => state.factions[id]?.name ?? id;
  if (target.kind === 'faction') {
    if (inst.props.selectedFactionId === target.id) return null;
    const facts = factionFacts(state, playerFactionId, target.id);
    return facts ? factionTooltip(facts, factionColor(target.id)) : null;
  }
  if (target.kind === 'asset') {
    if (inst.card?.kind === 'asset' && inst.card.id === target.id) return null;
    const asset = assetsOf(state).find((a) => a.id === target.id);
    return asset ? cardTooltip(assetCard(state, playerFactionId, asset), factionColor(asset.ownerId)) : null;
  }
  if (target.kind === 'region') {
    if (inst.card?.kind === 'region' && inst.card.id === target.id) return null;
    const card = regionCard(state, playerFactionId, target.id);
    return card ? cardTooltip(card, `rgb(${alignmentRgb(card.alignment ?? undefined).join(', ')})`) : null;
  }
  const arc = inst.arcs.find((a) => arcId(a) === target.id);
  if (!arc) return null;
  if (inst.pair && inst.pair.a === arc.a && inst.pair.b === arc.b) return null;
  const names: [string, string] = [name(arc.a), name(arc.b)];
  if (arc.kind === 'comms') {
    return arcTooltip('comms', names, {
      message: arc.exchange?.message,
      intent: arc.exchange ? INTENT_LABELS[arc.exchange.intent] ?? arc.exchange.intent : undefined,
    });
  }
  if (arc.kind === 'alliance') {
    const involvesPlayer = arc.a === playerFactionId || arc.b === playerFactionId;
    const labels = involvesPlayer ? agreementFacts(state, arc.a, arc.b).map((a) => a.label) : [];
    return arcTooltip('alliance', names, { agreement: labels.length ? labels.join(', ') : undefined });
  }
  return arcTooltip('tension', names, { tension: arc.tension ?? pairTension(state, arc.a, arc.b) });
};

const hoverKey = (t: HoverTarget | null): string => (t ? `${t.kind}:${t.id}` : '');

const hideTooltip = (inst: Instance): void => {
  inst.hover = null;
  inst.tooltipEl.hidden = true;
};

/** Place the tooltip beside the anchor rect (band coordinates), never over it. */
const positionTooltip = (inst: Instance, anchor: Rect): void => {
  const el = inst.tooltipEl;
  const bw = inst.band.clientWidth;
  const bh = inst.band.clientHeight;
  const tw = el.offsetWidth;
  const th = el.offsetHeight;
  const gap = 10;
  const cx = anchor.x + anchor.w / 2 - tw / 2;
  const cy = anchor.y + anchor.h / 2 - th / 2;
  const candidates: Pt[] = [
    { x: anchor.x + anchor.w + gap, y: cy },
    { x: anchor.x - tw - gap, y: cy },
    { x: cx, y: anchor.y + anchor.h + gap },
    { x: cx, y: anchor.y - th - gap },
  ];
  const fits = (c: Pt): boolean => c.x >= 4 && c.y >= 4 && c.x + tw <= bw - 4 && c.y + th <= bh - 4;
  const clampPt = (c: Pt): Pt => ({
    x: Math.max(4, Math.min(bw - tw - 4, c.x)),
    y: Math.max(4, Math.min(bh - th - 4, c.y)),
  });
  const chosen = clampPt(candidates.find(fits) ?? candidates[0]);
  el.style.transform = `translate(${Math.round(chosen.x)}px, ${Math.round(chosen.y)}px)`;
};

const showHover = (inst: Instance, target: HoverTarget, anchor: Rect): void => {
  if (hoverKey(inst.hover) !== hoverKey(target)) {
    const content = tooltipFor(inst, target);
    if (!content) {
      hideTooltip(inst);
      return;
    }
    inst.hover = target;
    fillTooltip(inst.tooltipEl, content);
    inst.tooltipEl.hidden = false;
  }
  positionTooltip(inst, anchor);
};

const rectInBand = (inst: Instance, el: HTMLElement): Rect => {
  const b = inst.band.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
};

/** Hover and focus wiring shared by every DOM hit target. */
const wireHover = (inst: Instance, el: HTMLElement, target: HoverTarget): void => {
  const show = (): void => showHover(inst, target, rectInBand(inst, el));
  const hide = (): void => {
    if (hoverKey(inst.hover) === hoverKey(target)) hideTooltip(inst);
  };
  el.addEventListener('mouseenter', show);
  // Keyboard focus shows the tooltip; a click that merely focuses the button does not
  el.addEventListener('focus', () => { if (el.matches(':focus-visible')) show(); });
  el.addEventListener('mouseleave', hide);
  el.addEventListener('blur', hide);
  el.setAttribute('aria-describedby', 'worldMapTooltip');
};

// ---------------------------------------------------------------------------
// Interactions
// ---------------------------------------------------------------------------

const attachInteractions = (inst: Instance): void => {
  const el = inst.canvas;
  let dragging = false;
  let moved = false;
  let lastX = 0;
  let lastY = 0;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDistance = 0;
  let pinchCenter = { x: 0, y: 0 };

  const localPoint = (event: MouseEvent): Pt => {
    const rect = el.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const hoverAt = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    const p = localPoint(event);
    const arc = hitArc(inst, p.x, p.y);
    const region = arc ? null : hitRegion(inst, p.x, p.y);
    const target: HoverTarget | null = arc
      ? { kind: 'arc', id: arcId(arc) }
      : region
        ? { kind: 'region', id: region }
        : null;
    if (!target) {
      if (inst.hover) hideTooltip(inst);
      el.style.cursor = '';
      return;
    }
    el.style.cursor = 'pointer';
    showHover(inst, target, { x: p.x - 6, y: p.y - 6, w: 12, h: 12 });
  };

  el.addEventListener('pointerdown', (event) => {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragging = true;
    moved = false;
    hideTooltip(inst);
    lastX = event.clientX;
    lastY = event.clientY;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
      pinchCenter = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    el.setPointerCapture(event.pointerId);
  });

  el.addEventListener('pointermove', (event) => {
    if (!dragging) {
      hoverAt(event);
      return;
    }
    const rect = el.getBoundingClientRect();
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const center = { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top };
      if (pinchDistance > 0) zoomAt(inst, distance / pinchDistance, center.x, center.y, rect);
      panByPixels(inst, center.x - (pinchCenter.x - rect.left), center.y - (pinchCenter.y - rect.top), rect);
      pinchDistance = distance;
      pinchCenter = { x: center.x + rect.left, y: center.y + rect.top };
      moved = true;
      return;
    }
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
    panByPixels(inst, dx, dy, rect);
    lastX = event.clientX;
    lastY = event.clientY;
  });

  const endDrag = (event: PointerEvent): void => {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchDistance = 0;
    if (pointers.size === 1) {
      const remaining = [...pointers.values()][0];
      lastX = remaining.x;
      lastY = remaining.y;
    }
    dragging = pointers.size > 0;
  };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('pointerleave', (event) => {
    if (dragging || event.pointerType === 'touch') return;
    // Moving onto a marker or arc button keeps that button's own tooltip
    const to = event.relatedTarget;
    if (!(to instanceof HTMLElement && inst.hitLayer.contains(to))) hideTooltip(inst);
  });

  el.addEventListener('click', (event) => {
    if (moved) { moved = false; return; }
    const p = localPoint(event);
    const arc = hitArc(inst, p.x, p.y);
    if (arc) { selectPair(inst, arc.a, arc.b); return; }
    const region = hitRegion(inst, p.x, p.y);
    if (region) { selectCard(inst, { kind: 'region', id: region }); return; }
    clearSelection(inst);
  });

  el.addEventListener('dblclick', (event) => {
    const rect = el.getBoundingClientRect();
    zoomAt(inst, 2, event.clientX - rect.left, event.clientY - rect.top, rect);
  });

  el.addEventListener('wheel', (event) => {
    event.preventDefault();
    hideTooltip(inst);
    const rect = el.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const factor = event.deltaY > 0 ? 1 / 1.18 : 1.18;
    zoomAt(inst, factor, mx, my, rect);
  }, { passive: false });

  el.tabIndex = 0;
  el.setAttribute('role', 'application');
  el.setAttribute(
    'aria-label',
    'Strategic world map. Drag to pan, scroll or double-click to zoom. Tab cycles factions, Escape clears the selection.',
  );
  el.addEventListener('keydown', (event) => {
    const rect = el.getBoundingClientRect();
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomAt(inst, 1.18, viewWidth(rect.width) / 2, rect.height / 2, rect);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomAt(inst, 1 / 1.18, viewWidth(rect.width) / 2, rect.height / 2, rect);
    } else if (event.key === '0' || event.key.toLowerCase() === 'r') {
      event.preventDefault();
      resetWorldMapView();
    } else if (event.key.startsWith('Arrow')) {
      event.preventDefault();
      const distance = event.shiftKey ? 60 : 24;
      const dx = event.key === 'ArrowLeft' ? distance : event.key === 'ArrowRight' ? -distance : 0;
      const dy = event.key === 'ArrowUp' ? distance : event.key === 'ArrowDown' ? -distance : 0;
      panByPixels(inst, dx, dy, rect);
    }
  });

  // Escape clears any selection; Tab and Shift+Tab walk the factions while the
  // map (canvas or a faction marker) has focus. Past either end Tab leaves the map.
  inst.band.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (inst.props.selectedFactionId !== null || inst.card || inst.pair || inst.hover) {
        event.preventDefault();
        event.stopPropagation();
        clearSelection(inst);
      }
      return;
    }
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const onMarker = target.classList.contains('world-map__marker');
    if (target !== inst.canvas && !onMarker) return;
    const order = factionOrder(inst);
    const current = inst.props.selectedFactionId ?? (onMarker ? target.dataset.factionId ?? null : null);
    const index = current ? order.indexOf(current) : -1;
    if (current === null && event.shiftKey) return;
    const next = index + (event.shiftKey ? -1 : 1);
    if (next < 0 || next >= order.length) {
      if (inst.props.selectedFactionId !== null) selectFaction(inst, null);
      return;
    }
    event.preventDefault();
    selectFaction(inst, order[next]);
    inst.hitLayer.querySelector<HTMLElement>(`.world-map__marker[data-faction-id="${order[next]}"]`)?.focus({ preventScroll: true });
  });
};

type Bounds = { lonMin: number; lonMax: number; latMin: number; latMax: number };

const CAMERA_JUMPS: Array<{ id: string; label: string; short: string; aria: string; bounds: Bounds }> = [
  { id: 'world', label: 'World', short: 'World', aria: 'Show the whole world', bounds: { lonMin: -180, lonMax: 180, latMin: -58, latMax: 84 } },
  { id: 'us', label: 'United States', short: 'US', aria: 'Jump to the United States', bounds: { lonMin: -128, lonMax: -64, latMin: 24, latMax: 50 } },
  { id: 'china', label: 'China', short: 'China', aria: 'Jump to China', bounds: { lonMin: 94, lonMax: 130, latMin: 20, latMax: 46 } },
];

/** View that fits `bounds` into the usable map area with a little air around it. */
const fitBounds = (b: Bounds, w: number, h: number): View => {
  const usableW = mapViewportWidth(w);
  const spanX = (b.lonMax - b.lonMin) / 360;
  const top = projectWorld(0, b.latMax).y;
  const bottom = projectWorld(0, b.latMin).y;
  const spanY = Math.max(0.01, bottom - top);
  const fill = 0.86;
  const zoom = Math.min(fill / spanX, (h * fill) / (spanY * usableW));
  return {
    cx: ((b.lonMin + b.lonMax) / 2 + 180) / 360,
    cy: (top + bottom) / 2,
    zoom: Math.max(1, Math.min(14, zoom)),
  };
};

const jumpCamera = (inst: Instance, bounds: Bounds): void => {
  const rect = inst.canvas.getBoundingClientRect();
  const view = fitBounds(bounds, rect.width || 1000, rect.height || 600);
  clampView(view, rect.width || 1000, rect.height || 600);
  inst.targetView = view;
  inst.homed = false;
};

const createCameraControls = (inst: Instance): void => {
  const makeButton = (label: string, visibleLabel: string, action: () => void, className = ''): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `world-map__camera-btn ${className}`.trim();
    button.textContent = visibleLabel;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      action();
      inst.canvas.focus();
    });
    return button;
  };
  const zoomCentre = (factor: number): void => {
    const bounds = inst.canvas.getBoundingClientRect();
    zoomAt(inst, factor, viewWidth(bounds.width) / 2, bounds.height / 2, bounds);
  };
  const zoomGroup = document.createElement('div');
  zoomGroup.className = 'world-map__camera-group';
  zoomGroup.append(
    makeButton('Zoom in', '+', () => zoomCentre(1.18)),
    makeButton('Zoom out', '−', () => zoomCentre(1 / 1.18)),
    makeButton('Reset map view', 'Reset', () => resetWorldMapView()),
  );
  const jumpGroup = document.createElement('div');
  jumpGroup.className = 'world-map__camera-group world-map__camera-group--jumps';
  for (const jump of CAMERA_JUMPS) {
    const button = makeButton(jump.aria, jump.label, () => jumpCamera(inst, jump.bounds), 'world-map__camera-btn--jump');
    button.dataset.jump = jump.id;
    if (jump.short !== jump.label) {
      button.textContent = '';
      const long = document.createElement('span');
      long.className = 'world-map__camera-long';
      long.textContent = jump.label;
      const short = document.createElement('span');
      short.className = 'world-map__camera-short';
      short.textContent = jump.short;
      button.append(long, short);
    }
    jumpGroup.appendChild(button);
  }
  inst.cameraControls.append(zoomGroup, jumpGroup);
  const hint = document.createElement('span');
  hint.className = 'world-map__camera-hint';
  hint.textContent = 'Drag · scroll · arrows';
  inst.cameraControls.appendChild(hint);
};

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

const easeView = (inst: Instance, w: number, h: number): void => {
  const k = 0.18;
  inst.view.cx += (inst.targetView.cx - inst.view.cx) * k;
  inst.view.cy += (inst.targetView.cy - inst.view.cy) * k;
  inst.view.zoom += (inst.targetView.zoom - inst.view.zoom) * k;
  clampView(inst.view, w, h);
};

const arcControlPoint = (
  a: { x: number; y: number },
  b: { x: number; y: number },
  bow: number,
): { x: number; y: number } => {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.sqrt(dx * dx + dy * dy) || 1;
  return {
    x: mx - (dy / dist) * dist * bow,
    y: my + (dx / dist) * dist * bow - dist * 0.18,
  };
};

const drawArc = (
  ctx: CanvasRenderingContext2D,
  a: { x: number; y: number },
  b: { x: number; y: number },
  options: { color: string; width: number; alpha: number; dash?: number[]; dashOffset?: number; glow?: number; bow?: number },
): void => {
  const cp = arcControlPoint(a, b, options.bow ?? 0.22);
  ctx.save();
  ctx.globalAlpha = options.alpha;
  ctx.strokeStyle = options.color;
  ctx.lineWidth = options.width;
  ctx.lineCap = 'round';
  if (options.glow) {
    ctx.shadowColor = options.color;
    ctx.shadowBlur = options.glow;
  }
  if (options.dash) {
    ctx.setLineDash(options.dash);
    ctx.lineDashOffset = options.dashOffset ?? 0;
  }
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.quadraticCurveTo(cp.x, cp.y, b.x, b.y);
  ctx.stroke();
  ctx.restore();
};

const MARKER_MIN_GAP = 28;

/**
 * Faction marker positions: true geography, nudged apart only where two
 * markers would sit on top of each other (Beijing and Hangzhou at low zoom).
 */
const factionPositions = (inst: Instance, w: number, h: number): Map<string, Pt> => {
  const out = new Map<string, Pt>();
  for (const [id, geo] of Object.entries(FACTION_GEO)) {
    const wp = projectWorld(geo.lon, geo.lat);
    out.set(id, worldToScreen(inst, wp.x, wp.y, w, h));
  }
  const pts = [...out.values()];
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        let dx = pts[j].x - pts[i].x;
        let dy = pts[j].y - pts[i].y;
        let d = Math.hypot(dx, dy);
        if (d >= MARKER_MIN_GAP) continue;
        if (d < 0.01) { dx = 0; dy = 1; d = 1; }
        const push = (MARKER_MIN_GAP - d) / 2;
        const ux = dx / d;
        const uy = dy / d;
        pts[i].x -= ux * push;
        pts[i].y -= uy * push;
        pts[j].x += ux * push;
        pts[j].y += uy * push;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
};

type AssetPlacement = { asset: AssetView; anchor: Pt; pos: Pt; visible: boolean };

const ICON_CLEARANCE = 24;

/**
 * Asset icons sit on their true location unless that would stack them on a
 * faction marker or another asset; then they step out to the nearest free
 * spot and the renderer draws a thin leader line back to the anchor.
 */
const placeAssets = (inst: Instance, factions: Map<string, Pt>, w: number, h: number): AssetPlacement[] => {
  const usableW = viewWidth(w);
  const occupied: Pt[] = [...factions.values()];
  const result: AssetPlacement[] = [];
  const dirs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i * Math.PI) / 4 - Math.PI / 4);
  for (const asset of assetsOf(inst.props.state)) {
    const wp = projectWorld(asset.longitude, asset.latitude);
    const anchor = worldToScreen(inst, wp.x, wp.y, w, h);
    const free = (p: Pt): boolean => occupied.every((o) => Math.hypot(o.x - p.x, o.y - p.y) >= ICON_CLEARANCE);
    let pos = anchor;
    if (!free(pos)) {
      search: for (const dist of [30, 44, 58]) {
        for (const a of dirs) {
          const candidate = { x: anchor.x + Math.cos(a) * dist, y: anchor.y + Math.sin(a) * dist };
          if (candidate.x < 14 || candidate.x > usableW - 14 || candidate.y < 14 || candidate.y > h - 14) continue;
          if (free(candidate)) { pos = candidate; break search; }
        }
      }
    }
    occupied.push(pos);
    const visible = pos.x > -30 && pos.x < w + 30 && pos.y > -30 && pos.y < h + 30;
    result.push({ asset, anchor, pos, visible });
  }
  return result;
};

const textWidthCache = new Map<string, number>();
const measure = (ctx: CanvasRenderingContext2D, font: string, text: string): number => {
  const key = `${font}|${text}`;
  let width = textWidthCache.get(key);
  if (width === undefined) {
    ctx.save();
    ctx.font = font;
    width = ctx.measureText(text).width;
    ctx.restore();
    textWidthCache.set(key, width);
  }
  return width;
};

const FACTION_FONT = '600 12px "IBM Plex Mono", monospace';
const ASSET_FONT = '500 10px "IBM Plex Mono", monospace';
const REGION_FONT = '600 9px "IBM Plex Mono", monospace';

const drawFrame = (inst: Instance): void => {
  const { ctx, canvas } = inst;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.width / dpr;
  const h = canvas.height / dpr;
  if (w < 2 || h < 2) return;

  easeView(inst, w, h);

  const now = performance.now();
  const usableW = viewWidth(w);
  const s = viewScale(inst, usableW);
  const origin = worldToScreen(inst, 0, 0, w, h);
  const { state, negotiations, playerFactionId, selectedFactionId } = inst.props;

  const screenPos = factionPositions(inst, w, h);
  const assetPlacements = placeAssets(inst, screenPos, w, h);
  const assets = assetPlacements.map((p) => p.asset);
  const alignments = regionAlignments(assets);

  // Static base layer: redrawn only when something it depends on changes
  const glows: Glow[] = [];
  const glowScale = Math.sqrt(s / 1100);
  for (const faction of Object.values(state.factions)) {
    const pos = screenPos.get(faction.id);
    if (!pos) continue;
    const compute = Math.max(0, Math.min(100, faction.resources.compute));
    const rgb = hexToRgb(FACTION_MAP_COLORS[faction.id] ?? '#ffffff');
    if (faction.type === 'lab') {
      glows.push({ x: pos.x, y: pos.y, radius: (26 + compute * 0.62) * glowScale, rgb, alpha: 0.14 + (compute / 100) * 0.3 });
    } else {
      glows.push({ x: pos.x, y: pos.y, radius: 26 * glowScale, rgb, alpha: 0.1 });
    }
  }
  const key = [
    w, h, dpr,
    origin.x.toFixed(1), origin.y.toFixed(1), s.toFixed(1),
    inst.geometry ? 1 : 0, inst.dayReady ? 1 : 0,
    glows.map((g) => `${Math.round(g.x)},${Math.round(g.y)},${Math.round(g.radius)},${g.alpha.toFixed(2)}`).join(';'),
    [...alignments.entries()].map(([id, v]) => `${id}:${Math.round(v)}`).join(','),
  ].join('|');
  if (key !== inst.staticKey) {
    const sc = inst.staticCanvas;
    if (sc.width !== canvas.width || sc.height !== canvas.height) {
      sc.width = canvas.width;
      sc.height = canvas.height;
    }
    const sctx = sc.getContext('2d');
    if (sctx) {
      renderStaticLayer(sctx, {
        w, h, dpr,
        ox: origin.x,
        oy: origin.y,
        s,
        geometry: inst.geometry,
        dayImg: inst.dayReady ? inst.dayImg : null,
        theme: inst.theme,
        alignments,
        glows,
      });
      inst.staticKey = key;
    }
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(inst.staticCanvas, 0, 0, w, h);

  inst.lastFrame = { w, h, ox: origin.x, oy: origin.y, s };
  inst.assetPos = new Map(assetPlacements.map((p) => [p.asset.id, p.pos]));
  const regionAnchors = new Map<ContestedRegionId, Pt>();
  for (const region of CONTESTED_REGIONS) {
    const wp = projectWorld(region.anchor.lon, region.anchor.lat);
    regionAnchors.set(region.id, worldToScreen(inst, wp.x, wp.y, w, h));
  }
  inst.regionAnchors = regionAnchors;

  // Relationship arcs, collected first so selection can dim everything unrelated
  const arcs: ArcDef[] = [];
  for (const [k, tension] of state.tensions.entries()) {
    if (tension < 12) continue;
    const [a, b] = k.split(':');
    const pa = screenPos.get(a);
    const pb = screenPos.get(b);
    if (!pa || !pb) continue;
    arcs.push({ kind: 'tension', a, b, bow: 0.16, pa, pb, tension });
  }
  const allianceDrawn = new Set<string>();
  for (const [factionId, allies] of state.alliances.entries()) {
    for (const allyId of allies) {
      const k = tensionKeyFor(factionId, allyId);
      if (allianceDrawn.has(k)) continue;
      allianceDrawn.add(k);
      const pa = screenPos.get(factionId);
      const pb = screenPos.get(allyId);
      if (!pa || !pb) continue;
      arcs.push({ kind: 'alliance', a: factionId, b: allyId, bow: 0.1, pa, pb });
    }
  }
  for (const exchange of negotiations) {
    const pa = screenPos.get(exchange.fromFactionId);
    const pb = screenPos.get(exchange.toFactionId);
    if (!pa || !pb) continue;
    arcs.push({ kind: 'comms', a: exchange.fromFactionId, b: exchange.toFactionId, bow: 0.3, pa, pb, exchange });
  }
  inst.arcs = arcs;

  // Selection focus: the chosen faction (or pair) and whoever it is connected to stay bright
  const pair = inst.pair && selectedFactionId && (inst.pair.a === selectedFactionId || inst.pair.b === selectedFactionId) ? inst.pair : null;
  const focusIds = new Set<string>();
  if (selectedFactionId) {
    focusIds.add(selectedFactionId);
    if (pair) { focusIds.add(pair.a); focusIds.add(pair.b); }
    else for (const arc of arcs) {
      if (arc.a === selectedFactionId) focusIds.add(arc.b);
      else if (arc.b === selectedFactionId) focusIds.add(arc.a);
    }
  }
  const dimmed = (id: string): boolean => focusIds.size > 0 && !focusIds.has(id);
  const arcAlpha = (arc: ArcDef): number => {
    if (!selectedFactionId) return 1;
    if (pair) return (arc.a === pair.a && arc.b === pair.b) || (arc.a === pair.b && arc.b === pair.a) ? 1 : 0.1;
    return arc.a === selectedFactionId || arc.b === selectedFactionId ? 1 : 0.1;
  };
  const hoveredArc = inst.hover?.kind === 'arc' ? inst.hover.id : null;

  for (const arc of arcs) {
    const focus = arcAlpha(arc);
    const lift = hoveredArc === arcId(arc) ? 1 : 0;
    if (arc.kind === 'tension') {
      const tension = arc.tension ?? 0;
      drawArc(ctx, arc.pa, arc.pb, {
        color: '#ff4545',
        width: 1 + tension / 30 + lift,
        alpha: Math.min(0.8, 0.25 + tension / 110) * focus + lift * 0.15,
        glow: 8,
        bow: arc.bow,
      });
    } else if (arc.kind === 'alliance') {
      drawArc(ctx, arc.pa, arc.pb, { color: '#39e69a', width: 1.6 + lift, alpha: 0.7 * focus + lift * 0.2, glow: 6, bow: arc.bow });
    } else {
      drawArc(ctx, arc.pa, arc.pb, {
        color: '#5fd4ff',
        width: 1.4 + lift,
        alpha: 0.85 * focus,
        dash: [7, 9],
        dashOffset: -(now / 40) % 16,
        glow: 9,
        bow: arc.bow,
      });
    }
  }

  // Asset icons
  for (const placement of assetPlacements) {
    if (!placement.visible) continue;
    const { asset, anchor, pos } = placement;
    const color = FACTION_MAP_COLORS[asset.ownerId] ?? '#d8e6ff';
    const faded = dimmed(asset.ownerId);
    ctx.save();
    if (faded) ctx.globalAlpha = 0.35;
    if (Math.hypot(pos.x - anchor.x, pos.y - anchor.y) > 2) {
      ctx.save();
      ctx.strokeStyle = `rgba(${hexToRgb(color)}, 0.6)`;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(anchor.x, anchor.y);
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = `rgba(${hexToRgb(color)}, 0.9)`;
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    const aligned = typeof asset.alignment === 'number' ? alignmentRgb(asset.alignment) : null;
    drawAssetGlyph(ctx, asset.kind, pos.x, pos.y, 7, color, { alignmentRgb: aligned });
    const chosen = inst.card?.kind === 'asset' && inst.card.id === asset.id;
    const hovered = inst.hover?.kind === 'asset' && inst.hover.id === asset.id;
    if (chosen || hovered) {
      ctx.strokeStyle = chosen ? '#ffffff' : color;
      ctx.lineWidth = chosen ? 1.8 : 1.2;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 12.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Contested region highlight (hover or open card): a soft ring at the label anchor
  for (const region of CONTESTED_REGIONS) {
    const chosen = inst.card?.kind === 'region' && inst.card.id === region.id;
    const hovered = inst.hover?.kind === 'region' && inst.hover.id === region.id;
    const pos = regionAnchors.get(region.id);
    if (!pos || (!chosen && !hovered)) continue;
    ctx.save();
    ctx.strokeStyle = chosen ? 'rgba(255, 255, 255, 0.85)' : 'rgba(200, 182, 128, 0.85)';
    ctx.lineWidth = chosen ? 1.6 : 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Regions that are alive: a marker with the direction of last quarter's move, and a dot for unread messages
  for (const region of CONTESTED_REGIONS) {
    const flag = inst.props.regionFlags?.[region.id];
    const pos = regionAnchors.get(region.id);
    if (!flag || !pos) continue;
    if (flag.move) drawRegionMove(ctx, pos, flag.move);
    if (flag.unread > 0) drawRegionUnread(ctx, pos);
  }

  // Faction markers and the living layer (training pulse, launch countdown)
  const flags: Array<{ id: string; pos: Pt; n: number }> = [];
  for (const faction of Object.values(state.factions)) {
    const pos = screenPos.get(faction.id);
    if (!pos) continue;
    const color = FACTION_MAP_COLORS[faction.id] ?? '#ffffff';
    const live = liveFacts(state, playerFactionId, faction.id);
    if (live.trainingRun) drawTrainingPulse(ctx, pos, color, now, dimmed(faction.id));
    ctx.save();
    if (dimmed(faction.id)) ctx.globalAlpha = 0.38;
    drawMarker(ctx, faction, pos, {
      color,
      isPlayer: faction.id === playerFactionId,
      isSelected: faction.id === selectedFactionId,
      isHovered: inst.hover?.kind === 'faction' && inst.hover.id === faction.id,
      time: now,
    });
    ctx.restore();
    if (live.deploymentIn !== null) flags.push({ id: faction.id, pos, n: live.deploymentIn });
  }
  const flagRects: Rect[] = [];
  for (const flag of flags) flagRects.push(drawDeploymentFlag(ctx, flag.pos, flag.n, FACTION_MAP_COLORS[flag.id] ?? '#ffffff', dimmed(flag.id), now));

  // Labels with collision avoidance
  const items: LabelItem[] = [];
  const obstacles: Rect[] = [...flagRects];
  for (const pos of screenPos.values()) obstacles.push({ x: pos.x - 15, y: pos.y - 15, w: 30, h: 30 });
  for (const p of assetPlacements) if (p.visible) obstacles.push({ x: p.pos.x - 11, y: p.pos.y - 11, w: 22, h: 22 });

  const factionLabels = new Map<string, string>();
  for (const faction of Object.values(state.factions)) {
    const pos = screenPos.get(faction.id);
    const geo = FACTION_GEO[faction.id];
    if (!pos || !geo) continue;
    const text = factionLabel(faction, usableW) + (faction.id === playerFactionId ? ' · you' : '');
    factionLabels.set(faction.id, text);
    items.push({
      id: `f:${faction.id}`,
      anchor: pos,
      gap: 19,
      w: measure(ctx, FACTION_FONT, text) + 2,
      h: 16,
      priority: faction.id === playerFactionId ? 100 : faction.id === selectedFactionId ? 95 : 80,
      required: true,
      prefer: geo.prefer,
    });
  }
  for (const p of assetPlacements) {
    if (!p.visible) continue;
    items.push({
      id: `a:${p.asset.id}`,
      anchor: p.pos,
      gap: 12,
      w: measure(ctx, ASSET_FONT, p.asset.name) + 2,
      h: 13,
      priority: 40,
      required: false,
      prefer: 'below',
    });
  }
  for (const region of CONTESTED_REGIONS) {
    const pos = regionAnchors.get(region.id);
    if (!pos || pos.x < 0 || pos.x > usableW || pos.y < 0 || pos.y > h) continue;
    const text = region.label.toUpperCase();
    const tw = measure(ctx, REGION_FONT, text) + 2;
    items.push({
      id: `r:${region.id}`,
      anchor: pos,
      gap: -5.5,
      w: tw,
      h: 11,
      priority: 10,
      required: false,
      prefer: 'below',
    });
  }
  const placed = layoutLabels(items, obstacles, { x: 6, y: 6, w: usableW - 12, h: h - 12 });
  drawLabels(ctx, placed, factionLabels, assets, selectedFactionId, playerFactionId, alignments, dimmed, inst.card);

  syncHitAreas(inst, screenPos, assetPlacements, placed, w, h);
  const focusPoint: Pt | null = inst.card
    ? inst.card.kind === 'asset' ? inst.assetPos.get(inst.card.id) ?? null : regionAnchors.get(inst.card.id) ?? null
    : null;
  dockDossier(inst, screenPos, placed, focusPoint, w, h);
};

/** A small pill beside a region: who its alignment moved toward last quarter and by how much. Stays until the next quarter. */
const drawRegionMove = (ctx: CanvasRenderingContext2D, pos: Pt, move: number): void => {
  const toward = move > 0 ? 'US' : 'PRC';
  const [r, g, b] = alignmentRgb(move > 0 ? 100 : -100);
  const text = `toward ${toward} ${Math.round(Math.abs(move))}`;
  ctx.save();
  ctx.font = REGION_FONT;
  const w = ctx.measureText(text).width + 10;
  const x = pos.x + 11;
  const y = pos.y - 21;
  ctx.fillStyle = 'rgba(10, 16, 26, 0.88)';
  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, w, 13, 6.5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 5, y + 7);
  ctx.restore();
};

/** The rail's unread dot, on a region with messages waiting. */
const drawRegionUnread = (ctx: CanvasRenderingContext2D, pos: Pt): void => {
  ctx.save();
  ctx.shadowColor = 'rgba(47, 168, 208, 0.7)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#2fa8d0';
  ctx.strokeStyle = '#0e1621';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(pos.x - 12, pos.y - 12, 4.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fill();
  ctx.restore();
};

/** Slow expanding rings around a lab that is running a training run. */
const drawTrainingPulse = (ctx: CanvasRenderingContext2D, pos: Pt, color: string, time: number, faded: boolean): void => {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  for (const offset of [0, 0.5]) {
    const phase = ((time / 2400) + offset) % 1;
    ctx.globalAlpha = (faded ? 0.12 : 0.55) * (1 - phase);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 15 + phase * 22, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
};

/** Countdown flag above a lab with an announced launch window: "2Q" until it opens. Returns its rect. */
const drawDeploymentFlag = (
  ctx: CanvasRenderingContext2D,
  pos: Pt,
  quarters: number,
  color: string,
  faded: boolean,
  time: number,
): Rect => {
  const text = quarters === 0 ? 'NOW' : `${quarters}Q`;
  ctx.save();
  ctx.font = '700 10px "IBM Plex Mono", monospace';
  const tw = ctx.measureText(text).width;
  const w = tw + 24;
  const h = 17;
  const x = Math.round(pos.x - w / 2);
  const y = Math.round(pos.y - 24 - h);
  ctx.globalAlpha = faded ? 0.4 : 1;
  const blink = quarters <= 1 ? 0.6 + 0.4 * Math.sin(time / 260) : 1;
  ctx.fillStyle = 'rgba(8, 15, 26, 0.92)';
  ctx.strokeStyle = `rgba(255, 184, 77, ${blink})`;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 4);
  ctx.fill();
  ctx.stroke();
  // Pole and pennant
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x + 7, y + 4);
  ctx.lineTo(x + 7, y + h - 4);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + 7, y + 4);
  ctx.lineTo(x + 13, y + 6.5);
  ctx.lineTo(x + 7, y + 9);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffd89a';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, x + 18, y + h / 2 + 0.5);
  ctx.restore();
  return { x, y, w, h };
};

const drawLabels = (
  ctx: CanvasRenderingContext2D,
  placed: Map<string, PlacedLabel>,
  factionLabels: Map<string, string>,
  assets: AssetView[],
  selectedFactionId: string | null,
  playerFactionId: string,
  alignments: Map<ContestedRegionId, number>,
  dimmed: (id: string) => boolean,
  card: CardSel | null,
): void => {
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const halo = (text: string, x: number, y: number, fill: string, width: number): void => {
    ctx.lineWidth = width;
    ctx.strokeStyle = 'rgba(3, 8, 15, 0.88)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
  };
  for (const [id, label] of placed) {
    const [kind, ref] = [id.slice(0, 1), id.slice(2)];
    if (kind === 'f') {
      ctx.font = FACTION_FONT;
      const strong = ref === selectedFactionId || ref === playerFactionId;
      ctx.globalAlpha = dimmed(ref) ? 0.4 : 1;
      halo(factionLabels.get(ref) ?? ref, label.x, label.y, strong ? '#ffffff' : '#e3eefc', 3.5);
      ctx.globalAlpha = 1;
    } else if (kind === 'a') {
      ctx.font = ASSET_FONT;
      const asset = assets.find((a) => a.id === ref);
      ctx.globalAlpha = asset && dimmed(asset.ownerId) ? 0.4 : 1;
      const chosen = card?.kind === 'asset' && card.id === ref;
      halo(asset?.name ?? ref, label.x, label.y, chosen ? '#ffffff' : 'rgba(206, 224, 246, 0.82)', 3);
      ctx.globalAlpha = 1;
    } else {
      ctx.font = REGION_FONT;
      const alignment = alignments.get(ref as ContestedRegionId);
      const [r, g, b] = alignmentRgb(alignment);
      if (card?.kind === 'region' && card.id === ref) ctx.font = '700 9px "IBM Plex Mono", monospace';
      halo(CONTESTED_REGIONS.find((c) => c.id === ref)?.label.toUpperCase() ?? ref, label.x, label.y, `rgba(${r}, ${g}, ${b}, 0.9)`, 3);
    }
  }
  ctx.restore();
};

const drawMarker = (
  ctx: CanvasRenderingContext2D,
  faction: FactionState,
  pos: Pt,
  opts: { color: string; isPlayer: boolean; isSelected: boolean; isHovered?: boolean; time: number },
): void => {
  const { color, isPlayer, isSelected, time } = opts;
  const pulse = 1 + 0.12 * Math.sin(time / 320);

  // Capability ring
  const ringR = 12;
  const capShare = Math.max(0.02, Math.min(1, faction.capabilityScore / 100));
  ctx.save();
  ctx.fillStyle = 'rgba(4, 9, 16, 0.55)';
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, ringR + 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, ringR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, ringR, -Math.PI / 2, -Math.PI / 2 + capShare * Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Core glyph: circle = lab, diamond = government
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = isPlayer ? '#ffffff' : 'rgba(255,255,255,0.7)';
  ctx.lineWidth = isPlayer ? 2 : 1.2;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  if (faction.type === 'lab') {
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 6 * (isSelected ? pulse : 1), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    const r = 7 * (isSelected ? pulse : 1);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y - r);
    ctx.lineTo(pos.x + r, pos.y);
    ctx.lineTo(pos.x, pos.y + r);
    ctx.lineTo(pos.x - r, pos.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  if (opts.isHovered && !isSelected) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Selection pulse ring
  if (isSelected) {
    const phase = (time % 1600) / 1600;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.7 * (1 - phase);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 14 + phase * 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
};

// ---------------------------------------------------------------------------
// DOM overlays: hit areas, dossier docking, legend
// ---------------------------------------------------------------------------

const placeButton = (btn: HTMLElement, x: number, y: number): void => {
  const transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  if (btn.dataset.t !== transform) {
    btn.dataset.t = transform;
    btn.style.transform = transform;
  }
};

const setDisplay = (el: HTMLElement, visible: boolean): void => {
  const display = visible ? 'block' : 'none';
  if (el.style.display !== display) el.style.display = display;
};

const syncHitAreas = (
  inst: Instance,
  screenPos: Map<string, Pt>,
  assetPlacements: AssetPlacement[],
  placed: Map<string, PlacedLabel>,
  w: number,
  h: number,
): void => {
  for (const [factionId, pos] of screenPos.entries()) {
    let btn = inst.hitLayer.querySelector<HTMLButtonElement>(
      `.world-map__marker[data-faction-id="${factionId}"]`,
    );
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'world-map__marker';
      btn.dataset.factionId = factionId;
      const core = document.createElement('span');
      core.className = 'world-map__marker-core';
      btn.appendChild(core);
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        const current = inst.props.selectedFactionId;
        selectFaction(inst, current === factionId && !inst.pair ? null : factionId);
      });
      wireHover(inst, btn, { kind: 'faction', id: factionId });
      inst.hitLayer.appendChild(btn);
    }
    const visible = pos.x > -30 && pos.x < w + 30 && pos.y > -30 && pos.y < h + 30;
    setDisplay(btn, visible);
    placeButton(btn, pos.x - 16, pos.y - 16);
    const label = inst.props.state.factions[factionId]?.name ?? factionId;
    if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
    const pressed = String(inst.props.selectedFactionId === factionId);
    if (btn.getAttribute('aria-pressed') !== pressed) btn.setAttribute('aria-pressed', pressed);
  }

  for (const placement of assetPlacements) {
    const { asset, pos, visible } = placement;
    let marker = inst.hitLayer.querySelector<HTMLButtonElement>(
      `.world-map__asset-marker[data-asset-id="${asset.id}"]`,
    );
    if (!marker) {
      marker = document.createElement('button');
      marker.type = 'button';
      marker.className = 'world-map__asset-marker';
      marker.dataset.assetId = asset.id;
      marker.addEventListener('click', (event) => {
        event.stopPropagation();
        const open = inst.card?.kind === 'asset' && inst.card.id === asset.id;
        if (open) clearSelection(inst);
        else selectCard(inst, { kind: 'asset', id: asset.id });
      });
      wireHover(inst, marker, { kind: 'asset', id: asset.id });
      inst.hitLayer.appendChild(marker);
    }
    marker.dataset.kind = asset.kind;
    const alignmentNote = typeof asset.alignment === 'number'
      ? ` Alignment: ${alignmentLabel(asset.alignment)} (${Math.round(asset.alignment)}).`
      : '';
    const text = `${asset.name}, ${glyphSpec(asset.kind).label.toLowerCase()} asset of ${inst.props.state.factions[asset.ownerId]?.name ?? asset.ownerId}.${alignmentNote}`;
    if (marker.getAttribute('aria-label') !== text) marker.setAttribute('aria-label', text);
    placeButton(marker, pos.x - 13, pos.y - 13);
    setDisplay(marker, visible);
  }

  for (const region of CONTESTED_REGIONS) {
    const anchor = inst.regionAnchors.get(region.id);
    if (!anchor) continue;
    let btn = inst.hitLayer.querySelector<HTMLButtonElement>(`.world-map__region-marker[data-region-id="${region.id}"]`);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'world-map__region-marker';
      btn.dataset.regionId = region.id;
      btn.setAttribute('aria-label', `${region.label}, contested region`);
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        const open = inst.card?.kind === 'region' && inst.card.id === region.id;
        if (open) clearSelection(inst);
        else selectCard(inst, { kind: 'region', id: region.id });
      });
      wireHover(inst, btn, { kind: 'region', id: region.id });
      inst.hitLayer.appendChild(btn);
    }
    // The label's rect when one was placed, otherwise a small target on the anchor
    const rect = placed.get(`r:${region.id}`)?.rect;
    const cx = rect ? rect.x + rect.w / 2 : anchor.x;
    const cy = rect ? rect.y + rect.h / 2 : anchor.y;
    const bw = rect ? Math.max(28, rect.w + 6) : 28;
    const bh = rect ? Math.max(16, rect.h + 6) : 16;
    if (btn.dataset.size !== `${Math.round(bw)}x${Math.round(bh)}`) {
      btn.dataset.size = `${Math.round(bw)}x${Math.round(bh)}`;
      btn.style.width = `${Math.round(bw)}px`;
      btn.style.height = `${Math.round(bh)}px`;
    }
    placeButton(btn, cx - bw / 2, cy - bh / 2);
    setDisplay(btn, !!rect || (anchor.x > 0 && anchor.x < viewWidth(w) && anchor.y > 0 && anchor.y < h));
  }

  // Arc buttons: keyboard and touch access to relationship lines (midpoint of each arc)
  const liveArcs = new Set<string>();
  for (const arc of inst.arcs) {
    const id = arcId(arc);
    liveArcs.add(id);
    let btn = inst.hitLayer.querySelector<HTMLButtonElement>(`.world-map__arc-marker[data-arc-id="${id}"]`);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `world-map__arc-marker world-map__arc-marker--${arc.kind}`;
      btn.dataset.arcId = id;
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        selectPair(inst, arc.a, arc.b);
      });
      wireHover(inst, btn, { kind: 'arc', id });
      inst.hitLayer.appendChild(btn);
    }
    const names = `${inst.props.state.factions[arc.a]?.name ?? arc.a} and ${inst.props.state.factions[arc.b]?.name ?? arc.b}`;
    const kindLabel = arc.kind === 'comms' ? 'diplomatic message' : arc.kind === 'alliance' ? 'alliance' : 'tension';
    const label = `${names}: ${kindLabel}`;
    if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
    const mid = arcPoint(arc, 0.5);
    placeButton(btn, mid.x - 9, mid.y - 9);
    setDisplay(btn, mid.x > 0 && mid.x < viewWidth(w) && mid.y > 0 && mid.y < h);
  }
  inst.hitLayer.querySelectorAll<HTMLElement>('.world-map__arc-marker').forEach((btn) => {
    if (!liveArcs.has(btn.dataset.arcId ?? '')) {
      if (inst.hover?.kind === 'arc' && inst.hover.id === btn.dataset.arcId) hideTooltip(inst);
      btn.remove();
    }
  });
};

const rectOverlap = (a: Rect, b: Rect): number => {
  const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ow > 0 && oh > 0 ? ow * oh : 0;
};

/**
 * Dock the inspector or card in the free corner that covers the fewest
 * markers, never the selected one. Re-evaluated only when the current dock
 * starts to collide (camera moved) so it does not wander.
 */
const dockDossier = (
  inst: Instance,
  screenPos: Map<string, Pt>,
  placed: Map<string, PlacedLabel>,
  focusPoint: Pt | null,
  w: number,
  h: number,
): void => {
  const el = inst.dossierEl;
  if (!el) return;
  if (!inst.dossierSizes) {
    // Natural sizes: the max-height that makes a tall panel scroll must not hide how tall it wants to be
    const previousMax = el.style.maxHeight;
    el.style.maxHeight = 'none';
    el.classList.remove('world-map__dossier--wide');
    const normal = { w: el.offsetWidth, h: el.offsetHeight };
    el.classList.add('world-map__dossier--wide');
    const wide = { w: el.offsetWidth, h: el.offsetHeight };
    el.classList.remove('world-map__dossier--wide');
    el.style.maxHeight = previousMax;
    inst.dossierSizes = { normal, wide };
  }
  const usableW = viewWidth(w);
  const { normal, wide } = inst.dossierSizes;
  if (normal.w < 10 || normal.h < 10) return;
  const margin = 12;
  const selected = inst.props.selectedFactionId;

  const obstacles: Array<{ rect: Rect; weight: number }> = [];
  for (const [id, pos] of screenPos) {
    obstacles.push({ rect: { x: pos.x - 18, y: pos.y - 18, w: 36, h: 36 }, weight: id === selected ? 1e5 : 60 });
    const label = placed.get(`f:${id}`);
    if (label) obstacles.push({ rect: label.rect, weight: id === selected ? 1e4 : 20 });
  }
  for (const [id, pos] of inst.assetPos) {
    const isFocus = !!focusPoint && Math.hypot(pos.x - focusPoint.x, pos.y - focusPoint.y) < 1;
    obstacles.push({ rect: { x: pos.x - 14, y: pos.y - 14, w: 28, h: 28 }, weight: isFocus ? 1e5 : 12 });
    void id;
  }
  if (focusPoint) obstacles.push({ rect: { x: focusPoint.x - 20, y: focusPoint.y - 20, w: 40, h: 40 }, weight: 1e5 });
  // Camera controls (top-left) and legend (bottom-left)
  const legendH = inst.legendEl.offsetHeight || 30;
  const legendW = inst.legendEl.offsetWidth || 90;
  const controlsW = inst.cameraControls.offsetWidth || 260;
  const controlsH = inst.cameraControls.offsetHeight || 44;
  obstacles.push({ rect: { x: 0, y: 0, w: controlsW + margin, h: controlsH + margin }, weight: 1e3 });
  obstacles.push({ rect: { x: 0, y: h - legendH - margin, w: legendW + margin, h: legendH + margin }, weight: 5 });

  const roomBelow = inst.root.clientHeight - h - 8;
  const top = controlsH + margin * 2;
  // A candidate is a column position plus a vertical alignment. Its height is clamped to the
  // room it has (the panel then scrolls its body); the camera strip is only cleared where it reaches.
  const dock = (x: number, align: 'top' | 'bottom', size: { w: number; h: number }, isWide: boolean): Dock => {
    const yTop = x >= controlsW + margin ? margin : top;
    const he = Math.max(120, Math.min(size.h, h - yTop - margin));
    const y = align === 'top' ? yTop : h - he - margin;
    return { x: Math.round(x), y: Math.round(y), w: size.w, h: he, wide: isWide, natural: size.h };
  };
  const right = usableW - normal.w - margin;
  const wideX = (usableW - wide.w) / 2;
  const candidates: Dock[] = [
    dock(right, 'top', normal, false),
    dock(right, 'bottom', normal, false),
    dock(margin, 'bottom', normal, false),
    dock(margin, 'top', normal, false),
    dock((usableW - normal.w) / 2, 'bottom', normal, false),
    dock((usableW - normal.w) / 2, 'top', normal, false),
    // Short and wide when no tall column is free (narrow or low panels)
    dock(wideX, 'bottom', wide, true),
    dock(wideX, 'top', wide, true),
  ];
  // Stacked layout (map above the rail): last resort is to slide over the
  // console just below the band, which never hides a marker.
  if (w <= 980 && roomBelow > 120) {
    const d: Dock = { x: Math.round(wideX), y: h + 6, w: wide.w, h: Math.min(wide.h, roomBelow), wide: true, natural: wide.h, outside: true };
    candidates.push(d);
  }
  const cost = (d: Dock): number => {
    let total = d.h < d.natural ? 40 : 0;
    for (const o of obstacles) total += rectOverlap(d, o.rect) > 0 ? o.weight : 0;
    if (!d.outside && (d.x < 0 || d.y < 0 || d.x + d.w > usableW + 1 || d.y + d.h > h + 1)) total += 5e3;
    return total;
  };
  let best = candidates[0];
  let bestCost = Infinity;
  for (const c of candidates) {
    const cc = cost(c);
    if (cc < bestCost) { best = c; bestCost = cc; }
  }
  const current = inst.dossierDock;
  const keep = current && cost(current) <= bestCost + 0.5 ? current : best;
  if (keep !== current) {
    inst.dossierDock = keep;
    el.classList.toggle('world-map__dossier--wide', keep.wide);
    el.style.left = `${keep.x}px`;
    el.style.top = `${keep.y}px`;
    el.style.maxHeight = keep.outside || keep.h < keep.natural ? `${keep.h}px` : '';
    el.style.visibility = 'visible';
  }
};

/** Inspector for the selected faction, or the card for the selected asset or region. */
const buildOverlay = (inst: Instance): HTMLElement | null => {
  const { props, callbacks } = inst;
  const { state, playerFactionId } = props;
  const selected = props.selectedFactionId;

  if (selected) {
    const facts = factionFacts(state, playerFactionId, selected);
    if (!facts) return null;
    const pair = inst.pair && (inst.pair.a === selected || inst.pair.b === selected) ? inst.pair : null;
    let pairView: Parameters<typeof buildInspector>[0]['pair'] = null;
    if (pair) {
      const name = (id: string): string => state.factions[id]?.name ?? id;
      const latest = [...props.negotiations].reverse().find(
        (n) => (n.fromFactionId === pair.a && n.toFactionId === pair.b) || (n.fromFactionId === pair.b && n.toFactionId === pair.a),
      );
      const involvesPlayer = pair.a === playerFactionId || pair.b === playerFactionId;
      const other = pair.a === selected ? pair.b : pair.a;
      pairView = {
        aName: name(pair.a),
        bName: name(pair.b),
        tension: pairTension(state, pair.a, pair.b),
        latest: latest ? `${name(latest.fromFactionId)}: ${latest.message}` : null,
        extraMessage: involvesPlayer ? null : { id: other, name: name(other) },
      };
    }
    return buildInspector({
      facts,
      color: factionColor(selected),
      actionsEnabled: props.campaignStarted && !facts.isPlayer,
      targetActions: props.targetActions,
      ownAgreements: facts.isPlayer ? agreementFacts(state, playerFactionId) : [],
      pair: pairView,
      onClose: () => selectFaction(inst, null),
      onMessage: callbacks.onOpenChat ? (id) => callbacks.onOpenChat?.(id) : undefined,
      onTarget: (actionId, id) => callbacks.onTargetAction(actionId, id),
      onOffer: callbacks.onOfferAgreement || callbacks.onSeedDirective
        ? (kind, id) => {
          if (callbacks.onOfferAgreement) callbacks.onOfferAgreement(kind, id);
          else callbacks.onSeedDirective?.(agreementDirective(state, kind, id));
        }
        : undefined,
    });
  }

  if (inst.card) {
    let card: MapCard | null = null;
    let color = '#d8e6ff';
    if (inst.card.kind === 'asset') {
      const id = inst.card.id;
      const asset = assetsOf(state).find((a) => a.id === id);
      if (asset) {
        card = assetCard(state, playerFactionId, asset);
        color = factionColor(asset.ownerId);
      }
    } else {
      card = regionCard(state, playerFactionId, inst.card.id);
      if (card) color = `rgb(${alignmentRgb(card.alignment ?? undefined).join(', ')})`;
    }
    if (!card) return null;
    return buildCard({
      card,
      color,
      actionsEnabled: props.campaignStarted && !!callbacks.onSeedDirective,
      onClose: () => clearSelection(inst),
      onOrder: (text) => callbacks.onSeedDirective?.(text),
      onTalk: callbacks.onTalkToRegion,
      onOrdersAbout: callbacks.onSeedDirective,
    });
  }
  return null;
};

// ---------------------------------------------------------------------------
// Legend (collapsed by default; the player's choice is remembered)
// ---------------------------------------------------------------------------

const readLegendPref = (): boolean => {
  try {
    return window.localStorage.getItem(LEGEND_STORAGE_KEY) === 'open';
  } catch {
    return false;
  }
};

const writeLegendPref = (open: boolean): void => {
  try {
    window.localStorage.setItem(LEGEND_STORAGE_KEY, open ? 'open' : 'closed');
  } catch {
    // Storage can be blocked; the legend then simply starts collapsed each time.
  }
};

const LEGEND_LINES: Array<[string, string]> = [
  ['tension', 'Tension'],
  ['alliance', 'Alliance'],
  ['comms', 'Diplomatic traffic'],
];

const buildLegend = (): HTMLElement => {
  const legend = document.createElement('details');
  legend.className = 'world-map__legend world-map__legend--hud';
  legend.open = readLegendPref();
  legend.addEventListener('toggle', () => writeLegendPref(legend.open));
  const summary = document.createElement('summary');
  summary.className = 'world-map__legend-toggle';
  summary.setAttribute('aria-label', 'Map legend');
  // Written on the click itself (the toggle event is asynchronous), so a quick reload keeps the choice
  summary.addEventListener('click', () => writeLegendPref(!legend.open));
  summary.innerHTML = `${svgIcon('compass')}<span>Legend</span>`;
  legend.appendChild(summary);

  const body = document.createElement('div');
  body.className = 'world-map__legend-body';
  const group = (title: string, entries: string[]): string =>
    `<div class="world-map__legend-group"><span class="world-map__legend-heading">${title}</span>${entries.join('')}</div>`;
  const lines = LEGEND_LINES.map(
    ([cls, label]) =>
      `<span class="world-map__legend-item"><span class="world-map__legend-line world-map__legend-line--${cls}"></span>${label}</span>`,
  );
  const kinds = ASSET_KINDS.map(
    (kind) => `<span class="world-map__legend-item world-map__legend-item--asset" data-kind="${kind}">${assetGlyphSvg(kind)}${ASSET_GLYPHS[kind].label}</span>`,
  );
  const regions = [
    '<span class="world-map__legend-item"><span class="world-map__legend-swatch world-map__legend-swatch--contested"></span>Contested region</span>',
    '<span class="world-map__legend-item"><span class="world-map__legend-swatch world-map__legend-swatch--us"></span>US bloc</span>',
    '<span class="world-map__legend-item"><span class="world-map__legend-swatch world-map__legend-swatch--cn"></span>PRC bloc</span>',
    '<span class="world-map__legend-item"><span class="world-map__legend-swatch world-map__legend-swatch--glow"></span>Lab glow = compute</span>',
  ];
  const live = [
    '<span class="world-map__legend-item"><span class="world-map__legend-swatch world-map__legend-swatch--pulse"></span>Training run</span>',
    '<span class="world-map__legend-item"><span class="world-map__legend-swatch world-map__legend-swatch--flag"></span>Launch window</span>',
  ];
  body.innerHTML =
    group('Relations', lines.concat(live)) + group('Assets', kinds) + group('Regions', regions) +
    '<div class="world-map__legend-tip">Hover for facts. Click a marker, asset, region or line to inspect it. Esc clears.</div>';
  legend.appendChild(body);
  return legend;
};

// ---------------------------------------------------------------------------
// Console: diplomatic traffic, world relations, events
// ---------------------------------------------------------------------------

const buildTrafficPanel = (inst: Instance): HTMLElement => {
  const { props } = inst;
  const feed = document.createElement('div');
  feed.className = 'world-map__feed';

  if (!props.negotiations.length) {
    const empty = document.createElement('div');
    empty.className = 'world-map__feed-empty';
    empty.textContent = props.campaignStarted
      ? 'No intercepts this quarter. Advance the turn to open the diplomatic phase.'
      : 'Start the campaign to see factions negotiate.';
    feed.appendChild(empty);
    return feed;
  }

  for (const exchange of props.negotiations.slice(0, 10)) {
    const item = document.createElement('div');
    item.className = 'world-map__feed-item';
    item.dataset.intent = exchange.intent;
    const from = props.state.factions[exchange.fromFactionId]?.name ?? exchange.fromFactionId;
    const to = props.state.factions[exchange.toFactionId]?.name ?? exchange.toFactionId;
    const meta = document.createElement('div');
    meta.className = 'world-map__feed-meta';
    meta.textContent = `${from} → ${to} · ${INTENT_LABELS[exchange.intent] ?? exchange.intent}`;
    const body = document.createElement('div');
    body.className = 'world-map__feed-message';
    body.textContent = exchange.message;
    item.append(meta, body);
    feed.appendChild(item);
  }
  return feed;
};

const relationsSection = (title: string, rows: string[], empty: string): string =>
  `<section class="world-map__relations-col"><div class="world-map__relations-title">${title}</div>` +
  (rows.length ? rows.join('') : `<div class="world-map__relations-empty">${empty}</div>`) +
  '</section>';

const buildRelationsPanel = (inst: Instance): HTMLElement => {
  const { state } = inst.props;
  const name = (id: string): string => state.factions[id]?.name ?? id;

  const allianceRows: string[] = [];
  const seen = new Set<string>();
  for (const [factionId, allies] of state.alliances.entries()) {
    for (const allyId of allies) {
      const key = tensionKeyFor(factionId, allyId);
      if (seen.has(key)) continue;
      seen.add(key);
      allianceRows.push(
        `<div class="world-map__relations-row world-map__relations-row--alliance">${svgIcon('handshake')} ${escapeHtmlWM(`${name(factionId)} + ${name(allyId)}`)}</div>`,
      );
    }
  }

  const tensionRows = [...state.tensions.entries()]
    .filter(([, value]) => value >= 15)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([key, value]) => {
      const [a, b] = key.split(':');
      return `<div class="world-map__relations-row world-map__relations-row--tension">${svgIcon('zap')} ${escapeHtmlWM(`${name(a)} ↔ ${name(b)}`)}<span class="world-map__relations-value">${Math.round(value)}</span></div>`;
    });

  const alignments = regionAlignments(assetsOf(state));
  const regionRows = CONTESTED_REGIONS.filter((r) => alignments.has(r.id)).map((r) => {
    const a = alignments.get(r.id) as number;
    const [cr, cg, cb] = alignmentRgb(a);
    const signed = `${a > 0 ? '+' : ''}${Math.round(a)}`;
    return `<div class="world-map__relations-row"><span class="world-map__relations-dot" style="background:rgb(${cr},${cg},${cb})"></span>${escapeHtmlWM(r.label)} <span class="world-map__relations-note">${alignmentLabel(a)}</span><span class="world-map__relations-value">${signed}</span></div>`;
  });

  const panel = document.createElement('div');
  panel.className = 'world-map__relations';
  panel.innerHTML =
    relationsSection('Alliances', allianceRows, 'No active alliances.') +
    relationsSection('Hottest tensions', tensionRows, 'No tension above background level.') +
    (regionRows.length ? relationsSection('Contested regions', regionRows, '') : '');
  return panel;
};

const buildEventsPanel = (inst: Instance): HTMLElement => {
  const log = inst.props.state.log ?? [];
  const panel = document.createElement('div');
  panel.className = 'world-map__events';
  if (!log.length) {
    const empty = document.createElement('div');
    empty.className = 'world-map__feed-empty';
    empty.textContent = 'No events recorded yet.';
    panel.appendChild(empty);
    return panel;
  }
  for (const line of log.slice(-14).reverse()) {
    const row = document.createElement('div');
    row.className = 'world-map__event-row';
    row.textContent = line;
    panel.appendChild(row);
  }
  return panel;
};

const TAB_LABELS: Array<[ConsoleTab, string]> = [
  ['traffic', 'Diplomatic traffic'],
  ['relations', 'World relations'],
  ['events', 'Events'],
];

const buildConsole = (inst: Instance): void => {
  const { props, consoleTabs, consoleBody } = inst;
  consoleTabs.replaceChildren();
  consoleBody.replaceChildren();

  const counts: Record<ConsoleTab, number | null> = {
    traffic: props.negotiations.length,
    relations: null,
    events: props.state.log?.length ?? 0,
  };

  const select = (tab: ConsoleTab, focus = false): void => {
    activeTab = tab;
    consoleTabs.querySelectorAll<HTMLButtonElement>('.world-map__console-tab').forEach((btn) => {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      if (on && focus) btn.focus();
    });
    consoleBody.querySelectorAll<HTMLElement>('.world-map__console-panel').forEach((panel) => {
      panel.hidden = panel.dataset.tab !== tab;
    });
  };

  const panels: Record<ConsoleTab, HTMLElement> = {
    traffic: buildTrafficPanel(inst),
    relations: buildRelationsPanel(inst),
    events: buildEventsPanel(inst),
  };

  TAB_LABELS.forEach(([tab, label], index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'world-map__console-tab';
    btn.dataset.tab = tab;
    btn.id = `worldMapTab-${tab}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-controls', `worldMapPanel-${tab}`);
    btn.textContent = label;
    const count = counts[tab];
    if (count !== null && count > 0) {
      const badge = document.createElement('span');
      badge.className = 'world-map__console-count';
      badge.textContent = String(count);
      btn.appendChild(badge);
    }
    btn.addEventListener('click', () => select(tab));
    btn.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      const next = (index + (event.key === 'ArrowRight' ? 1 : TAB_LABELS.length - 1)) % TAB_LABELS.length;
      select(TAB_LABELS[next][0], true);
    });
    consoleTabs.appendChild(btn);

    const panel = panels[tab];
    const wrap = document.createElement('div');
    wrap.className = 'world-map__console-panel';
    wrap.dataset.tab = tab;
    wrap.id = `worldMapPanel-${tab}`;
    wrap.setAttribute('role', 'tabpanel');
    wrap.setAttribute('aria-labelledby', btn.id);
    wrap.appendChild(panel);
    consoleBody.appendChild(wrap);
  });
  select(activeTab);
};

/** Show a transient phase-status line on the map HUD (e.g. "Factions negotiating..."). */
export const setWorldMapStatus = (text: string | null): void => {
  if (!instance) return;
  instance.statusEl.textContent = text ?? '';
  instance.statusEl.classList.toggle('is-visible', !!text);
};

const syncOverlays = (inst: Instance): void => {
  const state = inst.props.state;
  const selected = inst.props.selectedFactionId;
  // A pair focus only lives while one of its sides is selected; a faction selected from outside closes a card
  if (inst.pair && selected !== inst.pair.a && selected !== inst.pair.b) inst.pair = null;
  if (inst.card && selected) inst.card = null;
  const propsKey = JSON.stringify({
    sel: inst.props.selectedFactionId,
    neg: inst.props.negotiations.map((n) => `${n.fromFactionId}>${n.toFactionId}:${n.intent}:${n.message}`),
    started: inst.props.campaignStarted,
    actions: inst.props.targetActions.map((a) => a.id),
    alliances: [...state.alliances.entries()].map(([k, v]) => `${k}:${v.join(',')}`),
    tensions: [...state.tensions.entries()].map(([k, v]) => `${k}:${Math.round(v)}`),
    assets: assetsOf(state).map((a) => `${a.id}:${a.ownerId}:${a.longitude}:${a.latitude}:${a.alignment ?? ''}`),
    log: [state.log?.length ?? 0, state.log?.[state.log.length - 1] ?? ''],
    turn: state.turn,
    facts: inst.props.selectedFactionId
      ? [
        factionFacts(state, inst.props.playerFactionId, inst.props.selectedFactionId),
        inst.props.selectedFactionId === inst.props.playerFactionId ? agreementFacts(state, inst.props.playerFactionId) : null,
      ]
      : null,
    card: inst.card,
    pair: inst.pair,
    cardData: inst.card
      ? inst.card.kind === 'asset'
        ? (() => {
          const asset = assetsOf(state).find((a) => a.id === inst.card!.id);
          return asset ? assetCard(state, inst.props.playerFactionId, asset) : null;
        })()
        : regionCard(state, inst.props.playerFactionId, inst.card.id as ContestedRegionId)
      : null,
  });
  if (propsKey === inst.lastPropsKey) return;
  inst.lastPropsKey = propsKey;

  inst.dossierEl?.remove();
  inst.dossierEl = buildOverlay(inst);
  inst.dossierSizes = null;
  inst.dossierDock = null;
  if (inst.dossierEl) inst.hudLayer.appendChild(inst.dossierEl);
  buildConsole(inst);
};
