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
