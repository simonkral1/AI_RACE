/**
 * Every browser test runs against mocked agents: the game has no offline mode, and a test must never reach the real
 * agent server. A spec that needs specific replies registers its own `page.route('**\/api/**')` afterwards; Playwright
 * runs the most recently registered route first, so that handler wins.
 */
import { test as base, expect } from '@playwright/test';
import { mockRulingAgents } from './rulingMocks';

export const test = base.extend({
  page: async ({ page }, use) => {
    await mockRulingAgents(page);
    await use(page);
  },
});
export { expect };
export type { Page, Route, Locator } from '@playwright/test';
