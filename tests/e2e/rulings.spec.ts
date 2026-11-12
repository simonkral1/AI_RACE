import { test, expect, type Page } from '@playwright/test';
import { mockRulingAgents } from './rulingMocks';

/**
 * GM2: with agents on, a quarter is resolved by the gamemaster's ruling. /api/** is mocked: the chief of staff, every
 * faction's intent and the ruling itself.
 */

const gameText = async (page: Page): Promise<any> => page.evaluate(() => JSON.parse((window as any).render_game_to_text?.() || '{}'));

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

const INTENT = 'Quietly find out how close DeepCent is to its next training run, and start talks with the Gulf about hosting our compute';

test.describe('Orders are a conversation with the chief of staff', () => {
  test('any length of text gets a restated plan, a cost and risk estimate and at most one question; no move cards', async ({ page }) => {
    const mock = await mockRulingAgents(page);
    await openCampaign(page);
    await page.locator('.command-center__directive-input').fill(INTENT);
    await page.locator('.command-center__directive-submit').click();
    const reply = page.locator('.rail-cos');
    await expect(reply).toBeVisible();
    await expect(reply).toContainText('Probe DeepCent quietly');
    await expect(reply).toContainText('Likely cost and risk');
    await expect(reply.locator('.rail-cos__question')).toHaveCount(1);
    await expect(page.locator('.rail-move:not(.rail-move--posture)')).toHaveCount(0);
    expect((await gameText(page)).turn).toBe(0);
    expect((await gameText(page)).intent).toBe(INTENT);
    // The chief of staff saw the player's words and the precedents, not a menu.
    const sent = (mock.bodies['gm/chief-of-staff'][0] as { prompt: string }).prompt;
    expect(sent).toContain('Quietly find out how close DeepCent');
    expect(sent).toContain('precedents');
  });

  test('the player can answer the question; the gamemaster then gets both messages, verbatim', async ({ page }) => {
    const mock = await mockRulingAgents(page);
    await openCampaign(page);
    await page.locator('.command-center__directive-input').fill(INTENT);
    await page.locator('.command-center__directive-submit').click();
    await expect(page.locator('.rail-cos')).toBeVisible();
    await page.locator('.command-center__directive-input').fill('Yes, keep the Gulf talks private.');
    await page.locator('.command-center__directive-submit').click();
    await expect(page.locator('.rail-cos')).toHaveCount(2);
    expect(mock.calls['gm/chief-of-staff']).toBe(2);
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 15000 }).toBe(1);
    const prompt = (mock.bodies['gm/rule-quarter'][0] as { prompt: string }).prompt;
    expect(prompt).toContain(INTENT);
    expect(prompt).toContain('Yes, keep the Gulf talks private.');
  });

  test('a chief of staff that does not answer shows Retry and never holds the quarter', async ({ page }) => {
    const mock = await mockRulingAgents(page, { chiefOk: false });
    await openCampaign(page);
    await page.locator('.command-center__directive-input').fill(INTENT);
    await page.locator('.command-center__directive-submit').click();
    await expect(page.locator('.rail-orders__failed')).toContainText('did not answer');
    await expect(page.locator('body')).not.toContainText('[AI Error]');
    mock.chiefOk = true;
    await page.locator('.rail-orders__retry').click();
    await expect(page.locator('.rail-cos')).toBeVisible();
  });
});

test.describe('A quarter by ruling', () => {
  test('intents go to the gamemaster, the ruling resolves the quarter and the Brief shows the verdict, odds and effects', async ({ page }) => {
    const mock = await mockRulingAgents(page);
    await openCampaign(page);
    await page.locator('.command-center__directive-input').fill(INTENT);
    await page.locator('.command-center__directive-submit').click();
    await expect(page.locator('.rail-cos')).toBeVisible();
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 15000 }).toBe(1);
    await clearEvent(page);

    expect(mock.calls['agents/intent']).toBe(4);
    expect(mock.calls['gm/rule-quarter']).toBe(1);
    expect(mock.calls['agents/decide'] ?? 0).toBe(0);
    const sent = (mock.bodies['gm/rule-quarter'][0] as { prompt: string }).prompt;
    expect(sent).toContain('whatTheLeaderSaid');
    expect(sent).toContain(INTENT);
    expect(sent).toContain('us_lab_b presses on with its own programme');

    const state = await gameText(page);
    expect(state.lastRuling).toMatchObject({ verdict: 'partly' });
    expect(state.lastRuling.checks).toHaveLength(1);
    expect(state.lastRuling.checks[0]).toMatchObject({ chance: 0.65 });
    expect(state.situations.map((s: any) => s.title)).toEqual(['Gulf hosting talks']);
    expect(state.playerOrders).toEqual([]);

    await page.locator('[data-rail-tab="brief"]').click();
    const brief = page.locator('[data-rail-panel="brief"]');
    await expect(brief.locator('.rail-brief__ruling')).toContainText('Partly succeeded');
    await expect(brief.locator('.rail-brief__ruling')).toContainText('Your small team probes DeepCent quietly');
    await expect(brief.locator('.rail-check')).toContainText('65% chance');
    await expect(brief.locator('.rail-effect').first()).toBeVisible();
    await expect(brief.locator('.rail-brief__rivals')).toContainText('DeepCent announces a security review.');
    await expect(brief.locator('.rail-brief__rivals')).not.toContainText('Secret product work');
    await expect(brief.locator('.rail-brief__world')).toContainText('Markets watch the labs closely.');
    await expect(brief.locator('.rail-situation')).toContainText('Gulf hosting talks');
    await expect(brief.locator('.rail-situation')).toContainText('capital -1');
    await expect(brief.locator('.rail-situation')).toContainText('Ends in');
    await expect(page.locator('body')).not.toContainText('[AI Error]');
  });

  test('a failed ruling pauses the quarter on the gamemaster; Retry resolves it', async ({ page }) => {
    const mock = await mockRulingAgents(page, { rulingOk: false });
    await openCampaign(page);
    await page.locator('.command-center__advance-btn').click();
    const wait = page.locator('#agentWait');
    await expect(wait).toBeVisible({ timeout: 15000 });
    await expect(wait).toContainText("Waiting for the gamemaster's reply.");
    await expect(wait.locator('.agent-wait__btn--retry')).toBeVisible();
    expect((await gameText(page)).turn).toBe(0);
    expect(mock.calls['gm/rule-quarter']).toBeGreaterThanOrEqual(2);
    mock.rulingOk = true;
    await wait.locator('.agent-wait__btn--retry').click();
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 15000 }).toBe(1);
    await expect(page.locator('#agentWait')).toHaveCount(0);
    expect((await gameText(page)).lastRuling).not.toBeNull();
  });
});
