import { test, expect, type Page } from './fixtures';

async function openMap(page: Page, width = 1440, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/?autostart=1&no_llm=1&research_prompt=0');
  await expect(page.locator('.world-map--cinematic')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.world-map__camera-controls')).toBeVisible();
  await page.waitForTimeout(300);
}

const marker = (page: Page, id: string) => page.locator(`.world-map__marker[data-faction-id="${id}"]`);
const core = (page: Page, id: string) => page.locator(`.world-map__marker[data-faction-id="${id}"] .world-map__marker-core`);
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean =>
  Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);

test.describe('Map interaction', () => {
  test('hover shows a tooltip with a name and facts, beside the marker', async ({ page }) => {
    await openMap(page);
    await marker(page, 'cn_lab').hover();
    const tip = page.locator('.world-map__tooltip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('DeepCent');
    await expect(tip).toContainText('Capability');
    await expect(tip).toContainText('Tension with you');
    const tipBox = (await tip.boundingBox())!;
    expect(overlap(tipBox, (await marker(page, 'cn_lab').boundingBox())!)).toBe(false);
    await page.mouse.move(520, 600);
    await expect(tip).toBeHidden();
  });

  test('keyboard focus shows the same tooltip', async ({ page }) => {
    await openMap(page);
    await page.locator('.world-map__canvas').focus();
    await page.keyboard.press('Tab');
    // Tab on the map walks the factions; hovering is not needed for the tooltip to be reachable
    await page.keyboard.press('Escape');
    await page.locator('.world-map__asset-marker[data-asset-id="virginia_compute"]').focus();
    await expect(page.locator('.world-map__tooltip')).toContainText('Virginia compute corridor');
    await expect(page.locator('.world-map__tooltip')).toContainText('Controlled by US Executive');
  });

  test('a rival inspector shows what you know, your relationship and legal actions only', async ({ page }) => {
    await openMap(page);
    await core(page, 'cn_lab').click();
    const inspector = page.locator('.world-map__dossier');
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('DeepCent');
    await expect(inspector).toContainText('What you know');
    await expect(inspector).toContainText('Generation');
    await expect(inspector).toContainText('Launch risk');
    await expect(inspector).toContainText('Your relationship');
    await expect(inspector).toContainText('Bilateral trust');
    await expect(inspector.locator('.world-map__dossier-action-btn[data-action-id="message"]')).toHaveText('Message');
    await expect(inspector.locator('.world-map__dossier-action-btn[data-action-id="write_directive"]')).toHaveText('Target in directive');
    // A lab player cannot offer compute access, which needs a government supplier
    const kinds = await inspector.locator('[data-agreement-kind]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.agreementKind));
    expect(kinds).toEqual(['joint_evaluation', 'deployment_pause']);
  });

  test('offering an agreement opens Talk with a pending offer card; the faction decides, never the map', async ({ page }) => {
    await openMap(page);
    await core(page, 'cn_lab').click();
    await page.locator('[data-agreement-kind="joint_evaluation"]').click();
    await expect(page.locator('[data-rail-panel="talk"]')).toBeVisible();
    // The mocked agent answers at once, so the offer card may already show the reply; the agreement record is what matters.
    await expect(page.locator('.rail-offer').first()).toContainText('Joint safety evaluation');
    const payload = await page.evaluate(() => JSON.parse((window as any).render_game_to_text?.() || '{}'));
    expect(payload.campaign.agreements).toHaveLength(1);
    expect(payload.campaign.agreements[0]).toMatchObject({ kind: 'joint_evaluation', proposerId: 'us_lab_a', targetId: 'cn_lab' });
  });

  test('own faction shows a short summary instead of actions', async ({ page }) => {
    await openMap(page);
    await core(page, 'us_lab_a').click();
    const inspector = page.locator('.world-map__dossier');
    await expect(inspector).toContainText('Your position');
    await expect(inspector).toContainText('Internal records');
    await expect(inspector.locator('.world-map__dossier-action-btn')).toHaveCount(0);
  });

  test('asset cards seed suggested orders; region cards offer Talk and Give orders', async ({ page }) => {
    await openMap(page);
    await page.locator('.world-map__asset-marker[data-asset-id="shanghai_compute"]').click();
    const card = page.locator('.world-map__card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Shanghai compute cluster');
    await expect(card).toContainText('PRC Executive');
    await card.locator('.world-map__dossier-action-btn--order').first().click();
    await expect(page.locator('.command-center__directive-input')).toHaveValue(/Lease compute from the Shanghai compute cluster/);

    await page.locator('.world-map__region-marker[data-region-id="gulf"]').click({ force: true });
    await expect(page.locator('.world-map__card')).toContainText('Gulf');
    await expect(page.locator('.world-map__card')).toContainText('Contested region');
    await expect(page.locator('.world-map__card [data-region-action]')).toHaveCount(2);
    await expect(page.locator('.world-map__card [data-region-action="talk"]')).toContainText('Talk to the Gulf sovereign compute fund');
    await expect(page.locator('.world-map__dossier')).toHaveCount(0);
  });

  test('selection: Escape and the ocean deselect, Tab and Shift+Tab walk the factions', async ({ page }) => {
    await openMap(page);
    await core(page, 'cn_gov').click();
    await expect(page.locator('.world-map__dossier')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.world-map__dossier')).toHaveCount(0);

    await core(page, 'cn_gov').click();
    await expect(page.locator('.world-map__dossier')).toBeVisible();
    // Open ocean (Pacific, or the southern Indian ocean) that the docked inspector is not covering
    const canvas = (await page.locator('.world-map__canvas').boundingBox())!;
    const panel = (await page.locator('.world-map__dossier').boundingBox())!;
    const ocean = [[110, 470], [700, 540], [790, 470]]
      .map(([x, y]) => ({ x: canvas.x + x, y: canvas.y + y }))
      .find((p) => p.x < panel.x - 4 || p.x > panel.x + panel.width + 4 || p.y > panel.y + panel.height + 4)!;
    await page.mouse.click(ocean.x, ocean.y);
    await expect(page.locator('.world-map__dossier')).toHaveCount(0);

    await page.locator('.world-map__canvas').focus();
    await page.keyboard.press('Tab');
    const first = await page.locator('.world-map__dossier').getAttribute('data-faction-id');
    expect(first).toBeTruthy();
    await page.keyboard.press('Tab');
    const second = await page.locator('.world-map__dossier').getAttribute('data-faction-id');
    expect(second).not.toBe(first);
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('.world-map__dossier')).toHaveAttribute('data-faction-id', first!);
  });

  test('camera: jump buttons and double-click zoom move the view smoothly', async ({ page }) => {
    await openMap(page);
    const spread = async (): Promise<number> => {
      const a = (await marker(page, 'cn_gov').boundingBox())!;
      const b = (await marker(page, 'us_gov').boundingBox())!;
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const start = await spread();
    await page.getByRole('button', { name: 'Jump to China' }).click();
    await page.waitForTimeout(900);
    const china = (await marker(page, 'cn_lab').boundingBox())!;
    const map = (await page.locator('.world-map__band').boundingBox())!;
    expect(china.x).toBeGreaterThan(map.x);
    expect(china.x + china.width).toBeLessThan(map.x + map.width);
    // Zoomed in on China: the two Chinese markers are further apart than at home
    const gap = Math.hypot(
      (await marker(page, 'cn_lab').boundingBox())!.x - (await marker(page, 'cn_gov').boundingBox())!.x,
      (await marker(page, 'cn_lab').boundingBox())!.y - (await marker(page, 'cn_gov').boundingBox())!.y,
    );
    expect(gap).toBeGreaterThan(40);

    await page.getByRole('button', { name: 'Jump to the United States' }).click();
    await page.waitForTimeout(900);
    const us = (await marker(page, 'us_lab_a').boundingBox())!;
    expect(us.x).toBeGreaterThan(map.x);

    await page.getByRole('button', { name: 'Show the whole world' }).click();
    await page.waitForTimeout(900);
    const world = await spread();
    expect(world).toBeLessThan(start);

    await page.getByRole('button', { name: 'Reset map view' }).click();
    await page.waitForTimeout(900);
    const chinaGap = async (): Promise<number> => {
      const a = (await marker(page, 'cn_lab').boundingBox())!;
      const b = (await marker(page, 'cn_gov').boundingBox())!;
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const before = await chinaGap();
    const canvas = (await page.locator('.world-map__canvas').boundingBox())!;
    // Double-click on the sea south-east of China: zoom in at the cursor, keeping China on screen
    await page.mouse.dblclick(canvas.x + 800, canvas.y + 270);
    await page.waitForTimeout(900);
    expect(await chinaGap()).toBeGreaterThan(before * 1.5);
  });

  test('legend starts collapsed and remembers the choice', async ({ page }) => {
    await openMap(page);
    const legend = page.locator('.world-map__legend');
    await expect(legend).not.toHaveJSProperty('open', true);
    await page.locator('.world-map__legend > summary').click();
    await expect(legend).toHaveJSProperty('open', true);
    await page.reload();
    await expect(page.locator('.world-map--cinematic')).toBeVisible();
    await expect(page.locator('.world-map__legend')).toHaveJSProperty('open', true);
    await page.locator('.world-map__legend > summary').click();
    await page.reload();
    await expect(page.locator('.world-map__legend')).not.toHaveJSProperty('open', true);
  });

  test('living layer: an announced launch window reaches the inspector only when the engine reports it', async ({ page }) => {
    await openMap(page);
    // Feature-detected: with no data there is nothing to draw and nothing in the inspector
    await core(page, 'us_lab_b').click();
    await expect(page.locator('.world-map__dossier')).not.toContainText('Launch window');
    await page.evaluate(async () => {
      const st = await import('/src/ui/app/appState.ts');
      const campaign = await import('/src/core/campaign.ts');
      const c = campaign.ensureCampaignState(st.app.state);
      c.factions.us_lab_b.deployment = { announcedTurn: st.app.state.turn, launchTurn: st.app.state.turn + 2, status: 'preparing' };
      st.hooks.render(st.app.state);
    });
    await expect(page.locator('.world-map__dossier')).toContainText('Opens in 2 quarters');
  });

  test('narrow layouts keep the inspector clear of the camera controls', async ({ page }) => {
    for (const [w, h] of [[1024, 768], [390, 844]]) {
      await openMap(page, w, h);
      await core(page, 'cn_lab').click();
      await page.waitForTimeout(450);
      const inspector = (await page.locator('.world-map__dossier').boundingBox())!;
      const controls = (await page.locator('.world-map__camera-controls').boundingBox())!;
      expect(overlap(inspector, controls), `${w}x${h}`).toBe(false);
      await expect(page.locator('.world-map__dossier [data-action-id="message"]')).toBeVisible();
    }
  });
});
