import { test, expect } from '@playwright/test';

const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 1000 },
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'desktop-1024', width: 1024, height: 768 },
  { name: 'mobile-390', width: 390, height: 844 },
] as const;

async function openMap(page: any, width = 1440, height = 1000): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/?autostart=1&no_llm=1&research_prompt=0');
  await expect(page.locator('.world-map--cinematic')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.world-map__camera-controls')).toBeVisible();
  await page.waitForTimeout(250);
}

async function markerBox(page: any, factionId: string): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator(`.world-map__marker[data-faction-id="${factionId}"]`).boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test.describe('Strategic map navigation', () => {
  test('keeps US and China markers in the usable map viewport', async ({ page }) => {
    for (const viewport of VIEWPORTS) {
      await openMap(page, viewport.width, viewport.height);
      const china = await markerBox(page, 'cn_gov');
      const map = await page.locator('.world-map--cinematic').boundingBox();
      const commandCenter = await page.locator('.command-center').boundingBox();
      expect(map).not.toBeNull();
      expect(commandCenter).not.toBeNull();

      // On desktop the rail overlays the right edge of the map. China should
      // remain to its left through the camera projection itself. On mobile the
      // command center is below the map, so the full map width is usable.
      if (viewport.width > 980 && commandCenter!.x < map!.x + map!.width) {
        expect(china.x + china.width).toBeLessThanOrEqual(commandCenter!.x + 2);
      } else {
        expect(china.x + china.width).toBeLessThanOrEqual(map!.x + map!.width);
      }

      await page.screenshot({
        path: `output/playwright/map-navigation/${viewport.name}.png`,
      });
    }
  });

  test('provides zoom, reset, keyboard, and drag navigation', async ({ page }) => {
    await openMap(page);
    const canvas = page.locator('.world-map__canvas');
    const zoomIn = page.getByRole('button', { name: 'Zoom in' });
    const zoomOut = page.getByRole('button', { name: 'Zoom out' });
    const reset = page.getByRole('button', { name: 'Reset map view' });
    await expect(zoomIn).toBeVisible();
    await expect(zoomOut).toBeVisible();
    await expect(reset).toBeVisible();

    const initial = await markerBox(page, 'us_lab_a');
    await zoomIn.click();
    await page.waitForTimeout(700);
    const zoomed = await markerBox(page, 'us_lab_a');
    expect(Math.abs(zoomed.x - initial.x) + Math.abs(zoomed.y - initial.y)).toBeGreaterThan(1);

    await reset.click();
    await page.waitForTimeout(900);
    const resetBox = await markerBox(page, 'us_lab_a');
    expect(Math.abs(resetBox.x - initial.x) + Math.abs(resetBox.y - initial.y)).toBeLessThan(8);

    await canvas.focus();
    await page.keyboard.press('=');
    await page.waitForTimeout(700);
    const keyboardZoomed = await markerBox(page, 'us_lab_a');
    const keyboardZoomedRival = await markerBox(page, 'us_lab_b');
    expect(Math.abs(keyboardZoomed.x - initial.x) + Math.abs(keyboardZoomed.y - initial.y)).toBeGreaterThan(1);

    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    // Start the drag in open ocean/Africa: no marker, legend or control sits there
    const dragStart = { x: canvasBox!.x + 560, y: canvasBox!.y + canvasBox!.height * 0.55 };
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragStart.x - 48, dragStart.y + 18, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(700);
    const dragged = await markerBox(page, 'us_lab_b');
    expect(Math.abs(dragged.x - keyboardZoomedRival.x) + Math.abs(dragged.y - keyboardZoomedRival.y)).toBeGreaterThan(5);

    // Selecting a faction forces a map overlay re-render. Camera state should
    // survive because it belongs to the persistent map instance.
    await page.locator('.world-map__marker[data-faction-id="us_lab_b"] .world-map__marker-core').click();
    await expect(page.locator('.world-map__dossier')).toBeVisible();
    const afterRerender = await markerBox(page, 'us_lab_b');
    expect(Math.abs(afterRerender.x - dragged.x) + Math.abs(afterRerender.y - dragged.y)).toBeLessThan(8);
  });

  test('seeds the open-ended directive composer from a China dossier', async ({ page }) => {
    await openMap(page);
    await page.locator('.world-map__marker[data-faction-id="cn_gov"] .world-map__marker-core').click();
    const dossier = page.locator('.world-map__dossier');
    await expect(dossier).toContainText('PRC Executive');
    await dossier.locator('.world-map__dossier-action-btn[data-action-id="write_directive"]').click();

    await expect(page.locator('.command-center__directive-input')).toHaveValue(/PRC Executive/);
    const payload = await page.evaluate(() => JSON.parse((window as any).render_game_to_text?.() || '{}'));
    expect(payload.playerOrders).toEqual([]);
    expect(payload.turn).toBe(0);
  });

  test('stacks the race strip slot, map band and console with no dead band', async ({ page }) => {
    await openMap(page, 1440, 900);
    const panel = await page.locator('.panel--map').boundingBox();
    const slot = await page.locator('#raceStripSlot').boundingBox();
    const band = await page.locator('.world-map__band').boundingBox();
    const consoleBox = await page.locator('.world-map__console').boundingBox();
    expect(panel && slot && band && consoleBox).toBeTruthy();
    expect(slot!.height).toBeGreaterThanOrEqual(80);
    expect(slot!.height).toBeLessThanOrEqual(90);
    expect(Math.abs(band!.y - (slot!.y + slot!.height))).toBeLessThan(2);
    expect(Math.abs(consoleBox!.y - (band!.y + band!.height))).toBeLessThan(2);
    expect(consoleBox!.height).toBeGreaterThanOrEqual(130);
    expect(consoleBox!.height).toBeLessThanOrEqual(170);
    // Console sits left of the floating command rail, flush to the panel bottom (12px margin)
    const rail = await page.locator('.command-center').boundingBox();
    expect(consoleBox!.x + consoleBox!.width).toBeLessThanOrEqual(rail!.x + 2);
    expect(panel!.y + panel!.height - (consoleBox!.y + consoleBox!.height)).toBeLessThanOrEqual(14);
    // The band is mostly map, not an empty band: the canvas fills it
    const canvas = await page.locator('.world-map__canvas').boundingBox();
    expect(canvas!.height).toBeGreaterThanOrEqual(band!.height - 2);
  });

  test('console tabs switch between traffic, relations and events', async ({ page }) => {
    await openMap(page, 1440, 900);
    const tabs = page.locator('.world-map__console-tab');
    await expect(tabs).toHaveCount(3);
    await expect(tabs.nth(0)).toContainText('Diplomatic traffic');
    await expect(page.locator('.world-map__feed')).toBeVisible();
    await tabs.nth(1).click();
    await expect(page.locator('.world-map__relations')).toBeVisible();
    await expect(page.locator('.world-map__feed')).toBeHidden();
    await tabs.nth(2).click();
    await expect(page.locator('.world-map__events')).toBeVisible();
    // Fresh campaign: either recent log lines or an explicit empty state
    await expect(page.locator('.world-map__event-row, .world-map__events .world-map__feed-empty').first()).toBeVisible();
    await tabs.nth(0).click();
    await expect(page.locator('.world-map__feed')).toBeVisible();
  });

  test('docks the dossier clear of the marker it describes', async ({ page }) => {
    for (const viewport of VIEWPORTS) {
      await openMap(page, viewport.width, viewport.height);
      for (const factionId of ['us_lab_a', 'cn_gov', 'cn_lab']) {
        await page.locator(`.world-map__marker[data-faction-id="${factionId}"] .world-map__marker-core`).click();
        const dossier = page.locator('.world-map__dossier');
        await expect(dossier).toBeVisible();
        await page.waitForTimeout(450);
        const d = await dossier.boundingBox();
        const m = await markerBox(page, factionId);
        const overlap =
          Math.min(d!.x + d!.width, m.x + m.width) > Math.max(d!.x, m.x) &&
          Math.min(d!.y + d!.height, m.y + m.height) > Math.max(d!.y, m.y);
        expect(overlap, `${viewport.name}: dossier covers ${factionId}`).toBe(false);
      }
      await page.screenshot({ path: `output/playwright/map-navigation/${viewport.name}-dossier.png` });
    }
  });
});
