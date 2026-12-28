// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syntheticPng } from './fixtures'
import { ConfigError, deriveMandatePrefix, loadConfig, loadConfigWithWarnings } from '../config'

const base = {
  DATABASE_URL: 'postgres://u@db.example.org/app',
  LDAP_URL: 'ldaps://ldap.example.org',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'pw-not-real',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  SMTP_HOST: 'smtp.example.org',
  SMTP_PORT: '465',
  SMTP_FROM_NAME: 'Club',
  SMTP_FROM_EMAIL: 'club@example.org',
  SMTP_REPLY_TO: 'board@example.org',
}

/** Names of the variables the configuration is refused for */
function refused(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env)
  } catch (err) {
    if (err instanceof ConfigError) return err.problems.map((p) => p.name).sort()
    throw err
  }
  return []
}

describe('loadConfig', () => {
  test('applies the documented defaults', () => {
    const c = loadConfig(base)
    expect(c.ldap).toMatchObject({ adminDn: 'cn=admin,dc=example,dc=org', peopleOu: 'ou=people', opTimeout: 5000, startTls: false, boardDn: '', memberDn: '' })
    expect(c.smtp).toMatchObject({ port: 465, secure: true, boardEmail: 'board@example.org', timeoutMs: undefined })
    expect(c.http).toMatchObject({ frontendUrl: 'http://localhost:3000', allowNoOrigin: true, trustProxy: false })
    expect(c.rateLimit).toMatchObject({ windowMs: 60_000, max: 60, login: 10, application: 5, applicationConfirm: 20, captchaChallenge: 60 })
    expect(c.auth.mode).toBe('ldap')
    expect(c.captcha).toMatchObject({ provider: 'none', altchaCost: 2000 })
    expect(c.dunning.semesterFeeCents).toBe(1500)
    expect(c.retention).toMatchObject({ applicationUnconfirmedDays: 14, applicationRejectedDays: 180 })
    expect(c.retention.member).toEqual({ minimiseMonths: null, deleteYears: null, dryRun: false })
  })

  test('is frozen', () => {
    const c = loadConfig(base)
    expect(Object.isFrozen(c)).toBe(true)
    expect(Object.isFrozen(c.ldap)).toBe(true)
  })

  test('an empty value counts as unset', () => {
    const c = loadConfig({ ...base, LDAP_PEOPLE_OU: '', SMTP_USER: '', AUTH_MODE: '' })
    expect(c.ldap.peopleOu).toBe('ou=people')
    expect(c.smtp.user).toBeUndefined()
    expect(c.auth.mode).toBe('ldap')
  })

  test('an empty environment names every required variable and no value', () => {
    const names = refused({})
    expect(names).toEqual(['DATABASE_URL', 'LDAP_ADMIN_PASSWORD', 'LDAP_BASE_DN', 'LDAP_LEADER_DN', 'LDAP_URL', 'SMTP_FROM_EMAIL', 'SMTP_FROM_NAME', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_REPLY_TO'])
  })

  test('problem messages never contain the offending value', () => {
    try {
      loadConfig({ ...base, LDAP_OP_TIMEOUT: 'secret-looking-value', AUTH_MODE: 'secret-looking-value' })
      throw new Error('expected a ConfigError')
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError)
      expect((err as Error).message).not.toContain('secret-looking-value')
    }
  })

  describe('booleans are strict', () => {
    const flags: [string, (c: ReturnType<typeof loadConfig>) => boolean, boolean][] = [
      ['TRUST_PROXY', (c) => c.http.trustProxy, false],
      ['LDAP_START_TLS', (c) => c.ldap.startTls, false],
      ['OIDC_ALLOW_INSECURE', () => false, false],
      ['MEMBER_SELF_SERVICE', () => false, false],
      ['MEMBER_REQUIRE_MFA', (c) => c.auth.memberRequireMfa, false],
      ['RETENTION_DRY_RUN', (c) => c.retention.member.dryRun, false],
      ['AUTHENTIK_DELETE_USERS', () => false, false],
      ['ALLOW_NO_ORIGIN', (c) => c.http.allowNoOrigin, true],
    ]

    test('unset keeps the default; true and false (any case, trimmed) are accepted', () => {
      for (const [name, read, fallback] of flags) {
        if (['OIDC_ALLOW_INSECURE', 'MEMBER_SELF_SERVICE', 'AUTHENTIK_DELETE_USERS'].includes(name)) continue
        expect(read(loadConfig(base))).toBe(fallback)
        expect(read(loadConfig({ ...base, [name]: ' True ' }))).toBe(true)
        expect(read(loadConfig({ ...base, [name]: 'FALSE' }))).toBe(false)
      }
    })

    test('anything else is refused, naming the variable', () => {
      for (const [name] of flags) {
        for (const value of ['1', 'yes', 'on', 'junk']) expect(refused({ ...base, [name]: value })).toEqual([name])
      }
    })
  })

  describe('login mode', () => {
    const oidc = { OIDC_ISSUER: 'https://idp.example.org/', OIDC_CLIENT_ID: 'id', OIDC_CLIENT_SECRET: 's', OIDC_REDIRECT_URI: 'https://api.example.org/cb' }

    test('ldap needs no OIDC variables', () => {
      expect(loadConfig(base).auth.oidc).toBeNull()
    })

    test('oidc and both name the missing OIDC variables', () => {
      expect(refused({ ...base, AUTH_MODE: 'oidc' })).toEqual(['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_ISSUER', 'OIDC_REDIRECT_URI'])
      expect(refused({ ...base, AUTH_MODE: 'both', ...oidc, OIDC_CLIENT_SECRET: undefined })).toEqual(['OIDC_CLIENT_SECRET'])
    })

    test('the mode is case insensitive, an unknown one is refused', () => {
      expect(loadConfig({ ...base, AUTH_MODE: 'OIDC', ...oidc }).auth.mode).toBe('oidc')
      expect(refused({ ...base, AUTH_MODE: 'sso' })).toEqual(['AUTH_MODE'])
    })

    test('the SSO button label is optional and trimmed', () => {
      expect(loadConfig({ ...base, AUTH_MODE: 'oidc', ...oidc }).auth.oidc?.buttonLabel).toBeUndefined()
      expect(loadConfig({ ...base, AUTH_MODE: 'oidc', ...oidc, OIDC_BUTTON_LABEL: '  Club Login ' }).auth.oidc?.buttonLabel).toBe('Club Login')
      expect(loadConfig({ ...base, AUTH_MODE: 'oidc', ...oidc, OIDC_BUTTON_LABEL: '   ' }).auth.oidc?.buttonLabel).toBeUndefined()
    })

    test('member self-service needs the member group', () => {
      expect(refused({ ...base, AUTH_MODE: 'both', ...oidc, MEMBER_SELF_SERVICE: 'true' })).toEqual(['LDAP_MEMBER_GROUP_DN'])
      const ok = loadConfigWithWarnings({ ...base, MEMBER_SELF_SERVICE: 'true', LDAP_MEMBER_GROUP_DN: 'cn=m,dc=example,dc=org' })
      expect(ok.warnings.join()).toContain('MEMBER_SELF_SERVICE')
    })
  })

  describe('captcha', () => {
    test('turnstile needs both keys', () => {
      expect(refused({ ...base, CAPTCHA_PROVIDER: 'turnstile' })).toEqual(['TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY'])
    })

    test('altcha needs a signing key or the data encryption key', () => {
      expect(refused({ ...base, CAPTCHA_PROVIDER: 'altcha' })).toEqual(['CAPTCHA_HMAC_KEY'])
      expect(refused({ ...base, CAPTCHA_PROVIDER: 'altcha', DATA_ENCRYPTION_KEY: 'x' })).toEqual([])
    })

    test('an unknown provider is refused instead of silently turning the captcha off', () => {
      expect(refused({ ...base, CAPTCHA_PROVIDER: 'recaptcha' })).toEqual(['CAPTCHA_PROVIDER'])
    })
  })

  describe('production', () => {
    const key = Buffer.alloc(32, 1).toString('base64')
    const secret = 'x'.repeat(32)

    test('requires a long JWT secret and a valid encryption key', () => {
      const prod = { ...base, NODE_ENV: 'production', ORG_NAME: 'Beispielverein e.V.' }
      expect(refused({ ...prod, LEGAL_TEXTS_DIR: undefined })).toEqual(['DATA_ENCRYPTION_KEY', 'JWT_SECRET', 'LEGAL_TEXTS_DIR'])
      expect(refused({ ...prod, LEGAL_TEXTS_DIR: '/legal', JWT_SECRET: 'short', DATA_ENCRYPTION_KEY: 'abc' })).toEqual(['DATA_ENCRYPTION_KEY', 'JWT_SECRET'])
      expect(refused({ ...prod, LEGAL_TEXTS_DIR: '/legal', JWT_SECRET: secret, DATA_ENCRYPTION_KEY: key })).toEqual([])
    })

    test('the legal texts directory is required: samples are not legally binding', () => {
      const prod = { ...base, NODE_ENV: 'production', ORG_NAME: 'Beispielverein e.V.', JWT_SECRET: secret, DATA_ENCRYPTION_KEY: key }
      expect(refused(prod)).toEqual(['LEGAL_TEXTS_DIR'])
      expect(refused({ ...prod, LEGAL_TEXTS_DIR: '  ' })).toEqual(['LEGAL_TEXTS_DIR'])
      expect(loadConfig({ ...base, LEGAL_TEXTS_DIR: ' /legal ' }).legalTextsDir).toBe('/legal')
    })

    test('development only warns', () => {
      const { warnings } = loadConfigWithWarnings(base)
      expect(warnings.map((w) => w.split(' ')[0]).sort()).toEqual(['DATA_ENCRYPTION_KEY', 'JWT_SECRET', 'LEGAL_TEXTS_DIR'])
    })
  })

  describe('numbers', () => {
    test('garbage is refused; 0 keeps meaning "default" where it did', () => {
      expect(refused({ ...base, LDAP_OP_TIMEOUT: 'abc', LOGIN_RATE_LIMIT: '-1', SMTP_TIMEOUT_MS: '1.5' })).toEqual(['LDAP_OP_TIMEOUT', 'LOGIN_RATE_LIMIT', 'SMTP_TIMEOUT_MS'])
      expect(loadConfig({ ...base, LDAP_OP_TIMEOUT: '0', APPLICATION_UNCONFIRMED_DAYS: '0' })).toMatchObject({ ldap: { opTimeout: 5000 }, retention: { applicationUnconfirmedDays: 14 } })
    })

    test('the semester fee may be 0, a bad one is refused', () => {
      expect(loadConfig({ ...base, DUNNING_SEMESTER_FEE_CENTS: '0' }).dunning.semesterFeeCents).toBe(0)
      expect(loadConfig({ ...base, DUNNING_SEMESTER_FEE_CENTS: '1200' }).dunning.semesterFeeCents).toBe(1200)
      expect(refused({ ...base, DUNNING_SEMESTER_FEE_CENTS: 'abc' })).toEqual(['DUNNING_SEMESTER_FEE_CENTS'])
    })

    test('retention periods: unset or 0 is off, junk is refused', () => {
      expect(loadConfig({ ...base, RETENTION_MEMBER_MINIMISE_MONTHS: '14', RETENTION_MEMBER_DELETE_YEARS: '0' }).retention.member).toMatchObject({ minimiseMonths: 14, deleteYears: null })
      expect(refused({ ...base, RETENTION_MEMBER_DELETE_YEARS: 'abc' })).toEqual(['RETENTION_MEMBER_DELETE_YEARS'])
    })

    test('SMTP_PORT must be a port', () => {
      expect(refused({ ...base, SMTP_PORT: '70000' })).toEqual(['SMTP_PORT'])
    })
  })

  describe('slack', () => {
    test('off without a token; on with a bot token and the daily default', () => {
      expect(loadConfig({ ...base }).slack).toBeNull()
      expect(loadConfig({ ...base, SLACK_BOT_TOKEN: ' xoxb-1 ' }).slack).toEqual({ token: 'xoxb-1', syncIntervalMs: 86_400_000 })
      expect(loadConfig({ ...base, SLACK_BOT_TOKEN: 'xoxb-1', SLACK_SYNC_INTERVAL_MS: '3600000' }).slack?.syncIntervalMs).toBe(3_600_000)
    })

    test('refuses a token that is no bot token', () => {
      expect(refused({ ...base, SLACK_BOT_TOKEN: 'xoxp-1' })).toEqual(['SLACK_BOT_TOKEN'])
    })
  })

  describe('authentik', () => {
    test('URL and token come as a pair and are trimmed', () => {
      expect(loadConfig({ ...base, AUTHENTIK_URL: ' https://idp.example.org/ ', AUTHENTIK_TOKEN: ' t ' }).authentik.connection).toEqual({ baseUrl: 'https://idp.example.org', token: 't' })
      expect(refused({ ...base, AUTHENTIK_URL: 'https://idp.example.org' })).toEqual(['AUTHENTIK_TOKEN'])
      expect(refused({ ...base, AUTHENTIK_TOKEN: 't' })).toEqual(['AUTHENTIK_URL'])
    })

    test('deleting users needs the connection', () => {
      expect(refused({ ...base, AUTHENTIK_DELETE_USERS: 'true' })).toEqual(['AUTHENTIK_DELETE_USERS'])
      expect(loadConfig({ ...base, AUTHENTIK_DELETE_USERS: 'true', AUTHENTIK_URL: 'https://i', AUTHENTIK_TOKEN: 't' }).authentik.deleteUsers).toBe(true)
    })
  })

  test('SMTP_USER needs SMTP_PASS', () => {
    expect(refused({ ...base, SMTP_USER: 'u' })).toEqual(['SMTP_PASS'])
  })

  test('FRONTEND_ORIGIN: first entry is the portal address, all are allowed origins', () => {
    const c = loadConfig({ ...base, FRONTEND_ORIGIN: 'https://portal.example.org/, https://other.example.org' })
    expect(c.http.frontendUrl).toBe('https://portal.example.org')
    expect(c.http.frontendOrigins).toEqual(['https://portal.example.org/', 'https://other.example.org'])
    expect(refused({ ...base, FRONTEND_ORIGIN: 'portal' })).toEqual(['FRONTEND_ORIGIN'])
  })

  test('DUNNING_BANK_DETAILS turns \\n into line breaks', () => {
    expect(loadConfig({ ...base, DUNNING_BANK_DETAILS: 'Club e. V.\\nIBAN DE00' }).dunning.bankDetails).toBe('Club e. V.\nIBAN DE00')
  })
})

describe('club identity', () => {
  test('development and test default to a generic club', () => {
    const c = loadConfig(base)
    expect(c.org).toMatchObject({ appName: 'Applica', name: 'Musterverein e.V.', shortName: 'Musterverein e.V.', address: undefined, mailDomain: undefined })
    expect(c.sepa).toEqual({ creditorId: undefined, creditorName: 'Musterverein e.V.', mandatePrefix: 'MUSTERVEREINEV', creditorIban: undefined, creditorBic: undefined, prenotificationDays: 14, creditorAddress: { street: undefined, buildingNumber: undefined, postcode: undefined, town: undefined, country: 'DE' } })
  })

  test('production requires ORG_NAME', () => {
    const prod = { ...base, NODE_ENV: 'production', LEGAL_TEXTS_DIR: '/legal', JWT_SECRET: 'x'.repeat(40), DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') }
    expect(refused(prod)).toEqual(['ORG_NAME'])
    expect(refused({ ...prod, ORG_NAME: 'Beispielverein e.V.' })).toEqual([])
    expect(refused({ ...prod, ORG_NAME: '  ' })).toEqual(['ORG_NAME'])
  })

  test('short name, creditor name and prefix follow ORG_NAME and ORG_SHORT_NAME', () => {
    const c = loadConfig({ ...base, ORG_NAME: 'Beispielverein Süd e.V.', ORG_SHORT_NAME: 'Beispiel Süd', ORG_MAIL_DOMAIN: '@Example.ORG' })
    expect(c.org).toMatchObject({ name: 'Beispielverein Süd e.V.', shortName: 'Beispiel Süd', mailDomain: 'example.org' })
    expect(c.sepa).toMatchObject({ creditorName: 'Beispielverein Süd e.V.', mandatePrefix: 'BEISPIELSD' })
    const o = loadConfig({ ...base, ORG_NAME: 'Beispielverein e.V.', SEPA_CREDITOR_NAME: 'Beispiel', SEPA_MANDATE_PREFIX: 'BSP' })
    expect(o.sepa).toMatchObject({ creditorName: 'Beispiel', mandatePrefix: 'BSP' })
  })

  test('mandate prefix derivation keeps A-Z and 0-9 only', () => {
    expect(deriveMandatePrefix('ExampleClub')).toBe('EXAMPLECLUB')
    expect(deriveMandatePrefix('Ärzte & Co. 2')).toBe('RZTECO2')
    expect(deriveMandatePrefix('---')).toBe('MANDATE')
  })

  test('SEPA_CREDITOR_ID must have the creditor identifier format', () => {
    expect(loadConfig({ ...base, SEPA_CREDITOR_ID: 'DE98ZZZ09999999999' }).sepa.creditorId).toBe('DE98ZZZ09999999999')
    expect(loadConfig({ ...base, SEPA_CREDITOR_ID: ' de98 zzz09999999999 ' }).sepa.creditorId).toBe('DE98ZZZ09999999999')
    for (const bad of ['DE98', '98DE09999999999', 'DE98ZZ', 'DE98ZZZ0999-9999999', 'DE98ZZZ' + '0'.repeat(29)]) {
      expect(refused({ ...base, SEPA_CREDITOR_ID: bad }), bad).toEqual(['SEPA_CREDITOR_ID'])
    }
  })

  test('SEPA_MANDATE_PREFIX is restricted to A-Z0-9', () => {
    expect(refused({ ...base, SEPA_MANDATE_PREFIX: 'bsp-1' })).toEqual(['SEPA_MANDATE_PREFIX'])
  })

  test('SEPA_CREDITOR_IBAN and SEPA_CREDITOR_BIC are optional and validated', () => {
    expect(loadConfig(base).sepa).toMatchObject({ creditorIban: undefined, creditorBic: undefined })
    const ok = loadConfig({ ...base, SEPA_CREDITOR_IBAN: 'de89 3704 0044 0532 0130 00', SEPA_CREDITOR_BIC: ' cobadeff xxx ' }).sepa
    expect(ok).toMatchObject({ creditorIban: 'DE89370400440532013000', creditorBic: 'COBADEFFXXX' })
    expect(refused({ ...base, SEPA_CREDITOR_IBAN: 'DE89370400440532013001' })).toEqual(['SEPA_CREDITOR_IBAN'])
    expect(refused({ ...base, SEPA_CREDITOR_BIC: 'COBADEF' })).toEqual(['SEPA_CREDITOR_BIC'])
  })

  test('a refused IBAN is not repeated in the error', () => {
    try {
      loadConfig({ ...base, SEPA_CREDITOR_IBAN: 'DE89370400440532013001' })
      throw new Error('should have been refused')
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError)
      expect(String((err as ConfigError).message) + JSON.stringify((err as ConfigError).problems)).not.toContain('DE89370400440532013001')
    }
  })

  test('SEPA_PRENOTIFICATION_DAYS defaults to 14 and stays within 1..60', () => {
    expect(loadConfig(base).sepa.prenotificationDays).toBe(14)
    expect(loadConfig({ ...base, SEPA_PRENOTIFICATION_DAYS: '5' }).sepa.prenotificationDays).toBe(5)
    expect(loadConfig({ ...base, SEPA_PRENOTIFICATION_DAYS: '60' }).sepa.prenotificationDays).toBe(60)
    for (const bad of ['0', '61', '-1', '2.5', 'x']) {
      expect(refused({ ...base, SEPA_PRENOTIFICATION_DAYS: bad }), bad).toEqual(['SEPA_PRENOTIFICATION_DAYS'])
    }
  })

  test('the creditor address is optional, structured and needs a town', () => {
    expect(loadConfig(base).sepa.creditorAddress.country).toBe('DE')
    const full = { SEPA_CREDITOR_STREET: 'Musterstr.', SEPA_CREDITOR_BUILDING_NUMBER: '1a', SEPA_CREDITOR_POSTCODE: '80000', SEPA_CREDITOR_TOWN: 'Musterstadt', SEPA_CREDITOR_COUNTRY: 'at' }
    expect(loadConfig({ ...base, ...full }).sepa.creditorAddress).toEqual({ street: 'Musterstr.', buildingNumber: '1a', postcode: '80000', town: 'Musterstadt', country: 'AT' })
    expect(loadConfig({ ...base, SEPA_CREDITOR_TOWN: 'Musterstadt' }).sepa.creditorAddress.town).toBe('Musterstadt')
    expect(refused({ ...base, SEPA_CREDITOR_STREET: 'Musterstr.' })).toEqual(['SEPA_CREDITOR_TOWN'])
    expect(refused({ ...base, SEPA_CREDITOR_POSTCODE: '80000' })).toEqual(['SEPA_CREDITOR_TOWN'])
    for (const bad of ['D', 'DEU', '1A']) expect(refused({ ...base, SEPA_CREDITOR_TOWN: 'X', SEPA_CREDITOR_COUNTRY: bad }), bad).toEqual(['SEPA_CREDITOR_COUNTRY'])
  })

  test('the creditor account is not exposed as a public setting', async () => {
    const { publicSettings } = await import('../routes/publicSettings')
    expect(JSON.stringify(publicSettings())).not.toMatch(/iban|bic|prenotification/i)
  })

  test('the recovery link comes from PASSWORD_RECOVERY_URL, else from AUTHENTIK_URL, else none', () => {
    expect(loadConfig(base).auth.recoveryUrl).toBeUndefined()
    const a = { AUTHENTIK_URL: 'https://idp.example.org/', AUTHENTIK_TOKEN: 't' }
    expect(loadConfig({ ...base, ...a }).auth.recoveryUrl).toBe('https://idp.example.org/if/flow/default-recovery-flow/')
    expect(loadConfig({ ...base, ...a, PASSWORD_RECOVERY_URL: 'https://sso.example.org/r' }).auth.recoveryUrl).toBe('https://sso.example.org/r')
  })
})

describe('ORG_LOGO_PATH', () => {
  const dir = mkdtempSync(join(tmpdir(), 'applica-cfg-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const file = (name: string, content: Buffer): string => {
    const path = join(dir, name)
    writeFileSync(path, content)
    return path
  }

  test('unset: no logo', () => {
    expect(loadConfig(base).org.logo).toBeUndefined()
    expect(loadConfig({ ...base, ORG_LOGO_PATH: '' }).org.logo).toBeUndefined()
  })

  test('a PNG and a JPEG are accepted, typed by their magic bytes', () => {
    const png = file('a.png', syntheticPng())
    const jpg = file('b.bin', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0]))
    expect(loadConfig({ ...base, ORG_LOGO_PATH: png }).org.logo).toEqual({ path: png, type: 'image/png' })
    expect(loadConfig({ ...base, ORG_LOGO_PATH: jpg }).org.logo).toEqual({ path: jpg, type: 'image/jpeg' })
  })

  test('refused: missing, directory, other file type, larger than 1 MB', () => {
    const gif = file('c.png', Buffer.from('GIF89a-not-an-accepted-type'))
    const big = file('d.png', Buffer.concat([syntheticPng(), Buffer.alloc(1024 * 1024)]))
    for (const bad of [join(dir, 'missing.png'), dir, gif, big]) {
      expect(refused({ ...base, ORG_LOGO_PATH: bad }), bad).toEqual(['ORG_LOGO_PATH'])
    }
  })

  test('the problem text carries no file content', () => {
    try {
      loadConfig({ ...base, ORG_LOGO_PATH: join(dir, 'c.png') })
    } catch (err) {
      expect((err as Error).message).not.toContain('GIF89a')
    }
  })
})

describe('WELCOME_MAIL_LINKS', () => {
  test('unset or empty: no links', () => {
    expect(loadConfig(base).org.welcomeLinks).toEqual([])
    expect(loadConfig({ ...base, WELCOME_MAIL_LINKS: '' }).org.welcomeLinks).toEqual([])
  })

  test('Label|url entries separated by ;', () => {
    const c = loadConfig({ ...base, WELCOME_MAIL_LINKS: ' Wiki | https://wiki.example.org ; Chat|https://chat.example.org/x?a=1|2; ' })
    expect(c.org.welcomeLinks).toEqual([
      { label: 'Wiki', url: 'https://wiki.example.org' },
      { label: 'Chat', url: 'https://chat.example.org/x?a=1|2' },
    ])
  })

  test('refused: http, no label, no separator, not a URL, more than 10', () => {
    for (const bad of ['Wiki|http://wiki.example.org', '|https://wiki.example.org', 'https://wiki.example.org', 'Wiki|not a url', 'Wiki|javascript:alert(1)']) {
      expect(refused({ ...base, WELCOME_MAIL_LINKS: bad }), bad).toEqual(['WELCOME_MAIL_LINKS'])
    }
    const eleven = Array.from({ length: 11 }, (_, i) => `L${i}|https://e${i}.example.org`)
    expect(refused({ ...base, WELCOME_MAIL_LINKS: eleven.join(';') })).toEqual(['WELCOME_MAIL_LINKS'])
    expect(refused({ ...base, WELCOME_MAIL_LINKS: eleven.slice(0, 10).join(';') })).toEqual([])
  })
})

describe('account deletion', () => {
  const enforce = {
    ...base,
    ACCOUNT_DELETE_MODE: 'enforce',
    ACCOUNT_DELETE_AFTER_DAYS: '180',
    LDAP_MEMBER_GROUP_DN: 'cn=m,dc=example,dc=org',
    LDAP_BOARD_DN: 'cn=b,dc=example,dc=org',
    AUTHENTIK_URL: 'https://idp.example.org',
    AUTHENTIK_TOKEN: 'not-a-real-token',
  }

  test('enforce needs the board group', () => {
    expect(refused(enforce)).toEqual([])
    expect(refused({ ...enforce, LDAP_BOARD_DN: undefined })).toEqual(['LDAP_BOARD_DN'])
  })

  test.each([
    ['ACCOUNT_DELETE_AFTER_DAYS', '89', '90'],
    ['ACCOUNT_DELETE_MIN_LOCKED_DAYS', '13', '14'],
    ['ACCOUNT_DELETE_MAX_PER_RUN', '26', '25'],
  ])('%s is bounded', (name, outside, edge) => {
    expect(refused({ ...enforce, [name]: outside })).toEqual([name])
    expect(refused({ ...enforce, [name]: edge })).toEqual([])
  })
})
