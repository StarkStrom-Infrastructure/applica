// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect } from '@playwright/test'
import { useGerman, failOnConsoleErrors, expectNoConsoleErrors } from '../helpers/portal'

/**
 * Creating a member: the dialog is mounted already open, and has to load
 * courses, fields and the next membership number then too.
 */
test.describe('member create', () => {
  test('the dialog offers courses and fields and suggests the next membership number', async ({ page }) => {
    const errors = failOnConsoleErrors(page)
    await page.goto('/members')
    await useGerman(page)

    await page.getByRole('button', { name: 'Neues Mitglied' }).click()
    const dialog = page.locator('.el-dialog:visible').first()
    await expect(dialog).toBeVisible()

    await expect(dialog.getByLabel(/^Mitgliedsnummer/)).not.toHaveValue('', { timeout: 20_000 })

    for (const label of ['Studiengang', 'Bereiche']) {
      const select = dialog.locator(`label:has-text("${label}") + .el-select`)
      await select.click()
      await expect(page.locator('.el-select-dropdown:visible .el-select-dropdown__item').first()).toBeVisible()
      // Escape would close the dialog as well
      await select.click()
    }

    expectNoConsoleErrors(errors)
  })
})
