// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { HTTPException } from 'hono/http-exception'
import { resetConfig } from '../../config'

/**
 * The application PDF prints the texts of the application's own declarations
 * version; a version without texts is an error, not today's wording.
 */
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

const { overrideDb } = await import('../../db/db')
const { resetLegalTexts } = await import('../../common/declarations')
const { generateApplicationPdf } = await import('../pdfService')
const PDFDocument = (await import('pdfkit')).default

const row = (declarationsVersion: string | null): Record<string, unknown> => ({
  id: 1,
  // Half past midnight in Berlin
  createdAt: new Date('2026-03-01T23:30:00Z'),
  firstName: 'Nora',
  lastName: 'Muster',
  courseId: null,
  declarationsVersion,
  signaturePng: null,
  ibanEncrypted: null,
  bicEncrypted: null,
  status: 'pending',
})

/** Every query ends in the same answer: the row for the application, nothing for the rest */
function fakeDb(version: string | null): unknown {
  const chain: unknown = new Proxy(() => {}, {
    get: (_t, prop) => (prop === 'then' ? (resolve: (v: unknown) => void) => resolve([row(version)]) : () => chain),
  })
  return chain
}

let restore: (() => void) | null = null
const stub = (version: string | null): void => {
  restore = overrideDb(fakeDb(version))
}

beforeAll(() => resetLegalTexts())
afterEach(() => {
  restore?.()
  restore = null
})
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
  resetLegalTexts()
})

describe('generateApplicationPdf and legal texts', () => {
  test('an unknown declarations version is a 500 naming the version, no PDF', async () => {
    stub('1999-01')
    const err = await generateApplicationPdf(1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HTTPException)
    expect((err as HTTPException).status).toBe(500)
    expect((err as HTTPException).message).toContain('1999-01')
  })

  test('the current (sample) version and a missing version still render', async () => {
    for (const version of ['muster-1', null]) {
      stub(version)
      const pdf = await generateApplicationPdf(1)
      expect(Buffer.from(pdf).subarray(0, 4).toString()).toBe('%PDF')
      restore?.()
    }
  })
})

test('a moment in time is printed as the day in Berlin', async () => {
  stub(null)
  const text = spyOn(PDFDocument.prototype, 'text')
  await generateApplicationPdf(1)
  const printed = text.mock.calls.map((c) => String(c[0])).join('\n')
  text.mockRestore()
  expect(printed).toContain('02.03.2026')
})
