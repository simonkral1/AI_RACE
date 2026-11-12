import { test, expect, type Page } from '@playwright/test';
import { mockRuling } from './rulingMocks';

/**
 * G1b: with agents enabled (no ?no_llm=1) every faction decision comes from an agent. These tests mock /api/**
 * to drive the agent paths: offer replies, a failed decide with Retry, "continue without them", a missing analyst
 * summary and the connection check.
 */

type Mock = {
  health: boolean;
  decideOk: boolean;
  summaryOk: boolean;
  respond: { accept: boolean; reply: string } | null;
  calls: Record<string, number>;
};

const gameText = async (page: Page): Promise<any> => page.evaluate(() => JSON.parse((window as any).render_game_to_text?.() || '{}'));

async function mockAgents(page: Page, initial: Partial<Mock> = {}): Promise<Mock> {
  const mock: Mock = { health: true, decideOk: true, summaryOk: true, respond: { accept: true, reply: 'Agreed.' }, calls: {}, ...initial };
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/', '').replace('gm/rule-quarter-quiet', 'gm/rule-quarter');
    mock.calls[path] = (mock.calls[path] ?? 0) + 1;
    const answer = (text: string) => JSON.stringify({ answer: text });
    switch (path) {
      case 'agents/health':
        return mock.health ? route.fulfill({ json: { ok: true } }) : route.abort('connectionrefused');
      case 'agents/warm':
      case 'agents/reset':
        return route.fulfill({ json: { ok: true } });
      case 'agents/negotiate': {
        const body = route.request().postDataJSON() as { factionId: string };
        return route.fulfill({ json: { output: { to: body.factionId === 'us_lab_a' ? 'us_lab_b' : 'us_lab_a', intent: 'probe', message: 'We are watching your progress.' } } });
      }
      case 'gm/rule-quarter':
        return route.fulfill({ json: { output: mockRuling() } });
      case 'agents/intent': {
        const body = route.request().postDataJSON() as { factionId: string };
        return mock.decideOk
          ? route.fulfill({ json: { output: { intent: `${body.factionId} carries on with its programme.` } } })
          : route.fulfill({ status: 500, json: { error: 'agent_error' } });
      }
      case 'agents/decide':
        return mock.decideOk
          ? route.fulfill({ json: { output: { actions: [{ actionId: 'policy', openness: 'open' }] } } })
          : route.fulfill({ status: 500, json: { error: 'agent_error' } });
      case 'agents/respond':
        return mock.respond
          ? route.fulfill({ json: { output: mock.respond } })
          : route.fulfill({ status: 500, json: { error: 'agent_error' } });
      case 'agents/comms':
        return route.fulfill({ json: { output: { reply: 'We will consider it.' } } });
      case 'gm/turn-summary':
        return mock.summaryOk
          ? route.fulfill({ json: { content: answer('The quarter closed quietly, with no rival announcing a launch window.') } })
          : route.fulfill({ json: { content: null, error: 'timeout' } });
      case 'gm/interpret-directive':
        return route.fulfill({ json: { content: JSON.stringify({ orders: [] }) } });
      default:
        return route.fulfill({ json: { content: answer('Noted.'), output: null } });
    }
  });
  return mock;
}

async function openCampaign(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/?autostart=1&tutorial=0&research_prompt=0');
  await expect(page.locator('.command-center')).toBeVisible({ timeout: 10000 });
}

/** A random event may open after a quarter; take its first choice so it does not cover the rail. */
async function clearEvent(page: Page): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(200);
    const choice = page.locator('.event-modal__choice');
    if (!(await choice.count())) return;
    await choice.first().click({ force: true, timeout: 1500 }).catch(() => {});
  }
}

async function openTalkWith(page: Page, contactId: string): Promise<void> {
  await page.locator('[data-rail-tab="talk"]').click();
  await page.locator(`.rail-contact[data-contact-id="${contactId}"]`).click();
}

async function sendOffer(page: Page, text: string): Promise<void> {
  const input = page.locator('.rail-talk__input');
  await input.fill(text);
  await page.locator('.rail-talk__send').click();
}

test.describe('Agreement offers are answered by the faction agent', () => {
  test('a declined offer shows the faction\'s own words and forms no agreement', async ({ page }) => {
    const mock = await mockAgents(page, { respond: { accept: false, reply: 'Not while you keep your evaluations private.' } });
    await openCampaign(page);
    await openTalkWith(page, 'us_lab_b');
    await sendOffer(page, 'I propose a joint evaluation agreement.');
    await expect(page.locator('.rail-bubble--them', { hasText: 'Not while you keep your evaluations private.' })).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.rail-offer--active')).toHaveCount(0);
    await expect(page.locator('.rail-offer--outgoing')).toHaveCount(0);
    const campaign = (await gameText(page)).campaign;
    expect(campaign.agreements.some((a: any) => a.status === 'active')).toBe(false);
    expect(campaign.agreements.find((a: any) => a.kind === 'joint_evaluation')?.status).toBe('declined');
    expect(mock.calls['agents/respond']).toBe(1);
  });

  test('an accepted offer puts the terms in force and shows the reply in the thread', async ({ page }) => {
    await mockAgents(page, { respond: { accept: true, reply: 'Agreed. We will open our evaluation logs to you.' } });
    await openCampaign(page);
    await openTalkWith(page, 'us_lab_b');
    await sendOffer(page, 'I propose a joint evaluation agreement.');
    await expect(page.locator('.rail-bubble--them', { hasText: 'We will open our evaluation logs to you.' })).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.rail-offer--active')).toBeVisible();
    const campaign = (await gameText(page)).campaign;
    expect(campaign.agreements.find((a: any) => a.kind === 'joint_evaluation')?.status).toBe('active');
  });

  test('an offer raised from the map inspector appears in Talk as a pending card, then the reply arrives', async ({ page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const mock = await mockAgents(page, { respond: { accept: false, reply: 'We cannot sign that yet.' } });
    await page.unroute('**/api/**');
    await page.route('**/api/agents/respond', async (route) => {
      mock.calls['agents/respond'] = (mock.calls['agents/respond'] ?? 0) + 1;
      await gate;
      await route.fulfill({ json: { output: { accept: false, reply: 'We cannot sign that yet.' } } });
    });
    await page.route(/\/api\/(?!agents\/respond)/, (route) => route.fulfill({ json: { ok: true, content: JSON.stringify({ answer: 'Noted.' }), output: null } }));
    await openCampaign(page);
    await page.locator('.world-map__marker[data-faction-id="cn_lab"] .world-map__marker-core').click();
    await page.locator('[data-agreement-kind="joint_evaluation"]').click();
    await expect(page.locator('[data-rail-panel="talk"]')).toBeVisible();
    await expect(page.locator('.rail-offer--outgoing')).toContainText('Joint safety evaluation');
    await expect(page.locator('.rail-offer--outgoing')).toContainText('Awaiting reply');
    expect((await gameText(page)).campaign.agreements.find((a: any) => a.kind === 'joint_evaluation')?.status).toBe('offered');
    release();
    await expect(page.locator('.rail-bubble--them', { hasText: 'We cannot sign that yet.' })).toBeVisible({ timeout: 8000 });
    expect((await gameText(page)).campaign.agreements.find((a: any) => a.kind === 'joint_evaluation')?.status).toBe('declined');
  });

  test('a failed answer shows Retry in the thread and the offer is decided only by the agent', async ({ page }) => {
    const mock = await mockAgents(page, { respond: null });
    await openCampaign(page);
    await openTalkWith(page, 'us_lab_b');
    await sendOffer(page, 'I propose a joint evaluation agreement.');
    await expect(page.locator('.rail-failure')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.rail-offer--outgoing')).toBeVisible();
    mock.respond = { accept: true, reply: 'Agreed after all.' };
    await page.locator('.rail-talk__retry').click();
    await expect(page.locator('.rail-bubble--them', { hasText: 'Agreed after all.' })).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.rail-offer--active')).toBeVisible();
  });
});

test.describe('A failed agent pauses the quarter', () => {
  test('intent failure: waiting card, Retry resumes the quarter', async ({ page }) => {
    const mock = await mockAgents(page, { decideOk: false });
    await openCampaign(page);
    await page.locator('.command-center__advance-btn').click();
    const wait = page.locator('#agentWait');
    await expect(wait).toBeVisible({ timeout: 15000 });
    await expect(wait).toContainText('Waiting for');
    await expect(wait).toContainText("reply.");
    await expect(wait.locator('.agent-wait__btn--retry').first()).toBeVisible();
    await expect(wait.locator('.agent-wait__btn--skip').first()).toContainText('Continue without them this quarter');
    expect((await gameText(page)).turn).toBe(0);
    await page.screenshot({ path: 'output/playwright/agents/waiting.png' });
    // Each faction was tried twice before the pause appeared.
    expect(mock.calls['agents/intent']).toBeGreaterThanOrEqual(8);
    mock.decideOk = true;
    while (await wait.locator('.agent-wait__btn--retry').count()) {
      await wait.locator('.agent-wait__btn--retry').first().click();
      await page.waitForTimeout(100);
    }
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 15000 }).toBe(1);
    await expect(page.locator('#agentWait')).toHaveCount(0);
  });

  test('"Continue without them" resolves the quarter with no initiative from that faction and says so in the log', async ({ page }) => {
    await mockAgents(page, { decideOk: false });
    await openCampaign(page);
    await page.locator('.command-center__advance-btn').click();
    const wait = page.locator('#agentWait');
    await expect(wait).toBeVisible({ timeout: 15000 });
    while (await wait.locator('.agent-wait__btn--skip').count()) {
      await wait.locator('.agent-wait__btn--skip').first().click();
      await page.waitForTimeout(100);
    }
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 15000 }).toBe(1);
    await clearEvent(page);
    await page.locator('[data-rail-tab="brief"]').click();
    await expect(page.locator('[data-rail-panel="brief"]')).toContainText('took no initiative this quarter');
    await expect(page.locator('body')).not.toContainText('[AI Error]');
  });

  test('a ruled quarter needs no analyst summary: a failing analyst never blocks it and the Brief shows the ruling', async ({ page }) => {
    // Premise changed (GM2): the ruling carries the narrative, so the end-of-quarter analyst summary is no longer requested.
    const mock = await mockAgents(page, { summaryOk: false });
    await openCampaign(page);
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 20000 }).toBe(1);
    await clearEvent(page);
    await page.locator('[data-rail-tab="brief"]').click();
    const brief = page.locator('[data-rail-panel="brief"]');
    await expect(brief.locator('.rail-brief__ruling')).toContainText('Partly succeeded');
    await expect(page.locator('body')).not.toContainText('[AI Error]');
    expect(mock.calls['gm/turn-summary'] ?? 0).toBe(0);
  });
});

test.describe('Connection check before a campaign starts', () => {
  test('an unreachable agent server is reported with Retry instead of starting the game', async ({ page }) => {
    const mock = await mockAgents(page, { health: false });
    await page.goto('/?tutorial=0&research_prompt=0');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/?tutorial=0&research_prompt=0');
    const skip = page.locator('.intro-btn--skip');
    if (await skip.count()) await skip.first().click();
    await page.locator('.intro-faction').first().click();
    await page.locator('.intro-btn--start').click();
    const notice = page.locator('#agentConnectNotice');
    await expect(notice).toBeVisible({ timeout: 10000 });
    await expect(notice).toContainText('agent server is not reachable');
    expect((await gameText(page)).mode).toBe('setup');
    mock.health = true;
    await notice.locator('#agentConnectRetry').click();
    await expect(page.locator('#startOverlay')).toHaveClass(/is-hidden/, { timeout: 10000 });
    await expect(page.locator('#agentConnectNotice')).toHaveCount(0);
    expect((await gameText(page)).mode).toBe('running');
    // Only the AI factions are warmed.
    const warm = mock.calls['agents/warm'] ?? 0;
    expect(warm).toBeGreaterThanOrEqual(1);
  });
});
