// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterEach } from 'bun:test'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { logger } from '../logger'

/** Catches what the logger writes, so the line itself can be inspected */
function capture(fn: () => void): string {
  const original = console.error
  let line = ''
  console.error = (out: string): void => {
    line = out
  }
  try {
    fn()
  } finally {
    console.error = original
  }
  return line
}

afterEach(() => {
  delete process.env['LOG_LEVEL']
})

describe('redaction', () => {
  // Member creation logs the whole incoming object, which carries the bank
  // details in clear text
  test('bank details never reach the line', () => {
    const line = capture(() =>
      logger.error('Failed to create member', {
        data: { firstName: 'Leak', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
      })
    )

    expect(line).not.toContain('DE89370400440532013000')
    expect(line).not.toContain('COBADEFFXXX')
    expect(JSON.parse(line).meta.data.iban).toBe('[redacted]')
    expect(JSON.parse(line).meta.data.bic).toBe('[redacted]')
  })

  test('everything else stays, or the line is useless for debugging', () => {
    const line = capture(() =>
      logger.error('Failed to create member', { data: { status: 'Leak', courseId: 999999 } })
    )

    const meta = JSON.parse(line).meta
    expect(meta.data.status).toBe('Leak')
    expect(meta.data.courseId).toBe(999999)
  })

  test('nested and inside arrays too', () => {
    const line = capture(() =>
      logger.error('x', { outer: { inner: { password: 'hunter2' } }, list: [{ token: 'abc' }] })
    )

    expect(line).not.toContain('hunter2')
    expect(line).not.toContain('abc')
  })

  test('the key is matched whatever its casing', () => {
    const line = capture(() => logger.error('x', { IBAN: 'DE89', CaptchaToken: 'zzz' }))

    expect(line).not.toContain('DE89')
    expect(line).not.toContain('zzz')
  })

  test('an Error keeps its message', () => {
    const line = capture(() => logger.error('x', { err: new Error('connection refused') }))

    expect(line).toContain('connection refused')
  })

  test('a cycle does not hang the process', () => {
    const cyclic: Record<string, unknown> = { name: 'a' }
    cyclic['self'] = cyclic

    // Depth-limited rather than cycle-tracking: it must simply terminate
    expect(() => capture(() => logger.error('x', { cyclic }))).not.toThrow()
  })
})

describe('levels', () => {
  test('debug is silent by default', () => {
    const original = console.debug
    let called = false
    console.debug = (): void => {
      called = true
    }
    try {
      logger.debug('noisy')
    } finally {
      console.debug = original
    }

    expect(called).toBe(false)
  })
})

describe('URLs in the meta', () => {
  // Whatever the key is called: the member validation hook logs `url`, error
  // messages may quote the URL they failed on
  test('secret query parameters are masked in any string', () => {
    const line = capture(() =>
      logger.error('x', {
        url: 'https://portal.example.org/api/membership-applications/confirm?token=s3cr3t-value&a=1',
        err: new Error('request to https://idp.example.org/token?code=c0de-value failed'),
      })
    )

    expect(line).not.toContain('s3cr3t-value')
    expect(line).not.toContain('c0de-value')

    const meta = JSON.parse(line).meta
    expect(meta.url).toBe('https://portal.example.org/api/membership-applications/confirm?token=[redacted]&a=1')
    expect(meta.err.message).toBe('request to https://idp.example.org/token?code=[redacted] failed')
  })
})

describe('personal data', () => {
  test('mail addresses, names and search text are masked, ids stay', () => {
    const line = capture(() =>
      logger.error('x', { memberId: 7, to: 'a@b.de', filter: { search: 'Erika', firstName: 'E' }, uid: 'u1' }),
    )
    expect(line).not.toContain('a@b.de')
    expect(line).not.toContain('Erika')
    expect(line).toContain('"memberId":7')
    expect(line).toContain('"uid":"u1"')
  })

  test('an Error keeps its class name', () => {
    const line = capture(() => logger.error('x', { err: new TypeError('boom') }))
    expect(line).toContain('TypeError')
  })
})

describe('personal data of members and database errors', () => {
  test('account holder, address, birth date and emergency contact are masked', () => {
    const values = ['Holder Person', 'Nebenweg', '17b', '80331', 'Kleinstadt', '1999-04-01', 'Contact Person', '+49 89 123456', 'S-4711', 'private note']
    const [accountHolder, street, houseNumber, postalCode, city, birthDate, emergencyContactName, emergencyContactPhone, studentId, notes] = values
    const line = capture(() =>
      logger.error('Failed to update member', { id: 3, data: { accountHolder, street, houseNumber, postalCode, city, birthDate, emergencyContactName, emergencyContactPhone, studentId, notes } })
    )
    for (const value of values) expect(line).not.toContain(value)
    expect(line).toContain('"id":3')
  })

  test('a failed query keeps its statement, not its parameters or the row the database quotes', () => {
    const cause = Object.assign(new Error('duplicate key value'), { code: '23505', detail: 'Key (email_private)=(erika@example.org) already exists.' })
    const err = new DrizzleQueryError('insert into "members" values ($1, $2)', ['Erika', 'erika@example.org'], cause)
    for (const meta of [{ err }, { err: String(err) }]) {
      const line = capture(() => logger.error('x', meta))
      expect(line).not.toContain('Erika')
      expect(line).not.toContain('erika@example.org')
      expect(line).toContain('insert into')
    }
    expect(capture(() => logger.error('x', { err }))).toContain('23505')
  })
})
