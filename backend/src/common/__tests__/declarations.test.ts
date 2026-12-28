// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetConfig } from '../../config'
import {
  LegalTextsError,
  UnknownDeclarationsVersionError,
  declarationBody,
  declarationSetFor,
  initLegalTexts,
  loadLegalTextsFrom,
  missingVersions,
  publicationNeedsReconfirm,
  resetLegalTexts,
} from '../declarations'

const EXAMPLE = join(import.meta.dir, '..', '..', '..', '..', 'docs', 'examples', 'legal-texts')

const env = ['DATABASE_URL', 'SMTP_HOST', 'SMTP_PORT', 'LDAP_URL', 'LDAP_BASE_DN', 'LDAP_ADMIN_PASSWORD', 'LDAP_LEADER_DN', 'SMTP_FROM_NAME', 'SMTP_FROM_EMAIL', 'SMTP_REPLY_TO', 'NODE_ENV', 'LEGAL_TEXTS_DIR', 'ORG_NAME']
const saved = Object.fromEntries(env.map((k) => [k, process.env[k]]))
const base: Record<string, string> = {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  SMTP_FROM_NAME: 'Test',
  SMTP_FROM_EMAIL: 'test@example.org',
  SMTP_REPLY_TO: 'test@example.org',
}

const useEnv = (extra: Record<string, string | undefined>): void => {
  for (const k of env) delete process.env[k]
  for (const [k, v] of Object.entries({ ...base, ...extra })) if (v !== undefined) process.env[k] = v
  resetConfig()
  resetLegalTexts()
}

const tmp: string[] = []
function dirWith(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'legal-'))
  tmp.push(dir)
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
  }
  return dir
}

const item = (n: string) => ({ title: `T ${n}`, body: `Body ${n} {name}`, confirmation: `C ${n}` })
const valid = (version: string) => ({
  version,
  privacyNote: 'Note',
  order: ['statutes', 'sepa', 'nda', 'privacy', 'publication'],
  items: { statutes: item('s'), sepa: item('e'), nda: item('n'), privacy: item('p'), publication: item('b') },
})

beforeAll(() => useEnv({}))
afterEach(() => useEnv({}))
afterAll(() => {
  for (const k of env) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  resetConfig()
  resetLegalTexts()
  for (const d of tmp) rmSync(d, { recursive: true, force: true })
})

describe('built-in sample texts', () => {
  test('load without LEGAL_TEXTS_DIR and are marked as samples', () => {
    const texts = initLegalTexts()
    expect(texts.source).toBeNull()
    expect(texts.version).toBe('muster-1')
    expect(texts.order).toHaveLength(5)
    for (const key of texts.order) expect(texts.items[key].body).toContain('MUSTERTEXT')
    expect(texts.archive).toEqual({})
  })

  test('null version means the current texts (legacy applications)', () => {
    expect(declarationSetFor(null).items).toBe(initLegalTexts().items)
    expect(declarationSetFor(undefined).order).toEqual(initLegalTexts().order)
    expect(declarationSetFor('muster-1').items).toBe(initLegalTexts().items)
  })

  test('the name blank is filled', () => {
    expect(declarationBody('nda', 'Nora Muster')).toContain('Ich, Nora Muster,')
    expect(declarationBody('nda', '')).toContain('__________')
  })
})

describe('LEGAL_TEXTS_DIR', () => {
  test('production without it refuses to start (config problem names the variable)', () => {
    useEnv({ NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40), DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') })
    expect(() => initLegalTexts()).toThrow(/LEGAL_TEXTS_DIR is required in production/)
  })

  test('production with it starts', () => {
    useEnv({ NODE_ENV: 'production', LDAP_ADMIN_PASSWORD: 'o'.repeat(24), ORG_NAME: 'Beispielverein e.V.', JWT_SECRET: 'x'.repeat(40), DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), LEGAL_TEXTS_DIR: EXAMPLE })
    expect(initLegalTexts().version).toBe('2026-11c')
  })

  test('the reference example loads with its archive and keeps old wording per version', () => {
    useEnv({ LEGAL_TEXTS_DIR: EXAMPLE })
    const texts = initLegalTexts()
    expect(texts.source).toBe(EXAMPLE)
    expect(Object.keys(texts.archive).sort()).toEqual(['2026-01', '2026-11', '2026-11b'])
    const old = declarationSetFor('2026-01')
    expect(old.order).toEqual(['statutes', 'sepa', 'nda', 'privacy'])
    expect(old.items.publication).toBeUndefined()
    expect(old.items.privacy?.body).not.toBe(texts.items.privacy.body)
    expect(declarationSetFor('2026-11').items.statutes?.body).toContain('dreimonatigen Probezeit')
    expect(texts.items.privacy.body).toContain('löschen das Protokoll nach 24 Monaten')
    expect(declarationBody('nda', 'Nora Muster', old)).toContain('Ich, Nora Muster,')
  })

  test('an unknown non-null version throws instead of falling back', () => {
    useEnv({ LEGAL_TEXTS_DIR: EXAMPLE })
    expect(() => declarationSetFor('1999-01')).toThrow(UnknownDeclarationsVersionError)
    try {
      declarationSetFor('1999-01')
    } catch (err) {
      expect((err as UnknownDeclarationsVersionError).version).toBe('1999-01')
    }
  })

  test('missingVersions lists versions without texts, not the current or archived ones', () => {
    useEnv({ LEGAL_TEXTS_DIR: EXAMPLE })
    expect(missingVersions(['2026-11c', '2026-01', '1999-01', '1999-01', '2000-01'])).toEqual(['1999-01', '2000-01'])
  })

  test('a missing directory or declarations.json is named', () => {
    expect(() => loadLegalTextsFrom(join(tmpdir(), 'does-not-exist-legal'))).toThrow(/declarations\.json: not found/)
  })
})

describe('validation', () => {
  const fails = (files: Record<string, unknown>, pattern: RegExp): void => {
    expect(() => loadLegalTextsFrom(dirWith(files))).toThrow(LegalTextsError)
    expect(() => loadLegalTextsFrom(dirWith(files))).toThrow(pattern)
  }

  test('a valid directory loads', () => {
    const texts = loadLegalTextsFrom(dirWith({ 'declarations.json': valid('v2'), 'declarations-archive/v1.json': { ...valid('v1'), version: undefined } }))
    expect(texts.version).toBe('v2')
    expect(Object.keys(texts.archive)).toEqual(['v1'])
  })

  test('invalid JSON', () => fails({ 'declarations.json': '{ nope' }, /invalid JSON/))
  test('current file without version', () => fails({ 'declarations.json': { ...valid('x'), version: undefined } }, /version/))
  test('version too long for the database column', () => fails({ 'declarations.json': valid('v'.repeat(21)) }, /version/))
  test('empty body', () => {
    const bad = valid('v1')
    bad.items.sepa.body = ''
    fails({ 'declarations.json': bad }, /items\.sepa\.body/)
  })
  test('order names a declaration that is missing', () => {
    const bad = valid('v1') as { items: Record<string, unknown> }
    delete bad.items['nda']
    fails({ 'declarations.json': bad }, /order names "nda"/)
  })
  test('unknown key in order', () => fails({ 'declarations.json': { ...valid('v1'), order: ['statutes', 'bogus'] } }, /order/))
  test('current texts need all five declarations', () => {
    const bad = valid('v1') as { order: string[]; items: Record<string, unknown> }
    bad.order = ['statutes']
    delete bad.items['publication']
    fails({ 'declarations.json': bad }, /items lacks publication/)
  })
  test('archive version must match the file name', () =>
    fails({ 'declarations.json': valid('v2'), 'declarations-archive/v1.json': valid('other') }, /does not match the file name/))
  test('the current version must not be archived as well', () =>
    fails({ 'declarations.json': valid('v2'), 'declarations-archive/v2.json': valid('v2') }, /must not also be archived/))
  test('an archive file with a broken schema names the file', () =>
    fails({ 'declarations.json': valid('v2'), 'declarations-archive/v1.json': { order: [], items: {} } }, /v1\.json/))
})

describe('publicationNeedsReconfirm', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  const withList = (list: string[] | undefined): void => {
    const dir = mkdtempSync(join(tmpdir(), 'reconfirm-'))
    dirs.push(dir)
    const current = JSON.parse(readFileSync(join(EXAMPLE, 'declarations.json'), 'utf8'))
    writeFileSync(join(dir, 'declarations.json'), JSON.stringify({ ...current, ...(list ? { reconfirmPublication: list } : {}) }))
    useEnv({ LEGAL_TEXTS_DIR: dir })
  }

  test('defaults to an empty list; only a missing version needs re-confirmation then', () => {
    withList(undefined)
    expect(initLegalTexts().reconfirmPublication).toEqual([])
    expect(publicationNeedsReconfirm(new Date(), null)).toBe(true)
    expect(publicationNeedsReconfirm(new Date(), '2026-11c')).toBe(false)
  })

  test('listed versions need it, others do not', () => {
    withList(['2026-11', '2026-11b'])
    expect(publicationNeedsReconfirm(new Date(), '2026-11b')).toBe(true)
    expect(publicationNeedsReconfirm(new Date(), '2026-11c')).toBe(false)
  })

  test('no consent given means nothing to re-confirm', () => {
    withList(['2026-11'])
    expect(publicationNeedsReconfirm(null, '2026-11')).toBe(false)
    expect(publicationNeedsReconfirm(null, null)).toBe(false)
  })
})
