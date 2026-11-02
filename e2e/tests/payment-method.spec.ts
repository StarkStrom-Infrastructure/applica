import { test, expect } from '@playwright/test'
import { useGerman, rowAction, failOnConsoleErrors, expectNoConsoleErrors } from '../helpers/portal'
import { recreateTransferMember, getMember, TRANSFER_MEMBER } from '../helpers/api'

/**
 * A member without bank details (ExampleClub, 18.10.2026): paying by
 * transfer hides the bank fields, deletes what was stored, and keeps the
 * member out of the SEPA files - named in the export dialog.
 */
test.describe('payment method', () => {
  let memberId = 0

  test.beforeAll(async ({ request }) => {
    memberId = await recreateTransferMember(request)
  })

  test('switching to transfer removes the bank details and leaves the member out of SEPA', async ({ page, request }) => {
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

    await page.getByPlaceholder('Suche').fill('')
    await page.getByRole('button', { name: 'SEPA-Export' }).click()
    const sepa = page.locator('.el-dialog:visible').first()
    await expect(sepa.locator('.el-alert--info')).toContainText(/per Überweisung/)
    await expect(sepa.locator('.el-alert--info')).toContainText(`${TRANSFER_MEMBER.membershipNumber} ${TRANSFER_MEMBER.lastName}`)

    expectNoConsoleErrors(errors)
  })
})
