// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, spyOn, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { syntheticPng } from '../../__tests__/fixtures'

/** The hourly limit on submissions of the public form, over all addresses */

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
  TRUST_PROXY: 'true',
  APPLICATION_TOTAL_RATE_LIMIT: '2',
  RATE_LIMIT_TRUSTED_NETWORKS: '192.0.2.0/24',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ insert: () => ({ values: async (): Promise<void> => undefined }) } as never)
const service = await import('../../services/membershipApplicationService')
const mail = await import('../../services/emailService')
const open = spyOn(service, 'countOpenApplicationsForEmail').mockResolvedValue(0)
const captcha = await import('../../common/captcha')
const verify = spyOn(captcha, 'verifyCaptcha').mockResolvedValue(true)
const spies = [
  open,
  verify,
  spyOn(service, 'createApplication').mockResolvedValue({ application: { id: 1, emailPrivate: 'a@example.org', firstName: 'Max' }, token: 't' } as never),
  spyOn(mail, 'sendApplicationConfirmationEmail').mockResolvedValue(undefined as never),
]
const { app } = await import('../membershipApplication')

afterAll(() => {
  for (const spy of spies) spy.mockRestore()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const valid = {
  firstName: 'Max', lastName: 'Mustermann', birthDate: '2000-01-01', faculty: 'Informatik', studentId: '1',
  street: 'Hauptstr.', houseNumber: '1', postalCode: '80333', city: 'München', phoneMobile: '+49 170 1234567',
  emailUniversity: 'max@uni.example.org', emailPrivate: 'max@example.org', accountHolder: 'Max Mustermann',
  iban: 'DE89 3704 0044 0532 0130 00', bic: 'COBADEFFXXX',
  signaturePng: `data:image/png;base64,${syntheticPng(10, 10).toString('base64')}`, signedPlace: 'München',
  consentStatutes: true, consentSepa: true, consentNda: true, consentPrivacy: true,
}

const submit = async (ip: string, body: object = valid): Promise<Response> =>
  app.request('/membership-applications', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  })

describe('hourly limit over all addresses', () => {
  test('refused requests do not use it up; then every address waits, trusted networks do not', async () => {
    for (let i = 1; i <= 3; i++) expect((await submit(`198.51.100.${i}`, { ...valid, firstName: 'www.example.org' })).status).toBe(400)
    verify.mockResolvedValue(false)
    for (let i = 4; i <= 6; i++) expect((await submit(`198.51.100.${i}`)).status).toBe(400)
    verify.mockResolvedValue(true)
    // dropped as duplicates: answered like the others, but nothing is stored or sent
    open.mockResolvedValue(3)
    for (let i = 7; i <= 9; i++) expect((await submit(`198.51.100.${i}`)).status).toBe(202)
    open.mockResolvedValue(0)
    expect((await submit('198.51.100.11')).status).toBe(202)
    expect((await submit('198.51.100.12')).status).toBe(202)
    const over = await submit('198.51.100.13')
    expect(over.status).toBe(429)
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0)
    // a full hour answers a duplicate like anyone else
    open.mockResolvedValue(3)
    expect((await submit('198.51.100.14')).status).toBe(429)
    open.mockResolvedValue(0)
    expect((await submit('192.0.2.5')).status).toBe(202)
  })
})
