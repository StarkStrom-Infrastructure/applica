// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigError, loadConfig } from '../config'
import { publishedDataKeyWarning } from '../common/publishedSecrets'

/** Production must not start on a value anyone can read in this repository */

const ROOT = join(import.meta.dir, '..', '..', '..')

/** The values are read from the files, so none of them is repeated here */
const fromFile = (file: string, name: string): string => {
  const match = new RegExp(`^[ \\t-]*${name}=(.+)$`, 'm').exec(readFileSync(join(ROOT, file), 'utf8'))
  const value = match![1]!.trim()
  return /^\$\{[A-Z_]+:-(.*)\}$/.exec(value)?.[1] ?? value
}

const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM_NAME: 'Verein',
  SMTP_FROM_EMAIL: 'portal@example.org',
  SMTP_REPLY_TO: 'portal@example.org',
  LDAP_URL: 'ldaps://ldap.example.org',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'o'.repeat(24),
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  ORG_NAME: 'Beispielverein e.V.',
  LEGAL_TEXTS_DIR: '/legal',
  JWT_SECRET: 'o'.repeat(48),
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
}

const refused = (env: Record<string, string>): string[] => {
  try {
    loadConfig(env)
    return []
  } catch (err) {
    return (err as ConfigError).problems.map((p) => p.name)
  }
}

const published: [string, string][] = [
  ['backend/.env.development', 'JWT_SECRET'],
  ['backend/.env.development', 'LDAP_ADMIN_PASSWORD'],
  ['.env.test', 'JWT_SECRET'],
  ['.env.test', 'LDAP_ADMIN_PASSWORD'],
  ['docker-compose.test.yml', 'JWT_SECRET'],
]

describe('published secrets', () => {
  test('own values start', () => {
    expect(refused(production)).toEqual([])
  })

  test.each(published)('production refuses the value of %s for %s', (file, name) => {
    expect(refused({ ...production, [name]: fromFile(file, name) })).toEqual([name])
  })

  test.each(['backend/.env.development', '.env.test'])('the data key of %s starts, with an error to log', (file) => {
    const key = fromFile(file, 'DATA_ENCRYPTION_KEY')
    expect(refused({ ...production, DATA_ENCRYPTION_KEY: key })).toEqual([])
    expect(publishedDataKeyWarning(key)).toContain('CAPTCHA_HMAC_KEY')
    // another base64 spelling is the same key
    expect(publishedDataKeyWarning(key.replace(/=+$/, ''))).not.toBeNull()
  })

  test('an own data key is not reported', () => {
    expect(publishedDataKeyWarning(production.DATA_ENCRYPTION_KEY)).toBeNull()
    expect(publishedDataKeyWarning(undefined)).toBeNull()
  })

  test('development and the test stack still start with them', () => {
    const copied = { ...production, JWT_SECRET: fromFile('.env.test', 'JWT_SECRET'), DATA_ENCRYPTION_KEY: fromFile('.env.test', 'DATA_ENCRYPTION_KEY') }
    expect(refused({ ...copied, NODE_ENV: 'development' })).toEqual([])
    expect(refused({ ...copied, ALLOW_PUBLISHED_SECRETS: 'true' })).toEqual([])
  })
})
