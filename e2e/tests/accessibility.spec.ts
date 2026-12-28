// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

/**
 * The club colours were picked for the word mark, not for contrast, so this
 * is the guard that keeps them WCAG AA.
 */
type Case = {
  name: string
  signedOut?: boolean
  open: (page: import('@playwright/test').Page) => Promise<void>
}

const pages: Case[] = [
  { name: 'login', signedOut: true, open: async (page) => void (await page.goto('/login')) },
  { name: 'application form', signedOut: true, open: async (page) => void (await page.goto('/mitgliedsantrag')) },
  { name: 'members', open: async (page) => void (await page.goto('/members')) },
  {
    name: 'applications',
    open: async (page) => {
      await page.goto('/membership-applications')
      await page.getByRole('heading', { name: 'Mitgliedsanträge' }).waitFor()
    },
  },
]

for (const { name, signedOut, open } of pages) {
  test(`${name} has no contrast violations`, async ({ page }) => {
    if (signedOut) {
      await page.context().clearCookies()
    }
    await open(page)
    await page.waitForTimeout(800)

    const result = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()
    const offenders = result.violations.flatMap((v) => v.nodes.map((n) => n.html.slice(0, 80)))

    expect(offenders, offenders.join('\n')).toHaveLength(0)
  })
}
