import { test, expect, type Page } from '@playwright/test';

const KEY = 'agi_race_tutorial_v2';
const card = (page: Page) => page.locator('.tut__card');
const step = (page: Page) => page.locator('.tut');
const stored = (page: Page) => page.evaluate((k) => localStorage.getItem(k), KEY);

/** Fresh browser state, then the real first-run path: intro, faction select, Enter Campaign. */
async function startViaIntro(page: Page, factionName = 'OpenBrain', query = '?no_llm=1') {
  await page.goto(`/${query}`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator('.intro-btn--skip').first().click();
  await page.locator('.intro-faction', { hasText: factionName }).first().click();
  await page.locator('.intro-btn--start').click();
  await expect(page.locator('#startOverlay')).toHaveClass(/is-hidden/, { timeout: 15000 });
  await settleOpeningEvent(page);
}

/** The game can open an event as the quarter starts; the tour steps aside until it is answered. */
async function answerEventIfOpen(page: Page) {
  const choice = page.locator('.event-modal-overlay.is-visible .event-modal__choice').first();
  if (await choice.isVisible().catch(() => false)) {
    await choice.click();
    await page.waitForTimeout(400);
  }
}

/** The game opens an event a few seconds into the first quarter; the tour steps aside for it. */
async function settleOpeningEvent(page: Page) {
  await page.locator('.event-modal-overlay.is-visible').waitFor({ timeout: 12000 }).catch(() => undefined);
  await answerEventIfOpen(page);
}

async function expectStep(page: Page, id: string) {
  await expect
    .poll(
      async () => {
        await answerEventIfOpen(page);
        return step(page).getAttribute('data-step', { timeout: 1000 }).catch(() => null);
      },
      { timeout: 30000 },
    )
    .toBe(id);
}

test.describe('First-run tutorial', () => {
  test.setTimeout(120_000);

  test('starts on the first campaign and names the player faction', async ({ page }) => {
    await startViaIntro(page, 'Nexus Labs');
    await expect(card(page)).toBeVisible({ timeout: 15000 });
    await expectStep(page, 'welcome');
    await expect(page.locator('.tut__title')).toHaveText('You lead Nexus Labs');
    await expect(page.locator('.tut__count')).toContainText('Step 1 of');
    // The game is not blocked: the advance button is still reachable and not covered by a backdrop.
    const blocked = await page.evaluate(() => {
      const btn = document.querySelector('.command-center__advance-btn') as HTMLElement;
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !(hit === btn || btn.contains(hit));
    });
    expect(blocked).toBe(false);
  });

  test('can be completed by doing each task, in no_llm mode', async ({ page }) => {
    await startViaIntro(page);
    await expectStep(page, 'welcome');
    await page.locator('[data-act=next]').click();

    // Map: click a rival, the step completes by itself.
    await expectStep(page, 'map');
    await expect(step(page)).toHaveAttribute('data-task', 'pending');
    await page.locator('.world-map__marker[data-faction-id="us_lab_b"] .world-map__marker-core').click();
    await expect(step(page)).toHaveAttribute('data-task', 'done', { timeout: 5000 });

    // Your numbers, the race and compute posture are informational.
    for (const id of ['numbers', 'race', 'posture']) {
      await expectStep(page, id);
      await page.locator('[data-act=next]').click();
    }

    // Research: open the board, then start a project and confirm it.
    await expectStep(page, 'research');
    await page.locator('.command-center__action-btn--tech').click();
    await expect(page.locator('.techtree')).toBeVisible();
    await page.locator('.tut__task-text', { hasText: 'project' }).waitFor();
    await page.locator('.rb [data-bet-id="cap_foundation_model"]').first().click();
    await page.locator('.rb-confirm [data-action="confirm"]').click();
    await expectStep(page, 'orders');
    // Leaving the research step closed the research screen again.
    await expect(page.locator('.techtree')).toHaveCount(0, { timeout: 5000 });

    // Orders: the example is in the box; Prepare it. With no_llm the interpreter note counts.
    await expect(page.locator('.command-center__directive-input')).toHaveValue(/safety research/i);
    await page.locator('.command-center__directive-submit').click();
    await expect(step(page)).toHaveAttribute('data-task', 'done', { timeout: 15000 });
    await expectStep(page, 'prepared');
    await page.locator('[data-act=next]').click();

    await expectStep(page, 'talk');
    await page.locator('[data-act=next]').click();

    // Advance: the unprepared example is cleared so the quarter can resolve.
    await expectStep(page, 'advance');
    await page.locator('.command-center__advance-btn').click();
    await expectStep(page, 'results');
    const turn = await page.evaluate(() => JSON.parse((window as any).render_game_to_text()).turn);
    expect(turn).toBeGreaterThan(0);
    await page.locator('[data-act=next]').click();

    await expectStep(page, 'closing');
    await expect(page.locator('.tut__title')).toHaveText('How the race ends');
    await expect(page.locator('[data-act=next]')).toHaveText('Start playing');
    await page.locator('[data-act=next]').click();
    await expect(card(page)).toHaveCount(0);
    expect(await stored(page)).toBe('completed');
  });

  test('can be skipped with a confirm, and is not offered again', async ({ page }) => {
    await startViaIntro(page);
    await expectStep(page, 'welcome');
    await page.locator('[data-act=skip]').click();
    await expect(page.locator('.tut__confirm')).toBeVisible();
    // Keep going leaves the tour running.
    await page.locator('[data-act=keep-going]').click();
    await expect(page.locator('.tut__confirm')).toBeHidden();
    await expectStep(page, 'welcome');
    await page.locator('[data-act=skip]').click();
    await page.locator('[data-act=confirm-skip]').click();
    await expect(card(page)).toHaveCount(0);
    expect(await stored(page)).toBe('skipped');

    // A second first-campaign in the same browser does not show it.
    await page.evaluate(() => localStorage.removeItem('agi_race_save_autosave'));
    await page.reload();
    // The briefing is only shown once, so the faction cards may come first.
    if (await page.locator('.intro-btn--skip').count()) await page.locator('.intro-btn--skip').first().click();
    await page.locator('.intro-faction').first().click();
    await page.locator('.intro-btn--start').click();
    await expect(page.locator('#startOverlay')).toHaveClass(/is-hidden/, { timeout: 15000 });
    await settleOpeningEvent(page);
    await page.waitForTimeout(1500);
    await expect(card(page)).toHaveCount(0);
  });

  test('works from the keyboard', async ({ page }) => {
    // Replay on an autostart page: no opening narration, so no late event modal to steal the keys.
    await page.goto('/?autostart=1&no_llm=1&research_prompt=0');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('.command-center__advance-btn')).toBeVisible({ timeout: 15000 });
    await settleOpeningEvent(page);
    await page.locator('#gearMenuBtn').click();
    await page.locator('#gearTutorial').click();
    await expectStep(page, 'welcome');
    // Focus is on the card when a step appears.
    await expect(card(page)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expectStep(page, 'map');
    await page.keyboard.press('ArrowLeft');
    await expectStep(page, 'welcome');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tut__confirm')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.tut__confirm')).toBeHidden();
    await expectStep(page, 'welcome');
    // Esc opens the confirm and puts focus on its Skip button, so Enter skips.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await expect(card(page)).toHaveCount(0);
    expect(await stored(page)).toBe('skipped');
  });

  test('has a live region and a labelled dialog for assistive tech', async ({ page }) => {
    await startViaIntro(page);
    await expectStep(page, 'welcome');
    await expect(card(page)).toHaveAttribute('role', 'dialog');
    await expect(page.locator('.tut__live')).toHaveAttribute('aria-live', 'polite');
  });

  test('does not start under ?autostart=1 or ?tutorial=0', async ({ page }) => {
    await page.goto('/?autostart=1&no_llm=1&research_prompt=0');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('.command-center__advance-btn')).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);
    await expect(card(page)).toHaveCount(0);

    await startViaIntro(page, 'OpenBrain', '?no_llm=1&tutorial=0');
    await page.waitForTimeout(1500);
    await expect(card(page)).toHaveCount(0);
    expect(await stored(page)).toBeNull();
  });

  test('can be replayed from the gear menu, even after finishing', async ({ page }) => {
    await page.goto('/?autostart=1&no_llm=1&research_prompt=0');
    await page.evaluate((k) => localStorage.setItem(k, 'completed'), KEY);
    await page.reload();
    await expect(page.locator('.command-center__advance-btn')).toBeVisible({ timeout: 15000 });
    await expect(card(page)).toHaveCount(0);

    await page.locator('#gearMenuBtn').click();
    const replay = page.locator('#gearMenu #gearTutorial');
    await expect(replay).toBeVisible();
    await expect(replay).toHaveText('Replay tutorial');
    await replay.click();
    await expect(card(page)).toBeVisible();
    await expectStep(page, 'welcome');

    // Skip it again; the game underneath is untouched.
    await page.locator('[data-act=skip]').click();
    await page.locator('[data-act=confirm-skip]').click();
    await expect(card(page)).toHaveCount(0);
    await expect(page.locator('.command-center__advance-btn')).toBeVisible();
  });

  test('the spotlight sits on its anchor and the card stays on screen', async ({ page }) => {
    await startViaIntro(page);
    await page.locator('[data-act=next]').click();
    await expectStep(page, 'map');
    await page.locator('.world-map__marker[data-faction-id="cn_lab"] .world-map__marker-core').click();
    for (const id of ['numbers', 'race', 'posture']) {
      await expectStep(page, id);
      await page.locator('[data-act=next]').click();
    }
    await expectStep(page, 'research');
    await page.waitForTimeout(600);
    const geometry = await page.evaluate(() => {
      const spot = document.querySelector('.tut__spot') as HTMLElement;
      const anchor = document.querySelector('.command-center__action-btn--tech') as HTMLElement;
      const cardEl = document.querySelector('.tut__card') as HTMLElement;
      const s = spot.getBoundingClientRect();
      const a = anchor.getBoundingClientRect();
      const c = cardEl.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(s.right, c.right) - Math.max(s.left, c.left))
        * Math.max(0, Math.min(s.bottom, c.bottom) - Math.max(s.top, c.top));
      return {
        dx: Math.abs(s.left + s.width / 2 - (a.left + a.width / 2)),
        dy: Math.abs(s.top + s.height / 2 - (a.top + a.height / 2)),
        overlap,
        inView: c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight,
      };
    });
    expect(geometry.dx).toBeLessThan(3);
    expect(geometry.dy).toBeLessThan(3);
    expect(geometry.overlap).toBe(0);
    expect(geometry.inView).toBe(true);
  });
});
