import { describe, expect, it } from 'vitest';
import { EFFECT_KINDS, QUARTER_RULING_SCHEMA, type Effect, type QuarterRuling } from '../src/core/adjudication/index.js';

/** Minimal JSON Schema checker for the keywords the ruling schema uses (no external validator is a dependency). */
type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const resolve = (root: S, ref: string): S => ref.replace('#/', '').split('/').reduce((n: S, k) => n[k], root);
function valid(root: S, schema: S, value: unknown): boolean {
  if (schema.$ref) return valid(root, resolve(root, schema.$ref), value);
  if (schema.const !== undefined) return value === schema.const;
  if (schema.enum) return schema.enum.includes(value);
  if (schema.oneOf) return schema.oneOf.filter((s: S) => valid(root, s, value)).length === 1;
  if (schema.anyOf) return schema.anyOf.some((s: S) => valid(root, s, value));
  switch (schema.type) {
    case 'string': return typeof value === 'string';
    case 'boolean': return typeof value === 'boolean';
    case 'number': return typeof value === 'number' && Number.isFinite(value) && (schema.minimum === undefined || value >= schema.minimum) && (schema.maximum === undefined || value <= schema.maximum);
    case 'integer': return Number.isInteger(value) && (schema.minimum === undefined || (value as number) >= schema.minimum) && (schema.maximum === undefined || (value as number) <= schema.maximum);
    case 'array': return Array.isArray(value) && (schema.maxItems === undefined || value.length <= schema.maxItems) && value.every((v) => valid(root, schema.items ?? {}, v));
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      const o = value as Record<string, unknown>;
      if ((schema.required ?? []).some((k: string) => !(k in o))) return false;
      if (schema.additionalProperties === false && Object.keys(o).some((k) => !(k in (schema.properties ?? {})))) return false;
      return Object.entries(schema.properties ?? {}).every(([k, s]) => !(k in o) || o[k] === undefined || valid(root, s as S, o[k]));
    }
    default: return true;
  }
}

const SAMPLES: Effect[] = [
  { kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 5 },
  { kind: 'stat', factionId: 'us_lab_a', key: 'exposure', delta: 2 },
  { kind: 'assurance', factionId: 'us_lab_a', delta: -3 },
  { kind: 'researchPool', factionId: 'us_lab_a', track: 'safety', share: 0.2 },
  { kind: 'tension', factionA: 'us_lab_a', factionB: 'cn_lab', delta: 5 },
  { kind: 'bilateralTrust', factionA: 'us_lab_a', factionB: 'cn_lab', delta: -5 },
  { kind: 'region', assetId: 'gulf_compute', bloc: 'prc', delta: 4 },
  { kind: 'intel', observerId: 'cn_lab', targetId: 'us_lab_a', grade: 'inspection' },
  { kind: 'agreement', action: 'propose', proposerId: 'us_gov', targetId: 'us_lab_a', agreementKind: 'license', accepted: true },
  { kind: 'agreement', action: 'breach', agreementId: 'agreement-1-0', offenderId: 'us_lab_a' },
  { kind: 'agreement', action: 'end', agreementId: 'agreement-1-0' },
  { kind: 'project', factionId: 'us_lab_a', project: 'lease', scale: 1.2 },
  { kind: 'delayLaunch', factionId: 'us_lab_a', quarters: 1 },
  { kind: 'delayRun', factionId: 'us_lab_a', quarters: 2 },
  { kind: 'situation', action: 'open', situationId: 'inquiry', title: 'T', description: 'D', factions: ['us_lab_b'], visibleTo: ['us_gov'], perQuarter: [{ kind: 'globalSafety', delta: 1 }], endsTurn: 9 },
  { kind: 'situation', action: 'update', situationId: 'inquiry', description: 'More' },
  { kind: 'situation', action: 'close', situationId: 'inquiry', note: 'Done' },
  { kind: 'globalSafety', delta: -1 },
  { kind: 'followUp', note: 'Look again', factionId: 'us_gov', afterQuarters: 3 },
];

const wrap = (e: Effect): QuarterRuling => ({
  rulings: [{ factionId: 'us_lab_a', intentSummary: 's', verdict: 'partly', narrative: 'n', effects: [e], checks: [{ what: 'w', chance: 0.4, onSuccess: [e], onFailure: [] }] }],
  worldEffects: [e], situationChanges: [], worldNarrative: 'w',
});

describe('QUARTER_RULING_SCHEMA', () => {
  it('has a sample for every effect kind in the union', () => {
    expect(new Set(SAMPLES.map((e) => e.kind))).toEqual(new Set(EFFECT_KINDS));
  });
  it('accepts every effect the types allow', () => {
    for (const e of SAMPLES) expect(valid(QUARTER_RULING_SCHEMA, QUARTER_RULING_SCHEMA, wrap(e)), JSON.stringify(e)).toBe(true);
    expect(valid(QUARTER_RULING_SCHEMA, QUARTER_RULING_SCHEMA, { rulings: [], worldEffects: [], situationChanges: SAMPLES.filter((e) => e.kind === 'situation') })).toBe(true);
  });
  it('rejects what the vocabulary lacks, wrong enums, missing fields and out-of-range odds', () => {
    const bad = (e: unknown): boolean => valid(QUARTER_RULING_SCHEMA, QUARTER_RULING_SCHEMA, wrap(e as Effect));
    expect(bad({ kind: 'capability', factionId: 'us_lab_a', delta: 5 })).toBe(false);
    expect(bad({ kind: 'resource', factionId: 'us_lab_a', key: 'capabilityScore', delta: 5 })).toBe(false);
    expect(bad({ kind: 'resource', factionId: 'us_lab_a', key: 'compute' })).toBe(false);
    expect(bad({ kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 1, extra: 1 })).toBe(false);
    expect(bad({ kind: 'situation', action: 'open', situationId: 'x', title: 't', description: 'd', factions: [], visibleTo: 'all', perQuarter: [{ kind: 'followUp', note: 'n' }] })).toBe(false);
    const odds = wrap(SAMPLES[0]);
    odds.rulings[0].checks[0].chance = 1.5;
    expect(valid(QUARTER_RULING_SCHEMA, QUARTER_RULING_SCHEMA, odds)).toBe(false);
  });
  it('lists every kind in its effect definition', () => {
    const defs = (QUARTER_RULING_SCHEMA as S).$defs;
    const kinds = new Set<string>();
    const walk = (n: any): void => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (n && typeof n === 'object') {
        if (n.properties?.kind?.const) kinds.add(n.properties.kind.const);
        Object.values(n).forEach(walk);
      }
    };
    walk(defs.effect);
    expect(kinds).toEqual(new Set(EFFECT_KINDS));
  });
});
