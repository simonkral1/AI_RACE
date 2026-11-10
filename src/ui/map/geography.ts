/**
 * geography.ts: country shapes, blocs and contested regions for the world map.
 *
 * Country geometry comes from the `world-atlas` 110m TopoJSON. Everything is
 * pre-built as Path2D objects in "world units" (u in [0,1] across longitude,
 * v in [0,0.5] down latitude, equirectangular) so the renderer only has to
 * transform a handful of paths per redraw.
 */
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import countriesTopology from 'world-atlas/countries-110m.json' with { type: 'json' };

export const WORLD_H = 0.5;

export const projectWorld = (lon: number, lat: number): { x: number; y: number } => ({
  x: (lon + 180) / 360,
  y: ((90 - lat) / 180) * WORLD_H,
});

// ---------------------------------------------------------------------------
// Blocs and contested regions (ISO 3166-1 numeric ids, zero padded)
// ---------------------------------------------------------------------------

export type Bloc = 'us' | 'cn';

export const BLOC_COUNTRIES: Record<Bloc, string[]> = {
  us: ['840'],
  cn: ['156'],
};

const EU_MEMBERS = [
  '040', '056', '100', '191', '196', '203', '208', '233', '246', '250', '276', '300', '348', '372',
  '380', '428', '440', '442', '470', '528', '616', '620', '642', '703', '705', '724', '752',
];

export type ContestedRegionId = 'taiwan' | 'netherlands' | 'eu' | 'gulf' | 'india';

export interface ContestedRegion {
  id: ContestedRegionId;
  label: string;
  /** Countries shaded for this region. */
  countryIds: string[];
  /** Strategic asset ids that live in this region (matched when present). */
  assetIds: string[];
  /** Asset `region` codes that also resolve to this region. */
  regionCodes: string[];
  /** Where the region label sits. */
  anchor: { lon: number; lat: number };
}

export const CONTESTED_REGIONS: ContestedRegion[] = [
  { id: 'taiwan', label: 'Taiwan', countryIds: ['158'], assetIds: ['taiwan_fabs'], regionCodes: ['TW', 'TWN', 'TAIWAN'], anchor: { lon: 121, lat: 23.6 } },
  { id: 'netherlands', label: 'Netherlands', countryIds: ['528'], assetIds: ['netherlands_litho'], regionCodes: ['NL', 'NLD', 'NETHERLANDS'], anchor: { lon: 5.3, lat: 52.2 } },
  { id: 'eu', label: 'EU', countryIds: EU_MEMBERS, assetIds: ['eu_market'], regionCodes: ['EU'], anchor: { lon: 14, lat: 47.5 } },
  { id: 'gulf', label: 'Gulf', countryIds: ['784', '682', '634'], assetIds: ['gulf_compute'], regionCodes: ['AE', 'SA', 'QA', 'GULF', 'UAE'], anchor: { lon: 50, lat: 24.2 } },
  { id: 'india', label: 'India', countryIds: ['356'], assetIds: ['india_market'], regionCodes: ['IN', 'IND', 'INDIA'], anchor: { lon: 78.5, lat: 22 } },
];

type AssetLike = { id: string; region?: string; alignment?: number; contested?: boolean };

/** Resolve a strategic asset to a contested region, if it belongs to one. */
export const regionForAsset = (asset: AssetLike): ContestedRegionId | null => {
  for (const region of CONTESTED_REGIONS) {
    if (region.assetIds.includes(asset.id)) return region.id;
  }
  const code = typeof asset.region === 'string' ? asset.region.toUpperCase() : '';
  if (code) {
    for (const region of CONTESTED_REGIONS) {
      if (region.regionCodes.includes(code)) return region.id;
    }
  }
  return null;
};

/**
 * Alignment per contested region (-100 PRC ... +100 US), averaged over assets
 * that carry an `alignment`. Feature-detected: returns an empty map until the
 * contested-region assets exist.
 */
export const regionAlignments = (assets: AssetLike[]): Map<ContestedRegionId, number> => {
  const sums = new Map<ContestedRegionId, { total: number; n: number }>();
  for (const asset of assets) {
    if (typeof asset.alignment !== 'number' || !Number.isFinite(asset.alignment)) continue;
    const id = regionForAsset(asset);
    if (!id) continue;
    const entry = sums.get(id) ?? { total: 0, n: 0 };
    entry.total += asset.alignment;
    entry.n += 1;
    sums.set(id, entry);
  }
  const result = new Map<ContestedRegionId, number>();
  for (const [id, { total, n }] of sums) result.set(id, total / n);
  return result;
};

/** Neutral (muted gold) to US blue / PRC red, saturating at +-70. */
export const alignmentRgb = (alignment: number | undefined): [number, number, number] => {
  const neutral: [number, number, number] = [200, 182, 128];
  if (alignment === undefined) return neutral;
  const target: [number, number, number] = alignment >= 0 ? [86, 162, 255] : [255, 104, 92];
  const t = Math.min(1, Math.abs(alignment) / 70);
  return [
    Math.round(neutral[0] + (target[0] - neutral[0]) * t),
    Math.round(neutral[1] + (target[1] - neutral[1]) * t),
    Math.round(neutral[2] + (target[2] - neutral[2]) * t),
  ];
};

export const alignmentLabel = (alignment: number): string => {
  const abs = Math.abs(alignment);
  if (abs < 15) return 'Non-aligned';
  const side = alignment > 0 ? 'US' : 'PRC';
  return `${abs >= 55 ? 'Aligned with' : 'Leaning'} ${side}`;
};

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export interface WorldGeometry {
  land: Path2D;
  coast: Path2D;
  borders: Path2D;
  blocs: Record<Bloc, Path2D>;
  regions: Record<ContestedRegionId, Path2D>;
}

type Ring = number[][];

/**
 * Unwrap a ring/line across the antimeridian (Russia, Fiji, Antarctica) so it
 * stays continuous, then emit it at every +-360 shift that touches the world.
 * The renderer clips to the world rectangle.
 */
const emitPath = (path: Path2D, points: number[][], close: boolean): void => {
  if (!points.length) return;
  const unwrapped: Array<[number, number]> = [];
  let offset = 0;
  let prev = points[0][0];
  let min = Infinity;
  let max = -Infinity;
  points.forEach(([lon, lat], i) => {
    if (i > 0) {
      const d = lon + offset - prev;
      if (d > 180) offset -= 360;
      else if (d < -180) offset += 360;
    }
    const x = lon + offset;
    prev = x;
    min = Math.min(min, x);
    max = Math.max(max, x);
    unwrapped.push([x, lat]);
  });
  for (const shift of [-360, 0, 360]) {
    if (max + shift < -180 || min + shift > 180) continue;
    unwrapped.forEach(([lon, lat], i) => {
      const p = projectWorld(lon + shift, lat);
      if (i === 0) path.moveTo(p.x, p.y);
      else path.lineTo(p.x, p.y);
    });
    if (close) path.closePath();
  }
};

const addGeometry = (path: Path2D, geometry: { type: string; coordinates?: unknown }): void => {
  if (geometry.type === 'Polygon') {
    for (const ring of geometry.coordinates as Ring[]) emitPath(path, ring, true);
  } else if (geometry.type === 'MultiPolygon') {
    for (const polygon of geometry.coordinates as Ring[][]) {
      for (const ring of polygon) emitPath(path, ring, true);
    }
  }
};

const addLines = (path: Path2D, geometry: { type: string; coordinates?: unknown }): void => {
  const lines: number[][][] =
    geometry.type === 'LineString'
      ? [geometry.coordinates as number[][]]
      : geometry.type === 'MultiLineString'
        ? (geometry.coordinates as number[][][])
        : [];
  for (const line of lines) emitPath(path, line, false);
};

let cached: WorldGeometry | null = null;

/** Build (once) the world-space paths. Browser-only: needs Path2D. */
export const getWorldGeometry = (): WorldGeometry => {
  if (cached) return cached;
  const topology = countriesTopology as unknown as Topology;
  const countries = topology.objects.countries as GeometryCollection;
  const collection = feature(topology, countries);

  const land = new Path2D();
  const blocs: Record<Bloc, Path2D> = { us: new Path2D(), cn: new Path2D() };
  const regions = {} as Record<ContestedRegionId, Path2D>;
  for (const region of CONTESTED_REGIONS) regions[region.id] = new Path2D();

  for (const item of collection.features) {
    const id = item.id === undefined ? '' : String(item.id).padStart(3, '0');
    addGeometry(land, item.geometry as never);
    for (const bloc of Object.keys(BLOC_COUNTRIES) as Bloc[]) {
      if (BLOC_COUNTRIES[bloc].includes(id)) addGeometry(blocs[bloc], item.geometry as never);
    }
    for (const region of CONTESTED_REGIONS) {
      if (region.countryIds.includes(id)) addGeometry(regions[region.id], item.geometry as never);
    }
  }

  const borders = new Path2D();
  addLines(borders, mesh(topology, countries, (a, b) => a !== b) as never);
  const coast = new Path2D();
  addLines(coast, mesh(topology, countries, (a, b) => a === b) as never);

  cached = { land, coast, borders, blocs, regions };
  return cached;
};
