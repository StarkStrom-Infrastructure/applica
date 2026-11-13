import { test, expect } from '@playwright/test'
import { fillField, login, rowAction, failOnConsoleErrors, expectNoConsoleErrors } from '../helpers/portal'
import { waitForMail, mailBody, mailAttachments } from '../helpers/mail'
import { API } from '../helpers/api'

/**
 * The whole way a member comes into being: the public form, the confirmation
 * mail, the board accepting it, and the evidence that goes back out. Every
 * step here has been broken at least once.
 */
test('an application travels from the public form to a member', async ({ page }) => {
  // The longest journey in the app: a public form, two mails, a login and
  // a PDF. It gets its own budget rather than raising it for every test.
  test.setTimeout(240_000)

  const errors = failOnConsoleErrors(page)
  const stamp = Date.now()
  const lastName = `E2E${stamp}`
  const email = `e2e-${stamp}@example.com`

  await test.step('fill in and send the public form', async () => {
    // Reachable without a login - that is the point of it
    await page.context().clearCookies()
    await page.goto('/mitgliedsantrag')
    await page.getByRole('heading', { name: 'Mitgliedsantrag' }).waitFor()
    await page.waitForTimeout(1200)

    for (const [label, value] of [
      ['Vorname', 'Nora'],
      ['Nachname', lastName],
      ['Geburtsdatum', '2002-02-02'],
      ['Matrikelnummer', String(stamp).slice(-7)],
      ['Straße', 'Prüfweg'],
      ['Hausnummer', '2'],
      ['Postleitzahl', '12345'],
      ['Wohnort', 'Musterstadt'],
      ['Telefon Mobil', '+4915112345699'],
      ['E-Mail Privat', email],
      ['E-Mail Hochschule', `e2e-${stamp}@hs.example.org`],
    ] as const) {
      await fillField(page, label, value)
    }

    await page.locator('label', { hasText: 'Fakultät' }).locator('.el-select').click()
    await page.locator('.el-select-dropdown__item', { hasText: 'Informatik' }).first().click()
    await page.getByRole('button', { name: 'Weiter' }).click()

    await page.getByText('Interessensgebiete').waitFor()
    await fillField(page, 'Notfallkontakt: Name', 'Erika Notfall')
    await fillField(page, 'Notfallkontakt: Telefon', '+4915112345688')
    await page.getByRole('button', { name: 'Weiter' }).click()

    await fillField(page, 'Name des Kontoinhabers', `Nora ${lastName}`)
    await fillField(page, 'IBAN', 'DE89370400440532013000')
    await fillField(page, 'BIC', 'COBADEFFXXX')
    await page.getByRole('button', { name: 'Weiter' }).click()
  })

  await test.step('the declarations can be read in full and are confirmed one by one', async () => {
    const boxes = page.locator('.el-checkbox')
    await expect(boxes).toHaveCount(5)

    // Collapsed by default; every declaration opens to its full text
    const toggles = page.locator('details > summary')
    await expect(toggles).toHaveCount(5)
    for (let i = 0; i < 5; i++) await toggles.nth(i).click()

    // The wording comes from the backend and is what the PDF later prints
    await expect(page.getByText('Mit untenstehender Unterschrift')).toBeVisible()
    await expect(page.getByText(`Ich, Nora ${lastName}, verpflichte mich`)).toBeVisible()

    // The fifth, the publication consent, is voluntary and starts unticked
    await expect(boxes.nth(4)).not.toHaveClass(/is-checked/)
    for (let i = 0; i < 5; i++) {
      await boxes.nth(i).click()
      await expect(boxes.nth(i)).toHaveClass(/is-checked/)
    }
  })

  await test.step('sign and submit', async () => {
    await fillField(page, 'Ort', 'Musterstadt')

    const canvas = page.locator('canvas')
    await canvas.scrollIntoViewIfNeeded()
    const box = await canvas.boundingBox()
    if (!box) throw new Error('signature pad has no box')

    await page.mouse.move(box.x + 40, box.y + 120)
    await page.mouse.down()
    for (const [dx, dy] of [[60, -40], [120, 30], [200, -20]] as const) {
      await page.mouse.move(box.x + dx, box.y + 90 + dy, { steps: 6 })
    }
    await page.mouse.up()

    // With a captcha configured, the widget has to finish first. Its own
    // checkbox is the signal - matching the text would also match
    // "Wird überprüft...", and submitting then is refused.
    const widget = page.locator('altcha-widget')
    if ((await widget.count()) > 0) {
      await expect(widget.getByRole('checkbox')).toBeChecked({ timeout: 60_000 })
    }

    await page.getByRole('button', { name: 'Antrag absenden' }).click()

    // If it was refused, say why. The public form allows five submissions
    // per address per hour, so a repeated local run hits its own limit and
    // "element not found" would send the reader hunting in the wrong place.
    const done = page.getByText('Fast geschafft')
    const refused = page.locator('.el-notification')
    await expect
      .poll(async () => ((await done.count()) > 0 ? 'done' : (await refused.count()) > 0 ? 'refused' : 'pending'), {
        timeout: 30_000,
      })
      .not.toBe('pending')

    if ((await done.count()) === 0) {
      throw new Error(`The application was refused: ${(await refused.innerText()).replace(/\n/g, ' ')}`)
    }
  })

  await test.step('the confirmation link works, and only its button confirms', async () => {
    const mail = await waitForMail(email, /bestätige deinen Mitgliedsantrag/i)
    const link = (await mailBody(mail.id)).match(/http:\/\/\S+bestaetigen\?token=\S+/)?.[0]?.trim()
    expect(link, 'confirmation link in the mail').toBeTruthy()
    const token = new URL(link as string).searchParams.get('token') as string

    // What a mail scanner does before the applicant gets there - in
    // production a HEAD like this once confirmed the application, and the
    // applicant then saw "invalid link". The old API link is probed too,
    // because mails sent before the button existed still point there.
    const legacyLink = `${API}/membership-applications/confirm?token=${encodeURIComponent(token)}`
    for (const url of [link as string, legacyLink]) {
      await page.request.head(url, { maxRedirects: 0 })
      await page.request.get(url, { maxRedirects: 0 })
    }
    const status = await page.request.get(`${API}/membership-applications/confirm/status`, { params: { token } })
    expect(await status.json(), 'probing the link must not confirm').toEqual({ state: 'unconfirmed' })

    await page.goto(link as string)
    await page.getByRole('button', { name: 'Antrag bestätigen' }).click()
    await expect(page.getByText('Antrag bestätigt')).toBeVisible({ timeout: 20_000 })

    // Opening the link again is a success, not an error
    await page.goto(link as string)
    await expect(page.getByRole('heading', { name: 'Bereits bestätigt' })).toBeVisible({ timeout: 20_000 })
  })

  await test.step('the board accepts it and a member is created', async () => {
    await login(page)
    await page.getByRole('button', { name: /Anträge/ }).click()
    await page.getByRole('heading', { name: 'Mitgliedsanträge' }).waitFor()

    const row = page.locator('.el-table__body .el-table__row', { hasText: lastName }).first()
    await expect(row).toBeVisible({ timeout: 20_000 })
    await expect(row.locator('.el-tag')).toHaveText('Offen')

    await rowAction(page, row, 'Annehmen')
    const dialog = page.locator('.el-dialog:visible').first()
    await dialog.getByRole('button', { name: 'Mitglied anlegen' }).click()
    await expect(page.locator('.el-notification').first()).toBeVisible({ timeout: 30_000 })
  })

  await test.step('the new member shows a masked IBAN, never the real one', async () => {
    await page.getByRole('button', { name: 'Mitglieder', exact: true }).click()
    await page.locator('.el-table__row').first().waitFor()
    await page.getByPlaceholder('Suche').fill(lastName)
    await page.waitForTimeout(800)

    const row = page.locator('.el-table__body .el-table__row').first()
    await rowAction(page, row, 'Mitglied ansehen')
    const detail = page.locator('.el-dialog:visible').first()
    await expect(detail).toBeVisible()
    await page.waitForTimeout(500)

    const shown = (await detail.innerText()).match(/[A-Z]{2}[0-9*]{2}[0-9*]+/)?.[0] ?? ''
    expect(shown, 'the detail dialog must not show a readable IBAN').toContain('*')
    expect(await detail.innerText()).not.toContain('DE89370400440532013000')
    // The voluntary publication consent was ticked and is carried over to the member
    expect(await detail.innerText()).toContain('Einwilligung erteilt am')

    await page.keyboard.press('Escape')
  })

  await test.step('the signed application comes back as a PDF', async () => {
    const mail = await waitForMail(email, /angenommen/i, 45_000)
    const attachments = await mailAttachments(mail.id)

    expect(attachments.map((a) => a.filename)).toContain('Mitgliedsantrag.pdf')
    // An empty PDF would mean the signature or the declarations went missing
    expect(attachments[0]?.size ?? 0).toBeGreaterThan(5_000)
  })

  expectNoConsoleErrors(errors)
})
