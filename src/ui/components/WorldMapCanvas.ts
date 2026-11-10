import type { GameState, FactionState } from '../../core/types.js';
import { icon as svgIcon } from '../icons.js';
import type { NegotiationExchange } from '../../ai/negotiation.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { getObservedFaction } from '../../core/intelligence.js';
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
};

export type WorldMapCallbacks = {
  onSelectFaction: (factionId: string | null) => void;
  onTargetAction: (actionId: string, targetFactionId: string) => void;
  onOpenChat?: (factionId: string) => void;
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

type Dock = { x: number; y: number; w: number; h: number; wide: boolean; outside?: boolean };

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
let legendOpenPref: boolean | null = null;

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

  hudLayer.appendChild(inst.legendEl);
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

  el.addEventListener('pointerdown', (event) => {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragging = true;
    moved = false;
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
    if (!dragging) return;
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

  el.addEventListener('click', () => {
    if (moved) { moved = false; return; }
    inst.callbacks.onSelectFaction(null);
  });

  el.addEventListener('wheel', (event) => {
    event.preventDefault();
    const rect = el.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const factor = event.deltaY > 0 ? 1 / 1.18 : 1.18;
    zoomAt(inst, factor, mx, my, rect);
  }, { passive: false });

  el.tabIndex = 0;
  el.setAttribute('role', 'application');
  el.setAttribute('aria-label', 'Strategic world map. Drag to pan, scroll to zoom, or use the map controls.');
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
};

const createCameraControls = (inst: Instance): void => {
  const makeButton = (label: string, visibleLabel: string, action: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'world-map__camera-btn';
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
  inst.cameraControls.append(
    makeButton('Zoom in', '+', () => zoomCentre(1.18)),
    makeButton('Zoom out', '−', () => zoomCentre(1 / 1.18)),
    makeButton('Reset map view', 'Reset', () => resetWorldMapView()),
  );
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

type Pt = { x: number; y: number };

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

  // Tension arcs
  for (const [k, tension] of state.tensions.entries()) {
    if (tension < 12) continue;
    const [a, b] = k.split(':');
    const pa = screenPos.get(a);
    const pb = screenPos.get(b);
    if (!pa || !pb) continue;
    drawArc(ctx, pa, pb, {
      color: '#ff4545',
      width: 1 + tension / 30,
      alpha: Math.min(0.8, 0.25 + tension / 110),
      glow: 8,
      bow: 0.16,
    });
  }

  // Alliance arcs
  const allianceDrawn = new Set<string>();
  for (const [factionId, allies] of state.alliances.entries()) {
    for (const allyId of allies) {
      const k = tensionKeyFor(factionId, allyId);
      if (allianceDrawn.has(k)) continue;
      allianceDrawn.add(k);
      const pa = screenPos.get(factionId);
      const pb = screenPos.get(allyId);
      if (!pa || !pb) continue;
      drawArc(ctx, pa, pb, { color: '#39e69a', width: 1.6, alpha: 0.7, glow: 6, bow: 0.1 });
    }
  }

  // Diplomatic comms arcs: animated dashes
  for (const exchange of negotiations) {
    const pa = screenPos.get(exchange.fromFactionId);
    const pb = screenPos.get(exchange.toFactionId);
    if (!pa || !pb) continue;
    drawArc(ctx, pa, pb, {
      color: '#5fd4ff',
      width: 1.4,
      alpha: 0.85,
      dash: [7, 9],
      dashOffset: -(now / 40) % 16,
      glow: 9,
      bow: 0.3,
    });
  }

  // Asset icons
  for (const placement of assetPlacements) {
    if (!placement.visible) continue;
    const { asset, anchor, pos } = placement;
    const color = FACTION_MAP_COLORS[asset.ownerId] ?? '#d8e6ff';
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
  }

  // Faction markers
  for (const faction of Object.values(state.factions)) {
    const pos = screenPos.get(faction.id);
    if (!pos) continue;
    drawMarker(ctx, faction, pos, {
      color: FACTION_MAP_COLORS[faction.id] ?? '#ffffff',
      isPlayer: faction.id === playerFactionId,
      isSelected: faction.id === selectedFactionId,
      time: now,
    });
  }

  // Labels with collision avoidance
  const items: LabelItem[] = [];
  const obstacles: Rect[] = [];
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
    const wp = projectWorld(region.anchor.lon, region.anchor.lat);
    const pos = worldToScreen(inst, wp.x, wp.y, w, h);
    if (pos.x < 0 || pos.x > usableW || pos.y < 0 || pos.y > h) continue;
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
  drawLabels(ctx, placed, factionLabels, assets, selectedFactionId, playerFactionId, alignments);

  syncHitAreas(inst, screenPos, assetPlacements, w, h);
  dockDossier(inst, screenPos, placed, w, h);
};

const drawLabels = (
  ctx: CanvasRenderingContext2D,
  placed: Map<string, PlacedLabel>,
  factionLabels: Map<string, string>,
  assets: AssetView[],
  selectedFactionId: string | null,
  playerFactionId: string,
  alignments: Map<ContestedRegionId, number>,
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
      halo(factionLabels.get(ref) ?? ref, label.x, label.y, strong ? '#ffffff' : '#e3eefc', 3.5);
    } else if (kind === 'a') {
      ctx.font = ASSET_FONT;
      halo(assets.find((a) => a.id === ref)?.name ?? ref, label.x, label.y, 'rgba(206, 224, 246, 0.82)', 3);
    } else {
      ctx.font = REGION_FONT;
      const alignment = alignments.get(ref as ContestedRegionId);
      const [r, g, b] = alignmentRgb(alignment);
      halo(CONTESTED_REGIONS.find((c) => c.id === ref)?.label.toUpperCase() ?? ref, label.x, label.y, `rgba(${r}, ${g}, ${b}, 0.9)`, 3);
    }
  }
  ctx.restore();
};

const drawMarker = (
  ctx: CanvasRenderingContext2D,
  faction: FactionState,
  pos: Pt,
  opts: { color: string; isPlayer: boolean; isSelected: boolean; time: number },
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

const syncHitAreas = (
  inst: Instance,
  screenPos: Map<string, Pt>,
  assetPlacements: AssetPlacement[],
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
        inst.callbacks.onSelectFaction(current === factionId ? null : factionId);
      });
      inst.hitLayer.appendChild(btn);
    }
    const visible = pos.x > -30 && pos.x < w + 30 && pos.y > -30 && pos.y < h + 30;
    const display = visible ? 'block' : 'none';
    if (btn.style.display !== display) btn.style.display = display;
    const transform = `translate(${Math.round(pos.x - 16)}px, ${Math.round(pos.y - 16)}px)`;
    if (btn.dataset.t !== transform) {
      btn.dataset.t = transform;
      btn.style.transform = transform;
    }
    const label = inst.props.state.factions[factionId]?.name ?? factionId;
    if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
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
      marker.addEventListener('click', (event) => event.stopPropagation());
      inst.hitLayer.appendChild(marker);
    }
    marker.dataset.kind = asset.kind;
    const alignmentNote = typeof asset.alignment === 'number'
      ? ` Alignment: ${alignmentLabel(asset.alignment)} (${Math.round(asset.alignment)}).`
      : '';
    const region = regionForAsset(asset);
    const regionNote = region ? ` Contested region: ${CONTESTED_REGIONS.find((r) => r.id === region)?.label}.` : '';
    const text = `${asset.name} (${glyphSpec(asset.kind).label}). ${asset.description}${regionNote}${alignmentNote}`;
    if (marker.title !== text) {
      marker.title = text;
      marker.setAttribute('aria-label', text);
    }
    const transform = `translate(${Math.round(pos.x - 13)}px, ${Math.round(pos.y - 13)}px)`;
    if (marker.dataset.t !== transform) {
      marker.dataset.t = transform;
      marker.style.transform = transform;
    }
    const display = visible ? 'block' : 'none';
    if (marker.style.display !== display) marker.style.display = display;
  }
};

const rectOverlap = (a: Rect, b: Rect): number => {
  const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ow > 0 && oh > 0 ? ow * oh : 0;
};

/**
 * Dock the dossier in the free corner that covers the fewest markers, never
 * the selected one. Re-evaluated only when the current dock starts to collide
 * (camera moved) so it does not wander.
 */
const dockDossier = (
  inst: Instance,
  screenPos: Map<string, Pt>,
  placed: Map<string, PlacedLabel>,
  w: number,
  h: number,
): void => {
  const el = inst.dossierEl;
  if (!el) return;
  if (!inst.dossierSizes) {
    el.classList.remove('world-map__dossier--wide');
    const normal = { w: el.offsetWidth, h: el.offsetHeight };
    el.classList.add('world-map__dossier--wide');
    const wide = { w: el.offsetWidth, h: el.offsetHeight };
    el.classList.remove('world-map__dossier--wide');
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
  // Camera controls (top-left) and legend (bottom-left)
  const legendH = inst.legendEl.offsetHeight || 36;
  const legendW = inst.legendEl.offsetWidth || 120;
  obstacles.push({ rect: { x: 0, y: 0, w: 260, h: 60 }, weight: 1e3 });
  obstacles.push({ rect: { x: 0, y: h - legendH - margin, w: legendW + margin, h: legendH + margin }, weight: 5 });

  const dock = (x: number, y: number, size: { w: number; h: number }, isWide: boolean): Dock => ({
    x: Math.round(x), y: Math.round(y), w: size.w, h: size.h, wide: isWide,
  });
  const right = usableW - normal.w - margin;
  const bottom = h - normal.h - margin;
  const wideX = (usableW - wide.w) / 2;
  const candidates: Dock[] = [
    dock(right, margin, normal, false),
    dock(right, bottom, normal, false),
    dock(margin, bottom, normal, false),
    dock(margin, 64, normal, false),
    dock((usableW - normal.w) / 2, bottom, normal, false),
    dock((usableW - normal.w) / 2, margin, normal, false),
    // Short and wide when no tall column is free (narrow or low panels)
    dock(wideX, h - wide.h - margin, wide, true),
    dock(wideX, 64, wide, true),
  ];
  // Stacked layout (map above the rail): last resort is to slide over the
  // console just below the band, which never hides a marker.
  const roomBelow = inst.root.clientHeight - h - 8;
  if (w <= 980 && roomBelow > 120) {
    const d = dock(wideX, h + 6, { w: wide.w, h: Math.min(wide.h, roomBelow) }, true);
    d.outside = true;
    candidates.push(d);
  }
  const cost = (d: Dock): number => {
    let total = 0;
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
    el.style.maxHeight = keep.outside ? `${keep.h}px` : '';
    el.style.visibility = 'visible';
  }
};

const bandFor = (value: number): string => {
  if (value >= 80) return 'Very High';
  if (value >= 60) return 'High';
  if (value >= 40) return 'Moderate';
  if (value >= 20) return 'Low';
  return 'Very Low';
};

const statRow = (label: string, value: string): HTMLElement => {
  const row = document.createElement('div');
  row.className = 'world-map__dossier-stat';
  const labelEl = document.createElement('span');
  labelEl.className = 'world-map__dossier-stat-label';
  labelEl.textContent = label;
  const valueEl = document.createElement('span');
  valueEl.className = 'world-map__dossier-stat-value';
  valueEl.textContent = value;
  row.append(labelEl, valueEl);
  return row;
};

const buildDossier = (inst: Instance): HTMLElement | null => {
  const { props, callbacks } = inst;
  const factionId = props.selectedFactionId;
  if (!factionId) return null;
  const faction = props.state.factions[factionId];
  if (!faction) return null;

  const isPlayer = factionId === props.playerFactionId;
  const observed = isPlayer ? null : getObservedFaction(props.state, props.playerFactionId, factionId);
  const dossier = document.createElement('aside');
  dossier.className = 'world-map__dossier world-map__dossier--hud';
  dossier.dataset.factionId = factionId;
  // Hidden until docked so it never flashes over its own marker
  dossier.style.visibility = 'hidden';

  const header = document.createElement('div');
  header.className = 'world-map__dossier-header';
  const swatch = document.createElement('span');
  swatch.className = 'world-map__dossier-swatch';
  swatch.style.background = FACTION_MAP_COLORS[factionId] ?? '#fff';
  const titleWrap = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'world-map__dossier-title';
  title.textContent = faction.name;
  const subtitle = document.createElement('div');
  subtitle.className = 'world-map__dossier-subtitle';
  subtitle.textContent = faction.type === 'lab' ? 'AI Laboratory' : 'Government';
  titleWrap.append(title, subtitle);
  const closeBtn = document.createElement('button');
  closeBtn.className = 'world-map__dossier-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close dossier');
  closeBtn.innerHTML = svgIcon('x');
  closeBtn.addEventListener('click', () => callbacks.onSelectFaction(null));
  header.append(swatch, titleWrap, closeBtn);
  dossier.appendChild(header);

  const stats = document.createElement('div');
  stats.className = 'world-map__dossier-stats';
  const fmt = (value: number): string => (isPlayer ? String(Math.round(value)) : bandFor(value));
  stats.append(
    statRow('Capability', observed?.capability ?? fmt(faction.capabilityScore)),
    statRow('Safety', observed?.safety ?? fmt(faction.safetyScore)),
    statRow('Trust', fmt(faction.resources.trust)),
    statRow('Compute', observed?.compute ?? fmt(faction.resources.compute)),
    statRow('Influence', fmt(faction.resources.influence)),
  );
  if (!isPlayer) {
    const tension = props.state.tensions.get(tensionKeyFor(factionId, props.playerFactionId)) ?? 0;
    stats.append(statRow('Tension with you', String(Math.round(tension))));
    stats.append(
      statRow('Intelligence', `${observed?.confidence ?? 'Public estimate'} · turn ${observed?.observedTurn ?? props.state.turn}`),
      statRow('Research goal', observed?.researchTarget ?? 'Unknown'),
      statRow('Deployment', observed?.deployment ?? 'No public announcement'),
    );
  }
  dossier.appendChild(stats);

  if (!isPlayer && props.campaignStarted) {
    const actions = document.createElement('div');
    actions.className = 'world-map__dossier-actions';
    const actionsTitle = document.createElement('div');
    actionsTitle.className = 'world-map__dossier-actions-title';
    actionsTitle.textContent = 'Target with action';
    actions.appendChild(actionsTitle);
    for (const action of props.targetActions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'world-map__dossier-action-btn';
      btn.dataset.actionId = action.id;
      btn.textContent = action.name;
      btn.addEventListener('click', () => callbacks.onTargetAction(action.id, factionId));
      actions.appendChild(btn);
    }
    if (callbacks.onOpenChat) {
      const chatBtn = document.createElement('button');
      chatBtn.type = 'button';
      chatBtn.className = 'world-map__dossier-action-btn world-map__dossier-action-btn--chat';
      chatBtn.textContent = 'Open channel';
      chatBtn.addEventListener('click', () => callbacks.onOpenChat?.(factionId));
      actions.appendChild(chatBtn);
    }
    dossier.appendChild(actions);
  }

  return dossier;
};

const LEGEND_LINES: Array<[string, string]> = [
  ['tension', 'Tension'],
  ['alliance', 'Alliance'],
  ['comms', 'Diplomatic traffic'],
];

const buildLegend = (): HTMLElement => {
  const legend = document.createElement('details');
  legend.className = 'world-map__legend world-map__legend--hud';
  legend.open = legendOpenPref ?? (typeof window !== 'undefined' && window.innerWidth > 1100);
  legend.addEventListener('toggle', () => { legendOpenPref = legend.open; });
  const summary = document.createElement('summary');
  summary.textContent = 'Legend';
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
  body.innerHTML = group('Relations', lines) + group('Assets', kinds) + group('Regions', regions);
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
  const propsKey = JSON.stringify({
    sel: inst.props.selectedFactionId,
    neg: inst.props.negotiations.map((n) => `${n.fromFactionId}>${n.toFactionId}:${n.intent}:${n.message}`),
    started: inst.props.campaignStarted,
    actions: inst.props.targetActions.map((a) => a.id),
    alliances: [...state.alliances.entries()].map(([k, v]) => `${k}:${v.join(',')}`),
    tensions: [...state.tensions.entries()].map(([k, v]) => `${k}:${Math.round(v)}`),
    assets: assetsOf(state).map((a) => `${a.id}:${a.ownerId}:${a.longitude}:${a.latitude}:${a.alignment ?? ''}`),
    log: [state.log?.length ?? 0, state.log?.[state.log.length - 1] ?? ''],
    stats: inst.props.selectedFactionId
      ? (() => {
        const f = state.factions[inst.props.selectedFactionId!];
        const observed = f && f.id !== inst.props.playerFactionId
          ? getObservedFaction(state, inst.props.playerFactionId, f.id)
          : null;
        return f ? [f.capabilityScore, f.safetyScore, f.resources.trust, observed] : [];
      })()
      : [],
  });
  if (propsKey === inst.lastPropsKey) return;
  inst.lastPropsKey = propsKey;

  inst.dossierEl?.remove();
  inst.dossierEl = buildDossier(inst);
  inst.dossierSizes = null;
  inst.dossierDock = null;
  if (inst.dossierEl) inst.hudLayer.appendChild(inst.dossierEl);
  buildConsole(inst);
};
