import { test, expect } from '@playwright/test';

type GameText = {
  turn: number;
  campaign?: {
    player?: {
      projects?: Array<unknown>;
      agreements?: Array<unknown>;
    };
    researchTarget?: string | null;
    agreements?: Array<{ kind?: string; status?: string }>;
  };
  playerOrders?: Array<{ actionId: string; openness: string; targetFactionId: string | null }>;
};

const gameText = async (page: any): Promise<GameText> => page.evaluate(() => {
  const raw = (window as any).render_game_to_text?.() || '{}';
  return JSON.parse(raw);
});

async function openCampaign(page: any): Promise<void> {
  // Clear a previous local campaign before entering deterministic autostart mode.
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/?autostart=1&no_llm=1');
  await expect(page.locator('.campaign-panel')).toBeVisible({ timeout: 10000 });
}

async function mockInterpreter(page: any, orders: Array<Record<string, string>>): Promise<void> {
  await page.route('**/api/**', async (route: any) => {
    const content = route.request().url().includes('/gm/interpret-directive') ? JSON.stringify({ orders }) : null;
    await route.fulfill({ json: { content, output: null } });
  });
}

test.describe('Campaign command center', () => {
  test('offers open-ended directives without action menus or default orders', async ({ page }) => {
    await openCampaign(page);
    await expect(page.locator('textarea.command-center__directive-input')).toBeVisible();
    await expect(page.locator('.campaign-panel__orders select')).toHaveCount(0);
    await expect(page.locator('.campaign-panel__order-card')).toHaveCount(0);
    expect((await gameText(page)).playerOrders).toEqual([]);
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).turn).toBe(1);
    const outcomes = await page.evaluate(() => JSON.parse((window as any).render_game_to_text()).playerActionResults);
    expect(outcomes).toEqual([]);
  });

  test('preserves an explicit research goal independently of a directive', async ({ page }) => {
    await openCampaign(page);
    const researchSelect = page.locator('.campaign-panel__research-select');
    await page.locator('.campaign-panel__secondary').filter({ has: researchSelect }).locator('summary').click();
    // Nothing is chosen for the player: the capability track starts with no project.
    expect((await gameText(page)).campaign?.researchTarget ?? null).toBeNull();
    await researchSelect.selectOption('cap_foundation_model');
    await expect.poll(async () => (await gameText(page)).campaign?.researchTarget).toBe('cap_foundation_model');
    const autosave = await page.evaluate(() => localStorage.getItem('agi_race_save_autosave') || '');
    expect(autosave).toContain('cap_foundation_model');
  });

  test('posture sliders always sum to 100, respect inertia and persist; both tracks show a goal', async ({ page }) => {
    await openCampaign(page);
    const slider = (key: string) => page.locator(`.posture__slider[data-key="${key}"]`);
    const setSlider = async (key: string, value: number) => {
      await slider(key).evaluate((node: HTMLInputElement, v: number) => {
        node.value = String(v);
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
    };
    const posture = async () => (await page.evaluate(() => JSON.parse((window as any).render_game_to_text()))).posture;
    const before = await posture();
    expect(before.capability + before.safety + before.products).toBe(100);
    await setSlider('capability', 100);
    await expect.poll(async () => (await posture()).capability).toBeGreaterThan(before.capability);
    const after = await posture();
    expect(after.capability + after.safety + after.products).toBe(100);
    expect(Math.max(0, after.capability - before.capability) + Math.max(0, after.safety - before.safety) + Math.max(0, after.products - before.products)).toBeLessThanOrEqual(30);
    await expect(page.locator('.posture__headroom')).toContainText('of 30 points');
    const autosave = await page.evaluate(() => localStorage.getItem('agi_race_save_autosave') || '');
    expect(autosave).toContain(`"capability":${after.capability}`);

    const text = await page.evaluate(() => JSON.parse((window as any).render_game_to_text()));
    // The player always chooses: no project on either track at the start.
    expect(text.researchTargets.capability).toBeNull();
    expect(text.researchTargets.safety).toBeNull();
    expect(text.forecast.research.safety.incomePerQuarter).toBeGreaterThan(0);
    await page.locator('.campaign-panel__secondary').filter({ has: page.locator('.campaign-panel__research-select') }).locator('summary').click();
    // Assurance bets need the foundation model first, so the safety select has nothing to offer yet.
    await expect(page.locator('.campaign-panel__research-select--safety')).toBeDisabled();
    await page.locator('.campaign-panel__research-select').selectOption('cap_foundation_model');
    await expect.poll(async () => (await gameText(page) as any).researchTargets?.capability).toBe('cap_foundation_model');
  });

  test('previews and executes a single typed intention without a filler action', async ({ page }) => {
    await mockInterpreter(page, [{ actionId: 'build_compute', openness: 'open' }]);
    await page.goto('/?autostart=1');
    await page.locator('.command-center__directive-input').fill('Build one owned compute facility. Keep the rest of the budget uncommitted.');
    await page.locator('.command-center__directive-submit').click();
    await expect.poll(async () => (await gameText(page)).playerOrders?.length).toBe(1);
    await page.locator('.campaign-panel__resolution-preview > summary').click();
    await expect(page.locator('.campaign-panel__order-card')).toContainText('Build Owned Compute');
    await expect(page.locator('.campaign-panel__order-card select')).toHaveCount(0);
    expect((await gameText(page)).turn).toBe(0);
    await page.screenshot({ path: 'output/playwright/campaign-ui/directive-preview.png' });
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).turn, { timeout: 10000 }).toBe(1);
    const after = await gameText(page);
    expect(after.campaign?.player?.projects?.length).toBe(1);
    const outcomes = await page.evaluate(() => JSON.parse((window as any).render_game_to_text()).playerActionResults);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ actionId: 'build_compute', executed: true });
  });

  test('keeps multiline writing intact when another control rerenders the rail', async ({ page }) => {
    await openCampaign(page);
    const draft = 'Expand carefully.\nKeep deployments private until external review.';
    await page.locator('.command-center__directive-input').fill(draft);
    const research = page.locator('.campaign-panel__research-select');
    await page.locator('.campaign-panel__secondary').filter({ has: research }).locator('summary').click();
    await research.selectOption('cap_foundation_model');
    await expect(page.locator('.command-center__directive-input')).toHaveValue(draft);
  });

  test('prepares a typed draft on advance, then allows revision and retry without spending a turn', async ({ page }) => {
    let fail = false;
    await page.route('**/api/**', async (route) => {
      const interpreting = route.request().url().includes('/gm/interpret-directive');
      await route.fulfill({ json: { content: interpreting && !fail ? JSON.stringify({ orders: [{ actionId: 'research_safety', openness: 'open' }] }) : null, output: null } });
    });
    await page.goto('/?autostart=1');
    await page.locator('.command-center__directive-input').fill('Improve safety through open research.');
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).playerOrders?.length).toBe(1);
    expect((await gameText(page)).turn).toBe(0);

    await page.locator('.command-center__directive-locked-btn', { hasText: 'Change' }).click();
    await expect(page.locator('.command-center__directive-input')).toHaveValue('Improve safety through open research.');
    expect((await gameText(page)).playerOrders).toEqual([]);
    fail = true;
    await page.locator('.command-center__directive-input').press('Control+Enter');
    await expect(page.locator('.campaign-panel__orders')).toContainText('Needs revision');
    expect((await gameText(page)).turn).toBe(0);
    fail = false;
    await page.locator('.campaign-panel__retry').click();
    await expect.poll(async () => (await gameText(page)).playerOrders?.length).toBe(1);
    expect((await gameText(page)).turn).toBe(0);
  });

  test('shows typed agreement terms and consent controls', async ({ page }) => {
    await openCampaign(page);
    const agreements = page.locator('.campaign-panel__agreements');
    await page.locator('.campaign-panel__secondary').filter({ has: agreements }).locator('summary').click();
    await expect(agreements).toContainText('Terms and expiry');
    await expect(agreements).toContainText('Offer agreement');

    const kindSelect = agreements.locator('select').nth(1);
    await kindSelect.selectOption('joint_evaluation');
    await agreements.getByRole('button', { name: 'Offer agreement' }).click();
    await expect(agreements).toContainText('Joint safety evaluation');
    await expect(agreements).toContainText(/Both parties pay 2 capital per quarter/);
    await expect(agreements).toContainText(/Expires after turn|Awaiting response/);
  });

  test('keeps rival research intelligence unknown at campaign opening', async ({ page }) => {
    await openCampaign(page);
    const rival = page.locator('.world-map__marker[data-faction-id="us_lab_b"] .world-map__marker-core');
    await expect(rival).toBeVisible();
    await rival.click();
    const dossier = page.locator('.world-map__dossier');
    await expect(dossier).toBeVisible();
    await expect(dossier).toContainText('Research goal');
    await expect(dossier).toContainText('Unknown');
    await expect(dossier).toContainText('Public estimate');
  });

  test('captures desktop and mobile campaign layouts', async ({ page }) => {
    await openCampaign(page);
    await page.evaluate(() => document.fonts?.ready);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({ path: 'output/playwright/campaign-ui/desktop-initial.png' });
    await page.locator('.campaign-panel__orders').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'output/playwright/campaign-ui/desktop-scrolled-plan.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'output/playwright/campaign-ui/mobile.png' });
  });
});
