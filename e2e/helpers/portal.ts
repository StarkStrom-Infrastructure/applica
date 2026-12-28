// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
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

/** A TARGET business day for a SEPA run: Tuesday to Thursday (never Easter), no fixed holiday, 3 weeks out or more */
export function collectionDate(offsetWeeks = 0): string {
  const day = new Date()
  day.setUTCHours(12, 0, 0, 0)
  day.setUTCDate(day.getUTCDate() + 21 + offsetWeeks * 7)
  for (;;) {
    const weekday = day.getUTCDay()
    const monthDay = `${day.getUTCMonth() + 1}-${day.getUTCDate()}`
    if (weekday >= 2 && weekday <= 4 && !['1-1', '5-1', '12-25', '12-26'].includes(monthDay)) {
      return day.toISOString().slice(0, 10)
    }
    day.setUTCDate(day.getUTCDate() + 1)
  }
}

/** Opens the SEPA page and creates a draft run for the date; the draft opens below the form */
export async function createSepaRun(page: Page, date: string): Promise<void> {
  await page.getByRole('button', { name: 'SEPA', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'SEPA-Lastschriften' })).toBeVisible()
  const picker = page.locator('.el-date-editor input').first()
  await picker.fill(date)
  await picker.press('Enter')
  await page.getByRole('button', { name: 'Entwurf anlegen' }).click()
  await expect(page.getByRole('heading', { name: /^Lauf \d+/ })).toBeVisible({ timeout: 20_000 })
}

/** Cancels the open draft so no run stays behind for the next one */
export async function cancelSepaRun(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Lauf abbrechen' }).click()
  await page.locator('.el-message-box__btns .el-button--primary').click()
  await expect(page.locator('.el-tag', { hasText: 'Abgebrochen' }).first()).toBeVisible()
}
