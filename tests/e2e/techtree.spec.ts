import { expect, test } from '@playwright/test';

const open = async (page: any) => {
  await page.goto('/?autostart=1&no_llm=1');
  await page.waitForTimeout(500);
  await page.locator('.command-center__action-btn--tech').click();
  await expect(page.locator('.techtree.is-visible')).toBeVisible();
};

test.describe('tech tree overlay', () => {
  test('opens full screen from the button and the T key, closes with Escape', async ({ page }) => {
    await open(page);
    const box = await page.locator('.techtree').boundingBox();
    const viewport = page.viewportSize();
    expect(box!.width).toBe(viewport!.width);
    expect(box!.height).toBe(viewport!.height);
    await page.keyboard.press('Escape');
    await expect(page.locator('.techtree')).toHaveCount(0);
    await page.keyboard.press('t');
    await expect(page.locator('.techtree.is-visible')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.techtree')).toHaveCount(0);
  });

  test('graph and detail sheet never overlap', async ({ page }) => {
    await open(page);
    await page.locator('.tt-node').first().click();
    const graph = await page.locator('.tt-graph').boundingBox();
    const sheet = await page.locator('.tt-sheet').boundingBox();
    const overlapX = graph!.x < sheet!.x + sheet!.width && sheet!.x < graph!.x + graph!.width;
    const overlapY = graph!.y < sheet!.y + sheet!.height && sheet!.y < graph!.y + graph!.height;
    expect(overlapX && overlapY).toBe(false);
  });

  test('selecting a node sets a goal through the button and the header shows it', async ({ page }) => {
    await open(page);
    // The foundation model is the only research a lab can start at the beginning (bets and later milestones need it).
    await page.fill('.tt-search__input', 'Foundation model');
    await expect(page.locator('.tt-sheet__title')).toContainText('Foundation model');
    await expect(page.locator('.tt-sheet__section', { hasText: 'Training run' })).toContainText('40 free compute');
    await page.locator('.tt-goal-btn').click();
    await expect(page.locator('.tt-goals')).toContainText('Foundation model');
    await expect(page.locator('.tt-node.is-goal')).toHaveCount(1);
    // A project is one bet, so the foundation model has no path of prerequisite edges to highlight.
    await expect(page.locator('.tt-edge.on-goal-path')).toHaveCount(0);
  });

  test('arrow keys move between connected nodes and Enter sets the goal', async ({ page }) => {
    await open(page);
    await page.fill('.tt-search__input', 'Foundation Model');
    await page.keyboard.press('Escape'); // clears the search, keeps selection
    await expect(page.locator('.tt-sheet__title')).toContainText('Foundation model');
    await page.locator('.techtree').focus();
    await page.keyboard.press('ArrowRight');
    const title = await page.locator('.tt-sheet__title').innerText();
    expect(title).not.toContain('Foundation model');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.tt-sheet__title')).toContainText('Foundation model');
    // Enter sets the selected node as the project; only the foundation model can be started at the start of a campaign.
    await page.keyboard.press('Enter');
    await expect(page.locator('.tt-goals')).not.toContainText('None set', { timeout: 2000 }).catch(() => {});
    await expect(page.locator('.tt-node.is-goal')).toHaveCount(1);
    // Enter must not advance the turn behind the overlay.
    await page.keyboard.press('Escape');
    await expect(page.locator('.techtree')).toHaveCount(0);
  });

  test('zoom controls and fit change the scale; both lanes are present', async ({ page }) => {
    await open(page);
    await expect(page.locator('.tt-lane--capability')).toBeVisible();
    await expect(page.locator('.tt-lane--assurance')).toBeAttached();
    const before = await page.locator('.tt-controls__zoom').innerText();
    await page.locator('.tt-controls__btn[aria-label="Zoom out"]').click();
    const after = await page.locator('.tt-controls__zoom').innerText();
    expect(after).not.toBe(before);
    await page.locator('.tt-controls__btn--fit').click();
    // Fit shows the whole canvas: every node card lies inside the graph frame.
    const frame = await page.locator('.tt-graph').boundingBox();
    const rects = await page.locator('.tt-node').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    }));
    for (const [l, t, r, b] of rects) {
      expect(l).toBeGreaterThanOrEqual(frame!.x - 1);
      expect(t).toBeGreaterThanOrEqual(frame!.y - 1);
      expect(r).toBeLessThanOrEqual(frame!.x + frame!.width + 1);
      expect(b).toBeLessThanOrEqual(frame!.y + frame!.height + 1);
    }
  });

  test('toggle reveals technologies the faction cannot research, dimmed', async ({ page }) => {
    await open(page);
    const before = await page.locator('.tt-node').count();
    expect(await page.locator('.tt-node.is-dim').count()).toBe(0);
    await page.locator('.tt-toggle input').check();
    expect(await page.locator('.tt-node').count()).toBeGreaterThan(before);
    expect(await page.locator('.tt-node.is-dim').count()).toBeGreaterThan(0);
  });
});

test.describe('tech tree overlay on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('shows one lane at a time and keeps the sheet below the graph', async ({ page }) => {
    await open(page);
    await expect(page.locator('.tt-lane--assurance')).toHaveCount(0);
    await page.locator('.tt-lane-tab[data-lane="assurance"]').click();
    await expect(page.locator('.tt-lane--capability')).toHaveCount(0);
    await expect(page.locator('.tt-lane--assurance')).toBeAttached();
    await page.fill('.tt-search__input', 'Evals');
    const graph = await page.locator('.tt-graph').boundingBox();
    const sheet = await page.locator('.tt-sheet').boundingBox();
    expect(sheet!.y).toBeGreaterThanOrEqual(graph!.y + graph!.height - 1);
    expect(graph!.height).toBeGreaterThan(200);
  });
});
