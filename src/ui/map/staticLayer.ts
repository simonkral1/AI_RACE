/**
 * staticLayer.ts: the political base map, rendered to an offscreen canvas.
 *
 * Ocean, graticule, land, faint satellite luminance, bloc tints, contested
 * region hatching, borders, lab glows and the vignette. The caller caches the
 * result and only redraws it when the camera or the underlying state changes,
 * so per-frame work is limited to animated overlays.
 */
import {
  CONTESTED_REGIONS,
  WORLD_H,
  alignmentRgb,
  type Bloc,
  type ContestedRegionId,
  type WorldGeometry,
} from './geography.js';

export interface MapTheme {
  oceanTop: string;
  oceanBottom: string;
  oceanGlow: string;
  land: string;
  graticule: string;
  border: string;
  coast: string;
  /** "r, g, b" triplets so alpha can be applied per use. */
  us: string;
  cn: string;
  neutral: string;
}

export const DEFAULT_THEME: MapTheme = {
  oceanTop: '#07111d',
  oceanBottom: '#091727',
  oceanGlow: 'rgba(40, 84, 128, 0.22)',
  land: '#1a2635',
  graticule: 'rgba(120, 160, 205, 0.07)',
  border: 'rgba(170, 195, 225, 0.2)',
  coast: 'rgba(170, 200, 232, 0.36)',
  us: '77, 163, 255',
  cn: '255, 107, 94',
  neutral: '200, 182, 128',
};

/** Read the --map-* tokens from map.css, falling back to the defaults. */
export const readMapTheme = (el: HTMLElement): MapTheme => {
  const style = getComputedStyle(el);
  const pick = (name: string, fallback: string): string => {
    const value = style.getPropertyValue(name).trim();
    return value || fallback;
  };
  return {
    oceanTop: pick('--map-ocean-top', DEFAULT_THEME.oceanTop),
    oceanBottom: pick('--map-ocean-bottom', DEFAULT_THEME.oceanBottom),
    oceanGlow: pick('--map-ocean-glow', DEFAULT_THEME.oceanGlow),
    land: pick('--map-land', DEFAULT_THEME.land),
    graticule: pick('--map-graticule', DEFAULT_THEME.graticule),
    border: pick('--map-border', DEFAULT_THEME.border),
    coast: pick('--map-coast', DEFAULT_THEME.coast),
    us: pick('--map-bloc-us-rgb', DEFAULT_THEME.us),
    cn: pick('--map-bloc-cn-rgb', DEFAULT_THEME.cn),
    neutral: pick('--map-contested-rgb', DEFAULT_THEME.neutral),
  };
};

export interface Glow {
  x: number;
  y: number;
  radius: number;
  /** "r, g, b" */
  rgb: string;
  alpha: number;
}

export interface StaticLayerInput {
  w: number;
  h: number;
  dpr: number;
  /** Screen position of world origin and scale (px per world unit). */
  ox: number;
  oy: number;
  s: number;
  geometry: WorldGeometry | null;
  dayImg: HTMLImageElement | null;
  theme: MapTheme;
  alignments: Map<ContestedRegionId, number>;
  glows: Glow[];
}

const hatchCache = new Map<string, CanvasPattern | null>();

const hatchPattern = (ctx: CanvasRenderingContext2D, rgb: string): CanvasPattern | null => {
  if (hatchCache.has(rgb)) return hatchCache.get(rgb) ?? null;
  const tile = document.createElement('canvas');
  tile.width = 8;
  tile.height = 8;
  const t = tile.getContext('2d');
  let pattern: CanvasPattern | null = null;
  if (t) {
    t.strokeStyle = `rgba(${rgb}, 0.8)`;
    t.lineWidth = 1.3;
    t.beginPath();
    t.moveTo(-2, 10);
    t.lineTo(10, -2);
    t.moveTo(-2, 2);
    t.lineTo(2, -2);
    t.moveTo(6, 10);
    t.lineTo(10, 6);
    t.stroke();
    pattern = ctx.createPattern(tile, 'repeat');
  }
  hatchCache.set(rgb, pattern);
  return pattern;
};

const transformed = (path: Path2D, matrix: DOMMatrix): Path2D => {
  const out = new Path2D();
  out.addPath(path, matrix);
  return out;
};

export const renderStaticLayer = (ctx: CanvasRenderingContext2D, input: StaticLayerInput): void => {
  const { w, h, dpr, ox, oy, s, geometry, dayImg, theme, alignments, glows } = input;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Ocean
  const sea = ctx.createLinearGradient(0, 0, 0, h);
  sea.addColorStop(0, theme.oceanTop);
  sea.addColorStop(1, theme.oceanBottom);
  ctx.fillStyle = sea;
  ctx.fillRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(w * 0.45, h * 0.5, 0, w * 0.45, h * 0.5, Math.max(w, h) * 0.65);
  glow.addColorStop(0, theme.oceanGlow);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Graticule
  ctx.save();
  ctx.strokeStyle = theme.graticule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let lon = -180; lon <= 180; lon += 30) {
    const x = Math.round(ox + ((lon + 180) / 360) * s) + 0.5;
    if (x < 0 || x > w) continue;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = Math.round(oy + ((90 - lat) / 180) * WORLD_H * s) + 0.5;
    if (y < 0 || y > h) continue;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  ctx.restore();

  // The world tiles horizontally so its edge never shows as a cut.
  for (const shift of [-1, 0, 1]) {
    const wox = ox + shift * s;
    if (!geometry || wox + s < 0 || wox > w) continue;
    // Shapes that cross the antimeridian are emitted at +-360 shifts: clip to the world
    ctx.save();
    ctx.beginPath();
    ctx.rect(wox, oy, s, s * WORLD_H);
    ctx.clip();
    const m = new DOMMatrix([s, 0, 0, s, wox, oy]);
    const land = transformed(geometry.land, m);

    ctx.fillStyle = theme.land;
    ctx.fill(land);

    // Satellite texture as a faint luminance layer, clipped to land
    if (dayImg) {
      ctx.save();
      ctx.clip(land);
      ctx.globalCompositeOperation = 'luminosity';
      ctx.globalAlpha = 0.3;
      ctx.drawImage(dayImg, wox, oy, s, s * WORLD_H);
      ctx.restore();
    }

    // Bloc tints
    const tints: Array<[Bloc, string]> = [['us', theme.us], ['cn', theme.cn]];
    for (const [bloc, rgb] of tints) {
      const p = transformed(geometry.blocs[bloc], m);
      ctx.fillStyle = `rgba(${rgb}, 0.2)`;
      ctx.fill(p);
    }

    // Contested regions: neutral hatch, tinted by alignment when known
    for (const region of CONTESTED_REGIONS) {
      const p = transformed(geometry.regions[region.id], m);
      const alignment = alignments.get(region.id);
      const [r, g, b] = alignment === undefined ? theme.neutral.split(',').map((n) => Number(n.trim())) : alignmentRgb(alignment);
      const rgb = `${r}, ${g}, ${b}`;
      ctx.fillStyle = `rgba(${rgb}, ${alignment === undefined ? 0.1 : 0.2})`;
      ctx.fill(p);
      const pattern = hatchPattern(ctx, rgb);
      if (pattern) {
        ctx.save();
        ctx.globalAlpha = alignment === undefined ? 0.55 : 0.8;
        ctx.fillStyle = pattern;
        ctx.fill(p);
        ctx.restore();
      }
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = `rgba(${rgb}, 0.85)`;
      ctx.stroke(p);
      ctx.restore();
    }

    // Borders
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = theme.border;
    ctx.stroke(transformed(geometry.borders, m));
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = theme.coast;
    ctx.stroke(transformed(geometry.coast, m));

    // Bloc outlines
    for (const [bloc, rgb] of tints) {
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = `rgba(${rgb}, 0.6)`;
      ctx.stroke(transformed(geometry.blocs[bloc], m));
    }
    ctx.restore();
  }

  // Compute glows under the labs
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (const g of glows) {
    const grad = ctx.createRadialGradient(g.x, g.y, 0, g.x, g.y, g.radius);
    grad.addColorStop(0, `rgba(${g.rgb}, ${g.alpha})`);
    grad.addColorStop(0.55, `rgba(${g.rgb}, ${g.alpha * 0.35})`);
    grad.addColorStop(1, `rgba(${g.rgb}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(g.x, g.y, g.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Vignette
  const vignette = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.5, w / 2, h / 2, Math.max(w, h) * 0.8);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, 'rgba(2, 5, 10, 0.45)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
};
