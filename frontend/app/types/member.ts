// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** See PAYMENT_METHODS in backend/src/models/member.ts */
export type PaymentMethod = 'direct_debit' | 'transfer'

export type Member = {
  /** Set by the update route: false = the LDAP mail was left alone (not board) */
  ldapMailSynced?: boolean
  ldapMailKept?: boolean
  ldapProtected?: boolean
  /** own admin account: the attributes that kept LDAP from being written */
  ldapRefused?: string[]
  id: number
  membershipNumber: string | null
  firstName: string
  lastName: string
  birthDate: string | null
  faculty: string | null
  studentId: string | null
  street: string | null
  houseNumber: string | null
  postalCode: string | null
  city: string | null
  country?: string | null
  phoneLandline: string | null
  phoneMobile: string | null
  emergencyContactName?: string | null
  emergencyContactPhone?: string | null
  emailUniversity: string | null
  emailPrivate: string | null
  membershipType: 'regular' | 'supporting' | 'honorary'
  isHonoraryMember: boolean
  membershipStartDate: string
  membershipEndDate: string | null
  applicationSignaturePlace: string | null
  applicationSignatureDate: string | null
  accountHolder: string | null
  /** Only masked: the backend never hands out the real IBAN */
  ibanMasked: string | null
  bic: string | null
  ldapUid: string | null
  payment: boolean
  paymentMethod: PaymentMethod
  /** Day the SEPA mandate was signed; null for members paying by transfer */
  sepaMandateSignedOn?: string | null
  sepaMandateDateSource?: 'application' | 'entry_date' | 'board' | null
  notes: string | null
  courseId: number | null
  courseOther: string | null
  degree: string | null
  semester: number | null
  messaged: boolean
  talkedTo: boolean
  briefedAboutClub: boolean
  briefedAboutSecurity: boolean
  /** Consent to publish photos and name; null = not given or withdrawn */
  publicationConsentAt?: string | null
  publicationConsentVersion?: string | null
  /** Consent given under a bundled text version: not valid until re-confirmed */
  publicationReconfirm?: boolean
  publicationConsentWithdrawnAt?: string | null
  publicationConsentWithdrawnVersion?: string | null
  createdAt: string
  updatedAt: string
}

export type MemberCreate = {
  membershipNumber?: string | null
  firstName: string
  lastName: string
  birthDate?: string | null
  faculty?: string | null
  studentId?: string | null
  street?: string | null
  houseNumber?: string | null
  postalCode?: string | null
  city?: string | null
  country?: string | null
  phoneLandline?: string | null
  phoneMobile?: string | null
  emailUniversity?: string | null
  emailPrivate?: string | null
  membershipType: 'regular' | 'supporting' | 'honorary'
  isHonoraryMember?: boolean
  membershipStartDate: string
  membershipEndDate?: string | null
  applicationSignaturePlace?: string | null
  applicationSignatureDate?: string | null
  accountHolder?: string | null
  iban?: string | null
  bic?: string | null
  ldapUid?: string | null
  payment?: boolean
  paymentMethod?: PaymentMethod
  sepaMandateSignedOn?: string | null
  notes?: string | null
  courseId?: number
  courseOther?: string | null
  degree?: string | null
  semester?: number
  messaged?: boolean
  talkedTo?: boolean
  briefedAboutClub?: boolean
  briefedAboutSecurity?: boolean
  fields?: number[]
}

export type MemberUpdate = {
  /** Only null: the board can withdraw the consent */
  publicationConsentAt?: null
  membershipNumber?: string | null
  firstName?: string
  lastName?: string
  birthDate?: string | null
  faculty?: string | null
  studentId?: string | null
  street?: string | null
  houseNumber?: string | null
  postalCode?: string | null
  city?: string | null
  country?: string | null
  phoneLandline?: string | null
  phoneMobile?: string | null
  emailUniversity?: string | null
  emailPrivate?: string | null
  membershipType?: 'regular' | 'supporting' | 'honorary'
  isHonoraryMember?: boolean
  membershipStartDate?: string
  membershipEndDate?: string | null
  applicationSignaturePlace?: string | null
  applicationSignatureDate?: string | null
  accountHolder?: string | null
  iban?: string | null
  bic?: string | null
  ldapUid?: string | null
  payment?: boolean
  paymentMethod?: PaymentMethod
  sepaMandateSignedOn?: string | null
  notes?: string | null
  courseId?: number
  courseOther?: string | null
  degree?: string | null
  semester?: number
  messaged?: boolean
  talkedTo?: boolean
  briefedAboutClub?: boolean
  briefedAboutSecurity?: boolean
  fields?: number[]
}

export type MemberFilter = {
  search?: string
  membershipType?: 'regular' | 'supporting' | 'honorary'
  isActive?: boolean
  isHonoraryMember?: boolean
  limit?: number
}

export type MemberStats = {
  activeMembers: number
}
