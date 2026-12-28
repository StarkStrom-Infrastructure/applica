// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getConfig, resetConfig } from '../../config'
import { syntheticPng } from '../../__tests__/fixtures'
import { logger } from '../../common/logger'

/** The letterhead of the application PDF: name and address, optional logo, long content */
const dir = mkdtempSync(join(tmpdir(), 'applica-logo-'))
const saved: Record<string, string | undefined> = {}
const setEnv = (key: string, value: string | undefined): void => {
  if (!(key in saved)) saved[key] = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  resetConfig()
}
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
  ORG_NAME: 'Beispielverein e.V.',
  ORG_ADDRESS: 'Musterstraße 1, 12345 Musterstadt',
})) {
  if (process.env[key] === undefined) setEnv(key, value)
}

const { overrideDb } = await import('../../db/db')
const { resetLegalTexts } = await import('../../common/declarations')
const { generateApplicationPdf } = await import('../pdfService')

let faculty = 'Informatik'
let signaturePng: string | null = null
const row = (): Record<string, unknown> => ({
  id: 1,
  firstName: 'Nora',
  lastName: 'Muster',
  faculty,
  courseId: null,
  declarationsVersion: null,
  signaturePng,
  status: 'pending',
})
const fakeDb = (): unknown => {
  const chain: unknown = new Proxy(() => {}, {
    get: (_t, prop) => (prop === 'then' ? (resolve: (v: unknown) => void) => resolve([row()]) : () => chain),
  })
  return chain
}

let restore: (() => void) | null = null
beforeAll(() => {
  resetLegalTexts()
  restore = overrideDb(fakeDb())
})
afterEach(() => {
  faculty = 'Informatik'
  signaturePng = null
  setEnv('ORG_LOGO_PATH', undefined)
})
afterAll(() => {
  restore?.()
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  resetConfig()
  resetLegalTexts()
  rmSync(dir, { recursive: true, force: true })
})

const text = (pdf: Uint8Array): string => Buffer.from(pdf).toString('latin1')
const pages = (pdf: Uint8Array): number => (text(pdf).match(/\/Type \/Page\n/g) ?? []).length

describe('application PDF header', () => {
  test('without a logo there is no image in the document', async () => {
    const pdf = await generateApplicationPdf(1)
    expect(text(pdf).startsWith('%PDF')).toBe(true)
    expect(text(pdf)).not.toContain('/Subtype /Image')
  })

  test('with a PNG logo the image is embedded', async () => {
    const path = join(dir, 'logo.png')
    writeFileSync(path, syntheticPng(600, 300))
    setEnv('ORG_LOGO_PATH', path)
    const pdf = await generateApplicationPdf(1)
    expect(text(pdf)).toContain('/Subtype /Image')
  })

  test('a logo that vanished after startup costs the logo, not the PDF', async () => {
    const path = join(dir, 'gone.png')
    writeFileSync(path, syntheticPng())
    setEnv('ORG_LOGO_PATH', path)
    getConfig() // validated while the file still exists
    rmSync(path)
    const pdf = await generateApplicationPdf(1)
    expect(text(pdf)).not.toContain('/Subtype /Image')
  })

  test('a long application still breaks pages sanely, with and without logo', async () => {
    faculty = 'Fakultät für sehr lange Beschreibungen '.repeat(400)
    const without = await generateApplicationPdf(1)
    const path = join(dir, 'logo2.png')
    writeFileSync(path, syntheticPng())
    setEnv('ORG_LOGO_PATH', path)
    const withLogo = await generateApplicationPdf(1)
    expect(pages(without)).toBeGreaterThan(1)
    expect(pages(withLogo)).toBe(pages(without))
    // the logo is on the first page only
    expect(text(withLogo).match(/\/Subtype \/Image/g)).toHaveLength(1)
  })
})

describe('application PDF signature', () => {
  const dataUrl = (png: Buffer): string => `data:image/png;base64,${png.toString('base64')}`

  test('a good signature is embedded', async () => {
    signaturePng = dataUrl(syntheticPng(600, 200))
    expect(text(await generateApplicationPdf(1))).toContain('/Subtype /Image')
  })

  // As a row stored before the images were checked in full could look
  test('a stored image that fails the check is left out, the document still renders', async () => {
    const warn = spyOn(logger, 'warn')
    const good = syntheticPng(4, 4)
    const header = Buffer.from(good.subarray(8, 33))
    header.writeUInt32BE(12_000, 8)
    header.writeUInt32BE(12_000, 12)
    const twoHeaders = Buffer.concat([good.subarray(0, 33), header, good.subarray(33)])
    for (const bad of [twoHeaders, good.subarray(0, 40), Buffer.from('no image')]) {
      signaturePng = dataUrl(bad)
      const pdf = text(await generateApplicationPdf(1))
      expect(pdf.startsWith('%PDF')).toBe(true)
      expect(pdf).not.toContain('/Subtype /Image')
    }
    // one warning each, naming the record and nothing of its content
    expect(warn.mock.calls).toEqual(Array(3).fill(['Stored signature cannot be displayed, left out of the PDF', { applicationId: 1 }]))
    warn.mockRestore()
  })
})
