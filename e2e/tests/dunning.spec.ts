// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect } from '@playwright/test'
import { useGerman, failOnConsoleErrors, expectNoConsoleErrors } from '../helpers/portal'

/**
 * The board picks a member, sees the preview, sends the notice; the member
 * list and the dunning page then show it. The test stack's board group is the
 * field-leader group, so the logged-in user may use the feature.
 */
test('the board sends a dunning notice and sees it in both overviews', async ({ page }) => {
  const errors = failOnConsoleErrors(page)
  await page.goto('/members')
  await useGerman(page)

  await page.locator('.el-table__row .el-checkbox').last().click()
  await page.getByRole('button', { name: 'Mahnung senden' }).click()
  const dialog = page.getByRole('dialog', { name: 'Mahnung senden' })

  const send = dialog.getByRole('button', { name: 'An 1 Mitglied senden' })
  await expect(send).toBeDisabled()

  // The oldest semester the seeded member (since 2024-01-01) is still covered for;
  // older ones are skipped as "not a member then"
  await dialog.locator('.el-select').click()
  await page.locator('.el-select-dropdown__item:visible').nth(6).click()
  await dialog.getByText('Offene Semester').click()

  await dialog.getByRole('button', { name: 'Vorschau' }).click()
  await expect(dialog.locator('pre')).toContainText('Mahnung senden')
  await expect(dialog.locator('pre')).toContainText('15,00 €')
  await send.click()
  // The server's dry run is shown first and confirmed with a second click
  await expect(dialog).toContainText('1 Mahnung(en) werden gesendet, 0 Mitglied(er) ausgelassen')
  await dialog.getByRole('button', { name: 'Jetzt senden' }).click()
  await expect(page.getByRole('dialog', { name: 'Mahnung senden' })).toBeHidden()

  await expect(page.getByText(/1\. Mahnung, Ziel/).first()).toBeVisible()

  await page.getByRole('button', { name: 'Mahnungen' }).click()
  await expect(page.getByRole('heading', { name: 'Mahnungen' })).toBeVisible()
  await expect(page.locator('.el-table__row').first()).toContainText('Offen')

  expectNoConsoleErrors(errors)
})
