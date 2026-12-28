// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto'

/**
 * Secrets that appear in this repository, now or in earlier commits: example,
 * development and test values. Anyone can read them, so production refuses
 * them. Kept as SHA-256 so the values are not repeated here.
 */

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

const JWT_SECRETS = new Set([
  '0efb30fc9d7e424454ebd239c9a55905979c8baf2e3854c3b954989f3e782774',
  '2ee08d0c8bee84f53e34afb0e19c89d9936b5e4202864d1f38cb3a170b3132c4',
  '4202b2f0efdad0b6bb8b26a327e57189386b6db61dc4286d22018d6580306e4d',
  '73860bea5925af987df0f0599c518185dd9186f366ca6804b352dba773a02cfc',
  '88212336922511ac3fc14e52543c386b81ea7a9847fe84bd7b2b816ccf0b88b3',
  'aa7954e94860d731c8ee870e5a89c3a69897aa0c8207a570586b68da83af4133',
  'bda387fa8b52b03f338dfb81099c0a941a2f66ef6b47c60608a5d270d7f50587',
])

/** Of the decoded 32 bytes, so that another base64 spelling does not pass */
const DATA_KEYS = new Set(['7b7869f516dad71a593c7e80402d9a56ca44b00ad3413eb36e1bec50564d1323'])

const LDAP_PASSWORDS = new Set([
  '8c6976e5b5410415bde908bd4dee15dfb167a9c873fc4bb8a81f6f2ab448a918',
  'c7be14e50c3b6de4c63739c17d305600daad77588b721a0fea9fe3a1b89ee51e',
  'febe1d741b49e5a9c31526728d8c5134a803adfc4c04c4f052673722ed85597e',
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  '749f09bade8aca755660eeb17792da880218d4fbdc4e25fbec279d7fe9f65d70',
])

type Secrets = { JWT_SECRET?: string | undefined; DATA_ENCRYPTION_KEY?: string | undefined; LDAP_ADMIN_PASSWORD?: string | undefined }

/** Names of the variables that hold a published value */
export function publishedSecrets(v: Secrets): string[] {
  const names: string[] = []
  if (v.JWT_SECRET && JWT_SECRETS.has(sha256(v.JWT_SECRET.trim()))) names.push('JWT_SECRET')
  if (v.DATA_ENCRYPTION_KEY && DATA_KEYS.has(sha256(Buffer.from(v.DATA_ENCRYPTION_KEY, 'base64')))) names.push('DATA_ENCRYPTION_KEY')
  if (v.LDAP_ADMIN_PASSWORD && LDAP_PASSWORDS.has(sha256(v.LDAP_ADMIN_PASSWORD))) names.push('LDAP_ADMIN_PASSWORD')
  return names
}

/**
 * A published data key does not stop the start: stored bank data cannot be
 * re-encrypted yet, so there may be no other key to set. Logged as an error
 * at every start instead.
 */
export function publishedDataKeyWarning(dataEncryptionKey: string | undefined): string | null {
  if (publishedSecrets({ DATA_ENCRYPTION_KEY: dataEncryptionKey }).length === 0) return null
  return (
    'DATA_ENCRYPTION_KEY is a value published in the repository: whoever gets the database or a backup can read the bank data. ' +
    'With no bank data stored yet, set your own key now (openssl rand -base64 32). Otherwise keep it, as changing it makes the ' +
    'stored data unreadable, and restrict access to the database and its backups. ' +
    'Set CAPTCHA_HMAC_KEY in any case, or altcha captchas are signed with a key derived from this one'
  )
}
