import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'

export const PORTAL_USER = { username: 'jdoe', password: 'test123' }

/** The label of a field, as the form renders it */
export function field(page: Page, label: string) {
  return page.getByLabel(new RegExp(`^${label}`)).first()
}

/**
 * Filling can land before Vue has hydrated, and is then silently wiped.
 * So fill, read back, and try again.
 */
export async function fillField(page: Page, label: string, value: string): Promise<void> {
  const input = field(page, label)
  for (let attempt = 0; attempt < 3; attempt++) {
    await input.fill(value)
    if ((await input.inputValue()) === value) {
      return
    }
    await page.waitForTimeout(400)
  }
  throw new Error(`Could not fill "${label}" - it keeps coming back empty`)
}

export async function login(page: Page): Promise<void> {
  await page.goto('/login')
  // Same reason as above: the login form is server-rendered first
  await page.waitForTimeout(1000)
  await fillField(page, 'Benutzername', PORTAL_USER.username)
  await fillField(page, 'Passwort', PORTAL_USER.password)
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click()
  // The table, not a row in it: on an empty database there would be none,
  // and the wait would look like a broken login
  await page.getByRole('button', { name: 'Neues Mitglied' }).waitFor({ timeout: 30_000 })
  await useGerman(page)
}

/** The portal remembers a language; the tests read German labels */
export async function useGerman(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: /sprache|language/i })
  if ((await button.innerText()).trim() === 'EN') {
    await button.click()
  }
}

/** Opens the burger menu of a table row and picks an entry */
export async function rowAction(page: Page, row: ReturnType<Page['locator']>, entry: string): Promise<void> {
  await row.getByRole('button', { name: 'Aktionen' }).click()
  await page.locator('.el-dropdown-menu:visible .el-dropdown-menu__item', { hasText: entry }).click()
}

/** Fails the test on any console error, rather than letting it pass unseen */
export function failOnConsoleErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

export function expectNoConsoleErrors(errors: string[]): void {
  expect(errors, `console errors: ${errors.join(' | ')}`).toHaveLength(0)
}
