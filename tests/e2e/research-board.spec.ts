import { expect, test, type Page } from '@playwright/test';

const URL = '/?autostart=1&no_llm=1&tutorial=0';

async function start(page: Page, query = '', size?: { width: number; height: number }): Promise<void> {
  if (size) await page.setViewportSize(size);
  await page.goto(`${URL}${query}`);
  await expect(page.locator('.command-center__action-btn--tech')).toBeVisible({ timeout: 15000 });
}

async function openBoard(page: Page): Promise<void> {
  await page.locator('.command-center__action-btn--tech').click();
  await expect(page.locator('.techtree.is-visible')).toBeVisible();
}

async function commit(page: Page, betId: string): Promise<void> {
  await page.locator(`.rb [data-bet-id="${betId}"]`).first().click();
  await expect(page.locator('.rb-confirm')).toBeVisible();
  await page.locator('.rb-confirm [data-action="confirm"]').click();
  await expect(page.locator('.rb-confirm')).toHaveCount(0);
}

async function advanceQuarter(page: Page): Promise<void> {
  const before = await page.locator('#turnCount').textContent();
  await page.locator('.command-center__advance-btn').click();
  for (let i = 0; i < 40; i += 1) {
    await page.waitForTimeout(250);
    const choice = page.locator('.event-modal__choice');
    if (await choice.count()) await choice.first().click({ force: true, timeout: 1500 }).catch(() => {});
    if ((await page.locator('#turnCount').textContent()) !== before && !(await choice.count())) return;
  }
}

test.describe('research board', () => {
  test('opens from the button and the T key, fills the screen, closes with Escape', async ({ page }) => {
    await start(page);
    await openBoard(page);
    const box = await page.locator('.techtree').boundingBox();
    const viewport = page.viewportSize()!;
    expect(box!.width).toBe(viewport.width);
    expect(box!.height).toBe(viewport.height);
    await expect(page.locator('.rb-station')).toHaveCount(4);
    await expect(page.locator('.rb-fork')).toHaveCount(3);
    await expect(page.locator('.rb-line')).toHaveCount(4);
    await page.keyboard.press('Escape');
    await expect(page.locator('.techtree')).toHaveCount(0);
    await page.keyboard.press('t');
    await expect(page.locator('.techtree.is-visible')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.techtree')).toHaveCount(0);
  });

  test('an option can be chosen after a plain confirmation', async ({ page }) => {
    await start(page);
    await openBoard(page);
    await page.locator('.rb [data-bet-id="cap_foundation_model"]').click();
    const dialog = page.locator('.rb-confirm');
    await expect(dialog).toContainText('Start Foundation model?');
    await expect(dialog).toContainText('You get');
    await expect(dialog).toContainText('Commitment');
    await dialog.locator('[data-action="confirm"]').click();
    await expect(page.locator('.rb-track[data-track="capability"]')).toContainText('Foundation model');
    await expect(page.locator('.rb [data-bet-id="cap_foundation_model"]')).toHaveAttribute('data-state', 'building');
  });

  test('a fork closes its siblings and says so before it does', async ({ page }) => {
    await start(page);
    await openBoard(page);
    await commit(page, 'cap_foundation_model');
    await page.keyboard.press('Escape');
    await advanceQuarter(page);
    // Premise changed (training runs): the Foundation model is a one-quarter training run, owned a quarter after it starts.
    await advanceQuarter(page);
    await openBoard(page);
    await expect(page.locator('.rb [data-bet-id="cap_scale"]')).toHaveAttribute('data-state', 'available');
    await page.locator('.rb [data-bet-id="cap_scale"]').click();
    await expect(page.locator('.rb-confirm')).toContainText('This closes Agents and Reasoning for this campaign');
    await page.locator('.rb-confirm [data-action="confirm"]').click();
    await expect(page.locator('.rb [data-bet-id="cap_scale"]')).toHaveAttribute('data-state', /building|owned/);
    await expect(page.locator('.rb [data-bet-id="cap_agents"]')).toHaveAttribute('data-state', 'closed');
    await expect(page.locator('.rb [data-bet-id="cap_reasoning"]')).toHaveAttribute('data-state', 'closed');
    await expect(page.locator('.rb-approach')).toContainText('build with Scale');
    // A fork cannot be cancelled once locked: the track row offers no cancel for it.
    await expect(page.locator('.rb-track[data-track="capability"] [data-action="cancel"]')).toHaveCount(0);
  });

  test('a bet can be cancelled while in progress', async ({ page }) => {
    await start(page);
    await openBoard(page);
    await commit(page, 'cap_foundation_model');
    await page.keyboard.press('Escape');
    await advanceQuarter(page);
    // Premise changed (training runs): the Foundation model is a one-quarter training run, owned a quarter after it starts.
    await advanceQuarter(page);
    await openBoard(page);
    await commit(page, 'ops_efficient_inference');
    const cancel = page.locator('.rb-track[data-track="capability"] [data-action="cancel"]');
    await expect(cancel).toBeVisible();
    await cancel.click();
    await page.locator('.rb-confirm [data-action="confirm"]').click();
    await expect(page.locator('.rb [data-bet-id="ops_efficient_inference"]')).toHaveAttribute('data-state', 'available');
  });

  test('keyboard: arrows move between options, Enter confirms, Escape backs out one layer', async ({ page }) => {
    await start(page);
    await openBoard(page);
    const first = await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.betId);
    expect(first).toBe('cap_foundation_model');
    await page.keyboard.press('ArrowRight');
    const second = await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.betId);
    expect(second).not.toBe(first);
    await page.keyboard.press('ArrowLeft');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.betId)).toBe(first);
    const turn = await page.locator('#turnCount').textContent();
    await page.keyboard.press('Enter');
    await expect(page.locator('.rb-confirm')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.rb-confirm')).toHaveCount(0);
    await expect(page.locator('.techtree')).toBeVisible();
    // Enter must not have advanced the turn behind the overlay.
    expect(await page.locator('#turnCount').textContent()).toBe(turn);
    await page.keyboard.press('Escape');
    await expect(page.locator('.techtree')).toHaveCount(0);
  });

  test('rivals toggle shows what other labs have chosen, or unknown', async ({ page }) => {
    await start(page);
    await openBoard(page);
    await expect(page.locator('.rb-fork__rivals')).toHaveCount(0);
    await page.locator('.rb-rivals-btn').click();
    await expect(page.locator('.rb-fork__rivals').first()).toContainText('unknown');
    await page.locator('.rb-rivals-btn').click();
    await expect(page.locator('.rb-fork__rivals')).toHaveCount(0);
  });

  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    test(`nothing overflows at ${size.width}x${size.height}`, async ({ page }) => {
      await start(page, '', size);
      await openBoard(page);
      await page.waitForTimeout(300);
      const fit = await page.locator('.rb-content').evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, sh: e.scrollHeight, ch: e.clientHeight }));
      expect(fit.sw).toBeLessThanOrEqual(fit.cw);
      expect(fit.sh).toBeLessThanOrEqual(fit.ch);
      const outside = await page.locator('.rb [data-bet-id]').evaluateAll((els) =>
        els.filter((e) => {
          const r = e.getBoundingClientRect();
          return r.left < 0 || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1;
        }).length);
      expect(outside).toBe(0);
    });
  }
});

test.describe('research decision prompt', () => {
  test('appears once on Advance, can be dismissed with "Let the pool build", and the quarter advances', async ({ page }) => {
    await start(page, '&research_prompt=1');
    const before = await page.locator('#turnCount').textContent();
    await page.locator('.command-center__advance-btn').click();
    const prompt = page.locator('.rd-overlay');
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText('Choose research');
    await expect(prompt.locator('.rd-track[data-track="capability"] .rb-opt')).toHaveCount(1);
    await prompt.locator('[data-action="go"]').click();
    await expect(prompt).toHaveCount(0);
    await expect(page.locator('#turnCount')).not.toHaveText(before!, { timeout: 15000 });
    await expect(page.locator('.rd-overlay')).toHaveCount(0);
  });

  test('Back returns to the game without advancing, and a choice can be made in the prompt', async ({ page }) => {
    await start(page, '&research_prompt=1');
    const before = await page.locator('#turnCount').textContent();
    await page.locator('.command-center__advance-btn').click();
    await page.locator('.rd-overlay [data-action="back"]').click();
    await expect(page.locator('.rd-overlay')).toHaveCount(0);
    expect(await page.locator('#turnCount').textContent()).toBe(before);
    await page.locator('.command-center__advance-btn').click();
    await page.locator('.rd-overlay [data-bet-id="cap_foundation_model"]').click();
    await expect(page.locator('.rb-confirm')).toBeVisible();
    await page.locator('.rb-confirm [data-action="confirm"]').click();
    await expect(page.locator('.rd-overlay')).toContainText('Nothing more to decide');
    await page.locator('.rd-overlay [data-action="go"]').click();
    await expect(page.locator('#turnCount')).not.toHaveText(before!, { timeout: 15000 });
  });
});

test.describe('research board on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('stacks the road vertically and never overflows sideways', async ({ page }) => {
    await start(page);
    await openBoard(page);
    const fit = await page.locator('.rb-content').evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
    expect(fit.sw).toBeLessThanOrEqual(fit.cw);
    const forks = await page.locator('.rb-fork').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(new Set(forks).size).toBe(forks.length);
  });
});

test.describe('research board for a government', () => {
  test('has four milestones, the govern fork and three bet lines', async ({ page }) => {
    await page.goto('/?no_llm=1&tutorial=0');
    const skip = page.locator('.intro-btn--skip');
    if (await skip.count()) await skip.click();
    await page.locator('.intro-faction').nth(3).click();
    await page.locator('.intro-btn--start').click();
    await expect(page.locator('#startOverlay')).toHaveClass(/is-hidden/, { timeout: 10000 });
    await openBoard(page);
    await expect(page.locator('.rb-station')).toHaveCount(4);
    await expect(page.locator('.rb-fork')).toHaveCount(1);
    await expect(page.locator('.rb-fork .rb-fork__q')).toContainText('How you govern');
    await expect(page.locator('.rb-line')).toHaveCount(3);
    await expect(page.locator('.rb-projects')).toHaveCount(0);
  });
});
