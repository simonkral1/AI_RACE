import type { Page } from '@playwright/test';

/** A valid quarter ruling for the five factions: the player's with a stated check, a rival's public narrative, a situation. */
export const mockRuling = (over: { verdict?: string; playerNarrative?: string } = {}) => ({
  rulings: [
    {
      factionId: 'us_lab_a',
      intentSummary: 'Quietly probe DeepCent and open talks with the Gulf.',
      verdict: over.verdict ?? 'partly',
      narrative: over.playerNarrative ?? 'Your small team probes DeepCent quietly. The Gulf talks open slowly and cost senior attention.',
      publicNarrative: 'OpenBrain executives were seen in Gulf capitals.',
      effects: [{ kind: 'resource', factionId: 'us_lab_a', key: 'capital', delta: -3 }],
      checks: [{
        what: 'Your probe is not noticed',
        chance: 0.65,
        onSuccess: [{ kind: 'stat', factionId: 'us_lab_a', key: 'opsec', delta: 2 }],
        onFailure: [{ kind: 'stat', factionId: 'us_lab_a', key: 'exposure', delta: 3 }],
      }],
    },
    { factionId: 'us_lab_b', intentSummary: 'Push the product line.', verdict: 'succeeded', narrative: 'Secret product work goes well.', effects: [], checks: [] },
    { factionId: 'cn_lab', intentSummary: 'Tighten security.', verdict: 'succeeded', narrative: 'You tighten security.', publicNarrative: 'DeepCent announces a security review.', effects: [], checks: [] },
    { factionId: 'us_gov', intentSummary: 'Build oversight.', verdict: 'succeeded', narrative: 'Your evaluators get to work.', effects: [], checks: [] },
    { factionId: 'cn_gov', intentSummary: 'Back DeepCent.', verdict: 'succeeded', narrative: 'The Party backs DeepCent.', effects: [], checks: [] },
  ],
  worldEffects: [],
  situationChanges: [{
    kind: 'situation', action: 'open', situationId: 'gulf-talks', title: 'Gulf hosting talks', description: 'Several suitors are courting Gulf data-centre hosts.',
    factions: ['us_lab_a', 'cn_lab'], visibleTo: 'all', perQuarter: [{ kind: 'resource', factionId: 'us_lab_a', key: 'capital', delta: -1 }], endsTurn: 6,
  }],
  worldNarrative: 'Markets watch the labs closely.',
});

export type RulingMock = {
  intentOk: boolean;
  rulingOk: boolean;
  chiefOk: boolean;
  calls: Record<string, number>;
  bodies: Record<string, unknown[]>;
};

/** Mock every agent endpoint for a ruled quarter. Flip the switches on the returned object while a test runs. */
export async function mockRulingAgents(page: Page, initial: Partial<RulingMock> = {}): Promise<RulingMock> {
  const mock: RulingMock = { intentOk: true, rulingOk: true, chiefOk: true, calls: {}, bodies: {}, ...initial };
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/', '').replace('gm/rule-quarter-quiet', 'gm/rule-quarter');
    mock.calls[path] = (mock.calls[path] ?? 0) + 1;
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
    (mock.bodies[path] ??= []).push(body);
    const fail = () => route.fulfill({ status: 500, json: { error: 'agent_error' } });
    switch (path) {
      case 'agents/health': return route.fulfill({ json: { ok: true } });
      case 'agents/warm':
      case 'agents/reset': return route.fulfill({ json: { ok: true } });
      case 'agents/negotiate': return route.fulfill({ json: { output: { to: body.factionId === 'us_lab_a' ? 'us_lab_b' : 'us_lab_a', intent: 'probe', message: 'We are watching.' } } });
      case 'agents/intent':
        return mock.intentOk ? route.fulfill({ json: { output: { intent: `${body.factionId} presses on with its own programme this quarter.` } } }) : fail();
      case 'agents/respond': return route.fulfill({ json: { output: { accept: true, reply: 'Agreed.' } } });
      case 'agents/comms': return route.fulfill({ json: { output: { reply: 'We will consider it.' } } });
      case 'gm/rule-quarter':
      case 'gm/rule-quarter-quiet':
        return mock.rulingOk ? route.fulfill({ json: { output: mockRuling() } }) : fail();
      case 'gm/chief-of-staff':
        return mock.chiefOk
          ? route.fulfill({ json: { output: { plan: 'Probe DeepCent quietly and open talks with the Gulf.', expectation: 'Expect to spend a little capital. The probe risks exposure if it is noticed.', question: 'Should the Gulf talks stay private?' } } })
          : fail();
      case 'gm/turn-summary': return route.fulfill({ json: { content: JSON.stringify({ answer: 'The quarter closed quietly.' }) } });
      default: return route.fulfill({ json: { content: JSON.stringify({ answer: 'Noted.' }), output: null } });
    }
  });
  return mock;
}
