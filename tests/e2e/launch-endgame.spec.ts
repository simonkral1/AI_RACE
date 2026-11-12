import { test, expect, type Page } from '@playwright/test';

/** Deployment-window board, launch beat, event modal and endgame (package U6). State is driven by `?test_hooks=1`. */

const URL = '/?autostart=1&no_llm=1&tutorial=0&research_prompt=0&test_hooks=1';

async function openCampaign(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto(URL);
  await expect(page.locator('.command-center')).toBeVisible({ timeout: 10000 });
  await page.waitForFunction(() => !!(window as any).__agiTest);
}

const hook = <T>(page: Page, fn: (t: any) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__agiTest)`) as Promise<T>;
const gameText = (page: Page): Promise<any> => page.evaluate(() => JSON.parse((window as any).render_game_to_text()));

test.describe('deployment window board', () => {
  test('a rival announcing a window shows the banner and the Launch window card', async ({ page }) => {
    await openCampaign(page);
    await expect(page.locator('.launch-banner')).toHaveCount(0);

    await hook(page, (t) => { t.setGeneration('us_lab_a', 4); t.openWindow('us_lab_b', 2, 'inspection'); });

    const banner = page.locator('.launch-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Nexus Labs announced a launch in 2 quarters');
    await expect(banner).toContainText('Their risk looks like');

    await banner.locator('[data-launch-banner="open"]').click();
    const card = page.locator('#launchWindowCard');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Nexus Labs is launching');
    await expect(card).toContainText('Inspection');
    await expect(card.locator('.launch-risk--own')).toContainText('Your band');
    await expect(card.locator('[data-response]')).toHaveCount(4);
    await expect(card.locator('[data-response="pause"] .launch-response__cost')).toHaveText('No cost');
    await expect(card.locator('[data-response="share_safety"] .launch-response__cost')).toHaveText('6 capital');
  });

  test('dismissing the banner leaves the card; a response writes an order into the composer', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.openWindow('cn_lab', 2, null); });
    await expect(page.locator('.launch-banner')).toContainText('You have no read on their risk');

    await page.locator('[data-launch-banner="dismiss"]').click();
    await expect(page.locator('.launch-banner')).toHaveCount(0);

    await page.locator('[data-rail-tab="brief"]').click();
    const card = page.locator('#launchWindowCard');
    await expect(card).toContainText('No read');
    // Racing is shown disabled, with the reason, before the AGI breakthrough.
    const race = card.locator('[data-response="race"]');
    await expect(race).toHaveAttribute('aria-disabled', 'true');
    await expect(race).toContainText('Unlock the AGI breakthrough first.');

    await card.locator('[data-response="pause"]').click();
    await expect(page.locator('[data-rail-panel="orders"]')).toBeVisible();
    await expect(page.locator('.command-center__directive-input')).toHaveValue('Offer DeepCent a deployment pause.');
  });

  test('your own window turns the card into a pre-launch checklist', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.setGeneration('us_lab_a', 4); t.setAssurance('us_lab_a', 70); t.openWindow('us_lab_a', 1, null); });
    await expect(page.locator('.launch-banner')).toContainText('Your launch window is open');
    await page.locator('[data-launch-banner="open"]').click();
    const card = page.locator('#launchWindowCard');
    await expect(card).toContainText('Pre-launch checklist');
    await expect(card).toContainText('What would narrow it');
    await expect(card).toContainText('Licence');
    await expect(card.locator('[data-outcome]')).toHaveCount(3);
    await expect(card.locator('[data-check="assurance"]')).toContainText('Assurance is 70 of the 90');
    await expect(card.locator('[data-launch-action="withdraw"]')).toBeVisible();
    // The true risk is not on the page.
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/true risk is \d/i);
  });

  test('the banner and card are gone once the window closes', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.openWindow('us_lab_b', 2, null); });
    await expect(page.locator('.launch-banner')).toBeVisible();
    await hook(page, (t) => { t.resolveLaunch('us_lab_b', 'contained'); });
    await expect(page.locator('#launchWindowCard')).toHaveCount(0);
    await expect(page.locator('.launch-banner')).toHaveCount(0);
  });
});

test.describe('launch beat and endgame', () => {
  test('a contained failure shows the beat, then returns to play', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.setGeneration('us_lab_a', 4); t.openWindow('us_lab_a', 1, null); });
    const shown = await page.locator('.launch-banner').innerText();
    expect(shown).toMatch(/Your band is \d+–\d+%/);
    await hook(page, (t) => { t.resolveLaunch('us_lab_a', 'contained'); });

    const beat = page.locator('#launchBeat');
    await expect(beat).toBeVisible();
    await expect(beat).toHaveAttribute('data-outcome', 'contained');
    await expect(beat).toContainText('It failed, and it was contained');
    await expect(beat).toContainText('The band you could see beforehand');
    await expect(beat).toContainText('cannot launch again for 4 quarters');
    const bandText = await beat.locator('.launch-beat__band-value').innerText();
    expect(bandText).toMatch(/^\d+–\d+%$/);
    await expect(beat.locator('.launch-beat__continue')).toHaveText('Back to the race');
    await expect(page.locator('#endgameOverlay')).toBeHidden();

    await beat.locator('.launch-beat__continue').click();
    await expect(page.locator('#launchBeat')).toHaveCount(0);
    await expect(page.locator('#endgameOverlay')).toBeHidden();
    expect((await gameText(page)).gameOver).toBe(false);
  });

  test('a launch that holds shows the beat, then an endgame that says you won', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.seedHistory(9); t.setGeneration('us_lab_a', 4); t.openWindow('us_lab_a', 1, null); });
    await hook(page, (t) => { t.resolveLaunch('us_lab_a', 'success'); });

    await expect(page.locator('#launchBeat')).toContainText('The system held');
    await expect(page.locator('#endgameOverlay')).toBeHidden();
    await page.locator('.launch-beat__continue').click();

    const end = page.locator('#endgameOverlay');
    await expect(end).toBeVisible();
    await expect(end.locator('.eg-hero__title')).toHaveText('You won the race');
    await expect(end.locator('.eg-hero__kicker')).toHaveText('Victory');
    await expect(end.locator('.eg-timeline__svg')).toBeVisible();
    await expect(end.locator('.eg-timeline__diamond[data-outcome="success"]')).toHaveCount(1);
    await expect(end.locator('.eg-decision').first()).toBeVisible();
    await expect(end.locator('.eg-standings__row')).toHaveCount(5);
    await expect(end.locator('[data-endgame="restart"]')).toHaveText('Start new campaign');
  });

  test('a rival\'s win names the rival, not you', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.seedHistory(9); t.endGame({ winnerId: 'cn_lab', victoryType: 'safe_agi' }); });
    const end = page.locator('#endgameOverlay');
    await expect(end.locator('.eg-hero__title')).toHaveText('DeepCent won');
    await expect(end.locator('.eg-hero__kicker')).toHaveText('Defeat');
    await expect(end.locator('.eg-hero__subtitle')).not.toContainText('You successfully');
    await expect(end.locator('.eg-chip--winner')).toHaveCount(1);
    await expect(end.locator('.eg-chip--winner')).toContainText('DeepCent');
    expect((await gameText(page)).outcome).toBe('winner:cn_lab');
  });

  test('a shared win says you shared it', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.seedHistory(9); t.endGame({ winnerId: 'us_lab_a', coWinnerId: 'us_gov', victoryType: 'governed_transition' }); });
    const end = page.locator('#endgameOverlay');
    await expect(end.locator('.eg-hero__title')).toHaveText('You shared the win');
    await expect(end.locator('.eg-chip--winner')).toHaveCount(2);
    await expect(end.locator('.eg-standings__row.is-winner')).toHaveCount(2);
  });

  test('a catastrophe shows the beat, then says nobody won', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.seedHistory(9); t.setGeneration('cn_lab', 4); t.openWindow('cn_lab', 1, 'inspection'); });
    await hook(page, (t) => { t.resolveLaunch('cn_lab', 'catastrophe'); });
    const beat = page.locator('#launchBeat');
    await expect(beat).toContainText('It failed, and nothing contained it');
    await expect(beat).toContainText('Nobody wins');
    await expect(beat.locator('.launch-beat__continue')).toHaveText('See how the race ended');
    await beat.locator('.launch-beat__continue').click();
    const end = page.locator('#endgameOverlay');
    await expect(end.locator('.eg-hero__title')).toHaveText('Catastrophe: nobody won');
    await expect(end.locator('.eg-hero__subtitle')).toContainText("DeepCent's launch failed catastrophically");
    await expect(end.locator('.eg-chip--winner')).toHaveCount(0);
  });

  test('the turn limit with no winner is a stalemate, and Start new campaign resets', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.endGame({}); });
    const end = page.locator('#endgameOverlay');
    await expect(end.locator('.eg-hero__kicker')).toHaveText('No winner');
    await end.locator('[data-endgame="restart"]').click();
    await expect(end).toBeHidden();
    expect((await gameText(page)).gameOver).toBe(false);
  });
});

test.describe('event modal', () => {
  test('shows a category band, a location, and each choice in words; the double-click guard holds', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.showEvent('region_taiwan_strait'); });
    const modal = page.locator('#eventModal');
    await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute('data-category', 'geopolitical');
    await expect(modal.locator('.event-modal__label')).toContainText('Geopolitical event');
    await expect(modal.locator('.event-modal__location')).toContainText('Taiwan');
    const choices = modal.locator('.event-modal__choice');
    await expect(choices).toHaveCount(3);
    // The first choice costs influence and capital, moves Taiwan toward your bloc and costs every lab compute.
    const consequence = choices.first().locator('.event-modal__choice-consequence');
    await expect(consequence).toContainText('You lose 8 influence and 6 capital.');
    await expect(consequence).toContainText('Taiwan moves 12 toward your bloc');
    await expect(choices.first().locator('.event-modal__effect')).toHaveCount(4);

    // The first click disables every choice in the same tick, so a second click cannot resolve another one.
    const disabled = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>('.event-modal__choice')];
      buttons[0].click();
      return buttons.map((b) => b.disabled);
    });
    expect(disabled).toEqual([true, true, true]);
  });

  test('an event with no place has no location line', async ({ page }) => {
    await openCampaign(page);
    await hook(page, (t) => { t.showEvent('funding_surge'); });
    await expect(page.locator('#eventModal')).toBeVisible();
    await expect(page.locator('.event-modal__location')).toHaveCount(0);
  });
});
