import { z } from 'zod'
import { jwtSecretProblem } from './common/jwt'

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
  LDAP_PEOPLE_OU: withDefault('ou=people'),
  LDAP_DEFAULT_GROUPS: optional,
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

  RATE_LIMIT_WINDOW_MS: int(1, 60_000),
  RATE_LIMIT_MAX: int(1, 60),
  LOGIN_RATE_LIMIT: int(1, 10),
  APPLICATION_RATE_LIMIT: int(1, 5),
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

  LEGAL_TEXTS_DIR: optionalTrimmed,

  AUTHENTIK_URL: optionalTrimmed.transform((v) => v?.replace(/\/+$/, '') || undefined),
  AUTHENTIK_TOKEN: optionalTrimmed,
  AUTHENTIK_DELETE_USERS: flag(false),
  PASSWORD_RECOVERY_URL: optionalTrimmed,

  ORG_NAME: optionalTrimmed,
  ORG_SHORT_NAME: optionalTrimmed,
  ORG_ADDRESS: optionalTrimmed,
  ORG_MAIL_DOMAIN: optionalTrimmed.transform((v) => v?.replace(/^@/, '').toLowerCase()),
  SEPA_CREDITOR_ID: optionalTrimmed.transform((v) => v?.replace(/\s+/g, '').toUpperCase()),
  SEPA_CREDITOR_NAME: optionalTrimmed,
  SEPA_MANDATE_PREFIX: optionalTrimmed,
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
    },
    sepa: {
      creditorId: v.SEPA_CREDITOR_ID,
      creditorName: v.SEPA_CREDITOR_NAME ?? orgName,
      mandatePrefix: v.SEPA_MANDATE_PREFIX ?? deriveMandatePrefix(orgShortName),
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
      peopleOu: v.LDAP_PEOPLE_OU,
      defaultGroups: (v.LDAP_DEFAULT_GROUPS ?? '').split(';').map((g) => g.trim()).filter((g) => g.length > 0),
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
      application: v.APPLICATION_RATE_LIMIT,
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
    authentik: { connection: authentik, deleteUsers: v.AUTHENTIK_DELETE_USERS && authentik !== null },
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

  if (v.SMTP_USER) need('SMTP_PASS', v.SMTP_PASS, 'when SMTP_USER is set')

  if (isProduction) need('ORG_NAME', v.ORG_NAME, 'in production (full legal name of the club, e.g. "Musterverein e.V.")')
  if (v.SEPA_CREDITOR_ID && !CREDITOR_ID_PATTERN.test(v.SEPA_CREDITOR_ID)) {
    problems.push({ name: 'SEPA_CREDITOR_ID', message: 'is not a valid SEPA creditor identifier (e.g. DE98ZZZ09999999999)' })
  }
  if (v.SEPA_MANDATE_PREFIX && !/^[A-Z0-9]{1,20}$/.test(v.SEPA_MANDATE_PREFIX)) {
    problems.push({ name: 'SEPA_MANDATE_PREFIX', message: 'must be 1-20 characters, A-Z and 0-9 only' })
  }

  if (Boolean(v.AUTHENTIK_URL) !== Boolean(v.AUTHENTIK_TOKEN)) {
    problems.push({ name: v.AUTHENTIK_URL ? 'AUTHENTIK_TOKEN' : 'AUTHENTIK_URL', message: 'is required together with AUTHENTIK_URL / AUTHENTIK_TOKEN' })
  }
  if (v.AUTHENTIK_DELETE_USERS && !(v.AUTHENTIK_URL && v.AUTHENTIK_TOKEN)) {
    problems.push({ name: 'AUTHENTIK_DELETE_USERS', message: 'needs AUTHENTIK_URL and AUTHENTIK_TOKEN' })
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
