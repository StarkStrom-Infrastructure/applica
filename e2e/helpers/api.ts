import type { APIRequestContext } from '@playwright/test'
import { PORTAL_USER } from './portal'

const API = process.env['E2E_API_BASE_URL'] || 'http://localhost:8080/api'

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
