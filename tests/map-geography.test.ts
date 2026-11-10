import { describe, expect, it } from 'vitest';
import {
  CONTESTED_REGIONS,
  alignmentLabel,
  alignmentRgb,
  regionAlignments,
  regionForAsset,
} from '../src/ui/map/geography.js';
import { layoutLabels } from '../src/ui/map/labels.js';
import { ASSET_GLYPHS, ASSET_KINDS } from '../src/ui/map/glyphs.js';

describe('map geography', () => {
  it('maps contested-region assets by id and by region code', () => {
    expect(regionForAsset({ id: 'taiwan_fabs' })).toBe('taiwan');
    expect(regionForAsset({ id: 'netherlands_litho' })).toBe('netherlands');
    expect(regionForAsset({ id: 'gulf_compute' })).toBe('gulf');
    expect(regionForAsset({ id: 'eu_market' })).toBe('eu');
    expect(regionForAsset({ id: 'india_market' })).toBe('india');
    expect(regionForAsset({ id: 'anything', region: 'TW' })).toBe('taiwan');
    expect(regionForAsset({ id: 'virginia_compute', region: 'US' })).toBeNull();
  });

  it('feature-detects alignment: nothing until assets carry it', () => {
    expect(regionAlignments([{ id: 'virginia_compute', region: 'US' }]).size).toBe(0);
    expect(regionAlignments([{ id: 'taiwan_fabs' }]).size).toBe(0);
    const aligned = regionAlignments([
      { id: 'gulf_compute', alignment: 60 },
      { id: 'eu_market', alignment: -20 },
      { id: 'taiwan_fabs', alignment: 40 },
    ]);
    expect(aligned.get('gulf')).toBe(60);
    expect(aligned.get('eu')).toBe(-20);
    expect(aligned.get('taiwan')).toBe(40);
  });

  it('tints toward the aligned bloc', () => {
    const [ur, , ub] = alignmentRgb(100);
    const [cr, , cb] = alignmentRgb(-100);
    expect(ub).toBeGreaterThan(ur);
    expect(cr).toBeGreaterThan(cb);
    expect(alignmentLabel(0)).toBe('Non-aligned');
    expect(alignmentLabel(70)).toContain('US');
    expect(alignmentLabel(-30)).toContain('PRC');
  });

  it('covers the contested regions the design names', () => {
    expect(CONTESTED_REGIONS.map((r) => r.id).sort()).toEqual(['eu', 'gulf', 'india', 'netherlands', 'taiwan']);
  });

  it('has a glyph for every asset kind, including future ones', () => {
    expect([...ASSET_KINDS].sort()).toEqual(['chips', 'compute', 'fab', 'lithography', 'market']);
    for (const kind of ASSET_KINDS) expect(ASSET_GLYPHS[kind].shape.length).toBeGreaterThan(10);
  });
});

describe('label placement', () => {
  const bounds = { x: 0, y: 0, w: 600, h: 400 };
  const item = (id: string, x: number, y: number, required = true) => ({
    id,
    anchor: { x, y },
    gap: 16,
    w: 100,
    h: 16,
    priority: 50,
    required,
    prefer: 'right' as const,
  });

  it('keeps stacked neighbours from overlapping', () => {
    const placed = layoutLabels([item('a', 100, 100), item('b', 110, 110), item('c', 120, 120)], [], bounds);
    const rects = [...placed.values()].map((p) => p.rect);
    expect(rects).toHaveLength(3);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlaps = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('drops optional labels when no free spot exists but keeps required ones', () => {
    const crowded = { x: 0, y: 0, w: 600, h: 400 };
    const placed = layoutLabels([item('must', 300, 200), item('nice', 300, 200, false)], [crowded], bounds);
    expect(placed.has('must')).toBe(true);
    expect(placed.has('nice')).toBe(false);
  });
});
