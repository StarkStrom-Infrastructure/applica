// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect } from '@playwright/test'
import { useGerman, failOnConsoleErrors, expectNoConsoleErrors, collectionDate, createSepaRun, cancelSepaRun } from '../helpers/portal'
import { readFileSync } from 'node:fs'
import { ensureMember, EXPORT_FIXTURES } from '../helpers/api'

/**
 * The exports handed to the board and the bank. The member CSV never carries
 * a readable IBAN; a SEPA run lists the direct debit members.
 */
test.describe('exports', () => {
  // A freshly seeded database has no bank details at all, which would make
  // the assertions below pass for the wrong reason
  test.beforeAll(async ({ request }) => {
    for (const member of EXPORT_FIXTURES) {
      await ensureMember(request, member)
    }
  })

  test.beforeEach(async ({ page }) => {
    // Already signed in through the setup project
    await page.goto('/members')
    await useGerman(page)
  })

  test('the member CSV masks every IBAN', async ({ page }) => {
    const errors = failOnConsoleErrors(page)

    const [csv] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      page.getByRole('button', { name: 'Exportieren' }).click(),
    ])
    const text = readFileSync(await csv.path(), 'utf8')

    expect(text).toMatch(/[A-Z]{2}\d{2}\*+/)
    expect(text, 'the export must not carry a readable IBAN').not.toMatch(/DE\d{20}/)
    expectNoConsoleErrors(errors)
  })

  test('a SEPA run lists the members who pay by direct debit', async ({ page }, testInfo) => {
    const errors = failOnConsoleErrors(page)

    // A date of its own per retry: a second run for the same date is refused
    await createSepaRun(page, collectionDate(testInfo.retry))

    await expect(page.locator('.el-table__row', { hasText: 'E2E-FOLGE' })).toBeVisible()
    await expect(page.locator('.el-table__row', { hasText: 'E2E-ERST' })).toBeVisible()

    await cancelSepaRun(page)
    expectNoConsoleErrors(errors)
  })
})
