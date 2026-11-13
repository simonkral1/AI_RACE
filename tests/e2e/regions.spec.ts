import { test, expect, type Page } from '@playwright/test';
import { mockRulingAgents } from './rulingMocks';

/**
 * Regions as actors: open a region on the map, talk to its representative, and the gamemaster hears it at the next ruling.
 * /api/** is mocked (rulingMocks.ts); the region endpoints are answered here.
 */

const gameText = async (page: Page): Promise<any> => page.evaluate(() => JSON.parse((window as any).render_game_to_text?.() || '{}'));

const SHOTS = process.env.REGION_SHOTS ?? '';

async function openCampaign(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/?autostart=1&tutorial=0&research_prompt=0');
  await expect(page.locator('.command-center')).toBeVisible({ timeout: 10000 });
}

async function clearEvent(page: Page): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(200);
    const choice = page.locator('.event-modal__choice');
    if (!(await choice.count())) return;
    await choice.first().click({ force: true, timeout: 1500 }).catch(() => {});
  }
}

type RegionMock = { talk: Array<{ factionId: string; prompt: string }>; open: Array<{ factionId: string; prompt: string }>; talkOk: boolean };

/** Answer the region endpoints after the general mock, so these routes win. */
async function mockRegions(page: Page): Promise<RegionMock> {
  const mock: RegionMock = { talk: [], open: [], talkOk: true };
  await page.route('**/api/agents/region-talk', async (route) => {
    const body = route.request().postDataJSON();
    mock.talk.push(body);
    if (!mock.talkOk) return route.fulfill({ status: 500, json: { error: 'agent_error' } });
    return route.fulfill({ json: { output: { reply: 'Two campuses would interest the fund, with a stake for us. In principle only: nothing is settled until the first rack is powered.' } } });
  });
  await page.route('**/api/agents/region-open', async (route) => {
    mock.open.push(route.request().postDataJSON());
    return route.fulfill({ json: { output: { reply: 'Several suitors are at our door. We would like to hear from you before we answer them.' } } });
  });
  return mock;
}

const openGulfCard = async (page: Page): Promise<void> => {
  await page.locator('.world-map__region-marker[data-region-id="gulf"]').click({ force: true });
  await expect(page.locator('.world-map__card')).toContainText('Contested region');
};

test.describe('Regions are actors the player deals with', () => {
  test('region card: representative button, orders button, what they want, bloc labels', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockRulingAgents(page);
    await mockRegions(page);
    await openCampaign(page);
    await openGulfCard(page);
    const card = page.locator('.world-map__card');
    await expect(card).toContainText('What they want');
    await expect(card).toContainText('Gulf wants to become a compute power');
    await expect(card.locator('.world-map__alignment')).toContainText('PRC bloc');
    await expect(card.locator('.world-map__alignment')).toContainText('US bloc');
    await expect(card.locator('[data-region-action="talk"]')).toHaveText('Talk to the Gulf sovereign compute fund');
    await expect(card.locator('[data-region-action="orders"]')).toHaveText('Give orders about the Gulf');
    await expect(card.locator('[data-order-index]')).toHaveCount(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/region-card.png` });

    await card.locator('[data-region-action="orders"]').click();
    const input = page.locator('.command-center__directive-input');
    await expect(input).toHaveValue('In the Gulf: ');
    await expect(input).toBeFocused();
  });

  test('talk to a region, then the gamemaster gets the conversation; the region may write first after the quarter', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const rulings = await mockRulingAgents(page);
    const regions = await mockRegions(page);
    await openCampaign(page);
    await openGulfCard(page);
    await page.locator('.world-map__card [data-region-action="talk"]').click();

    await expect(page.locator('[data-rail-panel="talk"]')).toBeVisible();
    await expect(page.locator('.rail-talk__name')).toHaveText('Gulf sovereign compute fund');
    await expect(page.locator('.rail-contacts__heading')).toHaveText('Regions');
    await expect(page.locator('.rail-contact[data-contact-id="region:gulf_compute"]')).toHaveClass(/is-active/);
    // No agreement-offer buttons for regions.
    await expect(page.locator('.rail-offer')).toHaveCount(0);

    const MESSAGE = 'We will put two data centres in Abu Dhabi and give your fund a stake, if you keep the PRC out of them.';
    await page.locator('.rail-talk__input').fill(MESSAGE);
    await page.locator('.rail-talk__send').click();
    await expect(page.locator('.rail-bubble--them').last()).toContainText('nothing is settled until the first rack is powered');
    expect(regions.talk).toHaveLength(1);
    expect(regions.talk[0].factionId).toBe('region:gulf_compute');
    expect(regions.talk[0].prompt).toContain(MESSAGE);
    expect(regions.talk[0].prompt).toContain('yourAlignment');
    expect(regions.talk[0].prompt).not.toContain('riskBias');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/region-talk.png` });

    // The quarter's ruling request carries the exchange verbatim.
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 15000 }).toBe(1);
    const ruling = (rulings.bodies['gm/rule-quarter'][0] as { prompt: string }).prompt;
    expect(ruling).toContain('"regionTalk"');
    expect(ruling).toContain(MESSAGE);
    expect(ruling).toContain('nothing is settled until the first rack is powered');
    await clearEvent(page);

    // A public situation opened in the Gulf, so its representative wrote first (one message, one region).
    await expect.poll(() => regions.open.length, { timeout: 10000 }).toBe(1);
    expect(regions.open[0].factionId).toBe('region:gulf_compute');
    const state = await gameText(page);
    expect(state.regions.map((r: any) => r.id)).toEqual(['taiwan_fabs', 'netherlands_litho', 'gulf_compute', 'eu_market', 'india_market']);
    await expect.poll(async () => (await gameText(page)).regions.find((r: any) => r.id === 'gulf_compute').unread, { timeout: 10000 }).toBe(1);
    expect(state.regions.find((r: any) => r.id === 'gulf_compute')).toMatchObject({ label: 'Gulf', lean: expect.any(String), alignment: expect.any(Number) });
    await page.locator('[data-rail-tab="talk"]').click();
    await page.locator('.rail-contact[data-contact-id="region:gulf_compute"]').click();
    await expect(page.locator('.rail-bubble--them').last()).toContainText('Several suitors are at our door');
    await expect.poll(async () => (await gameText(page)).regions.find((r: any) => r.id === 'gulf_compute').unread).toBe(0);
    await expect(page.locator('body')).not.toContainText('[AI Error]');
  });

  test('a region that does not answer shows the failure card with Retry', async ({ page }) => {
    await mockRulingAgents(page);
    const regions = await mockRegions(page);
    regions.talkOk = false;
    await openCampaign(page);
    await openGulfCard(page);
    await page.locator('.world-map__card [data-region-action="talk"]').click();
    await page.locator('.rail-talk__input').fill('Will you host us?');
    await page.locator('.rail-talk__send').click();
    await expect(page.locator('.rail-failure')).toContainText('did not answer');
    regions.talkOk = true;
    await page.locator('.rail-talk__retry').click();
    await expect(page.locator('.rail-bubble--them').last()).toContainText('Two campuses would interest the fund');
    await expect(page.locator('.rail-failure')).toHaveCount(0);
  });

  test('a region whose alignment moved in the quarter is marked, and so is one with unread messages', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockRulingAgents(page);
    await mockRegions(page);
    await openCampaign(page);
    // The start-of-quarter value is already recorded by the first render; move the Gulf toward the PRC bloc before the quarter resolves.
    await page.evaluate(async () => {
      const { app } = await import('/src/ui/app/appState.ts');
      const { ensureCampaignState } = await import('/src/core/campaign.ts');
      const gulf = ensureCampaignState(app.state).assets.find((a) => a.id === 'gulf_compute')!;
      gulf.alignment = (gulf.alignment ?? 0) - 12;
    });
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 15000 }).toBe(1);
    await clearEvent(page);
    const gulf = (await gameText(page)).regions.find((r: any) => r.id === 'gulf_compute');
    expect(gulf.movedLastQuarter).toBeLessThanOrEqual(-9);
    // The Gulf's representative writes first (its alignment moved and a situation opened); the dot is on the map and the move is marked.
    await expect.poll(async () => (await gameText(page)).regions.find((r: any) => r.id === 'gulf_compute').unread, { timeout: 10000 }).toBe(1);
    await page.waitForTimeout(400);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/region-map-alive.png`, clip: { x: 300, y: 150, width: 700, height: 350 } });
  });
});
