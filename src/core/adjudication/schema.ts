/**
 * JSON Schema (draft 2020-12) for `QuarterRuling`, kept beside the types and tested against them
 * (tests/adjudication-schema.test.ts checks that it covers every effect kind and accepts what the types allow).
 * The server hands it to the model. Numeric caps live in BALANCE.adjudication and are described in prose here, not
 * frozen into the schema, so retuning needs no schema change; the validator enforces them.
 */
import { AGREEMENT_KINDS, GM_RESOURCE_KEYS, GM_STAT_KEYS, INTEL_GRADES, PROJECT_KINDS, VERDICTS } from './types.js';

type Schema = Record<string, unknown>;
const obj = (properties: Record<string, Schema>, required: string[], description?: string): Schema =>
  ({ type: 'object', properties, required, additionalProperties: false, ...(description ? { description } : {}) });
const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) });
const faction = (description = 'A faction id.'): Schema => ({ type: 'string', description });
const num = (description: string): Schema => ({ type: 'number', description });
const kind = (k: string): Schema => ({ const: k });

const visibleTo: Schema = {
  description: '"all", or the faction ids that can see it (the factions it is about always can).',
  anyOf: [{ const: 'all' }, { type: 'array', items: { type: 'string' } }],
};

export const SIMPLE_EFFECT_SCHEMAS: Schema[] = [
  obj({ kind: kind('resource'), factionId: faction(), key: { enum: [...GM_RESOURCE_KEYS] }, delta: num('Points on the 0-100 scale; at most about 8-15 in one effect (see the precedents).') }, ['kind', 'factionId', 'key', 'delta'], 'Gain or loss of a resource.'),
  obj({ kind: kind('stat'), factionId: faction(), key: { enum: [...GM_STAT_KEYS] }, delta: num('Points. Exposure is how close secret work is to being discovered.') }, ['kind', 'factionId', 'key', 'delta'], 'Change of a stat.'),
  obj({ kind: kind('assurance'), factionId: faction('A lab id.'), delta: num('At most +-8 a quarter.') }, ['kind', 'factionId', 'delta'], 'A lab\'s assurance (validation of its frontier system). Governments have none.'),
  obj({ kind: kind('researchPool'), factionId: faction(), track: { enum: ['capability', 'safety'] }, share: { type: 'number', description: 'Fraction of that track\'s quarterly output, -0.4 to 0.4. Never completes a research bet.' } }, ['kind', 'factionId', 'track', 'share'], 'Research points added to or taken from a pool.'),
  obj({ kind: kind('tension'), factionA: faction(), factionB: faction(), delta: num('Change in tension between the two, 0-100 scale.') }, ['kind', 'factionA', 'factionB', 'delta']),
  obj({ kind: kind('bilateralTrust'), factionA: faction(), factionB: faction(), delta: num('Change in trust between the two, 0-100 scale.') }, ['kind', 'factionA', 'factionB', 'delta']),
  obj({ kind: kind('region'), assetId: str('A contested region id: taiwan_fabs, netherlands_litho, gulf_compute, eu_market, india_market.'), bloc: { enum: ['us', 'prc'] }, delta: num('Points toward the bloc; negative moves it away.') }, ['kind', 'assetId', 'bloc', 'delta']),
  obj({ kind: kind('intel'), observerId: faction('Who learns.'), targetId: faction('About whom.'), grade: { enum: [...INTEL_GRADES] } }, ['kind', 'observerId', 'targetId', 'grade'], 'Give an observer intelligence on a target.'),
  {
    description: 'Propose, breach or end an agreement.',
    oneOf: [
      obj({ kind: kind('agreement'), action: kind('propose'), proposerId: faction(), targetId: faction(), agreementKind: { enum: [...AGREEMENT_KINDS] }, accepted: { type: 'boolean', description: 'True when the other side agrees at once.' } }, ['kind', 'action', 'proposerId', 'targetId', 'agreementKind']),
      obj({ kind: kind('agreement'), action: kind('breach'), agreementId: str('An existing agreement id.'), offenderId: faction() }, ['kind', 'action', 'agreementId', 'offenderId']),
      obj({ kind: kind('agreement'), action: kind('end'), agreementId: str('An existing agreement id.') }, ['kind', 'action', 'agreementId']),
    ],
  },
  obj({ kind: kind('project'), factionId: faction('A lab id.'), project: { enum: [...PROJECT_KINDS] }, scale: { type: 'number', description: 'Size multiplier for compute, 0.5 to 1.5 (default 1).' } }, ['kind', 'factionId', 'project'], 'Start a compute build, a compute lease or a product; the engine charges its usual up-front cost.'),
  obj({ kind: kind('delayLaunch'), factionId: faction(), quarters: { type: 'integer', minimum: 1, maximum: 2 } }, ['kind', 'factionId', 'quarters'], 'Delay an announced launch.'),
  obj({ kind: kind('delayRun'), factionId: faction(), quarters: { type: 'integer', minimum: 1, maximum: 2 } }, ['kind', 'factionId', 'quarters'], 'Delay a training run.'),
  obj({ kind: kind('globalSafety'), delta: num('At most +-2 a quarter.') }, ['kind', 'delta']),
];

const situationOpen = obj({
  kind: kind('situation'), action: kind('open'), situationId: str('A short lowercase slug, e.g. senate-inquiry-nexus.'), title: str(), description: str(),
  factions: { type: 'array', items: { type: 'string' } }, visibleTo,
  perQuarter: { type: 'array', maxItems: 4, items: { $ref: '#/$defs/simpleEffect' }, description: 'Effects applied every quarter after this one.' },
  endsTurn: { type: 'integer', description: 'The turn on which it closes by itself.' },
}, ['kind', 'action', 'situationId', 'title', 'description', 'factions', 'visibleTo', 'perQuarter']);
const situationUpdate = obj({
  kind: kind('situation'), action: kind('update'), situationId: str('An open situation id.'), title: str(), description: str(),
  factions: { type: 'array', items: { type: 'string' } }, visibleTo, perQuarter: { type: 'array', maxItems: 4, items: { $ref: '#/$defs/simpleEffect' } }, endsTurn: { type: 'integer' },
}, ['kind', 'action', 'situationId']);
const situationClose = obj({ kind: kind('situation'), action: kind('close'), situationId: str('An open situation id.'), note: str() }, ['kind', 'action', 'situationId']);
const situationEffect: Schema = { oneOf: [situationOpen, situationUpdate, situationClose], description: 'Open, update or close an ongoing situation.' };
const followUp = obj({ kind: kind('followUp'), note: str('A note for a later quarter.'), factionId: faction('Whose note; omit for the world.'), afterQuarters: { type: 'integer', minimum: 1, maximum: 8 } }, ['kind', 'note'], 'A note the gamemaster leaves itself.');

export const QUARTER_RULING_SCHEMA: Schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'QuarterRuling',
  description: 'The gamemaster\'s ruling for one quarter: one ruling per faction, plus world effects and situation changes. Effects can never change capability, owned research bets, milestones, the hidden launch risk or who wins.',
  ...obj({
    rulings: { type: 'array', items: { $ref: '#/$defs/ruling' }, description: 'Exactly one ruling per faction.' },
    worldEffects: { type: 'array', items: { $ref: '#/$defs/effect' }, description: 'Consequences that belong to no single faction.' },
    situationChanges: { type: 'array', items: situationEffect },
    worldNarrative: str('One public line for the quarter, if any.'),
  }, ['rulings', 'worldEffects', 'situationChanges']),
  $defs: {
    simpleEffect: { oneOf: SIMPLE_EFFECT_SCHEMAS },
    effect: { oneOf: [...SIMPLE_EFFECT_SCHEMAS, situationEffect, followUp] },
    ruling: obj({
      factionId: faction(),
      intentSummary: str('What the faction was trying to do, in one line.'),
      verdict: { enum: [...VERDICTS] },
      narrative: str('What this faction learns, written only from what it can know.'),
      publicNarrative: str('What the world learns. Omit when the outcome is secret and undetected.'),
      effects: { type: 'array', items: { $ref: '#/$defs/effect' }, description: 'Consequences that happen for certain. None when the verdict is impossible.' },
      checks: {
        type: 'array', maxItems: 4,
        items: obj({
          what: str('What is uncertain.'),
          chance: { type: 'number', minimum: 0, maximum: 1 },
          onSuccess: { type: 'array', items: { $ref: '#/$defs/effect' } },
          onFailure: { type: 'array', items: { $ref: '#/$defs/effect' } },
        }, ['what', 'chance', 'onSuccess', 'onFailure']),
        description: 'Uncertain outcomes: state the odds and both branches; the engine rolls.',
      },
    }, ['factionId', 'intentSummary', 'verdict', 'narrative', 'effects', 'checks']),
  },
};
