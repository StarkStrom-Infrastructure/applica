// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Masks the values of secret query parameters in a URL - or in any text that
 * contains one, such as an error message that quotes the URL it failed on.
 *
 * The confirmation link of a membership application carries its one-time
 * token in the query string, and so does the OIDC callback (`code`,
 * `state`). Logging the request URL as it came in would put each of them in
 * the container log, which outlives the request and is read by more people
 * and tools than the database.
 *
 * Parameters are matched by name, not by what the value looks like: a
 * denylist is predictable (the same URL always logs the same way) and keeps
 * everything else - paths, ids, filters - readable for debugging, whereas
 * guessing at "random-looking" values would hide ids and hashes one day and
 * miss a short secret the next. The names below cover every secret the
 * portal puts in a URL today; a new one either ends in one of the suffixes or
 * has to be added here.
 */

/** Exact names, after normalising (lower case, without `-`, `_` and `.`) */
const SECRET_PARAMS = new Set([
  // OAuth/OIDC: authorization code, CSRF state and friends
  'code',
  'state',
  'sessionstate',
  'nonce',
  'codeverifier',
  'assertion',
  // Signed links
  'sig',
  'signature',
  'otp',
  'auth',
  'authorization',
  'cookie',
  'jwt',
  // Never meant to be in a URL, but if they are, they stay out of the log
  'iban',
  'bic',
  // Personal data: search terms and addresses
  'search',
  'mail',
  'email',
])

/**
 * Any name ending in one of these: `token`, `access_token`, `captchaToken`,
 * `confirmationToken`, `client_secret`, `newPassword`, `api_key`, ...
 */
const SECRET_SUFFIXES = ['token', 'secret', 'password', 'passwd', 'key']

export const REDACTED = '[redacted]'

function normalise(name: string): string {
  let decoded = name
  try {
    decoded = decodeURIComponent(name.replace(/\+/g, ' '))
  } catch {
    // A malformed escape is matched as it is
  }
  return decoded.toLowerCase().replace(/[-_.\s]/g, '')
}

export function isSecretParam(name: string): boolean {
  const normalised = normalise(name)
  return SECRET_PARAMS.has(normalised) || SECRET_SUFFIXES.some((suffix) => normalised.endsWith(suffix))
}

/**
 * A parameter starts the text or follows `?`, `&` or `#` (fragments carry
 * tokens in the implicit OAuth flow). The value runs to the next separator,
 * whitespace or quote, so a URL quoted inside a longer message is cut cleanly.
 */
const PARAM = /(^|[?&#])([^=&#?\s"'<>]+)=([^&#\s"'<>]*)/g

/**
 * Replaces the value of every secret parameter with `[redacted]` and keeps
 * its name, so the log still shows that a token was there. Everything else is
 * left exactly as it was.
 */
export function redactUrl(text: string): string {
  if (!text.includes('=')) {
    return text
  }

  return text.replace(PARAM, (match, separator: string, name: string, value: string) =>
    value !== '' && isSecretParam(name) ? `${separator}${name}=${REDACTED}` : match
  )
}
