// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { test, expect } from '@playwright/test'
import { useGerman } from '../helpers/portal'

/**
 * MEMBER_SELF_SERVICE=false (the default): no "my data" in the portal and no
 * banner. Part of the main pass; the self-service pass has the flag on.
 */
test.skip(process.env['E2E_SELF_SERVICE'] === 'on', 'the stack has MEMBER_SELF_SERVICE=true')

test('the portal shows no self-service with the flag off', async ({ page, request }) => {
  const methods = await request.get(`${process.env['E2E_API_BASE_URL'] || 'http://localhost:8080/api'}/auth/methods`)
  expect((await methods.json()).memberSelfService).toBeFalsy()

  await page.goto('/members')
  await useGerman(page)
  await expect(page.getByRole('button', { name: 'Neues Mitglied' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Meine Daten' })).toHaveCount(0)
  await expect(page.getByText('Bitte um deine Antwort')).toHaveCount(0)

  // The page itself is no way around it: no data, no banner, no consent section
  await page.goto('/my-data')
  await expect(page.getByText('Bitte um deine Antwort')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Fotos, Videos und Social Media' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Ändern' })).toHaveCount(0)
})
