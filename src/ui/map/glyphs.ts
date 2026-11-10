/**
 * glyphs.ts: one distinct silhouette per strategic-asset kind.
 * The same SVG path data drives the canvas marker and the legend entry.
 * Paths live in a 24x24 box centred on (12, 12).
 */

export type AssetKind = 'compute' | 'chips' | 'market' | 'fab' | 'lithography';

interface GlyphSpec {
  label: string;
  /** Outline silhouette (filled and stroked). */
  shape: string;
  /** Inner detail, stroked only. */
  detail: string;
  /** Inner detail that is filled (dots). */
  dot?: string;
}

export const ASSET_GLYPHS: Record<AssetKind, GlyphSpec> = {
  compute: { label: 'Compute', shape: 'M4.5 4.5h15v15h-15z', detail: 'M4.5 9.5h15M4.5 14.5h15' },
  chips: { label: 'Chips', shape: 'M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z', detail: 'M9.2 9.2h5.6v5.6H9.2z' },
  market: { label: 'Market', shape: 'M12 3.5l9 16H3z', detail: 'M12 10.5v4.5' },
  fab: { label: 'Fab', shape: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z', detail: '' },
  lithography: {
    label: 'Lithography',
    shape: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z',
    detail: '',
    dot: 'M12 9.4a2.6 2.6 0 1 0 0 5.2a2.6 2.6 0 1 0 0-5.2z',
  },
};

export const ASSET_KINDS = Object.keys(ASSET_GLYPHS) as AssetKind[];

const FALLBACK: AssetKind = 'compute';

export const glyphSpec = (kind: string): GlyphSpec =>
  ASSET_GLYPHS[(kind in ASSET_GLYPHS ? kind : FALLBACK) as AssetKind];

const pathCache = new Map<string, Path2D>();
const cachedPath = (d: string): Path2D => {
  let p = pathCache.get(d);
  if (!p) {
    p = new Path2D(d);
    pathCache.set(d, p);
  }
  return p;
};

/** Draw an asset glyph of nominal radius `r` (px) centred on x, y. */
export const drawAssetGlyph = (
  ctx: CanvasRenderingContext2D,
  kind: string,
  x: number,
  y: number,
  r: number,
  color: string,
  options: { alignmentRgb?: [number, number, number] | null } = {},
): void => {
  const spec = glyphSpec(kind);
  const scale = (r * 2) / 24;
  ctx.save();
  ctx.translate(x - 12 * scale, y - 12 * scale);
  ctx.scale(scale, scale);

  // Backing plate keeps the glyph readable over bright borders
  ctx.fillStyle = 'rgba(6, 12, 22, 0.9)';
  ctx.fill(cachedPath(spec.shape));
  ctx.shadowColor = color;
  ctx.shadowBlur = 8 / scale;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.7 / scale;
  ctx.strokeStyle = color;
  ctx.stroke(cachedPath(spec.shape));
  ctx.shadowBlur = 0;

  ctx.globalAlpha = 0.3;
  ctx.fillStyle = color;
  ctx.fill(cachedPath(spec.shape));
  ctx.globalAlpha = 1;

  if (spec.detail) {
    ctx.lineWidth = 1.3 / scale;
    ctx.strokeStyle = 'rgba(235, 244, 255, 0.85)';
    ctx.stroke(cachedPath(spec.detail));
  }
  if (spec.dot) {
    ctx.fillStyle = 'rgba(235, 244, 255, 0.92)';
    ctx.fill(cachedPath(spec.dot));
  }
  ctx.restore();

  if (options.alignmentRgb) {
    const [cr, cg, cb] = options.alignmentRgb;
    ctx.save();
    ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, 0.95)`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(x, y, r + 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
};

/** Inline SVG for legend entries. */
export const assetGlyphSvg = (kind: AssetKind): string => {
  const spec = ASSET_GLYPHS[kind];
  const detail = spec.detail
    ? `<path d="${spec.detail}" fill="none" stroke="currentColor" stroke-width="1.3" opacity=".8"/>`
    : '';
  const dot = spec.dot ? `<path d="${spec.dot}" fill="currentColor" opacity=".9"/>` : '';
  return (
    `<svg class="world-map__legend-glyph" viewBox="0 0 24 24" aria-hidden="true">` +
    `<path d="${spec.shape}" fill="currentColor" fill-opacity=".28" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>` +
    `${detail}${dot}</svg>`
  );
};
