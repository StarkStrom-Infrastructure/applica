// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'
import { createInsertSchema } from 'drizzle-zod'
import { members } from '../db/schema'
import { isValidPhone, PHONE_FORMAT_MESSAGE } from '../common/phone'
import { mandateDateProblem, MANDATE_DATE_MESSAGES } from '../services/sepaMandate'

export const PUBLICATION_CONSENT_STATES = ['given', 'withdrawn', 'unanswered'] as const
export type PublicationConsentState = (typeof PUBLICATION_CONSENT_STATES)[number]

const BaseSchema = createInsertSchema(members)

/**
 * Validate international phone number format.
 * Accepts: +49123456789, +44 20 1234 5678, +1 (555) 123-4567
 */
const phoneValidator = z.union([
  z
    .string()
    .trim()
    .refine(isValidPhone, { message: PHONE_FORMAT_MESSAGE }),
  z.null()
]).optional()

/** SEPA mandate signature date: a real day, not in the future, not before SEPA direct debit existed */
const mandateDate = z.string().trim().superRefine((v, ctx) => {
  const problem = mandateDateProblem(v)
  if (problem) ctx.addIssue({ code: 'custom', message: MANDATE_DATE_MESSAGES[problem] })
})

/** ISO 3166-1 alpha-2, upper case */
const countryCode = z.union([z.string().trim().regex(/^[A-Z]{2}$/, 'Country must be a 2-letter ISO code (e.g. DE)'), z.null()]).optional()

const trimmedNullableString = z.union([z.string().trim(), z.null()]).optional()

/** Emergency contact: name and phone together or not at all (an empty string counts as not given) */
const emergencyPairIssue = {
  message: 'Emergency contact needs both name and phone, or neither',
  path: ['emergencyContactPhone'],
}
const emergencyPairOk = (v: { emergencyContactName?: string | null; emergencyContactPhone?: string | null }): boolean =>
  Boolean(v.emergencyContactName?.trim()) === Boolean(v.emergencyContactPhone?.trim())

/**
 * direct_debit: the fee is collected by SEPA direct debit, the form asks for
 * bank details. transfer: the member pays by transfer, no bank details are
 * kept (memberService clears them) and the SEPA export leaves them out.
 */
export const PAYMENT_METHODS = ['direct_debit', 'transfer'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

/** A member paying by transfer keeps no bank details: they are cleared */
export function clearBankDetailsForTransfer<T extends Record<string, unknown>>(
  data: T,
  method: PaymentMethod | null | undefined
): T {
  if (method !== 'transfer') {
    return data
  }
  return { ...data, accountHolder: null, iban: null, bic: null }
}

// Schema for creating a new member
const InsertMemberFields = BaseSchema.pick({
  membershipNumber: true,
  firstName: true,
  lastName: true,
  birthDate: true,
  faculty: true,
  studentId: true,
  street: true,
  houseNumber: true,
  postalCode: true,
  city: true,
  country: true,
  phoneLandline: true,
  phoneMobile: true,
  emailUniversity: true,
  emailPrivate: true,
  membershipType: true,
  isHonoraryMember: true,
  payment: true,
  paymentMethod: true,
  membershipStartDate: true,
  membershipEndDate: true,
  applicationSignaturePlace: true,
  applicationSignatureDate: true,
  accountHolder: true,
  ldapUid: true,
  notes: true,
  courseId: true,
  courseOther: true,
  degree: true,
  semester: true,
  messaged: true,
  talkedTo: true,
  briefedAboutClub: true,
  briefedAboutSecurity: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
  publicationConsentAt: true,
  publicationConsentVersion: true,
}).extend({
  membershipNumber: z.union([z.string().trim(), z.null()]).optional(),
  firstName: z.string().trim().min(1, 'First name required'),
  lastName: z.string().trim().min(1, 'Last name required'),
  faculty: trimmedNullableString,
  studentId: trimmedNullableString,
  street: trimmedNullableString,
  houseNumber: trimmedNullableString,
  postalCode: trimmedNullableString,
  city: trimmedNullableString,
  country: countryCode,
  membershipStartDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)'),
  birthDate: z.union([z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)'), z.null()]).optional(),
  applicationSignatureDate: z.union([z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)'), z.null()]).optional(),
  membershipType: z.enum(['regular', 'supporting', 'honorary']).default('regular'),
  isHonoraryMember: z.boolean().default(false),
  payment: z.boolean().optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).default('direct_debit'),
  sepaMandateSignedOn: z.union([mandateDate, z.null()]).optional(),
  emailPrivate: z.union([z.string().trim().email('Invalid email'), z.null()]).optional(),
  emailUniversity: z.union([z.string().trim().email('Invalid email'), z.null()]).optional(),
  applicationSignaturePlace: trimmedNullableString,
  accountHolder: trimmedNullableString,
  // A masked value (DE89****3000) means the form sent back what it was
  // shown - never write that over a real IBAN
  iban: z
    .union([z.string().trim().refine((v) => !v.includes('*'), 'IBAN must not contain *'), z.null()])
    .optional(),
  bic: trimmedNullableString,
  ldapUid: trimmedNullableString,
  notes: trimmedNullableString,
  phoneLandline: phoneValidator,
  phoneMobile: phoneValidator,
  emergencyContactName: trimmedNullableString,
  emergencyContactPhone: phoneValidator,
  publicationConsentAt: z.coerce.date().nullable().optional(),
  publicationConsentVersion: z.string().trim().max(20).nullable().optional(),
  courseId: z.number().int().positive().optional(),
  courseOther: z.union([z.string().trim().max(255), z.null()]).optional(),
  degree: z.union([z.string().trim().max(50), z.null()]).optional(),
  semester: z.number().int().optional(),
  messaged: z.boolean().default(false).optional(),
  talkedTo: z.boolean().default(false).optional(),
  briefedAboutClub: z.boolean().default(false).optional(),
  briefedAboutSecurity: z.boolean().default(false).optional(),
  // Additional field for client-side data, not stored directly in members table
  fields: z.array(z.number().int().positive()).optional(),
})

export const InsertMember = InsertMemberFields.refine(emergencyPairOk, emergencyPairIssue)

// Schema for updating a member
export const UpdateMember = BaseSchema.partial().pick({
  membershipNumber: true,
  firstName: true,
  lastName: true,
  birthDate: true,
  faculty: true,
  studentId: true,
  street: true,
  houseNumber: true,
  postalCode: true,
  city: true,
  country: true,
  phoneLandline: true,
  phoneMobile: true,
  emailUniversity: true,
  emailPrivate: true,
  membershipType: true,
  isHonoraryMember: true,
  payment: true,
  paymentMethod: true,
  membershipStartDate: true,
  membershipEndDate: true,
  applicationSignaturePlace: true,
  applicationSignatureDate: true,
  accountHolder: true,
  ldapUid: true,
  notes: true,
  courseId: true,
  courseOther: true,
  degree: true,
  semester: true,
  messaged: true,
  talkedTo: true,
  briefedAboutClub: true,
  briefedAboutSecurity: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
  publicationConsentAt: true,
}).extend({
  membershipNumber: z.string().trim().min(1, 'Membership number required').optional(),
  firstName: z.string().trim().min(1, 'First name required').optional(),
  lastName: z.string().trim().min(1, 'Last name required').optional(),
  faculty: trimmedNullableString,
  studentId: trimmedNullableString,
  street: trimmedNullableString,
  houseNumber: trimmedNullableString,
  postalCode: trimmedNullableString,
  city: trimmedNullableString,
  country: countryCode,
  membershipStartDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)').optional(),
  membershipEndDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)').optional().nullable(),
  birthDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)').optional().nullable(),
  applicationSignatureDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)').optional().nullable(),
  membershipType: z.enum(['regular', 'supporting', 'honorary']).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  sepaMandateSignedOn: z.union([mandateDate, z.null()]).optional(),
  emailPrivate: z.union([z.string().trim().email('Invalid email'), z.null()]).optional(),
  emailUniversity: z.union([z.string().trim().email('Invalid email'), z.null()]).optional(),
  applicationSignaturePlace: trimmedNullableString,
  accountHolder: trimmedNullableString,
  iban: z
    .union([z.string().trim().refine((v) => !v.includes('*'), 'IBAN must not contain *'), z.null()])
    .optional(),
  bic: trimmedNullableString,
  ldapUid: trimmedNullableString,
  notes: trimmedNullableString,
  phoneLandline: phoneValidator,
  phoneMobile: phoneValidator,
  emergencyContactName: trimmedNullableString,
  emergencyContactPhone: phoneValidator,
  // Update can only withdraw (null); a consent is given by the applicant
  publicationConsentAt: z.null().optional(),
  courseId: z.number().int().positive().optional(),
  courseOther: z.union([z.string().trim().max(255), z.null()]).optional(),
  degree: z.union([z.string().trim().max(50), z.null()]).optional(),
  semester: z.number().int().optional(),
  messaged: z.boolean().optional(),
  talkedTo: z.boolean().optional(),
  briefedAboutClub: z.boolean().optional(),
  briefedAboutSecurity: z.boolean().optional(),
}).refine(
  // A partial update may carry only one of the two; the pair is judged when both are sent
  (v) => v.emergencyContactName === undefined || v.emergencyContactPhone === undefined || emergencyPairOk(v),
  emergencyPairIssue
)

// Schema for filtering members
export const MemberFilter = z.object({
  search: z.string().optional(),
  membershipType: z.enum(['regular', 'supporting', 'honorary']).optional(),
  isActive: z.union([
    z.boolean(),
    z.string().transform(val => val === 'true')
  ]).optional(), // membershipEndDate IS NULL
  isHonoraryMember: z.union([
    z.boolean(),
    z.string().transform(val => val === 'true')
  ]).optional(),
  // Photo/video/social media consent: given, withdrawn or no answer stored yet
  publicationConsent: z.enum([...PUBLICATION_CONSENT_STATES, 'reconfirm']).optional(),
  limit: z.coerce.number().int().positive().max(5000).default(50).optional(),
})

/**
 * What a member may change on their own record (PATCH /me). strict(): every
 * other key, bank details, names, mail and membership data included, is a 400.
 * The LDAP mail carries send rights, so no e-mail field is on this list.
 */
export const OWN_MEMBER_FIELDS = [
  'street', 'houseNumber', 'postalCode', 'city', 'country',
  'phoneLandline', 'phoneMobile',
  'emergencyContactName', 'emergencyContactPhone',
] as const

// No control characters (newlines, tabs, NUL...): these fields end up in letters, PDFs and LDAP
const noControl = (v: string): boolean => !/\p{C}/u.test(v)
const ownText = (max: number) =>
  z.union([z.string().trim().max(max).refine(noControl, 'Control characters are not allowed'), z.null()]).optional()

export const UpdateOwnMember = z
  .strictObject({
    street: ownText(255),
    houseNumber: ownText(20),
    postalCode: ownText(20),
    city: ownText(100),
    country: countryCode,
    phoneLandline: phoneValidator,
    phoneMobile: phoneValidator,
    emergencyContactName: ownText(200),
    emergencyContactPhone: phoneValidator,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'No field given' })
  .refine(
    (v) => v.emergencyContactName === undefined || v.emergencyContactPhone === undefined || emergencyPairOk(v),
    emergencyPairIssue
  )
export type UpdateOwnMemberType = z.infer<typeof UpdateOwnMember>

/** PUT /me/consent/publication: give (true) or withdraw (false), nothing else */
export const OwnPublicationConsent = z.strictObject({ given: z.boolean() })

export const DeleteMember = z.object({
  id: z.coerce.number().int().positive(),
})

export type RawMember = typeof members.$inferSelect
export type InsertMemberType = z.infer<typeof InsertMember>
export type UpdateMemberType = z.infer<typeof UpdateMember>
export type MemberFilterType = z.infer<typeof MemberFilter>

// Relaxed schema for CSV imports - no strict validation
export const InsertMemberImport = InsertMemberFields.extend({
  // Allow any email format in CSV imports
  emailPrivate: z.string().optional().nullable(),
  emailUniversity: z.string().optional().nullable(),
  // Allow flexible phone formats in CSV imports
  phoneLandline: z.string().optional().nullable(),
  phoneMobile: z.string().optional().nullable(),
  // Allow flexible date formats in CSV imports (will be parsed separately)
  birthDate: z.string().optional().nullable(),
  applicationSignatureDate: z.string().optional().nullable(),
  membershipStartDate: z.string().optional(),
  membershipEndDate: z.string().optional().nullable(),
})

export type InsertMemberImportType = z.infer<typeof InsertMemberImport>
