// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect, type Browser, type Page } from '@playwright/test'
import { useGerman, failOnConsoleErrors, expectNoConsoleErrors } from '../helpers/portal'
import { recreateSelfServiceMember, SELF_SERVICE_MEMBER } from '../helpers/api'

/**
 * Member self-service (MEMBER_SELF_SERVICE=true in the test stack): a member
 * signs in through the mock SSO, edits their contact data and answers the
 * consent for photos, videos and social media. The board sees the answer.
 * Runs at desktop and phone width; the page may not scroll sideways.
 */
test.skip(process.env['E2E_SELF_SERVICE'] !== 'on', 'needs a stack with MEMBER_SELF_SERVICE=true (second pass)')

const SCREENSHOTS = process.env['E2E_SCREENSHOT_DIR']
const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 900 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
] as const

// The browser must reach the mock provider under the name the backend uses
test.use({ launchOptions: { args: ['--host-resolver-rules=MAP oidc.local 127.0.0.1'] } })

/** The mock provider asks for a user name and the claims the portal reads */
async function ssoLogin(page: Page, uid: string): Promise<void> {
  await page.goto('/login')
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: 'Mit SSO anmelden' }).click()
  await page.waitForURL(/oidc\.local:8090/)
  await page.locator('input[name="username"]').fill(uid)
  await page.locator('textarea[name="claims"]').fill(JSON.stringify({ preferred_username: uid, name: 'Erika Selbstbedienung' }))
  await page.locator('input[type="submit"]').click()
  await page.getByRole('heading', { name: 'Meine Daten', level: 1 }).waitFor({ timeout: 30_000 })
  await useGerman(page)
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'page scrolls sideways').toBeLessThanOrEqual(0)
}

async function shot(page: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/${name}.png`, fullPage: true })
}

const banner = (page: Page) => page.getByText('Bitte um deine Antwort: Fotos, Videos und Social Media')
const consentState = (page: Page) => page.locator('.border.rounded', { hasText: 'Fassung des Textes' }).locator('p.font-medium')

const FILTERS = {
  given: 'Veröffentlichung erlaubt',
  withdrawn: 'Einwilligung widerrufen',
  unanswered: 'Noch keine Antwort',
} as const

/** The board's member list: the column shows the answer, the filter finds the member only under it */
async function boardSees(browser: Browser, answer: keyof typeof FILTERS): Promise<void> {
  const context = await browser.newContext({ storageState: 'playwright/.auth/portal.json', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const errors = failOnConsoleErrors(page)
  await page.goto('/members')
  await useGerman(page)
  await page.getByPlaceholder('Suche').fill(SELF_SERVICE_MEMBER.lastName)
  const row = page.locator('.el-table__body .el-table__row', { hasText: SELF_SERVICE_MEMBER.lastName })
  await expect(row).toBeVisible({ timeout: 20_000 })
  await expect(row).toContainText(answer === 'given' ? 'Ja' : FILTERS[answer === 'withdrawn' ? 'withdrawn' : 'unanswered'])

  const filter = page.locator('.el-select__wrapper').filter({ has: page.getByRole('combobox', { name: 'Veröffentlichung', exact: true }) })
  for (const [key, label] of Object.entries(FILTERS)) {
    await filter.click()
    await page.locator('.el-select-dropdown__item:visible', { hasText: label }).click()
    await expect(row).toHaveCount(key === answer ? 1 : 0)
  }
  // The board user is no member: the header's lookup of "my data" must stay quiet
  expectNoConsoleErrors(errors)
  await context.close()
}

for (const size of SIZES) {
  test.describe(`member self-service (${size.name})`, () => {
    test.use({ storageState: { cookies: [], origins: [] }, viewport: size.viewport })

    let uid = ''
    test.beforeAll(async ({ request }) => {
      uid = await recreateSelfServiceMember(request)
    })

    test('data: editing the allowed fields, validation, no forbidden fields', async ({ page }) => {
      const errors = failOnConsoleErrors(page)
      await ssoLogin(page, uid)
      await expectNoSidewaysScroll(page)

      await page.getByRole('button', { name: 'Ändern' }).click()
      const form = page.locator('form')
      // Name, e-mail, IBAN, membership type and dates are the board's
      for (const label of [/^Vorname/, /^Nachname/, /^E-Mail/, /^IBAN/, /^Mitgliedsnummer/, /^Mitgliedsart/]) {
        await expect(form.getByLabel(label)).toHaveCount(0)
      }
      await expectNoSidewaysScroll(page)
      await shot(page, `${size.name}-edit-form`)

      // Invalid phone number and control characters are refused with a visible error
      await form.getByLabel(/^Mobil/).fill('abc')
      await form.getByRole('button', { name: 'Speichern' }).click()
      await expect(page.locator('.el-notification', { hasText: 'Bitte die Eingaben prüfen' })).toBeVisible()
      await expect(form).toBeVisible()
      await form.getByLabel(/^Mobil/).fill('+49 151 1234567')
      await form.getByLabel(/^Ort/).fill('Mün\u0007chen')
      await form.getByRole('button', { name: 'Speichern' }).click()
      await expect(page.locator('.el-notification', { hasText: 'Bitte die Eingaben prüfen' }).last()).toBeVisible()
      await expect(form).toBeVisible()

      // One half of the emergency contact is not enough
      await form.getByLabel(/^Ort/).fill('München')
      await form.getByLabel(/Notfallkontakt: Name/).fill('Max Beispiel')
      await form.getByRole('button', { name: 'Speichern' }).click()
      await expect(page.locator('.el-notification', { hasText: 'Name und Telefon zusammen' })).toBeVisible()

      await form.getByLabel(/^Straße/).fill('Beispielweg')
      await form.getByLabel(/^Hausnummer/).fill('12a')
      await form.getByLabel(/^PLZ/).fill('80331')
      await form.getByLabel(/^Land/).fill('at')
      await form.getByLabel(/^Festnetz/).fill('+49 89 123456')
      await form.getByLabel(/Notfallkontakt: Telefon/).fill('+49 170 7654321')
      await form.getByRole('button', { name: 'Speichern' }).click()
      await expect(page.locator('.el-notification', { hasText: 'Gespeichert.' }).first()).toBeVisible()
      await expect(form).toBeHidden()

      await page.reload()
      await expect(page.getByText('Beispielweg 12a, 80331 München')).toBeVisible()
      await expect(page.getByText('+49 151 1234567')).toBeVisible()
      await expect(page.getByText('+49 89 123456')).toBeVisible()
      await expect(page.getByText('Max Beispiel')).toBeVisible()
      await expect(page.getByText('+49 170 7654321')).toBeVisible()
      await expectNoSidewaysScroll(page)
      await shot(page, `${size.name}-data-saved`)
      // The refused saves above answer 400, which the browser logs
      expectNoConsoleErrors(errors.filter((e) => !e.includes('status of 400')))
    })

    test('consent: decline from unanswered', async ({ page, request }) => {
      uid = await recreateSelfServiceMember(request)
      await ssoLogin(page, uid)
      await page.getByRole('button', { name: 'Ablehnen' }).click()
      await expect(consentState(page)).toHaveText(/Du hast widerrufen \(am \S+, Fassung \S+\)\./)
      await expect(banner(page)).toBeHidden()
      await expect(page.getByRole('button', { name: 'Widerrufen' })).toBeDisabled()
      await expect(page.getByRole('button', { name: 'Ablehnen' })).toHaveCount(0)
      await page.getByRole('button', { name: 'Einwilligen' }).click()
      await expect(consentState(page)).toHaveText(/Du hast eingewilligt/)
    })

    test('consent: banner, later, give, withdraw, give again', async ({ page, request, browser }) => {
      const board = size.name === 'desktop'
      uid = await recreateSelfServiceMember(request)
      await ssoLogin(page, uid)

      await expect(page.getByRole('heading', { name: 'Fotos, Videos und Social Media', level: 2 })).toBeVisible()
      // The text of the current legal version
      await expect(page.getByText(/Fassung des Textes: \S+/)).toBeVisible()
      // The hint sits once on the page, not again next to the button
      await expect(page.getByText('Du kannst Adresse, Telefon und Notfallkontakt selbst ändern.')).toHaveCount(0)
      await expect(page.getByText(/kannst du selbst ändern/)).toHaveCount(1)
      // Unanswered: the second button declines, "Widerrufen" only exists after an answer
      await expect(page.getByRole('button', { name: 'Ablehnen' })).toBeEnabled()
      await expect(page.getByRole('button', { name: 'Widerrufen' })).toHaveCount(0)
      await expect(page.locator('.border.rounded p.whitespace-pre-line')).not.toBeEmpty()
      await expect(consentState(page)).toHaveText('Dazu liegt noch keine Antwort vor.')
      await expect(banner(page)).toBeVisible()
      await expectNoSidewaysScroll(page)
      await shot(page, `${size.name}-banner`)
      if (board) await boardSees(browser, 'unanswered')

      await page.getByText('Später', { exact: true }).click()
      await expect(banner(page)).toBeHidden()

      await page.reload()
      await expect(banner(page)).toBeVisible()

      await page.getByRole('button', { name: 'Einwilligen' }).click()
      await expect(consentState(page)).toHaveText(/Du hast eingewilligt \(am \S+, Fassung \S+\)\./)
      await expect(banner(page)).toBeHidden()
      await expect(page.getByRole('button', { name: 'Einwilligen' })).toBeDisabled()
      await shot(page, `${size.name}-consent-given`)
      if (board) await boardSees(browser, 'given')

      await page.getByRole('button', { name: 'Widerrufen' }).click()
      await expect(consentState(page)).toHaveText(/Du hast widerrufen \(am \S+, Fassung \S+\)\./)
      await expect(banner(page)).toBeHidden()
      await expect(page.getByRole('button', { name: 'Widerrufen' })).toBeDisabled()
      await shot(page, `${size.name}-consent-withdrawn`)
      if (board) await boardSees(browser, 'withdrawn')

      await page.getByRole('button', { name: 'Einwilligen' }).click()
      await expect(consentState(page)).toHaveText(/Du hast eingewilligt/)
      await expectNoSidewaysScroll(page)
    })
  })
}

