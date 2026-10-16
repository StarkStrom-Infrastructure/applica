import type { APIRequestContext } from '@playwright/test'
import { PORTAL_USER } from './portal'

export const API = process.env['E2E_API_BASE_URL'] || 'http://localhost:8080/api'

export async function apiToken(request: APIRequestContext): Promise<string> {
  const response = await request.post(`${API}/auth/login`, {
    data: { userName: PORTAL_USER.username, password: PORTAL_USER.password },
  })

  if (!response.ok()) {
    throw new Error(`Login failed: ${response.status()} ${await response.text()}`)
  }
  return ((await response.json()) as { token: string }).token
}

export type FixtureMember = {
  membershipNumber: string
  firstName: string
  lastName: string
  membershipStartDate: string
  iban: string
  bic: string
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

/** One member before the recurring-debit cutoff, one after it */
export const EXPORT_FIXTURES: FixtureMember[] = [
  {
    membershipNumber: 'E2E-FOLGE',
    firstName: 'Folge',
    lastName: 'Lastschrift',
    membershipStartDate: '2020-01-01',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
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
