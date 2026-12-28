// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
export type User = {
  sub: string
  name: string
  exp: number
  /** 'member': self-service token, only good for /me. Absent for portal users. */
  role?: 'member'
  /** Set by /auth/login and /auth/verify: in the board group (the routes check it themselves) */
  isBoard?: boolean
}

export type LoginResponse = {
  user: User
  token: string
}

export type VerifyResponse = Pick<LoginResponse, 'user'>

/** The member's own record (GET /me): what a member may see of themselves */
export type OwnMember = {
  membershipNumber: string | null
  firstName: string
  lastName: string
  street: string | null
  houseNumber: string | null
  postalCode: string | null
  city: string | null
  country: string | null
  phoneLandline: string | null
  phoneMobile: string | null
  emailPrivate: string | null
  emailUniversity: string | null
  emergencyContactName: string | null
  emergencyContactPhone: string | null
  membershipType: 'regular' | 'supporting' | 'honorary'
  isHonoraryMember: boolean | null
  membershipStartDate: string
  membershipEndDate: string | null
  accountHolder: string | null
  ibanMasked: string | null
  bic: string | null
  paymentMethod: 'direct_debit' | 'transfer'
  publicationConsent: 'given' | 'withdrawn' | 'unanswered'
  /** Given under a bundled text version: not valid until given again */
  publicationReconfirm: boolean
  publicationConsentAt: string | null
  publicationConsentVersion: string | null
  publicationConsentWithdrawnAt: string | null
  publicationConsentWithdrawnVersion: string | null
}

/** What the member may change on their own record (PATCH /me) */
export type OwnMemberUpdate = Partial<
  Pick<
    OwnMember,
    'street' | 'houseNumber' | 'postalCode' | 'city' | 'country' | 'phoneLandline' | 'phoneMobile' | 'emergencyContactName' | 'emergencyContactPhone'
  >
>

/** The photo/video/social media text of the current legal-text version */
export type PublicationConsentText = { version: string; title: string; body: string; confirmation: string }
