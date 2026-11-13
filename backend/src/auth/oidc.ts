import * as client from 'openid-client'
import { logger } from '../common/logger'
import { encrypt, decrypt } from '../common/crypto'

/**
 * Login through an OpenID Connect provider (the club runs Authentik), as an
 * alternative to the LDAP password login. Two-factor authentication,
 * recovery and enrolment then live in the identity provider - this app never
 * sees a password.
 *
 * Only *authentication* moves: who may use the portal is still checked
 * against the LDAP field leader group on every request (middleware/auth.ts),
 * so removing someone from that group locks them out immediately, exactly as
 * before.
 */

export type AuthMode = 'ldap' | 'oidc' | 'both'

export function authMode(): AuthMode {
  const mode = (process.env['AUTH_MODE'] || 'ldap').toLowerCase()
  return mode === 'oidc' || mode === 'both' ? mode : 'ldap'
}

export function oidcEnabled(): boolean {
  return authMode() !== 'ldap'
}

export function ldapLoginEnabled(): boolean {
  return authMode() !== 'oidc'
}

type OidcConfig = {
  issuer: string
  clientId: string
  clientSecret: string
  redirectUri: string
  scope: string
  /** Claim that holds the LDAP username (uid), e.g. preferred_username */
  usernameClaim: string
}

export function oidcConfig(): OidcConfig {
  const required = ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URI']
  const missing = required.filter((key) => !process.env[key])

  if (missing.length > 0) {
    throw new Error(`AUTH_MODE includes OIDC but these are not set: ${missing.join(', ')}`)
  }

  return {
    issuer: process.env['OIDC_ISSUER'] as string,
    clientId: process.env['OIDC_CLIENT_ID'] as string,
    clientSecret: process.env['OIDC_CLIENT_SECRET'] as string,
    redirectUri: process.env['OIDC_REDIRECT_URI'] as string,
    scope: process.env['OIDC_SCOPE'] || 'openid profile email',
    usernameClaim: process.env['OIDC_USERNAME_CLAIM'] || 'preferred_username',
  }
}

let discovered: Promise<client.Configuration> | null = null

/** Discovery result is cached: it only changes when the provider does */
async function configuration(): Promise<client.Configuration> {
  if (!discovered) {
    const cfg = oidcConfig()
    // http is refused unless allowed on purpose - for the test stack, never
    // for a real provider
    const insecure = process.env['OIDC_ALLOW_INSECURE'] === 'true'
    if (insecure) {
      logger.warn('OIDC: plain http allowed (OIDC_ALLOW_INSECURE=true) - only do this in testing')
    }

    discovered = client
      .discovery(new URL(cfg.issuer), cfg.clientId, cfg.clientSecret, undefined, {
        ...(insecure ? { execute: [client.allowInsecureRequests] } : {}),
      })
      .catch((err) => {
        // Don't cache a failure - the provider may just have been restarting
        discovered = null
        throw err
      })
  }

  return discovered
}

/**
 * State and PKCE verifier travel in a short-lived encrypted cookie, so the
 * backend stays stateless and a tampered value can't pass the callback.
 */
export type LoginHandshake = { state: string; codeVerifier: string; createdAt: number }

export const HANDSHAKE_COOKIE = 'oidc_handshake'
export const HANDSHAKE_MAX_AGE_SECONDS = 10 * 60

export function sealHandshake(handshake: LoginHandshake): string {
  return encrypt(JSON.stringify(handshake))
}

export function openHandshake(sealed: string): LoginHandshake | null {
  try {
    const handshake = JSON.parse(decrypt(sealed)) as LoginHandshake
    if (Date.now() - handshake.createdAt > HANDSHAKE_MAX_AGE_SECONDS * 1000) {
      logger.warn('OIDC handshake expired')
      return null
    }
    return handshake
  } catch (err) {
    logger.warn('OIDC handshake could not be opened', { err: String(err) })
    return null
  }
}

/** Authorization URL to send the browser to, plus the handshake to store */
export async function buildAuthorizationUrl(): Promise<{ url: string; handshake: LoginHandshake }> {
  const cfg = oidcConfig()
  const config = await configuration()

  const codeVerifier = client.randomPKCECodeVerifier()
  const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier)
  const state = client.randomState()

  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: cfg.redirectUri,
    scope: cfg.scope,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  })

  return { url: url.href, handshake: { state, codeVerifier, createdAt: Date.now() } }
}

export type OidcIdentity = { username: string; name: string; amr: string[] }

/**
 * Authentik puts "mfa" into the id_token's `amr` claim once the user passed
 * an authenticator validation stage (code or WebAuthn as second factor;
 * authentik/providers/oauth2/id_token.py, constants in
 * authentik/common/oauth/constants.py). Nothing else counts as proof.
 */
export const AMR_MFA = 'mfa'

export function provesMfa(identity: Pick<OidcIdentity, 'amr'>): boolean {
  return identity.amr.includes(AMR_MFA)
}

/** MEMBER_REQUIRE_MFA: members must have used a second factor at the provider */
export function memberMfaRequired(): boolean {
  return process.env['MEMBER_REQUIRE_MFA'] === 'true'
}

/**
 * Exchanges the code for tokens, validates the id_token and returns the
 * identity. Throws if anything doesn't line up.
 */
export async function completeLogin(currentUrl: URL, handshake: LoginHandshake): Promise<OidcIdentity> {
  const cfg = oidcConfig()
  const config = await configuration()

  const tokens = await client.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: handshake.codeVerifier,
    expectedState: handshake.state,
  })

  const claims = tokens.claims()
  if (!claims) {
    throw new Error('The id_token carries no claims')
  }

  const username = claims[cfg.usernameClaim]
  if (typeof username !== 'string' || !username) {
    throw new Error(`The id_token has no usable "${cfg.usernameClaim}" claim`)
  }

  const name = typeof claims['name'] === 'string' && claims['name'] ? claims['name'] : username

  const amr = Array.isArray(claims['amr']) ? claims['amr'].filter((v): v is string => typeof v === 'string') : []

  logger.info('OIDC login completed', { username })
  return { username, name, amr }
}
