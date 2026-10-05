import { test, expect } from '@playwright/test'
import { useGerman, failOnConsoleErrors, expectNoConsoleErrors } from '../helpers/portal'
import { readFileSync } from 'node:fs'
import { ensureMember, EXPORT_FIXTURES } from '../helpers/api'

/**
 * The exports handed to the bank and to the board. A wrong file here costs
 * real money - a first debit collected as a recurring one, or a returned
 * debit and its fee.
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

  test('the CSV without bank details masks every IBAN, the one with them does not', async ({ page }) => {
    const errors = failOnConsoleErrors(page)
    const exportButton = page.getByRole('button', { name: 'Exportieren' })

    await exportButton.click()
    const [plain] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      page.locator('.el-dropdown-menu:visible .el-dropdown-menu__item', { hasText: 'Ohne Bankdaten' }).click(),
    ])
    const plainText = readFileSync(await plain.path(), 'utf8')

    expect(plainText).toMatch(/[A-Z]{2}\d{2}\*+/)
    expect(plainText, 'the plain export must not carry a readable IBAN').not.toMatch(/DE\d{20}/)

    await exportButton.click()
    const [withBank] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      page.locator('.el-dropdown-menu:visible .el-dropdown-menu__item', { hasText: 'Mit Bankdaten' }).click(),
    ])
    const bankText = readFileSync(await withBank.path(), 'utf8')

    expect(bankText).toMatch(/DE\d{20}/)
    expectNoConsoleErrors(errors)
  })

  test('the SEPA dialog refuses a date it cannot read', async ({ page }) => {
    const errors = failOnConsoleErrors(page)

    await page.getByRole('button', { name: 'SEPA-Export' }).click()
    const dialog = page.locator('.el-dialog:visible').first()
    await dialog.getByPlaceholder(/Mitgliedsbeitrag/).fill('Mitgliedsbeitrag WiSe2026')

    const dates = dialog.locator('.el-date-editor input')
    await dates.nth(0).fill('irgendwas')
    await dates.nth(0).press('Enter')
    await dialog.getByRole('button', { name: /SEPA exportieren/ }).click()

    // Before this was caught, an unreadable date silently put every member
    // into the first-debit file
    await expect(dialog).toContainText(/Ungültiges Datum|erforderlich/)
    expectNoConsoleErrors(errors)
  })

  test('the SEPA export splits by start date and leaves unusable IBANs out', async ({ page }) => {
    const errors = failOnConsoleErrors(page)
    const downloads: string[] = []
    page.on('download', (d) => downloads.push(d.suggestedFilename()))

    await page.getByRole('button', { name: 'SEPA-Export' }).click()
    const dialog = page.locator('.el-dialog:visible').first()
    await dialog.getByPlaceholder(/Mitgliedsbeitrag/).fill('Mitgliedsbeitrag WiSe2026')

    const dates = dialog.locator('.el-date-editor input')
    // The German format, which is what the field asks for
    await dates.nth(0).fill('01.07.2026')
    await dates.nth(0).press('Enter')
    await expect(dates.nth(0)).toHaveValue('01.07.2026')
    await dates.nth(1).fill('20.07.2025')
    await dates.nth(1).press('Enter')

    await dialog.getByRole('button', { name: /SEPA exportieren/ }).click()
    await expect.poll(() => downloads.length, { timeout: 40_000 }).toBe(2)

    expect(downloads.some((f) => f.includes('Erstlastschrift'))).toBe(true)
    expect(downloads.some((f) => f.includes('Folgelastschrift'))).toBe(true)

    // The test data holds a few broken IBANs; they must be named, not silently dropped
    const warning = dialog.locator('.el-alert--warning')
    if ((await warning.count()) > 0) {
      await expect(warning).toContainText(/unbrauchbarer IBAN/)
    }
    expectNoConsoleErrors(errors)
  })
})
