/** Reply schemas shared by the agent server and its tests (the server starts listening on import, so tests cannot load it). */

export const DECIDE_SCHEMA = {
  type: 'object',
  properties: {
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          actionId: { type: 'string' },
          openness: { type: 'string', enum: ['open', 'secret'] },
          targetFactionId: { type: 'string' },
          targetRegionId: { type: 'string', description: 'Only for court_region and pressure_region: a contested region asset id (taiwan_fabs, netherlands_litho, gulf_compute, eu_market, india_market) or its name' },
        },
        required: ['actionId', 'openness'],
        additionalProperties: false,
      },
    },
    posture: {
      type: 'object',
      description: 'Optional new compute posture: three integers summing to 100, at most 30 points moved from last quarter. Omit to keep the default plan.',
      properties: {
        capability: { type: 'number' },
        safety: { type: 'number' },
        products: { type: 'number' },
      },
      required: ['capability', 'safety', 'products'],
      additionalProperties: false,
    },
    research: {
      type: 'object',
      description: 'Optional research choices: the id of the bet to start on an idle track, taken from researchChoices.choices. Omit a track to leave it idle this quarter. A fork choice closes its sibling options for the campaign and is public.',
      properties: {
        capability: { type: 'string' },
        safety: { type: 'string' },
      },
      additionalProperties: false,
    },
    offers: {
      type: 'array',
      description: 'Optional agreement offers (at most 2 per quarter). The target faction\'s own agent accepts or declines. Take kinds and legal targets from offers.legalOffers.',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['compute_access', 'joint_evaluation', 'deployment_pause', 'license'] },
          targetFactionId: { type: 'string' },
        },
        required: ['kind', 'targetFactionId'],
        additionalProperties: false,
      },
    },
  },
  required: ['actions'],
  additionalProperties: false,
} as const;

/** The AI factions' quarterly reply (package GM2): what they do, in their own words. The gamemaster decides what happens. */
export const INTENT_SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string', description: 'A short paragraph in your own voice: what you do this quarter and how. Several initiatives are allowed; effort spread across many is thinner. Say what you try, never what happens.' },
    posture: DECIDE_SCHEMA.properties.posture,
    research: DECIDE_SCHEMA.properties.research,
    offers: DECIDE_SCHEMA.properties.offers,
  },
  required: ['intent'],
  additionalProperties: false,
} as const;

/** The chief of staff's reply to the player's orders (operational tier). An estimate in words, not the ruling. */
export const CHIEF_OF_STAFF_SCHEMA = {
  type: 'object',
  properties: {
    plan: { type: 'string', description: 'The plan restated in one or two sentences, as you understood it.' },
    expectation: { type: 'string', description: 'In words, what it will likely cost and what it risks, using the precedents. An estimate, not a promise.' },
    question: { type: 'string', description: 'At most one clarifying question, only when the answer would change the plan. Omit otherwise.' },
    posture: DECIDE_SCHEMA.properties.posture,
    offers: DECIDE_SCHEMA.properties.offers,
    launch: { type: 'boolean', description: 'True only when the orders say to announce the AGI deployment window or to launch.' },
  },
  required: ['plan', 'expectation'],
  additionalProperties: false,
} as const;
