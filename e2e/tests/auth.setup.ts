// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test as setup } from '@playwright/test'
import { login } from '../helpers/portal'

export const PORTAL_STATE = 'playwright/.auth/portal.json'

/**
 * Logs in once and keeps the session for the rest of the suite. Not only
 * for speed: the login route allows ten attempts a minute, and a suite that
 * signs in for every test walks into its own rate limit.
 */
setup('authenticate', async ({ page }) => {
  await login(page)
  await page.context().storageState({ path: PORTAL_STATE })
})
