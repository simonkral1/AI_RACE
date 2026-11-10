/** Card placement: a pure function so it can be tested without layout. */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

export type Side = 'center' | 'right' | 'left' | 'bottom' | 'top' | 'dock';

export interface Placement {
  x: number;
  y: number;
  side: Side;
  /** Area of the card that still covers the anchor; 0 when the card sits clear of it. */
  overlap: number;
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const overlapArea = (a: Rect, b: Rect): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

export const padRect = (rect: Rect, pad: number): Rect => ({
  x: rect.x - pad,
  y: rect.y - pad,
  w: rect.w + pad * 2,
  h: rect.h + pad * 2,
});

/**
 * Chooses where the card goes. With no anchor it is centred. Otherwise it tries beside the anchor
 * (right, left, below, above), then the viewport corners, then falls back to whichever candidate
 * covers the least of the anchor. Candidates always stay inside the viewport margin.
 */
export const placeCard = (
  anchor: Rect | null,
  card: Size,
  viewport: Size,
  options: { margin?: number; gap?: number; dock?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | null } = {},
): Placement => {
  const margin = options.margin ?? 12;
  const gap = options.gap ?? 16;
  const maxX = Math.max(margin, viewport.w - card.w - margin);
  const maxY = Math.max(margin, viewport.h - card.h - margin);
  const at = (x: number, y: number, side: Side): Placement => {
    const px = clamp(x, margin, maxX);
    const py = clamp(y, margin, maxY);
    const overlap = anchor ? overlapArea({ x: px, y: py, w: card.w, h: card.h }, anchor) : 0;
    return { x: px, y: py, side, overlap };
  };

  if (!anchor) return at((viewport.w - card.w) / 2, (viewport.h - card.h) / 2, 'center');

  const midY = anchor.y + anchor.h / 2 - card.h / 2;
  const midX = anchor.x + anchor.w / 2 - card.w / 2;
  const narrow = viewport.w <= 640;

  const beside: Placement[] = [
    at(anchor.x + anchor.w + gap, midY, 'right'),
    at(anchor.x - card.w - gap, midY, 'left'),
    at(midX, anchor.y + anchor.h + gap, 'bottom'),
    at(midX, anchor.y - card.h - gap, 'top'),
  ];
  const docked: Placement[] = [
    at(maxX, maxY, 'dock'),
    at(margin, maxY, 'dock'),
    at(maxX, margin, 'dock'),
    at(margin, margin, 'dock'),
  ];
  // On a phone the card is a sheet: prefer the screen edge farthest from the anchor.
  const sheets: Placement[] = narrow
    ? (anchor.y + anchor.h / 2 > viewport.h / 2
        ? [at(margin, margin, 'dock'), at(margin, maxY, 'dock')]
        : [at(margin, maxY, 'dock'), at(margin, margin, 'dock')])
    : [];

  const preferred: Placement[] = [];
  if (options.dock) {
    const left = options.dock.endsWith('left');
    const bottom = options.dock.startsWith('bottom');
    preferred.push(at(left ? margin : maxX, bottom ? maxY : margin, 'dock'));
  }
  const candidates = [...preferred, ...sheets, ...beside, ...docked];
  // A side candidate may be clamped back onto the anchor; only accept clean ones first.
  const clean = candidates.find((c) => c.overlap === 0);
  if (clean) return clean;
  return candidates.reduce((best, c) => (c.overlap < best.overlap ? c : best));
};

/**
 * Shrinks `rect` so it stops at any occluder that covers one of its edges completely, for example a
 * floating panel across the right-hand side of a full-width map. Occluders that only clip a corner
 * are ignored.
 */
export const cutOccluders = (rect: Rect, occluders: Rect[]): Rect => {
  let { x, y, w, h } = rect;
  const tol = 3;
  for (const o of occluders) {
    const right = x + w;
    const bottom = y + h;
    const coversHeight = o.y <= y + tol && o.y + o.h >= bottom - tol;
    const coversWidth = o.x <= x + tol && o.x + o.w >= right - tol;
    if (coversHeight && o.x < right && o.x + o.w > x) {
      if (o.x + o.w / 2 >= x + w / 2) w = Math.max(0, o.x - x);
      else {
        const nx = Math.min(right, o.x + o.w);
        w = right - nx;
        x = nx;
      }
    } else if (coversWidth && o.y < bottom && o.y + o.h > y) {
      if (o.y + o.h / 2 >= y + h / 2) h = Math.max(0, o.y - y);
      else {
        const ny = Math.min(bottom, o.y + o.h);
        h = bottom - ny;
        y = ny;
      }
    }
  }
  return { x, y, w, h };
};
