import { defineConfig, devices } from '@playwright/test';

// E2E_PORT lets several checkouts (agent worktrees) run browser tests at once,
// each against its own Vite server. Without it, tests use the shared :5173 dev
// server and will reuse one that is already running.
const isolatedPort = process.env.E2E_PORT ? Number(process.env.E2E_PORT) : null;
const port = isolatedPort ?? 5173;
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.E2E_PORT ? 'list' : 'html',
  use: {
    baseURL,
    trace: 'on-first-retry',
    headless: true,
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: isolatedPort ? `npx vite --port ${port} --strictPort` : 'npm run dev',
    url: baseURL,
    // An isolated port must serve this checkout's code, never a stale server.
    reuseExistingServer: isolatedPort ? false : !process.env.CI,
    timeout: 120 * 1000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
