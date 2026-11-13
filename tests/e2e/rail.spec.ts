import { test, expect } from '@playwright/test';

type RailTab = 'orders' | 'talk' | 'brief' | 'standing';

const gameText = async (page: any): Promise<any> => page.evaluate(() => JSON.parse((window as any).render_game_to_text?.() || '{}'));
const openTab = async (page: any, tab: RailTab): Promise<void> => {
  await page.locator(`[data-rail-tab="${tab}"]`).click();
  await expect(page.locator(`[data-rail-panel="${tab}"]`)).toBeVisible();
};

async function openCampaign(page: any, query = 'autostart=1&no_llm=1&tutorial=0&research_prompt=0'): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/?${query}`);
  await expect(page.locator('.command-center')).toBeVisible({ timeout: 10000 });
}

/** Agent endpoints: text replies, a prepared order set, and switches for failure and delay. */
async function mockAgents(page: any, options: { orders?: unknown[]; askFailures?: number; delayMs?: number } = {}) {
  const state = { askFailures: options.askFailures ?? 0 };
  await page.route('**/api/**', async (route: any) => {
    const url = route.request().url();
    if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    if (url.includes('/gm/chief-of-staff')) {
      return route.fulfill({ json: { output: { reply: 'A quiet look at their work is a coin toss, and they will be angry if they catch you.' } } });
    }
    if (url.includes('/gm/ask')) {
      if (state.askFailures > 0) {
        state.askFailures -= 1;
        return route.fulfill({ json: { error: 'timeout' } });
      }
      return route.fulfill({ json: { content: JSON.stringify({ answer: 'Watch your safety deficit first, then any rival that announces a launch window.' }) } });
    }
    if (url.includes('/agents/comms')) {
      return route.fulfill({ json: { output: { reply: 'We would consider it if your results are published openly.' } } });
    }
    return route.fulfill({ json: { content: null, output: null } });
  });
  return state;
}

test.describe('Command rail', () => {
  test('has Orders, Talk, Brief and Standing tabs with stable hooks and reports the open one', async ({ page }) => {
    await openCampaign(page);
    for (const tab of ['orders', 'talk', 'brief', 'standing'] as RailTab[]) {
      await expect(page.locator(`[data-rail-tab="${tab}"]`)).toBeVisible();
    }
    expect((await gameText(page)).railTab).toBe('orders');
    await openTab(page, 'standing');
    expect((await gameText(page)).railTab).toBe('standing');
    await expect(page.locator('.command-center__advance-btn')).toBeVisible();
    await expect(page.locator('.command-center__action-btn--tech')).toBeVisible();
  });

  test('remembers the open tab across redraws', async ({ page }) => {
    await openCampaign(page);
    await openTab(page, 'standing');
    await page.evaluate(() => (window as any).advanceTime(0));
    await page.evaluate(() => (window as any).advanceTime(0));
    await expect(page.locator('[data-rail-panel="standing"]')).toBeVisible();
    expect((await gameText(page)).railTab).toBe('standing');
  });

  test('only the tab body scrolls: no nested scroll boxes inside a tab', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openCampaign(page);
    for (const tab of ['orders', 'talk', 'brief', 'standing'] as RailTab[]) {
      await openTab(page, tab);
      const nested = await page.evaluate(() => {
        const body = document.querySelector('.rail-tab__scroll');
        const scrollers = Array.from(document.querySelectorAll('.command-center *')).filter((node) => {
          const style = getComputedStyle(node);
          return node !== body && /(auto|scroll)/.test(style.overflowY) && (node as HTMLElement).scrollHeight > (node as HTMLElement).clientHeight + 1;
        });
        return scrollers.map((node) => (node as HTMLElement).className);
      });
      expect(nested, `nested scrollers in ${tab}`).toEqual([]);
    }
  });

  test('Brief opens by itself after a quarter resolves', async ({ page }) => {
    await openCampaign(page);
    await expect(page.locator('[data-rail-panel="orders"]')).toBeVisible();
    await page.locator('.command-center__advance-btn').click();
    await expect.poll(async () => (await gameText(page)).railTab, { timeout: 15000 }).toBe('brief');
    await expect(page.locator('.rail-brief')).toContainText('What you did');
    await expect(page.locator('.rail-brief__title')).toContainText('Last quarter');
  });

  test('Orders: chips insert an example intent, Enter adds a line and Ctrl+Enter sends it to the chief of staff', async ({ page }) => {
    await mockAgents(page);
    await openCampaign(page, 'autostart=1&tutorial=0');
    const input = page.locator('.command-center__directive-input');
    // Premise changed: chips are ideas drawn from the situation (a rival, a region), not a menu of moves.
    await expect(page.locator('.rail-chip', { hasText: /^(Lease compute|Build compute|Launch a product|Publish safety research)$/ })).toHaveCount(0);
    const chip = page.locator('.rail-chip', { hasText: /^Find out what .* is building$/ });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(input).toHaveValue(/Quietly find out what/);
    expect((await gameText(page)).lockedDirectives).toEqual([]);

    await input.press('Enter');
    await input.pressSequentially('Keep it private.');
    await expect(input).toHaveValue(/\n.*Keep it private/);
    expect((await gameText(page)).lockedDirectives).toEqual([]);

    await input.press('Control+Enter');
    await expect(page.locator('.rail-orders__prepared')).toBeVisible();
    const reply = page.locator('.rail-cos');
    await expect(reply).toContainText('A quiet look at their work is a coin toss');
    await expect(reply).not.toContainText('Likely cost and risk');
    expect((await gameText(page)).intent).toMatch(/Quietly find out what[\s\S]*Keep it private/);
    expect((await gameText(page)).playerOrders).toEqual([]);
  });

  test('Orders: the reply shows a typing indicator while the chief of staff works', async ({ page }) => {
    await mockAgents(page, { delayMs: 900 });
    await openCampaign(page, 'autostart=1&tutorial=0');
    await page.locator('.command-center__directive-input').fill('Build one owned compute facility.');
    await page.locator('.command-center__directive-submit').click();
    await expect(page.locator('.rail-orders__thread .rail-typing')).toBeVisible();
    await expect(page.locator('.rail-orders__prepared')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.rail-orders__thread .rail-typing')).toHaveCount(0);
  });

  test('Talk: the advisor answers with a typing indicator, and a failure shows Retry instead of an error string', async ({ page }) => {
    await mockAgents(page, { askFailures: 1, delayMs: 500 });
    await openCampaign(page, 'autostart=1&tutorial=0');
    await openTab(page, 'talk');
    await page.locator('.rail-chip', { hasText: 'worry' }).click();
    await page.locator('.rail-talk__send').click();
    await expect(page.locator('.rail-bubble--typing')).toBeVisible();
    await expect(page.locator('.rail-failure')).toContainText('did not answer', { timeout: 8000 });
    expect(await page.locator('.rail-talk__thread').innerText()).not.toContain('[AI Error]');
    await page.locator('.rail-talk__retry').click();
    await expect(page.locator('.rail-bubble--them').first()).toContainText('safety deficit', { timeout: 8000 });
    await expect(page.locator('.rail-failure')).toHaveCount(0);
  });

  test('Talk: a faction replies in its own thread and shows an unread dot while you are elsewhere', async ({ page }) => {
    await mockAgents(page, { delayMs: 700 });
    await openCampaign(page, 'autostart=1&tutorial=0');
    await openTab(page, 'talk');
    await page.locator('.rail-contact[data-contact-id="us_lab_b"]').click();
    await page.locator('.rail-talk__input').fill('How are you validating your system before launch?');
    await page.locator('.rail-talk__send').click();
    await openTab(page, 'orders');
    await expect(page.locator('[data-rail-tab="talk"] .rail-dot--unread')).toBeVisible({ timeout: 8000 });
    await openTab(page, 'talk');
    await expect(page.locator('.rail-talk__thread[data-contact-id="us_lab_b"] .rail-bubble--them')).toContainText('published openly');
    await expect(page.locator('[data-rail-tab="talk"] .rail-dot')).toHaveCount(0);
  });

  test('Talk: the map Open channel button switches to Talk with that faction selected', async ({ page }) => {
    await openCampaign(page);
    await page.locator('.world-map__marker[data-faction-id="cn_lab"] .world-map__marker-core').click();
    await page.locator('.world-map__dossier-action-btn--chat').click();
    await expect(page.locator('[data-rail-panel="talk"]')).toBeVisible();
    await expect(page.locator('.rail-contact.is-active')).toHaveAttribute('data-contact-id', 'cn_lab');
    const text = await gameText(page);
    expect(text.railTab).toBe('talk');
    expect(text.factionChat.selectedTargetId).toBe('cn_lab');
  });

  test('Standing: closest victory path with checklist, agreements, economy and the research status', async ({ page }) => {
    await openCampaign(page);
    await openTab(page, 'standing');
    await expect(page.locator('.rail-victory__primary')).toContainText('Closest');
    await expect(page.locator('.rail-checklist__item').first()).toBeVisible();
    await expect(page.locator('.rail-agreements')).toBeVisible();
    await expect(page.locator('.rail-economy')).toContainText('Net income');
    const slot = page.locator('#researchStatusSlot');
    await expect(slot).toHaveCount(1);
    // The research status widget is mounted here: current projects and a decision badge.
    await expect(slot.locator('[data-component="research-status"]')).toBeVisible();
    await expect(page.locator('.campaign-panel__research-select')).toBeVisible();
    await expect(page.locator('.campaign-panel__research-select--safety')).toBeVisible();
  });

  test('each tab fits at 390x844 without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openCampaign(page);
    for (const tab of ['orders', 'talk', 'brief', 'standing'] as RailTab[]) {
      await openTab(page, tab);
      const overflow = await page.evaluate(() => {
        const root = document.querySelector('.command-center') as HTMLElement;
        return root.scrollWidth - root.clientWidth;
      });
      expect(overflow, `horizontal overflow in ${tab}`).toBeLessThanOrEqual(1);
    }
  });
});
