// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { useGerman, rowAction, failOnConsoleErrors, expectNoConsoleErrors } from '../helpers/portal'
import { recreateLegacyMember, LEGACY_MEMBER } from '../helpers/api'

/**
 * Editing a member the CSV import left incomplete. The form has to name
 * the field that keeps a change from being saved.
 */
test.describe('member edit', () => {
  test.beforeAll(async ({ request }) => {
    await recreateLegacyMember(request)
  })

  test('saving with an invalid field names it, and saves once it is fixed', async ({ page }) => {
    const errors = failOnConsoleErrors(page)
    await page.goto('/members')
    await useGerman(page)

    await page.getByPlaceholder('Suche').fill(LEGACY_MEMBER.firstName)
    const row = page.locator('.el-table__body .el-table__row', { hasText: LEGACY_MEMBER.lastName }).first()
    await expect(row).toBeVisible({ timeout: 20_000 })
    await rowAction(page, row, 'Mitglied bearbeiten')

    const dialog = page.locator('.el-dialog:visible').first()
    await expect(dialog).toBeVisible()
    await dialog.getByLabel(/^IBAN/).fill('DE89370400440532013000')
    await dialog.getByRole('button', { name: 'Speichern' }).click()

    // The phone number lacks its country code; the missing signature date
    // is fine - editing doesn't require what the import never had
    const summary = dialog.getByTestId('member-form-error-summary')
    await expect(summary).toBeVisible()
    await expect(summary).toContainText(/1 \S+ fehlt .* fehlerhaft:/)
    await expect(summary.getByRole('button', { name: 'Mobil' })).toBeVisible()

    const phone = dialog.getByLabel(/^Mobil/)
    await expect(phone).toHaveAttribute('aria-invalid', 'true')
    await expect(phone).toBeFocused()
    await expect(dialog.getByText('Ungültiges Telefonformat')).toBeVisible()
    await expect(dialog.getByLabel(/^Unterschriftsdatum/)).not.toHaveAttribute('aria-invalid', 'true')

    // The error state keeps the colours readable and the ARIA references valid
    const axe = await new AxeBuilder({ page })
      .include('.el-dialog')
      .withRules(['color-contrast', 'aria-valid-attr-value', 'label'])
      .analyze()
    const offenders = axe.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.html.slice(0, 80)}`))
    expect(offenders, offenders.join('\n')).toHaveLength(0)

    // The one-click fix for a German number
    await dialog.getByRole('button', { name: /Vorschlag/ }).click()
    await expect(phone).toHaveValue('+498912345678')
    await expect(summary).toBeHidden()
    await expect(phone).not.toHaveAttribute('aria-invalid', 'true')

    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await expect(page.locator('.el-notification', { hasText: 'Mitglied erfolgreich aktualisiert' })).toBeVisible({ timeout: 20_000 })
    await expect(dialog).toBeHidden()

    expectNoConsoleErrors(errors)
  })
})
