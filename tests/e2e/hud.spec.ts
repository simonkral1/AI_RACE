import { test, expect } from '@playwright/test';

async function open(page: any, width = 1440, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/?autostart=1&no_llm=1&research_prompt=0');
  await expect(page.locator('.race-strip')).toBeVisible({ timeout: 15000 });
}

async function advanceQuarter(page: any): Promise<void> {
  const before = await page.locator('#turnCount').textContent();
  await page.locator('.command-center__advance-btn').click();
  for (let i = 0; i < 40; i += 1) {
    await page.waitForTimeout(250);
    const choice = page.locator('.event-modal__choice');
    if (await choice.count()) await choice.first().click({ force: true, timeout: 1500 }).catch(() => {});
    if ((await page.locator('#turnCount').textContent()) !== before && !(await choice.count())) return;
  }
}

test.describe('HUD: resource bar and race strip', () => {
  test('renders the resource bar with tooltips and keeps the legacy hooks', async ({ page }) => {
    await open(page);
    for (const metric of ['capital', 'compute', 'capability', 'risk', 'trust', 'influence', 'assurance']) {
      const tile = page.locator(`.hud-tile[data-metric="${metric}"]`);
      await expect(tile).toBeVisible();
      expect(((await tile.getAttribute('data-tip')) ?? '').length).toBeGreaterThan(40);
    }
    await expect(page.locator('#turnLabel')).toContainText('2026 Q1');
    await expect(page.locator('#turnCount')).toHaveText('Turn 1 of 32');
    await expect(page.locator('#globalSafety')).toHaveText(/\d+/);
    await expect(page.locator('#tension')).not.toBeEmpty();
    await expect(page.locator('#gearMenuBtn')).toBeVisible();
  });

  test('strip shows every faction and updates after a quarter, with deltas', async ({ page }) => {
    await open(page);
    for (const id of ['us_lab_a', 'us_lab_b', 'cn_lab', 'us_gov', 'cn_gov']) {
      await expect(page.locator(`#raceStripSlot [data-faction-id="${id}"]`)).toBeVisible();
    }
    await expect(page.locator('.hud-tile__delta')).toHaveCount(0);
    await advanceQuarter(page);
    await expect(page.locator('#turnCount')).toHaveText('Turn 2 of 32');
    await expect(page.locator('.hud-tile__delta').first()).toBeVisible();
  });

  test('clicking a pip opens that faction dossier', async ({ page }) => {
    await open(page);
    await page.locator('#raceStripSlot .race-pip[data-faction-id="cn_lab"]').click();
    await expect(page.locator('.world-map__dossier[data-faction-id="cn_lab"]')).toBeVisible();
    await page.locator('#raceStripSlot .race-gov[data-faction-id="us_gov"]').click();
    await expect(page.locator('.world-map__dossier[data-faction-id="us_gov"]')).toBeVisible();
  });

  test('does not cover the command rail', async ({ page }) => {
    await open(page);
    await page.locator('.command-center__advance-btn').click({ trial: true });
  });

  for (const [w, h] of [[1280, 800], [1024, 768]] as const) {
    test(`tiles stay on one row at ${w}`, async ({ page }) => {
      await open(page, w, h);
      const tops = await page.locator('.hud-tile').evaluateAll((els: HTMLElement[]) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      expect(new Set(tops).size).toBe(1);
      const header = await page.locator('header.topbar').boundingBox();
      expect(header!.height).toBeLessThanOrEqual(52);
    });
  }

  test('on a phone only four tiles show until More is tapped', async ({ page }) => {
    await open(page, 390, 844);
    await expect(page.locator('.hud-tile:visible')).toHaveCount(4);
    await page.locator('[data-hud-more]').click();
    await expect(page.locator('.hud-tile:visible')).toHaveCount(7);
    await expect(page.locator('.race-strip__track')).toBeVisible();
  });
});
