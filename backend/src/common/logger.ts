// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { REDACTED, redactUrl } from './redactUrl'

type Meta = Record<string, unknown>

/**
 * Field names whose value never belongs in a log line. The database
 * encrypts bank details at rest, so writing them to the log in clear text
 * would undo exactly that - and a log line outlives the request, travels to
 * whatever collects the container output, and nobody thinks to look there.
 *
 * Redaction happens here rather than at the call sites: a caller that logs
 * `{ err, data }` cannot know what a future field of `data` will hold.
 */
const SECRET_KEYS = new Set([
  'iban',
  'bic',
  'ibanencrypted',
  'bicencrypted',
  'password',
  'newpassword',
  'oldpassword',
  'token',
  'captchatoken',
  'confirmationtoken',
  'jwt',
  'secret',
  'clientsecret',
  'authorization',
  'cookie',
  'signaturepng',
  // Personal data: log ids (member, job, uid), never the person's details
  'email',
  'mail',
  'to',
  'name',
  'membername',
  'firstname',
  'lastname',
  'search',
  'emailprivate',
  'emailuniversity',
  'phonemobile',
  'phonelandline',
  'accountholder',
  'birthdate',
  'street',
  'housenumber',
  'postalcode',
  'city',
  'studentid',
  'emergencycontactname',
  'emergencycontactphone',
  'notes',
  'recipientemail',
  // Database errors: bound values (drizzle, postgres.js) and the row Postgres quotes in `detail`
  'params',
  'parameters',
  'args',
  'detail',
])

/** Drizzle's error message ends with the bound values of the query, which are member data */
const redactString = (value: string): string =>
  redactUrl(value.includes('Failed query:') ? value.replace(/\nparams: [\s\S]*/, `\nparams: ${REDACTED}`) : value)

const MAX_DEPTH = 6

function redact(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  // Strings may be or quote a URL (the request line, an error message):
  // secret query parameters in them are masked whatever the key is called
  if (typeof value === 'string') {
    return redactString(value)
  }

  if (value === null || typeof value !== 'object') {
    return value
  }

  // Beyond the depth limit, and for anything already on the way down, only a
  // marker: returning the value itself would hand a cycle to JSON.stringify
  if (depth > MAX_DEPTH) {
    return '[truncated]'
  }
  if (seen.has(value)) {
    return '[circular]'
  }
  seen.add(value)

  if (Array.isArray(value)) {
    return value.map((entry) => redact(entry, depth + 1, seen))
  }

  // Errors carry their message and any own fields, but not a prototype walk
  const source = value instanceof Error
    ? { name: value.name, message: value.message, ...(value as unknown as Meta) }
    : (value as Meta)

  const out: Meta = {}
  for (const [key, entry] of Object.entries(source)) {
    // An Error's own `name` is its class (TypeError), not a person's name
    const keep = value instanceof Error && key === 'name'
    out[key] = !keep && SECRET_KEYS.has(key.toLowerCase()) ? REDACTED : redact(entry, depth + 1, seen)
  }
  return out
}

function format(level: string, message: string, meta?: Meta): string {
  const timestamp = new Date().toISOString()

  try {
    return JSON.stringify({
      timestamp,
      level,
      message,
      ...(meta && { meta: redact(meta) as Meta }),
    })
  } catch (err) {
    // The logger is mostly called from error paths. Throwing there would
    // replace the problem being reported with one about the reporting.
    return JSON.stringify({
      timestamp,
      level,
      message,
      meta: { logError: `meta could not be serialised: ${String(err)}` },
    })
  }
}

/**
 * `debug` is silent unless LOG_LEVEL=debug, so a noisy line added while
 * hunting a bug cannot quietly stay on in production.
 */
const debugEnabled = (process.env['LOG_LEVEL'] || 'info').toLowerCase() === 'debug'

export const logger = {
  info: (message: string, meta?: Meta): void => {
    console.log(format('info', message, meta))
  },
  warn: (message: string, meta?: Meta): void => {
    console.warn(format('warn', message, meta))
  },
  error: (message: string, meta?: Meta): void => {
    console.error(format('error', message, meta))
  },
  debug: (message: string, meta?: Meta): void => {
    if (debugEnabled) {
      console.debug(format('debug', message, meta))
    }
  },
}
