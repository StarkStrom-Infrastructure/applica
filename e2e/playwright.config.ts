// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { defineConfig, devices } from '@playwright/test'

/**
 * Runs against the test stack, which has to be up already
 * (`docker compose -f docker-compose.test.yml --env-file .env.test up -d`).
 * Starting it from here would hide how long it takes and make a failure
 * look like a test failure.
 */
export default defineConfig({
  testDir: './tests',
  // The stack is one shared database: two specs writing members at the same
  // time would fight over membership numbers
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: process.env['E2E_BASE_URL'] || 'http://localhost:3000',
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    acceptDownloads: true,
    // Without this, an action on a locator that never appears waits until
    // the whole test times out, and the report blames the wrong line
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      // Everything that needs the portal starts already signed in
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], storageState: 'playwright/.auth/portal.json' },
      dependencies: ['setup'],
      testIgnore: /auth\.setup\.ts/,
    },
  ],
})
