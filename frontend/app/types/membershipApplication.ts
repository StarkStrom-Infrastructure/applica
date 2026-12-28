// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type MembershipApplicationStatus = 'unconfirmed' | 'pending' | 'accepted' | 'rejected'

/** An application as the list shows it - the IBAN only masked */
export type MembershipApplication = {
  id: number
  status: MembershipApplicationStatus
  firstName: string
  lastName: string
  birthDate: string | null
  faculty: string | null
  studentId: string | null
  street: string | null
  houseNumber: string | null
  postalCode: string | null
  city: string | null
  phoneLandline: string | null
  phoneMobile: string | null
  emailUniversity: string | null
  emailPrivate: string
  courseId: number | null
  courseOther: string | null
  degree: string | null
  semester: number | null
  emergencyContactName: string | null
  emergencyContactPhone: string | null
  accountHolder: string | null
  ibanMasked: string | null
  signedPlace: string | null
  signedAt: string | null
  consentStatutesAt: string | null
  consentSepaAt: string | null
  consentNdaAt: string | null
  consentPrivacyAt: string | null
  consentPublicationAt: string | null
  confirmedAt: string | null
  rejectionReason: string | null
  reviewedBy: string | null
  reviewedAt: string | null
  memberId: number | null
  createdAt: string
  updatedAt: string
}

/** The detail view additionally has the readable bank details and signature */
export type MembershipApplicationDetail = MembershipApplication & {
  iban: string | null
  bic: string | null
  signaturePng: string | null
  fieldIds: number[]
}
