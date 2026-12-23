import { BerReader, NoSuchObjectError, type Client } from 'ldapts'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { getConfig } from '../config'
import { logger } from '../common/logger'
import { withLdap } from '../withLdap'
import { normalizeDn } from '../common/dn'
import { escapeLdapFilter } from '../common/util'

/**
 * Admin accounts are off limits for Applica, whoever the operator is (board
 * included) and whatever the job. Admins are the members of
 * LDAP_PROTECTED_GROUPS (group DNs, nested groups included) and the direct
 * members of AUTHENTIK_PROTECTED_GROUPS (group names) plus every authentik
 * superuser. Their mail addresses cannot be given to another account.
 *
 * Both write paths pass through here: every client of getLdapClient() is
 * wrapped by guardLdapClient(), and writeAuthentikUser() is the only call that
 * changes an authentik user. Protected groups themselves are never written and
 * authentik group memberships cannot be set at all, so nobody can be made an
 * admin. Whatever cannot be checked is refused.
 */

const REQUEST_TIMEOUT_MS = 10_000

export class ProtectedAccountError extends HTTPException {
  constructor() {
    super(StatusCodes.FORBIDDEN, { message: 'Admin accounts and admin groups cannot be changed here' })
  }
}

/** Admins cannot be told apart right now; unlike ProtectedAccountError this is not a statement about the account */
export class AdminCheckError extends HTTPException {
  constructor() {
    super(StatusCodes.SERVICE_UNAVAILABLE, { message: 'Admin accounts cannot be checked right now, nothing was changed' })
  }
}

/** The mail address is an admin's: says nothing about the account being written */
export class AdminAddressError extends HTTPException {
  constructor() {
    super(StatusCodes.FORBIDDEN, { message: 'This mail address belongs to an admin account' })
  }
}

const refuse = (reason: string): ProtectedAccountError => {
  logger.warn('Write to a protected account refused', { reason })
  return new ProtectedAccountError()
}

const unknown = (reason: string): AdminCheckError => {
  logger.error('Write refused: admin accounts cannot be determined', { reason })
  return new AdminCheckError()
}

const ldapGroups = (): string[] => getConfig().ldap.protectedGroups
const authentikGroups = (): string[] => getConfig().authentik.protectedGroups

export const protectionEnabled = (): boolean => ldapGroups().length > 0 || authentikGroups().length > 0

const values = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]).map(String)

type Protected = { groups: Set<string>; uids: Set<string>; dns: Set<string> }

type Entry = Record<string, unknown>

/** One entry; none when it does not exist; any other error refuses */
async function readEntry(client: Client, dn: string, attributes: string[]): Promise<Entry | undefined> {
  try {
    const { searchEntries } = await client.search(dn, { scope: 'base', filter: '(objectClass=*)', attributes })
    return searchEntries[0]
  } catch (err) {
    if (err instanceof NoSuchObjectError) return undefined
    throw unknown('an entry cannot be read')
  }
}

const GROUP_ATTRIBUTES = ['memberUid', 'member', 'uniqueMember']

const memberDnsOf = (entry: Entry | undefined): string[] => [...values(entry?.['member']), ...values(entry?.['uniqueMember'])]

/** The uid a DN names itself: still known when the entry is hidden by an ACL */
const rdnUid = (dn: string): string[] => {
  const uid = /^\s*uid\s*=\s*([^,+]+)/i.exec(dn)?.[1]?.trim()
  return uid ? [uid] : []
}

/** uids of the entry at `dn`, as stored */
async function entryUids(client: Client, dn: string): Promise<string[]> {
  const entry = await readEntry(client, dn, ['uid'])
  return [...rdnUid(dn), ...values(entry?.['uid'])]
}

/** Members of LDAP_PROTECTED_GROUPS, read fresh. A group that is unreadable or empty refuses everything */
export async function readProtected(client: Client): Promise<Protected> {
  const result: Protected = { groups: new Set(), uids: new Set(), dns: new Set() }
  const addUids = (uids: string[]): void => uids.forEach((uid) => result.uids.add(uid.toLowerCase()))
  const queue: string[] = []
  for (const dn of ldapGroups()) {
    result.groups.add(normalizeDn(dn))
    let entry: Entry | undefined
    try {
      const { searchEntries } = await client.search(dn, { scope: 'base', filter: '(objectClass=*)', attributes: GROUP_ATTRIBUTES })
      entry = searchEntries[0]
    } catch {
      throw unknown('a protected group cannot be read')
    }
    const uids = values(entry?.['memberUid'])
    const memberDns = memberDnsOf(entry)
    if (uids.length + memberDns.length === 0) throw unknown('a protected group has no readable members')
    addUids(uids)
    queue.push(...memberDns)
  }
  // Member DNs are persons, or groups whose members are admins as well
  for (const member of queue) {
    const key = normalizeDn(member)
    if (result.dns.has(key)) continue
    result.dns.add(key)
    const entry = await readEntry(client, member, ['uid', ...GROUP_ATTRIBUTES])
    const uids = values(entry?.['memberUid'])
    const nested = memberDnsOf(entry)
    addUids([...rdnUid(member), ...values(entry?.['uid']), ...uids])
    if (uids.length + nested.length > 0) result.groups.add(key)
    queue.push(...nested)
  }
  return result
}

export type AuthentikUser = {
  pk: number
  username: string
  is_superuser?: boolean
  groups_obj?: Array<{ name?: string }> | null
}

function authentikUserIsAdmin(user: AuthentikUser): boolean {
  if (user.is_superuser === true) return true
  const names = authentikGroups().map((n) => n.toLowerCase())
  if (names.length === 0) return false
  if (!Array.isArray(user.groups_obj)) throw unknown('authentik did not return the groups of a user')
  return user.groups_obj.some((g) => names.includes(String(g?.name ?? '').toLowerCase()))
}

/** Is `username` an admin according to authentik? Unknown users are not */
async function authentikSaysAdmin(username: string): Promise<boolean> {
  const cfg = getConfig().authentik.connection
  if (!cfg) return false
  let data: { results?: AuthentikUser[] } | null = null
  try {
    const res = await fetch(`${cfg.baseUrl}/api/v3/core/users/?username=${encodeURIComponent(username)}`, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (res.ok) data = (await res.json()) as { results?: AuthentikUser[] }
  } catch {
    // never log the original error: it can quote the URL
  }
  if (!data?.results) throw unknown('authentik cannot be asked')
  const user = data.results.find((u) => u.username.toLowerCase() === username.toLowerCase())
  return user ? authentikUserIsAdmin(user) : false
}

async function isProtectedUid(found: Protected, uid: string): Promise<boolean> {
  const lower = uid.toLowerCase()
  if (found.uids.has(lower)) return true
  // authentik's username filter is case-sensitive: ask for the stored spelling too
  for (const name of new Set([uid, lower])) if (await authentikSaysAdmin(name)) return true
  return false
}

/** For jobs that skip admins instead of failing on them. Throws when it cannot be told */
export async function isProtectedAccount(client: Client, uid: string): Promise<boolean> {
  if (!protectionEnabled()) return false
  return isProtectedUid(await readProtected(client), uid)
}

/** Lowercased uids of the LDAP protected groups */
export async function ldapProtectedUids(client: Client): Promise<Set<string>> {
  return (await readProtected(client)).uids
}

/** Refuses to give `dn` a mail address or alias that an admin holds */
async function assertAddresses(client: Client, found: Protected, dn: string, addresses: string[]): Promise<void> {
  if (addresses.length === 0) return
  const current = await readEntry(client, dn, ['mail', 'mailAlias'])
  const held = new Set([...values(current?.['mail']), ...values(current?.['mailAlias'])].map((a) => a.toLowerCase()))
  for (const address of addresses.filter((a) => !held.has(a.toLowerCase()))) {
    const escaped = escapeLdapFilter(address)
    let holders: Array<Entry & { dn: string }>
    try {
      const { searchEntries } = await client.search(getConfig().ldap.baseDn, {
        scope: 'sub',
        filter: `(|(mail=${escaped})(mailAlias=${escaped}))`,
        attributes: ['uid'],
      })
      holders = searchEntries
    } catch {
      throw unknown('mail addresses cannot be searched')
    }
    for (const holder of holders) {
      let admin = found.dns.has(normalizeDn(holder.dn))
      for (const uid of values(holder['uid'])) admin ||= await isProtectedUid(found, uid)
      if (!admin) continue
      logger.warn('Write to a protected account refused', { reason: 'admin mail address' })
      throw new AdminAddressError()
    }
  }
}

/**
 * Refuses a write to `dn` that is a protected group or belongs to an admin, and
 * a write that puts an admin's uid or DN anywhere (a second entry with that
 * uid, a membership)
 */
async function assertLdapWrite(client: Client, dn: string, written: Record<string, string[]>): Promise<void> {
  if (!protectionEnabled()) return
  const found = await readProtected(client)
  const target = normalizeDn(dn)
  if (found.groups.has(target)) throw refuse('protected group')
  if (found.dns.has(target)) throw refuse('admin entry')

  const uids = new Set(await entryUids(client, dn))
  const addresses: string[] = []
  for (const [type, list] of Object.entries(written)) {
    const name = type.toLowerCase()
    if (name === 'uid' || name === 'memberuid') for (const v of list) uids.add(v)
    if (name === 'mail' || name === 'mailalias') addresses.push(...list)
    if (name === 'member' || name === 'uniquemember') {
      for (const v of list) {
        if (found.dns.has(normalizeDn(v))) throw refuse('admin membership')
        for (const uid of await entryUids(client, v)) uids.add(uid)
      }
    }
  }
  for (const uid of uids) if (await isProtectedUid(found, uid)) throw refuse('admin account')
  await assertAddresses(client, found, dn, addresses)
}

const PASSWORD_MODIFY_OID = '1.3.6.1.4.1.4203.1.11.1'

/** userIdentity of a Password Modify request (RFC 3062) */
function passwordModifyTarget(value: unknown): string {
  if (Buffer.isBuffer(value)) {
    const reader = new BerReader(value)
    reader.readSequence()
    const dn = reader.readString(0x80)
    if (dn) return dn
  }
  throw unknown('password request without a readable target')
}

type Change = { modification: { type: string; values: unknown[] } }

/** The same client, with every write checked first */
export function guardLdapClient(client: Client): Client {
  const call = (method: string, args: unknown[]): unknown =>
    (client as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!.apply(client, args)

  const checked: Record<string, (...args: any[]) => Promise<unknown>> = {
    add: async (dn: string, entry: unknown, ...rest: unknown[]) => {
      const written = Array.isArray(entry)
        ? Object.fromEntries((entry as Array<{ type: string; values: unknown[] }>).map((a) => [a.type, values(a.values)]))
        : Object.fromEntries(Object.entries(entry as Record<string, unknown>).map(([k, v]) => [k, values(v)]))
      await assertLdapWrite(client, dn, written)
      return call('add', [dn, entry, ...rest])
    },
    modify: async (dn: string, changes: Change | Change[], ...rest: unknown[]) => {
      const written: Record<string, string[]> = {}
      for (const c of Array.isArray(changes) ? changes : [changes]) {
        written[c.modification.type] = [...(written[c.modification.type] ?? []), ...values(c.modification.values)]
      }
      await assertLdapWrite(client, dn, written)
      return call('modify', [dn, changes, ...rest])
    },
    del: async (dn: string, ...rest: unknown[]) => {
      await assertLdapWrite(client, dn, {})
      return call('del', [dn, ...rest])
    },
    modifyDN: async (dn: string, newDn: string, ...rest: unknown[]) => {
      const uid = /^\s*uid\s*=\s*([^,]+)/i.exec(newDn)?.[1]
      await assertLdapWrite(client, dn, uid ? { uid: [uid.trim()] } : {})
      return call('modifyDN', [dn, newDn, ...rest])
    },
    exop: async (oid: string, value: unknown, ...rest: unknown[]) => {
      if (oid === PASSWORD_MODIFY_OID && protectionEnabled()) {
        await assertLdapWrite(client, passwordModifyTarget(value), {})
      }
      return call('exop', [oid, value, ...rest])
    },
  }

  return new Proxy(client, {
    get(target, prop) {
      if (typeof prop === 'string' && Object.hasOwn(checked, prop)) return checked[prop]
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** Everything Applica may do to an authentik user. Group memberships are not on the list */
export type AuthentikWrite =
  | { kind: 'delete' }
  | { kind: 'setPassword'; password: string }
  | { kind: 'setActive'; active: boolean }

async function assertAuthentikWrite(user: AuthentikUser): Promise<void> {
  if (authentikUserIsAdmin(user)) throw refuse('authentik admin')
  if (ldapGroups().length === 0) return
  let found: Protected
  try {
    found = await withLdap((client) => readProtected(client))
  } catch (err) {
    if (err instanceof HTTPException) throw err
    throw unknown('LDAP cannot be asked')
  }
  if (found.uids.has(user.username.toLowerCase())) throw refuse('admin account')
}

/** `user` as returned by the authentik user list, so that superuser and groups are known */
export async function writeAuthentikUser(
  cfg: { baseUrl: string; token: string },
  user: AuthentikUser,
  write: AuthentikWrite,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  await assertAuthentikWrite(user)
  const url = `${cfg.baseUrl}/api/v3/core/users/${encodeURIComponent(String(user.pk))}/`
  const headers = { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json', 'Content-Type': 'application/json' }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  if (write.kind === 'delete') return fetchFn(url, { method: 'DELETE', headers, signal })
  if (write.kind === 'setActive') {
    return fetchFn(url, { method: 'PATCH', headers, signal, body: JSON.stringify({ is_active: write.active }) })
  }
  return fetchFn(`${url}set_password/`, { method: 'POST', headers, signal, body: JSON.stringify({ password: write.password }) })
}
