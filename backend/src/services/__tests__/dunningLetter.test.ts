// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, describe, expect, test } from 'bun:test'
import { resetConfig } from '../../config'

// The mail service creates its transport at load time; nothing connects.
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM_NAME: 'Applica Test',
  SMTP_FROM_EMAIL: 'noreply@example.org',
  SMTP_REPLY_TO: 'board@example.org',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const { composeDunningEmail, generateDunningPdf, buildParagraphs, semesterLabel } = await import(
  '../dunningLetter'
)
type Letter = Parameters<typeof composeDunningEmail>[0]

const base: Letter = {
  stage: 1,
  firstName: 'Erika',
  lastName: 'Muster',
  membershipNumber: '42',
  street: 'Teststr.',
  houseNumber: '1',
  postalCode: '12345',
  city: 'Musterstadt',
  membershipEndDate: null,
  semesters: ['WS 2025/26'],
  semesterFeeCents: 1500,
  chargebackFeeCents: 0,
  amountCents: 1500,
  dueDate: '2026-12-01',
  firstSentAt: null,
  previousDueDate: null,
  signerName: 'Vera Vorstand',
  signerPhone: '+49 151 000000',
  freeText: null,
  bankDetails: 'IBAN DE00 0000',
  footer: 'Example e. V.',
  issuedAt: new Date('2026-11-17T12:00:00Z'),
}

describe('dunning text', () => {
  test('active member, one semester: fee, date, bank, reference and thanks', () => {
    const text = buildParagraphs(base, 'de').join('\n')
    expect(text).toContain('zum zuletzt angefallenen Mitgliedsbeitrag für Wintersemester 2025/26')
    expect(text).toContain('15,00 €')
    expect(text).toContain('bis zum 01.12.2026')
    expect(text).toContain('IBAN DE00 0000')
    expect(text).toContain('Verwendungszweck: Mahnung 42')
    expect(text).toContain('Vielen Dank')
    expect(text).not.toContain('Kündigung')
  })

  test('former member, several semesters: names the end date, no thanks line', () => {
    const text = buildParagraphs(
      {
        ...base,
        membershipEndDate: '2025-10-01',
        semesters: ['WS 2024/25', 'SS 2025'],
        amountCents: 3000,
      },
      'de'
    ).join('\n')
    expect(text).toContain('zu den zuletzt angefallenen Mitgliedsbeiträgen')
    expect(text).toContain('zum 01.10.2025 wirksam')
    expect(text).toContain('Wintersemester 2024/25 und Sommersemester 2025 noch fällig')
    expect(text).toContain('30,00 €')
    expect(text).not.toContain('Vielen Dank')
  })

  test('second notice refers to the first one', () => {
    const text = buildParagraphs(
      {
        ...base,
        stage: 2,
        firstSentAt: new Date('2026-11-01T12:00:00Z'),
        previousDueDate: '2026-11-15',
      },
      'de'
    ).join('\n')
    expect(text).toContain('Mahnung vom 01.11.2026')
    expect(text).toContain('Zahlungsziel 15.11.2026')
  })

  test('the first notice date is the Berlin day, a due date stays that day', () => {
    const text = buildParagraphs(
      {
        ...base,
        stage: 2,
        firstSentAt: new Date('2026-11-01T23:30:00Z'),
        previousDueDate: '2026-11-15',
      },
      'de'
    ).join('\n')
    expect(text).toContain('Mahnung vom 02.11.2026')
    expect(text).toContain('Zahlungsziel 15.11.2026')
  })

  test('chargeback fee only appears when there is one', () => {
    expect(buildParagraphs(base, 'de').join()).not.toContain('Rückbuchung.')
    const withFee = { ...base, chargebackFeeCents: 300, amountCents: 1800 }
    expect(buildParagraphs(withFee, 'de').join()).toContain('3,00 € Gebühren für die Rückbuchung')
  })

  test('labels', () => {
    expect(semesterLabel('SS 2026', 'en')).toBe('summer semester 2026')
  })
})

describe('dunning mail and PDF', () => {
  test('mail has both languages, the signer once per language and the footer once', () => {
    const mail = composeDunningEmail(base)
    expect(mail.subject).toBe('Mahnung Mitgliedsbeitrag / Membership fee reminder')
    expect(mail.text.split('Vera Vorstand').length - 1).toBe(2)
    expect(mail.text.split('Example e. V.').length - 1).toBe(1)
  })

  test('free text is escaped in the HTML part', () => {
    const { html } = composeDunningEmail({ ...base, freeText: '<script>x</script>' })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  test('PDF renders', async () => {
    const pdf = await generateDunningPdf(base)
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe('%PDF-')
  })
})
