// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'
import { statSync, openSync, readSync, closeSync } from 'node:fs'
import { isValidBIC, isValidIBAN } from 'ibantools'
import { jwtSecretProblem } from './common/jwt'
import { publishedSecrets } from './common/publishedSecrets'
import { normalizeDn } from './common/dn'
import { managedGroupProblems, parseManagedGroups } from './common/managedGroups'

/**
 * The backend's whole environment, read and validated in one place.
 *
 * - `loadConfig(env)` is pure: it returns the typed config or throws a
 *   `ConfigError` that names the offending variables, never their values.
 * - `getConfig()` parses `process.env` on first use and caches the result.
 *   Every other module reads its settings from here, never from process.env.
 * - `initConfig()` is for startup: it logs the problems and exits non-zero.
 * - `resetConfig()` drops the cache; tests call it after changing process.env.
 *
 * Defaults are the ones the scattered reads had before; booleans accept only
 * true/false. An empty value counts as unset, as `VAR=` in a compose file does.
 * Variables whose invalid values used to fall back silently now fail here.
 */

export type ConfigProblem = { name: string; message: string }

export class ConfigError extends Error {
  constructor(readonly problems: ConfigProblem[]) {
    super(`Invalid configuration: ${problems.map((p) => `${p.name} ${p.message}`).join('; ')}`)
  }
}

const required = z.string({ error: 'is required' })
const optional = z.string().optional()
const optionalTrimmed = z.string().optional().transform((v) => v?.trim() || undefined)

/** Whole number >= min; unset gives the default. `zeroIsDefault` keeps the old `Number(x) || default` for 0 */
const int = (min: number, fallback: number, opts: { zeroIsDefault?: boolean } = {}) =>
  optionalInt(min, opts).transform((v) => v ?? fallback)

function optionalInt(min: number, opts: { zeroIsDefault?: boolean } = {}) {
  return z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined
      const n = Number(v)
      if (!Number.isInteger(n)) {
        ctx.addIssue({ code: 'custom', message: 'must be a whole number' })
        return z.NEVER
      }
      if (n === 0 && opts.zeroIsDefault) return undefined
      if (n < min) {
        ctx.addIssue({ code: 'custom', message: `must be at least ${min}` })
        return z.NEVER
      }
      return n
    })
}

/** Optional whole number that is off when unset or 0 (retention periods) */
const offOrPositive = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined) return null
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0) {
      ctx.addIssue({ code: 'custom', message: 'must be a number greater than 0 (or unset to turn it off)' })
      return z.NEVER
    }
    return n > 0 ? n : null
  })

const oneOf = <T extends string>(values: readonly [T, ...T[]], fallback: T) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return fallback
      const value = v.trim().toLowerCase()
      if (!(values as readonly string[]).includes(value)) {
        ctx.addIssue({ code: 'custom', message: `must be one of ${values.join(', ')}` })
        return z.NEVER
      }
      return value as T
    })

// Booleans are `true` or `false` (blanks and case ignored); anything else is refused
const flag = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return fallback
      const value = v.trim().toLowerCase()
      if (value === 'true') return true
      if (value === 'false') return false
      ctx.addIssue({ code: 'custom', message: 'must be true or false' })
      return z.NEVER
    })

const withDefault = (fallback: string) => z.string().optional().transform((v) => v ?? fallback)

const url = <T extends string | undefined>(schema: z.ZodType<T>, schemes?: string[]) =>
  schema.superRefine((v, ctx) => {
    if (v === undefined) return
    try {
      const parsed = new URL(v)
      if (schemes && !schemes.includes(parsed.protocol)) {
        ctx.addIssue({ code: 'custom', message: `must start with ${schemes.map((s) => `${s}//`).join(' or ')}` })
      }
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be a URL' })
    }
  })

const origins = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const list = (v ?? 'http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean)
    if (list.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'needs at least one origin' })
      return z.NEVER
    }
    for (const origin of list) {
      try {
        new URL(origin)
      } catch {
        ctx.addIssue({ code: 'custom', message: 'has an entry that is not a URL' })
        return z.NEVER
      }
    }
    return list
  })

const lines = (v: string | undefined): string | undefined => v?.replace(/\\n/g, '\n').trim() || undefined

export type WelcomeLink = { label: string; url: string }
const MAX_WELCOME_LINKS = 10

/** `Label|https://url;Label|https://url`: https only, at most 10 entries */
function welcomeLinks(v: string | undefined, ctx: z.RefinementCtx): WelcomeLink[] {
  const entries = (v ?? '').split(';').map((e) => e.trim()).filter(Boolean)
  if (entries.length > MAX_WELCOME_LINKS) {
    ctx.addIssue({ code: 'custom', message: `has more than ${MAX_WELCOME_LINKS} entries` })
    return z.NEVER
  }
  const links: WelcomeLink[] = []
  for (const entry of entries) {
    const at = entry.indexOf('|')
    const label = at > 0 ? entry.slice(0, at).trim() : ''
    const target = at > 0 ? entry.slice(at + 1).trim() : ''
    let valid = label !== ''
    try {
      valid &&= new URL(target).protocol === 'https:'
    } catch {
      valid = false
    }
    if (!valid) {
      ctx.addIssue({ code: 'custom', message: 'entries must look like "Label|https://url", separated by ";"' })
      return z.NEVER
    }
    links.push({ label, url: target })
  }
  return links
}

export const MAX_LOGO_BYTES = 1024 * 1024
export type LogoType = 'image/png' | 'image/jpeg'

/** The logo file's type by magic bytes, or why it cannot be used (no values of the file in the text) */
export function inspectLogo(path: string): { type: LogoType } | { problem: string } {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return { problem: 'is not a file' }
    if (stat.size > MAX_LOGO_BYTES) return { problem: `is larger than ${MAX_LOGO_BYTES / 1024 / 1024} MB` }
    const head = Buffer.alloc(8)
    const fd = openSync(path, 'r')
    try {
      readSync(fd, head, 0, 8, 0)
    } finally {
      closeSync(fd)
    }
    if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'image/png' }
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { type: 'image/jpeg' }
    return { problem: 'is neither a PNG nor a JPEG file' }
  } catch {
    return { problem: 'does not exist or is not readable' }
  }
}

const schema = z.object({
  NODE_ENV: optional,
  DATABASE_URL: required,

  LDAP_URL: url(required, ['ldap:', 'ldaps:']),
  LDAP_BASE_DN: required,
  LDAP_ADMIN_DN: optional,
  LDAP_ADMIN_PASSWORD: required,
  LDAP_LEADER_DN: required,
  LDAP_BOARD_DN: optional,
  LDAP_MEMBER_GROUP_DN: optional,
  LDAP_MEMBER_GROUP_KEEP_UIDS: optional,
  LDAP_PEOPLE_OU: withDefault('ou=people'),
  LDAP_DEFAULT_GROUPS: optional,
  LDAP_MEMBER_LIST_GROUPS: optional,
  INSTRUCTION_CONFIRMER_GROUPS: optional,
  LDAP_PROTECTED_GROUPS: optional,
  LDAP_MANAGED_GROUPS: optional,
  LDAP_OP_TIMEOUT: int(1, 5_000, { zeroIsDefault: true }),
  LDAP_START_TLS: flag(false),

  SMTP_HOST: required,
  SMTP_PORT: z.string({ error: 'is required' }).transform((v, ctx) => {
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1 || n > 65_535) {
      ctx.addIssue({ code: 'custom', message: 'must be a port number (1-65535)' })
      return z.NEVER
    }
    return n
  }),
  SMTP_USER: optional,
  SMTP_PASS: optional,
  SMTP_FROM_NAME: required,
  SMTP_FROM_EMAIL: required,
  SMTP_REPLY_TO: required,
  SMTP_BOARD_EMAIL: optional,
  SMTP_TIMEOUT_MS: optionalInt(1, { zeroIsDefault: true }),

  FRONTEND_ORIGIN: origins,
  PUBLIC_API_BASE_URL: z.string().optional().transform((v) => (v ?? 'http://localhost:8080/api').trim().replace(/\/$/, '')),
  ALLOW_NO_ORIGIN: flag(true),
  COOKIE_DOMAIN: optional,
  TRUST_PROXY: flag(false),
  RATE_LIMIT_TRUSTED_NETWORKS: withDefault(''),
  JWT_SECRET: optional,
  DATA_ENCRYPTION_KEY: optional,
  // For the test stack, which runs the production image with the values of .env.test
  ALLOW_PUBLISHED_SECRETS: flag(false),

  RATE_LIMIT_WINDOW_MS: int(1, 60_000),
  RATE_LIMIT_MAX: int(1, 60),
  LOGIN_RATE_LIMIT: int(1, 10),
  LOGIN_ACCOUNT_FAILURE_LIMIT: int(1, 10),
  APPLICATION_RATE_LIMIT: int(1, 5),
  APPLICATION_TOTAL_RATE_LIMIT: int(0, 60),
  APPLICATION_CONFIRM_RATE_LIMIT: int(1, 20),
  CAPTCHA_CHALLENGE_RATE_LIMIT: int(1, 60),

  AUTH_MODE: oneOf(['ldap', 'oidc', 'both'], 'ldap'),
  OIDC_ISSUER: url(optional, ['https:', 'http:']),
  OIDC_CLIENT_ID: optional,
  OIDC_CLIENT_SECRET: optional,
  OIDC_REDIRECT_URI: optional,
  OIDC_SCOPE: withDefault('openid profile email'),
  OIDC_USERNAME_CLAIM: withDefault('preferred_username'),
  OIDC_ALLOW_INSECURE: flag(false),
  OIDC_BUTTON_LABEL: optionalTrimmed,
  MEMBER_SELF_SERVICE: flag(false),
  MEMBER_REQUIRE_MFA: flag(false),

  CAPTCHA_PROVIDER: oneOf(['none', 'altcha', 'turnstile'], 'none'),
  CAPTCHA_HMAC_KEY: optional,
  CAPTCHA_ALTCHA_COST: int(1, 2_000),
  TURNSTILE_SITE_KEY: optional,
  TURNSTILE_SECRET_KEY: optional,

  DUNNING_BANK_DETAILS: z.string().optional().transform(lines),
  DUNNING_FOOTER: z.string().optional().transform((v) => lines(v) ?? ''),
  DUNNING_FROM_EMAIL: optional,
  DUNNING_SEMESTER_FEE_CENTS: int(0, 1500),

  APPLICATION_UNCONFIRMED_DAYS: int(1, 14, { zeroIsDefault: true }),
  APPLICATION_REJECTED_DAYS: int(1, 180, { zeroIsDefault: true }),
  RETENTION_MEMBER_MINIMISE_MONTHS: offOrPositive,
  RETENTION_MEMBER_DELETE_YEARS: offOrPositive,
  RETENTION_DRY_RUN: flag(false),
  AUDIT_LOG_RETENTION_MONTHS: int(1, 24),
  ACCOUNT_LIFECYCLE_MODE: oneOf(['off', 'report', 'enforce'], 'off'),
  ACCOUNT_LIFECYCLE_GRACE_DAYS: int(0, 30),
  ACCOUNT_LIFECYCLE_DORMANT_MONTHS: int(1, 12),
  ACCOUNT_DELETE_MODE: oneOf(['off', 'report', 'enforce'], 'off'),
  ACCOUNT_DELETE_AFTER_DAYS: optionalInt(90),
  ACCOUNT_DELETE_MIN_LOCKED_DAYS: int(14, 30),
  ACCOUNT_DELETE_MAX_PER_RUN: int(1, 5).pipe(z.number().max(25, 'must be at most 25')),

  LEGAL_TEXTS_DIR: optionalTrimmed,

  AUTHENTIK_URL: optionalTrimmed.transform((v) => v?.replace(/\/+$/, '') || undefined),
  AUTHENTIK_TOKEN: optionalTrimmed,
  AUTHENTIK_DELETE_USERS: flag(false),
  AUTHENTIK_PROTECTED_GROUPS: optional,
  SLACK_BOT_TOKEN: optionalTrimmed,
  SLACK_SYNC_INTERVAL_MS: int(60_000, 24 * 60 * 60 * 1000),
  PASSWORD_RECOVERY_URL: optionalTrimmed,

  ORG_NAME: optionalTrimmed,
  ORG_SHORT_NAME: optionalTrimmed,
  ORG_ADDRESS: optionalTrimmed,
  ORG_LOGO_PATH: optionalTrimmed,
  WELCOME_MAIL_LINKS: z.string().optional().transform(welcomeLinks),
  ORG_MAIL_DOMAIN: optionalTrimmed.transform((v) => v?.replace(/^@/, '').toLowerCase()),
  SEPA_CREDITOR_ID: optionalTrimmed.transform((v) => v?.replace(/\s+/g, '').toUpperCase()),
  SEPA_CREDITOR_NAME: optionalTrimmed,
  SEPA_MANDATE_PREFIX: optionalTrimmed,
  SEPA_CREDITOR_IBAN: optionalTrimmed.transform((v) => v?.replace(/\s+/g, '').toUpperCase()),
  SEPA_CREDITOR_BIC: optionalTrimmed.transform((v) => v?.replace(/\s+/g, '').toUpperCase()),
  SEPA_PRENOTIFICATION_DAYS: int(1, 14),
  SEPA_CREDITOR_STREET: optionalTrimmed,
  SEPA_CREDITOR_BUILDING_NUMBER: optionalTrimmed,
  SEPA_CREDITOR_POSTCODE: optionalTrimmed,
  SEPA_CREDITOR_TOWN: optionalTrimmed,
  SEPA_CREDITOR_COUNTRY: optionalTrimmed.transform((v) => v?.toUpperCase()),
  APP_NAME: optionalTrimmed,
  STATUTES_URL: optionalTrimmed,
})

/** SEPA creditor identifier: country code, check digits, business code, national part */
export const CREDITOR_ID_PATTERN = /^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{1,28}$/

/** Mandate reference prefix derived from the short name: upper case, A-Z and 0-9 only */
export function deriveMandatePrefix(shortName: string): string {
  return shortName.toUpperCase().replace(/[^A-Z0-9]/g, '') || 'MANDATE'
}

const DEV_ORG_NAME = 'Musterverein e.V.'

type Env = Record<string, string | undefined>
type Parsed = z.infer<typeof schema>

/** The names the backend reads, as written in docs/4-configuration.md */
function pick(env: Env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const name of Object.keys(schema.shape)) {
    const value = env[name]
    out[name] = value === '' ? undefined : value
  }
  return out
}

function build(v: Parsed, isProduction: boolean) {
  const orgName = v.ORG_NAME ?? DEV_ORG_NAME
  const orgShortName = v.ORG_SHORT_NAME ?? orgName
  const logoCheck = v.ORG_LOGO_PATH ? inspectLogo(v.ORG_LOGO_PATH) : undefined
  const logo = logoCheck && 'type' in logoCheck ? logoCheck : undefined
  const oidcOn = v.AUTH_MODE !== 'ldap'
  const authentik = v.AUTHENTIK_URL && v.AUTHENTIK_TOKEN ? { baseUrl: v.AUTHENTIK_URL, token: v.AUTHENTIK_TOKEN } : null
  const hmacKey = v.CAPTCHA_HMAC_KEY

  return {
    isProduction,
    /** The club this instance runs for; shown in mails, PDFs and (via /api/public/settings) the portal */
    org: {
      appName: v.APP_NAME ?? 'Applica',
      name: orgName,
      shortName: orgShortName,
      address: v.ORG_ADDRESS,
      mailDomain: v.ORG_MAIL_DOMAIN,
      statutesUrl: v.STATUTES_URL,
      /** Validated at startup (crossChecks); undefined = no logo */
      logo: logo ? { path: v.ORG_LOGO_PATH as string, type: logo.type } : undefined,
      welcomeLinks: v.WELCOME_MAIL_LINKS,
    },
    sepa: {
      creditorId: v.SEPA_CREDITOR_ID,
      creditorName: v.SEPA_CREDITOR_NAME ?? orgName,
      mandatePrefix: v.SEPA_MANDATE_PREFIX ?? deriveMandatePrefix(orgShortName),
      /** The club's own account for collected fees; never logged */
      creditorIban: v.SEPA_CREDITOR_IBAN,
      creditorBic: v.SEPA_CREDITOR_BIC,
      /** Days between the pre-notification and the due date */
      prenotificationDays: v.SEPA_PRENOTIFICATION_DAYS,
      /** Structured postal address of the creditor (pain.008); town is always set when any part is */
      creditorAddress: {
        street: v.SEPA_CREDITOR_STREET,
        buildingNumber: v.SEPA_CREDITOR_BUILDING_NUMBER,
        postcode: v.SEPA_CREDITOR_POSTCODE,
        town: v.SEPA_CREDITOR_TOWN,
        country: v.SEPA_CREDITOR_COUNTRY ?? 'DE',
      },
    },
    databaseUrl: v.DATABASE_URL,
    ldap: {
      url: v.LDAP_URL,
      baseDn: v.LDAP_BASE_DN,
      adminDn: v.LDAP_ADMIN_DN ?? `cn=admin,${v.LDAP_BASE_DN}`,
      adminPassword: v.LDAP_ADMIN_PASSWORD,
      fieldLeaderDn: v.LDAP_LEADER_DN,
      boardDn: v.LDAP_BOARD_DN ?? '',
      memberDn: v.LDAP_MEMBER_GROUP_DN ?? '',
      memberGroupKeepUids: (v.LDAP_MEMBER_GROUP_KEEP_UIDS ?? '').split(';').map((u) => u.trim().toLowerCase()).filter((u) => u.length > 0),
      peopleOu: v.LDAP_PEOPLE_OU,
      defaultGroups: (v.LDAP_DEFAULT_GROUPS ?? '').split(';').map((g) => g.trim()).filter((g) => g.length > 0),
      memberListGroups: (v.LDAP_MEMBER_LIST_GROUPS ?? '').split(';').map((g) => g.trim()).filter((g) => g.length > 0),
      instructionConfirmerGroups: (v.INSTRUCTION_CONFIRMER_GROUPS ?? '').split(';').map((g) => g.trim()).filter((g) => g.length > 0),
      protectedGroups: (v.LDAP_PROTECTED_GROUPS ?? '').split(';').map((g) => g.trim()).filter((g) => g.length > 0),
      managedGroups: parseManagedGroups(v.LDAP_MANAGED_GROUPS),
      opTimeout: v.LDAP_OP_TIMEOUT,
      startTls: v.LDAP_START_TLS,
    },
    smtp: {
      host: v.SMTP_HOST,
      port: v.SMTP_PORT,
      secure: v.SMTP_PORT === 465,
      user: v.SMTP_USER,
      pass: v.SMTP_PASS,
      fromName: v.SMTP_FROM_NAME,
      fromEmail: v.SMTP_FROM_EMAIL,
      replyTo: v.SMTP_REPLY_TO,
      /** Where application notifications go; falls back to the reply address */
      boardEmail: v.SMTP_BOARD_EMAIL ?? v.SMTP_REPLY_TO,
      timeoutMs: v.SMTP_TIMEOUT_MS,
    },
    http: {
      /** All allowed CORS origins */
      frontendOrigins: v.FRONTEND_ORIGIN,
      /** The portal's public address (first origin, no trailing slash), for links and redirects */
      frontendUrl: (v.FRONTEND_ORIGIN[0] as string).replace(/\/$/, ''),
      publicApiBaseUrl: v.PUBLIC_API_BASE_URL,
      allowNoOrigin: v.ALLOW_NO_ORIGIN,
      cookieDomain: v.COOKIE_DOMAIN,
      trustProxy: v.TRUST_PROXY,
      trustedNetworks: v.RATE_LIMIT_TRUSTED_NETWORKS,
    },
    jwtSecret: v.JWT_SECRET,
    dataEncryptionKey: v.DATA_ENCRYPTION_KEY,
    rateLimit: {
      windowMs: v.RATE_LIMIT_WINDOW_MS,
      max: v.RATE_LIMIT_MAX,
      login: v.LOGIN_RATE_LIMIT,
      loginAccountFailures: v.LOGIN_ACCOUNT_FAILURE_LIMIT,
      application: v.APPLICATION_RATE_LIMIT,
      applicationTotal: v.APPLICATION_TOTAL_RATE_LIMIT,
      applicationConfirm: v.APPLICATION_CONFIRM_RATE_LIMIT,
      captchaChallenge: v.CAPTCHA_CHALLENGE_RATE_LIMIT,
    },
    auth: {
      mode: v.AUTH_MODE,
      /** Set when AUTH_MODE is oidc or both */
      oidc: oidcOn
        ? {
            issuer: v.OIDC_ISSUER as string,
            clientId: v.OIDC_CLIENT_ID as string,
            clientSecret: v.OIDC_CLIENT_SECRET as string,
            redirectUri: v.OIDC_REDIRECT_URI as string,
            scope: v.OIDC_SCOPE,
            usernameClaim: v.OIDC_USERNAME_CLAIM,
            allowInsecure: v.OIDC_ALLOW_INSECURE,
            /** Text of the SSO button; unset shows the translated default */
            buttonLabel: v.OIDC_BUTTON_LABEL,
          }
        : null,
      /** Where the welcome mail sends new users to set a password; none when neither is configured */
      recoveryUrl: v.PASSWORD_RECOVERY_URL ?? (v.AUTHENTIK_URL ? `${v.AUTHENTIK_URL}/if/flow/default-recovery-flow/` : undefined),
      memberSelfService: v.MEMBER_SELF_SERVICE,
      memberRequireMfa: v.MEMBER_REQUIRE_MFA,
    },
    captcha: {
      provider: v.CAPTCHA_PROVIDER,
      /** Explicit key only; the DATA_ENCRYPTION_KEY fallback is derived in common/captcha.ts */
      hmacKey,
      altchaCost: v.CAPTCHA_ALTCHA_COST,
      turnstileSiteKey: v.TURNSTILE_SITE_KEY,
      turnstileSecretKey: v.TURNSTILE_SECRET_KEY,
    },
    dunning: {
      bankDetails: v.DUNNING_BANK_DETAILS,
      footer: v.DUNNING_FOOTER,
      fromEmail: v.DUNNING_FROM_EMAIL,
      semesterFeeCents: v.DUNNING_SEMESTER_FEE_CENTS,
    },
    accountLifecycle: {
      mode: v.ACCOUNT_LIFECYCLE_MODE,
      graceDays: v.ACCOUNT_LIFECYCLE_GRACE_DAYS,
      dormantMonths: v.ACCOUNT_LIFECYCLE_DORMANT_MONTHS,
    },
    accountDeletion: {
      mode: v.ACCOUNT_DELETE_MODE,
      afterDays: v.ACCOUNT_DELETE_AFTER_DAYS ?? null,
      minLockedDays: v.ACCOUNT_DELETE_MIN_LOCKED_DAYS,
      maxPerRun: v.ACCOUNT_DELETE_MAX_PER_RUN,
    },
    retention: {
      applicationUnconfirmedDays: v.APPLICATION_UNCONFIRMED_DAYS,
      applicationRejectedDays: v.APPLICATION_REJECTED_DAYS,
      auditLogMonths: v.AUDIT_LOG_RETENTION_MONTHS,
      member: {
        minimiseMonths: v.RETENTION_MEMBER_MINIMISE_MONTHS,
        deleteYears: v.RETENTION_MEMBER_DELETE_YEARS,
        dryRun: v.RETENTION_DRY_RUN,
      },
    },
    /** Directory with the club's declaration texts; undefined = built-in samples (common/declarations.ts) */
    legalTextsDir: v.LEGAL_TEXTS_DIR,
    authentik: {
      connection: authentik,
      deleteUsers: v.AUTHENTIK_DELETE_USERS && authentik !== null,
      protectedGroups: (v.AUTHENTIK_PROTECTED_GROUPS ?? '').split(';').map((g) => g.trim()).filter((g) => g.length > 0),
    },
    /** Read-only member list of the Slack workspace (services/slackReport.ts); null = feature off */
    slack: v.SLACK_BOT_TOKEN ? { token: v.SLACK_BOT_TOKEN, syncIntervalMs: v.SLACK_SYNC_INTERVAL_MS } : null,
  }
}

export type Config = Readonly<ReturnType<typeof build>>

/** Rules that span several variables; they only run once every variable is valid on its own */
function crossChecks(v: Parsed, isProduction: boolean, problems: ConfigProblem[], warnings: string[]): void {
  const need = (name: string, value: unknown, why: string): void => {
    if (!value) problems.push({ name, message: `is required ${why}` })
  }

  // Production stops on what development only warns about
  const strict = (name: string, message: string): void => {
    if (isProduction) problems.push({ name, message })
    else warnings.push(`${name} ${message}`)
  }

  if (!v.JWT_SECRET) strict('JWT_SECRET', 'is not set; protected routes reject requests')
  else {
    const problem = jwtSecretProblem(v.JWT_SECRET)
    if (problem) strict('JWT_SECRET', 'is shorter than 32 bytes (openssl rand -base64 48)')
  }

  if (isProduction && !v.ALLOW_PUBLISHED_SECRETS) {
    // The data key cannot be changed once data is stored: src/index.ts logs it
    for (const name of publishedSecrets(v).filter((n) => n !== 'DATA_ENCRYPTION_KEY')) {
      problems.push({ name, message: 'is a value published in the repository; set your own' })
    }
  }

  if (!v.DATA_ENCRYPTION_KEY) strict('DATA_ENCRYPTION_KEY', 'is not set; membership applications will fail')
  else if (Buffer.from(v.DATA_ENCRYPTION_KEY, 'base64').length !== 32) {
    strict('DATA_ENCRYPTION_KEY', 'must be 32 bytes, base64 encoded (openssl rand -base64 32)')
  }

  if (!v.LEGAL_TEXTS_DIR) {
    if (isProduction) problems.push({ name: 'LEGAL_TEXTS_DIR', message: 'is required in production: the built-in texts are samples and not legally binding (docs/6-membership-application.md)' })
    else warnings.push('LEGAL_TEXTS_DIR is not set; the form shows the sample texts of "Musterverein e.V."')
  }

  if (v.AUTH_MODE !== 'ldap') {
    const why = `with AUTH_MODE=${v.AUTH_MODE}`
    need('OIDC_ISSUER', v.OIDC_ISSUER, why)
    need('OIDC_CLIENT_ID', v.OIDC_CLIENT_ID, why)
    need('OIDC_CLIENT_SECRET', v.OIDC_CLIENT_SECRET, why)
    need('OIDC_REDIRECT_URI', v.OIDC_REDIRECT_URI, why)
  }

  if (v.MEMBER_SELF_SERVICE) {
    need('LDAP_MEMBER_GROUP_DN', v.LDAP_MEMBER_GROUP_DN, 'with MEMBER_SELF_SERVICE=true')
    if (v.AUTH_MODE === 'ldap') warnings.push('MEMBER_SELF_SERVICE=true has no use without AUTH_MODE=oidc or both: members log in through SSO only')
  }

  for (const dn of (v.INSTRUCTION_CONFIRMER_GROUPS ?? '').split(';').map((g) => g.trim()).filter(Boolean)) {
    if (!/^[A-Za-z][\w-]*=.+/.test(dn)) {
      problems.push({ name: 'INSTRUCTION_CONFIRMER_GROUPS', message: 'must be semicolon-separated group DNs (cn=...,dc=...)' })
      break
    }
  }

  if (v.SMTP_USER) need('SMTP_PASS', v.SMTP_PASS, 'when SMTP_USER is set')

  if (isProduction) need('ORG_NAME', v.ORG_NAME, 'in production (full legal name of the club, e.g. "Musterverein e.V.")')
  if (v.ORG_LOGO_PATH) {
    const check = inspectLogo(v.ORG_LOGO_PATH)
    if ('problem' in check) problems.push({ name: 'ORG_LOGO_PATH', message: `${check.problem} (PNG or JPEG, at most 1 MB)` })
  }
  if (v.SEPA_CREDITOR_ID && !CREDITOR_ID_PATTERN.test(v.SEPA_CREDITOR_ID)) {
    problems.push({ name: 'SEPA_CREDITOR_ID', message: 'is not a valid SEPA creditor identifier (e.g. DE98ZZZ09999999999)' })
  }
  if (v.SEPA_MANDATE_PREFIX && !/^[A-Z0-9]{1,20}$/.test(v.SEPA_MANDATE_PREFIX)) {
    problems.push({ name: 'SEPA_MANDATE_PREFIX', message: 'must be 1-20 characters, A-Z and 0-9 only' })
  }

  // Messages never repeat the value
  if (v.SEPA_CREDITOR_IBAN && !isValidIBAN(v.SEPA_CREDITOR_IBAN)) {
    problems.push({ name: 'SEPA_CREDITOR_IBAN', message: 'is not a valid IBAN' })
  }
  if (v.SEPA_CREDITOR_BIC && !isValidBIC(v.SEPA_CREDITOR_BIC)) {
    problems.push({ name: 'SEPA_CREDITOR_BIC', message: 'is not a valid BIC (8 or 11 characters)' })
  }
  if (v.SEPA_CREDITOR_COUNTRY && !/^[A-Z]{2}$/.test(v.SEPA_CREDITOR_COUNTRY)) {
    problems.push({ name: 'SEPA_CREDITOR_COUNTRY', message: 'must be a 2-letter ISO 3166 country code (e.g. DE)' })
  }
  if (!v.SEPA_CREDITOR_TOWN && (v.SEPA_CREDITOR_STREET || v.SEPA_CREDITOR_BUILDING_NUMBER || v.SEPA_CREDITOR_POSTCODE)) {
    problems.push({ name: 'SEPA_CREDITOR_TOWN', message: 'is required when part of the creditor address is set' })
  }
  if (v.SEPA_PRENOTIFICATION_DAYS > 60) {
    problems.push({ name: 'SEPA_PRENOTIFICATION_DAYS', message: 'must be at most 60' })
  }

  if (Boolean(v.AUTHENTIK_URL) !== Boolean(v.AUTHENTIK_TOKEN)) {
    problems.push({ name: v.AUTHENTIK_URL ? 'AUTHENTIK_TOKEN' : 'AUTHENTIK_URL', message: 'is required together with AUTHENTIK_URL / AUTHENTIK_TOKEN' })
  }
  if (v.AUTHENTIK_DELETE_USERS && !(v.AUTHENTIK_URL && v.AUTHENTIK_TOKEN)) {
    problems.push({ name: 'AUTHENTIK_DELETE_USERS', message: 'needs AUTHENTIK_URL and AUTHENTIK_TOKEN' })
  }

  // Admin accounts: a protected group that Applica writes itself would lock the job out of every account
  const protectedDns = (v.LDAP_PROTECTED_GROUPS ?? '').split(';').map((g) => normalizeDn(g)).filter((g) => g.length > 0)
  const writtenDns = [v.LDAP_MEMBER_GROUP_DN, ...(v.LDAP_DEFAULT_GROUPS ?? '').split(';'), ...(v.LDAP_MEMBER_LIST_GROUPS ?? '').split(';')]
    .map((g) => normalizeDn(g ?? ''))
    .filter((g) => g.length > 0)
  if (writtenDns.some((g) => protectedDns.includes(g))) {
    problems.push({ name: 'LDAP_PROTECTED_GROUPS', message: 'must not contain the member, default or list groups' })
  }
  if (v.AUTHENTIK_PROTECTED_GROUPS && !(v.AUTHENTIK_URL && v.AUTHENTIK_TOKEN)) {
    problems.push({ name: 'AUTHENTIK_PROTECTED_GROUPS', message: 'needs AUTHENTIK_URL and AUTHENTIK_TOKEN' })
  }
  if (isProduction && !v.LDAP_PROTECTED_GROUPS) warnings.push('LDAP_PROTECTED_GROUPS is empty: admin accounts are not protected from changes')

  problems.push(...managedGroupProblems(v).map((message) => ({ name: 'LDAP_MANAGED_GROUPS', message })))

  // Deleting accounts: only with a decided window, a member group to check the lock against, and authentik
  if (v.ACCOUNT_DELETE_MODE === 'enforce') {
    const why = 'with ACCOUNT_DELETE_MODE=enforce'
    need('ACCOUNT_DELETE_AFTER_DAYS', v.ACCOUNT_DELETE_AFTER_DAYS, why)
    need('LDAP_MEMBER_GROUP_DN', v.LDAP_MEMBER_GROUP_DN, why)
    need('LDAP_BOARD_DN', v.LDAP_BOARD_DN, why)
    need('AUTHENTIK_URL', v.AUTHENTIK_URL, why)
    if (v.ACCOUNT_DELETE_AFTER_DAYS !== undefined && v.ACCOUNT_DELETE_AFTER_DAYS <= v.ACCOUNT_LIFECYCLE_GRACE_DAYS) {
      problems.push({ name: 'ACCOUNT_DELETE_AFTER_DAYS', message: 'must be longer than ACCOUNT_LIFECYCLE_GRACE_DAYS' })
    }
  }

  if (v.SLACK_BOT_TOKEN && !v.SLACK_BOT_TOKEN.startsWith('xoxb-')) {
    problems.push({ name: 'SLACK_BOT_TOKEN', message: 'must be a bot token (xoxb-...)' })
  }

  if (v.CAPTCHA_PROVIDER === 'altcha' && !v.CAPTCHA_HMAC_KEY && !v.DATA_ENCRYPTION_KEY) {
    problems.push({ name: 'CAPTCHA_HMAC_KEY', message: 'is required with CAPTCHA_PROVIDER=altcha (or set DATA_ENCRYPTION_KEY)' })
  }
  if (v.CAPTCHA_PROVIDER === 'turnstile') {
    need('TURNSTILE_SITE_KEY', v.TURNSTILE_SITE_KEY, 'with CAPTCHA_PROVIDER=turnstile')
    need('TURNSTILE_SECRET_KEY', v.TURNSTILE_SECRET_KEY, 'with CAPTCHA_PROVIDER=turnstile')
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

export type LoadedConfig = { config: Config; warnings: string[] }

/** Validates `env`; throws ConfigError (names and problems, no values) */
export function loadConfigWithWarnings(env: Env): LoadedConfig {
  const parsed = schema.safeParse(pick(env))

  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => ({ name: String(issue.path[0] ?? 'config'), message: issue.message }))
    )
  }

  const isProduction = parsed.data.NODE_ENV === 'production'
  const problems: ConfigProblem[] = []
  const warnings: string[] = []
  crossChecks(parsed.data, isProduction, problems, warnings)
  if (problems.length > 0) throw new ConfigError(problems)

  return { config: deepFreeze(build(parsed.data, isProduction)), warnings }
}

export const loadConfig = (env: Env): Config => loadConfigWithWarnings(env).config

let cached: LoadedConfig | null = null

/** The configuration of this process, parsed from process.env on first use */
export function getConfig(): Config {
  cached ??= loadConfigWithWarnings(process.env)
  return cached.config
}

/** Forget the cached configuration; the next getConfig() reads process.env again (tests) */
export function resetConfig(): void {
  cached = null
}

/**
 * Startup check: logs every problem by variable name and exits with 1.
 * Returns the warnings of a valid configuration for the caller to log.
 */
export function initConfig(): string[] {
  try {
    cached = loadConfigWithWarnings(process.env)
    return cached.warnings
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err
    // Plain JSON line: the logger itself needs no configuration, but stay independent of it
    for (const p of err.problems) {
      console.error(JSON.stringify({ timestamp: new Date().toISOString(), level: 'error', message: `Configuration error: ${p.name} ${p.message}` }))
    }
    process.exit(1)
  }
}
