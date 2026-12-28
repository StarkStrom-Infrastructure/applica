// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { APIRequestContext } from '@playwright/test'
import { PORTAL_USER } from './portal'

export const API = process.env['E2E_API_BASE_URL'] || 'http://localhost:8080/api'

// One login per worker: the login is rate limited (LOGIN_RATE_LIMIT, 10 a
// minute), and every fixture helper needs a token
let cachedToken: string | undefined

export async function apiToken(request: APIRequestContext): Promise<string> {
  if (cachedToken) {
    return cachedToken
  }
  const response = await request.post(`${API}/auth/login`, {
    data: { userName: PORTAL_USER.username, password: PORTAL_USER.password },
  })

  if (!response.ok()) {
    throw new Error(`Login failed: ${response.status()} ${await response.text()}`)
  }
  cachedToken = ((await response.json()) as { token: string }).token
  return cachedToken
}

export type FixtureMember = {
  membershipNumber: string
  firstName: string
  lastName: string
  membershipStartDate: string
  iban: string
  bic: string
  /** Without a mandate date a direct debit member cannot go into a run */
  sepaMandateSignedOn?: string
}

/**
 * The exports need members that actually have bank details. A freshly
 * seeded database has none, so the tests bring their own rather than
 * relying on whatever happens to be in the stack.
 */
export async function ensureMember(request: APIRequestContext, member: FixtureMember): Promise<void> {
  const token = await apiToken(request)
  const headers = { authorization: `Bearer ${token}` }

  const existing = await request.get(`${API}/members`, { headers })
  const members = (await existing.json()) as Array<{ membershipNumber?: string | null }>
  if (Array.isArray(members) && members.some((m) => m.membershipNumber === member.membershipNumber)) {
    return
  }

  const response = await request.post(`${API}/members`, {
    headers,
    data: {
      ...member,
      membershipType: 'regular',
      isHonoraryMember: false,
      emailPrivate: `${member.membershipNumber.toLowerCase()}@example.com`,
      accountHolder: `${member.firstName} ${member.lastName}`,
      payment: true,
    },
  })

  if (!response.ok()) {
    throw new Error(`Could not create ${member.membershipNumber}: ${response.status()} ${await response.text()}`)
  }
}

/** Two members paying by direct debit, one before and one after the 2026 cut-off */
export const EXPORT_FIXTURES: FixtureMember[] = [
  {
    membershipNumber: 'E2E-FOLGE',
    firstName: 'Folge',
    lastName: 'Lastschrift',
    membershipStartDate: '2020-01-01',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
    sepaMandateSignedOn: '2020-01-01',
  },
  {
    membershipNumber: 'E2E-ERST',
    firstName: 'Erst',
    lastName: 'Lastschrift',
    membershipStartDate: '2026-10-01',
    iban: 'DE02120300000000202051',
    bic: 'BYLADEM1001',
  },
]

/**
 * A member as an old CSV import left it: a phone number without country
 * code or leading 0 - a Munich number or a local one? The import can't
 * tell, so it keeps it as written (a mobile number like 151 … it would
 * convert). No signature date or place, no bank details. The member form
 * refuses that phone number, so the record can only be made through the
 * import - and is made fresh for every run, because the test fixes the
 * number.
 */
export const LEGACY_MEMBER = {
  membershipNumber: 'E2E-ALT',
  firstName: 'Altbestand',
  lastName: 'Importiert',
  membershipStartDate: '2019-10-01',
  emailPrivate: 'e2e-alt@example.com',
  phoneMobile: '89 12345678',
}

export async function recreateLegacyMember(request: APIRequestContext): Promise<void> {
  const token = await apiToken(request)
  const headers = { authorization: `Bearer ${token}` }

  const existing = await request.get(`${API}/members?search=${encodeURIComponent(LEGACY_MEMBER.emailPrivate)}`, { headers })
  const members = (await existing.json()) as Array<{ id: number; membershipNumber?: string | null }>
  for (const member of Array.isArray(members) ? members : []) {
    if (member.membershipNumber === LEGACY_MEMBER.membershipNumber) {
      await request.delete(`${API}/members/${member.id}`, { headers })
    }
  }

  const response = await request.post(`${API}/members/import`, {
    headers,
    data: { members: [{ ...LEGACY_MEMBER, membershipType: 'supporting' }], autoLinkLdap: false },
  })
  if (!response.ok()) {
    throw new Error(`Could not import ${LEGACY_MEMBER.membershipNumber}: ${response.status()} ${await response.text()}`)
  }
}

/** A member paying by direct debit, switched to transfer by the test */
export const TRANSFER_MEMBER = {
  membershipNumber: 'E2E-UEB',
  firstName: 'Ueberweisung',
  lastName: 'Zahlerin',
  membershipStartDate: '2026-10-01',
  emailPrivate: 'e2e-ueb@example.com',
  accountHolder: 'Ueberweisung Zahlerin',
  iban: 'DE89370400440532013000',
  bic: 'COBADEFFXXX',
}

/** Made fresh for every run: the test removes its bank details */
export async function recreateTransferMember(request: APIRequestContext): Promise<number> {
  const token = await apiToken(request)
  const headers = { authorization: `Bearer ${token}` }

  const existing = await request.get(`${API}/members?search=${encodeURIComponent(TRANSFER_MEMBER.emailPrivate)}`, { headers })
  const members = (await existing.json()) as Array<{ id: number; membershipNumber?: string | null }>
  for (const member of Array.isArray(members) ? members : []) {
    if (member.membershipNumber === TRANSFER_MEMBER.membershipNumber) {
      await request.delete(`${API}/members/${member.id}`, { headers })
    }
  }

  const response = await request.post(`${API}/members/import`, {
    headers,
    data: { members: [{ ...TRANSFER_MEMBER, membershipType: 'supporting' }], autoLinkLdap: false },
  })
  if (!response.ok()) {
    throw new Error(`Could not import ${TRANSFER_MEMBER.membershipNumber}: ${response.status()} ${await response.text()}`)
  }
  return ((await response.json()) as { members: Array<{ id: number }> }).members[0]!.id
}

/** The member as the API returns it - masked IBAN only */
export async function getMember(
  request: APIRequestContext,
  id: number
): Promise<{ paymentMethod?: string; ibanMasked: string | null; bic: string | null; accountHolder: string | null }> {
  const token = await apiToken(request)
  const response = await request.get(`${API}/members/${id}`, { headers: { authorization: `Bearer ${token}` } })
  return response.json()
}

/** A club member who signs in through SSO: a created member gets an LDAP account in the member group (LDAP_DEFAULT_GROUPS) */
export const SELF_SERVICE_MEMBER = {
  membershipNumber: 'E2E-SELF',
  firstName: 'Erika',
  lastName: 'Selbstbedienung',
  emailPrivate: 'e2e-self@example.com',
}

/** Made fresh for every run (the tests change its data and answer the consent); returns its LDAP uid */
export async function recreateSelfServiceMember(request: APIRequestContext): Promise<string> {
  const token = await apiToken(request)
  const headers = { authorization: `Bearer ${token}` }
  const find = async () => {
    const found = await request.get(`${API}/members?search=${encodeURIComponent(SELF_SERVICE_MEMBER.emailPrivate)}`, { headers })
    const members = (await found.json()) as Array<{ id: number; ldapUid?: string | null; membershipNumber?: string | null }>
    return (Array.isArray(members) ? members : []).filter((m) => m.membershipNumber === SELF_SERVICE_MEMBER.membershipNumber)
  }
  for (const member of await find()) {
    await request.delete(`${API}/members/${member.id}`, { headers })
  }

  const response = await request.post(`${API}/members`, {
    headers,
    data: {
      ...SELF_SERVICE_MEMBER,
      membershipStartDate: '2024-01-01',
      membershipType: 'regular',
      isHonoraryMember: false,
      payment: false,
      paymentMethod: 'transfer',
    },
  })
  if (!response.ok()) {
    throw new Error(`Could not create ${SELF_SERVICE_MEMBER.membershipNumber}: ${response.status()} ${await response.text()}`)
  }
  const uid = (await find())[0]?.ldapUid
  if (!uid) throw new Error('The created member has no LDAP account')
  return uid
}
