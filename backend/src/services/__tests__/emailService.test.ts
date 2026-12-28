// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, spyOn, afterAll, setSystemTime } from 'bun:test'
import { resetConfig } from '../../config'
import deEmail from '../../i18n/locales/de/email.json'
import enEmail from '../../i18n/locales/en/email.json'
import deApplication from '../../i18n/locales/de/application.json'
import enApplication from '../../i18n/locales/en/application.json'

/**
 * Every mail goes out in German and English at once: subject "DE / EN",
 * German block first, then English, in the text and in the HTML part.
 */

// The mail service creates its transport at load time; nothing connects.
// All test files share one process, so these are removed again afterwards.
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM_NAME: 'Applica Test',
  SMTP_FROM_EMAIL: 'noreply@example.org',
  SMTP_REPLY_TO: 'board@example.org',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  ORG_NAME: 'Beispiel & Söhne <e.V.>',
  ORG_SHORT_NAME: 'Beispiel <Kurz>',
  PASSWORD_RECOVERY_URL: 'https://idp.example.org/recover?a=1&b=2',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

afterAll(() => {
  for (const key of setForThisFile) {
    delete process.env[key]
  }
})

const mail = await import('../emailService')

type Mail = { subject: string; text: string; html: string }

/** Asserts that German comes first and English second, in every part */
function expectBilingual(m: Mail, de: { subject: string; text: string; html: string }, en: typeof de): void {
  expect(m.subject).toBe(`${de.subject} / ${en.subject}`)

  for (const part of ['text', 'html'] as const) {
    const german = m[part].indexOf(de[part])
    const english = m[part].indexOf(en[part])
    expect(german, `German ${part}`).toBeGreaterThan(-1)
    expect(english, `English ${part}`).toBeGreaterThan(german)
  }

  expect(m.text.startsWith('(English version below)')).toBe(true)
  expect(m.text).toContain('-'.repeat(60))
  expect(m.html).toContain('English version below')
  expect(m.html).toContain('<div lang="de">')
  expect(m.html).toContain('<div lang="en">')
  expect(m.html.indexOf('<hr')).toBeGreaterThan(m.html.indexOf('<div lang="de">'))
  expect(m.html.indexOf('<hr')).toBeLessThan(m.html.indexOf('<div lang="en">'))

  // Nothing left uninterpolated
  expect(`${m.subject}${m.text}${m.html}`).not.toMatch(/\{\w+\}/)
}

/** Counts how often a string occurs */
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

describe('welcome mail', () => {
  const m = mail.composeWelcomeEmail('max.muster')

  test('is German first, then English', () => {
    expectBilingual(
      m,
      { subject: 'Willkommen bei Beispiel <Kurz> – Passwort einrichten', text: 'herzlich willkommen bei Beispiel <Kurz>', html: 'Herzlich willkommen bei Beispiel &lt;Kurz&gt;' },
      { subject: 'Welcome to Beispiel <Kurz> - set up your password', text: 'welcome to Beispiel <Kurz>', html: 'Welcome to Beispiel &lt;Kurz&gt;' }
    )
  })

  test('the club names come from the configuration, escaped in the HTML part', () => {
    expect(m.html).not.toContain('Beispiel <Kurz>')
    expect(mail.composeApplicationConfirmationEmail('Max', 'https://x.example.org/c', 14).html).toContain('Beispiel &amp; Söhne &lt;e.V.&gt;')
    expect(mail.composeApplicationConfirmationEmail('Max', 'https://x.example.org/c', 14).text).toContain('Beispiel & Söhne <e.V.>')
  })

  test('without a recovery link the link line and button are left out', () => {
    const saved = process.env['PASSWORD_RECOVERY_URL']
    delete process.env['PASSWORD_RECOVERY_URL']
    resetConfig()
    try {
      const bare = mail.composeWelcomeEmail('max.muster')
      expect(`${bare.text}${bare.html}`).not.toMatch(/\{\w+\}|recover|Passwort einrichten:|Set up password:/)
      expect(bare.html).not.toContain('<a href=""')
      expect(bare.text).toContain('Viele Grüße')
    } finally {
      process.env['PASSWORD_RECOVERY_URL'] = saved
      resetConfig()
    }
  })

  test('without WELCOME_MAIL_LINKS the useful-links block is left out', () => {
    expect(`${m.text}${m.html}`).not.toMatch(/Nützliche Links|Useful links|usefulLinks|<ul>|Confluence|Slack/)
    expect(m.text).toContain('Viele Grüße')
  })

  test('WELCOME_MAIL_LINKS render in text and html, labels and URLs escaped in html', () => {
    const saved = process.env['WELCOME_MAIL_LINKS']
    process.env['WELCOME_MAIL_LINKS'] = 'Wiki & Docs|https://wiki.example.org/a?x=1&y="2";Chat|https://chat.example.org'
    resetConfig()
    try {
      const withLinks = mail.composeWelcomeEmail('max.muster')
      expect(count(withLinks.text, '\n  - Wiki & Docs: https://wiki.example.org/a?x=1&y="2"\n')).toBe(2)
      expect(count(withLinks.text, '  - Chat: https://chat.example.org\n')).toBe(2)
      expect(count(withLinks.html, '<li><a href="https://wiki.example.org/a?x=1&amp;y=&quot;2&quot;" target="_blank">Wiki &amp; Docs</a></li>')).toBe(2)
      expect(withLinks.html).toContain('Nützliche Links')
      expect(withLinks.html).toContain('Useful links')
      expect(withLinks.html).not.toMatch(/\{\w+\}/)
      expect(withLinks.text).toContain('Viele Grüße')
    } finally {
      if (saved === undefined) delete process.env['WELCOME_MAIL_LINKS']
      else process.env['WELCOME_MAIL_LINKS'] = saved
      resetConfig()
    }
  })

  test('both blocks carry the username and the recovery link', () => {
    const link = 'https://idp.example.org/recover?a=1&b=2'
    expect(count(m.text, link)).toBe(2)
    expect(count(m.html, `href="${link.replace('&', '&amp;')}"`)).toBe(2)
    expect(m.html).toContain('>Passwort einrichten</a>')
    expect(m.html).toContain('>Set up password</a>')
    expect(count(m.text, 'max.muster')).toBeGreaterThanOrEqual(2)
  })

  test('the plain text loses the indentation of the locale file', () => {
    expect(m.text).toContain('\nHallo max.muster,\n')
    expect(m.text).toContain('\nHi max.muster,\n')
  })

  test('the username is escaped in the HTML part', () => {
    const html = mail.composeWelcomeEmail('<b>x</b>').html
    expect(html).not.toContain('<b>x</b>')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
  })
})

describe('application confirmation', () => {
  const link = 'https://portal.example.org/mitgliedsantrag/bestaetigen?token=abc123'
  const m = mail.composeApplicationConfirmationEmail('Erika', link, 7)

  test('is German first, then English', () => {
    expectBilingual(
      m,
      { subject: deApplication.confirmation.subject, text: 'danke für deinen Mitgliedsantrag', html: 'Antrag bestätigen' },
      { subject: enApplication.confirmation.subject, text: 'thank you for your membership application', html: 'Confirm application' }
    )
  })

  test('both blocks link to the same confirmation address', () => {
    expect(count(m.text, link)).toBe(2)
    expect(count(m.html, `href="${link}"`)).toBe(2)
    // the validity, once per language
    expect(count(m.text, ' 7 ')).toBe(2)
    expect(count(m.html, ' 7 ')).toBe(2)
  })
})

describe('board notification', () => {
  const m = mail.composeApplicationBoardNotification({
    id: 1,
    firstName: 'Erika',
    lastName: 'Mustermann',
    emailPrivate: 'erika@example.org',
  })

  test('is German first, then English', () => {
    expectBilingual(
      m,
      { subject: 'Neuer Mitgliedsantrag: Erika Mustermann', text: 'neuer Mitgliedsantrag', html: 'Im Portal ansehen' },
      { subject: 'New membership application: Erika Mustermann', text: 'A new membership application has arrived.', html: 'Open in the portal' }
    )
  })

  test('both blocks link to the portal', () => {
    const link = 'https://portal.example.org/membership-applications'
    expect(count(m.text, link)).toBe(2)
    expect(count(m.html, `href="${link}"`)).toBe(2)
  })
})

describe('rejection', () => {
  const m = mail.composeApplicationRejectedEmail('Erika', 'Kein Studierendenstatus <nachgewiesen>')

  test('is German first, then English', () => {
    expectBilingual(
      m,
      { subject: deApplication.rejected.subject, text: 'Wir können deinen', html: 'Wir können deinen Mitgliedsantrag leider nicht annehmen.' },
      { subject: enApplication.rejected.subject, text: 'Unfortunately we', html: 'Unfortunately we cannot accept your membership application.' }
    )
  })

  test('the reason is in both blocks, escaped in the HTML part', () => {
    expect(count(m.text, 'Kein Studierendenstatus <nachgewiesen>')).toBe(2)
    expect(count(m.html, 'Kein Studierendenstatus &lt;nachgewiesen&gt;')).toBe(2)
    expect(m.html).not.toContain('<nachgewiesen>')
  })
})

describe('receipt', () => {
  test('is German first, then English', () => {
    expectBilingual(
      mail.composeApplicationReceiptEmail('Erika'),
      { subject: deApplication.receipt.subject, text: 'dein Mitgliedsantrag wurde vom Vorstand angenommen', html: 'herzlich willkommen bei Beispiel &amp; Söhne &lt;e.V.&gt;' },
      { subject: enApplication.receipt.subject, text: 'the board has accepted your membership application', html: 'welcome to Beispiel &amp; Söhne &lt;e.V.&gt;' }
    )
  })
})

describe('sending', () => {
  /** Catches what would go to the mail server */
  type Sent = Mail & { to: string; attachments: Array<{ filename: string }> }
  function capture(): { sent: () => Sent; restore: () => void } {
    const spy = spyOn(mail.transporter, 'sendMail').mockImplementation((() =>
      Promise.resolve({ messageId: 'test' })) as any)
    return { sent: () => spy.mock.calls[0][0] as unknown as Sent, restore: () => spy.mockRestore() }
  }

  // The locale argument no longer changes the mail
  test.each(['de', 'en'] as const)('the welcome mail is bilingual with locale %s', async (locale) => {
    const { sent, restore } = capture()
    try {
      await mail.sendEmail('max@example.org', 'max.muster', locale)
      expect(sent().to).toBe('max@example.org')
      expect(sent().subject).toBe(mail.composeWelcomeEmail("max.muster").subject)
      expect(sent().text).toBe(mail.composeWelcomeEmail('max.muster').text)
      expect(sent().html).toBe(mail.composeWelcomeEmail('max.muster').html)
    } finally {
      restore()
    }
  })

  test.each(['de', 'en'] as const)('the rejection is bilingual with locale %s', async (locale) => {
    const { sent, restore } = capture()
    try {
      await mail.sendApplicationRejectedEmail({ id: 1, firstName: 'Erika', emailPrivate: 'erika@example.org' }, 'Grund', locale)
      expect(sent().subject).toBe(`${deApplication.rejected.subject} / ${enApplication.rejected.subject}`)
      expect(sent().html).toBe(mail.composeApplicationRejectedEmail('Erika', 'Grund').html)
    } finally {
      restore()
    }
  })

  test('the receipt is bilingual, its PDF keeps the name of its language', async () => {
    const { sent, restore } = capture()
    try {
      await mail.sendApplicationReceiptEmail({ id: 1, firstName: 'Erika', emailPrivate: 'erika@example.org' }, new Uint8Array([37, 80, 68, 70]), 'en')
      expect(sent().subject).toBe(`${deApplication.receipt.subject} / ${enApplication.receipt.subject}`)
      expect(sent().text).toBe(mail.composeApplicationReceiptEmail('Erika').text)
      expect(sent().attachments[0].filename).toBe(enApplication.receipt.filename)
    } finally {
      restore()
    }
  })
})

test('a failed welcome mail keeps the recipient address out of the log', async () => {
  const send = spyOn(mail.transporter, 'sendMail').mockImplementation((() =>
    Promise.reject(new Error('550 <erika@example.org> rejected'))) as never)
  const lines: string[] = []
  const log = spyOn(console, 'error').mockImplementation((line: string) => void lines.push(line))
  await expect(mail.sendEmail('erika@example.org', 'emuster')).rejects.toThrow('Email send failed')
  log.mockRestore()
  send.mockRestore()
  expect(lines.join('\n')).toContain('[address]')
  expect(lines.join('\n')).not.toContain('erika@example.org')
})

test('the board notification gives the submission time in Berlin', () => {
  setSystemTime(new Date('2026-03-01T23:30:00Z'))
  const { text } = mail.composeApplicationBoardNotification({ id: 1, firstName: 'A', lastName: 'B', emailPrivate: 'a@example.org' })
  setSystemTime()
  expect(text).toContain('2.3.2026, 00:30')
})

describe('translations', () => {
  /** All keys of a nested object, as dotted paths */
  const keys = (o: Record<string, unknown>, prefix = ''): string[] =>
    Object.entries(o).flatMap(([k, v]) =>
      v && typeof v === 'object' ? keys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]
    )
  /** The {placeholders} a string uses */
  const placeholders = (s: string): string[] => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort()
  const at = (o: unknown, path: string): string =>
    path.split('.').reduce((v, k) => (v as Record<string, unknown>)[k], o) as string

  test.each([
    ['email.json', deEmail, enEmail],
    ['application.json', deApplication, enApplication],
  ] as const)('%s has every German key in English, with the same placeholders', (_file, de, en) => {
    expect(keys(en).sort()).toEqual(keys(de).sort())
    for (const key of keys(de)) {
      expect(at(en, key), key).toBeTruthy()
      expect(placeholders(at(en, key)), key).toEqual(placeholders(at(de, key)))
    }
  })
})
