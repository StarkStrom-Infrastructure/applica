// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect } from '@playwright/test'
import { useGerman, rowAction, failOnConsoleErrors, expectNoConsoleErrors, collectionDate, createSepaRun, cancelSepaRun } from '../helpers/portal'
import { recreateTransferMember, getMember, TRANSFER_MEMBER } from '../helpers/api'

/**
 * A member without bank details: paying by
 * transfer hides the bank fields, deletes what was stored, and keeps the
 * member out of the SEPA runs.
 */
test.describe('payment method', () => {
  let memberId = 0

  test.beforeAll(async ({ request }) => {
    memberId = await recreateTransferMember(request)
  })

  test('switching to transfer removes the bank details and leaves the member out of SEPA', async ({ page, request }, testInfo) => {
    const errors = failOnConsoleErrors(page)
    await page.goto('/members')
    await useGerman(page)

    await page.getByPlaceholder('Suche').fill(TRANSFER_MEMBER.firstName)
    const row = page.locator('.el-table__body .el-table__row', { hasText: TRANSFER_MEMBER.lastName }).first()
    await expect(row).toBeVisible({ timeout: 20_000 })
    await rowAction(page, row, 'Mitglied bearbeiten')

    const dialog = page.locator('.el-dialog:visible').first()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel(/^IBAN/)).toBeVisible()

    // Element Plus hides the native input behind its own circle: click the label like a user
    await dialog.locator('.el-radio', { hasText: 'Überweisung' }).click()
    await expect(dialog.getByRole('radio', { name: /Überweisung/ })).toBeChecked()
    await expect(dialog.getByLabel(/^IBAN/)).toBeHidden()
    await expect(dialog.getByText(/wird beim Speichern gelöscht/)).toBeVisible()

    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await expect(page.locator('.el-notification', { hasText: 'Mitglied erfolgreich aktualisiert' })).toBeVisible({ timeout: 20_000 })
    await expect(dialog).toBeHidden()

    const stored = await getMember(request, memberId)
    expect(stored.paymentMethod).toBe('transfer')
    expect(stored.ibanMasked).toBeNull()
    expect(stored.bic).toBeNull()
    expect(stored.accountHolder).toBeNull()

    // A transfer member is neither in a run nor listed as left out
    await createSepaRun(page, collectionDate(testInfo.retry + 8))
    await expect(page.getByText(TRANSFER_MEMBER.membershipNumber)).toHaveCount(0)
    await cancelSepaRun(page)

    expectNoConsoleErrors(errors)
  })
})
