/**
 * labels.ts: greedy label placement with collision avoidance.
 *
 * Each label tries a ranked list of positions around its anchor and takes the
 * first one that stays inside the bounds and clear of obstacles (marker
 * glyphs) and of labels placed earlier. Required labels (factions) fall back
 * to the least-overlapping candidate; optional labels (assets, regions) are
 * dropped when there is no room.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Side = 'right' | 'left' | 'above' | 'below';

export interface LabelItem {
  id: string;
  anchor: { x: number; y: number };
  /** Clearance from the anchor to the text edge. */
  gap: number;
  w: number;
  h: number;
  /** Higher places first. */
  priority: number;
  required: boolean;
  /** Preferred side first; the rest follow in a sensible order. */
  prefer: Side;
}

export interface PlacedLabel {
  id: string;
  /** Left edge and vertical centre of the text. */
  x: number;
  y: number;
  rect: Rect;
  /** True when the label had to move away from its first choice. */
  displaced: boolean;
}

const overlapArea = (a: Rect, b: Rect): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

const sideOrder = (prefer: Side): Side[] => {
  const opposite: Record<Side, Side> = { right: 'left', left: 'right', above: 'below', below: 'above' };
  const rest = (['right', 'left', 'above', 'below'] as Side[]).filter((s) => s !== prefer && s !== opposite[prefer]);
  return [prefer, opposite[prefer], ...rest];
};

const candidatesFor = (item: LabelItem): Rect[] => {
  const { anchor: a, gap: g, w, h } = item;
  const out: Rect[] = [];
  for (const side of sideOrder(item.prefer)) {
    // Straight and then nudged up / down so stacked neighbours can interleave
    const nudges = [0, -(h + 1), h + 1];
    for (const n of nudges) {
      if (side === 'right') out.push({ x: a.x + g, y: a.y - h / 2 + n, w, h });
      else if (side === 'left') out.push({ x: a.x - g - w, y: a.y - h / 2 + n, w, h });
      else if (side === 'above') out.push({ x: a.x - w / 2 + n * 2, y: a.y - g - h, w, h });
      else out.push({ x: a.x - w / 2 + n * 2, y: a.y + g, w, h });
    }
  }
  return out;
};

export const layoutLabels = (
  items: LabelItem[],
  obstacles: Rect[],
  bounds: Rect,
): Map<string, PlacedLabel> => {
  const placed = new Map<string, PlacedLabel>();
  const taken: Rect[] = [];
  const pad = 2;
  const inflate = (r: Rect): Rect => ({ x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 });

  const sorted = [...items].sort((a, b) => b.priority - a.priority);
  for (const item of sorted) {
    const candidates = candidatesFor(item);
    let best: { rect: Rect; cost: number; index: number } | null = null;
    for (let i = 0; i < candidates.length; i++) {
      const rect = candidates[i];
      let cost = 0;
      // Out of bounds counts as a heavy overlap
      if (rect.x < bounds.x) cost += (bounds.x - rect.x) * rect.h * 4;
      if (rect.y < bounds.y) cost += (bounds.y - rect.y) * rect.w * 4;
      if (rect.x + rect.w > bounds.x + bounds.w) cost += (rect.x + rect.w - bounds.x - bounds.w) * rect.h * 4;
      if (rect.y + rect.h > bounds.y + bounds.h) cost += (rect.y + rect.h - bounds.y - bounds.h) * rect.w * 4;
      const probe = inflate(rect);
      for (const o of obstacles) cost += overlapArea(probe, o);
      for (const t of taken) cost += overlapArea(probe, t);
      if (cost === 0) {
        best = { rect, cost, index: i };
        break;
      }
      if (!best || cost < best.cost) best = { rect, cost, index: i };
    }
    if (!best) continue;
    if (best.cost > 0 && !item.required) continue;
    taken.push(best.rect);
    placed.set(item.id, {
      id: item.id,
      x: best.rect.x,
      y: best.rect.y + best.rect.h / 2,
      rect: best.rect,
      displaced: best.index > 0,
    });
  }
  return placed;
};
