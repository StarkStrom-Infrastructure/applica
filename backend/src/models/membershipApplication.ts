// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'
import { isValidIBAN } from 'ibantools'
import { membershipApplications } from '../db/schema'
import { isValidPhone, PHONE_FORMAT_MESSAGE } from '../common/phone'
import { signatureDataUrl, signedPlace } from '../common/signature'
import { isPlainName } from '../common/personName'

/**
 * Validation of the public membership application form. Stricter than the
 * member schemas: everything the paper form requires is mandatory here, and
 * the request comes from the open internet.
 */

const phoneValidator = z
  .string()
  .trim()
  .refine(isValidPhone, { message: PHONE_FORMAT_MESSAGE })

const NAME_ADDRESS_MESSAGE = 'Names must not contain web or mail addresses'
const personName = (required: string, max: number) =>
  z.string().trim().min(1, required).max(max).refine((v) => isPlainName(v), NAME_ADDRESS_MESSAGE)

const dateString = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)')

// Must be true - the form cannot be submitted without these four declarations
const requiredConsent = z.literal(true, { message: 'Consent is required' })

export const InsertMembershipApplication = z.object({
  // Person
  firstName: personName('First name required', 100),
  lastName: personName('Last name required', 100),
  birthDate: dateString,
  faculty: z.string().trim().min(1, 'Faculty required').max(255),
  studentId: z.string().trim().min(1, 'Student ID required').max(50),

  // Address
  street: z.string().trim().min(1, 'Street required').max(255),
  houseNumber: z.string().trim().min(1, 'House number required').max(20),
  postalCode: z.string().trim().min(1, 'Postal code required').max(20),
  city: z.string().trim().min(1, 'City required').max(100),

  // Contact - the private address receives the confirmation mail
  phoneLandline: z.union([phoneValidator, z.literal(''), z.null()]).optional(),
  phoneMobile: phoneValidator,
  emailUniversity: z.string().trim().email('Invalid email').max(255),
  emailPrivate: z.string().trim().toLowerCase().email('Invalid email').max(255),

  // Studies
  courseId: z.number().int().positive().optional(),
  // Free text for a course that isn't in the list
  courseOther: z.string().trim().max(255).optional(),
  degree: z.union([z.string().trim().max(50), z.null()]).optional(),
  semester: z.number().int().min(1).max(30).optional(),
  fields: z.array(z.number().int().positive()).max(20).optional(),

  // Emergency contact - who to call in an accident
  // Optional, but name and phone only together (see refine below)
  emergencyContactName: z.string().trim().max(200)
    .refine((v) => isPlainName(v, { slashes: true }), NAME_ADDRESS_MESSAGE)
    .optional(),
  emergencyContactPhone: z.union([phoneValidator, z.literal('')]).optional(),

  // SEPA
  accountHolder: z.string().trim().min(1, 'Account holder required').max(255)
    .refine((v) => isPlainName(v, { slashes: true }), NAME_ADDRESS_MESSAGE),
  iban: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, '').toUpperCase())
    .pipe(z.string().refine((v) => isValidIBAN(v), 'Invalid IBAN')),
  bic: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/, 'Invalid BIC')),

  // Signature and the four declarations of the paper form
  signaturePng: signatureDataUrl,
  signedPlace,
  consentStatutes: requiredConsent,
  consentSepa: requiredConsent,
  consentNda: requiredConsent,
  consentPrivacy: requiredConsent,
  // Voluntary: publication of photos and name. Absent or false = not given.
  consentPublication: z.boolean().optional(),

  // Spam protection: a field hidden in the form that only bots fill in
  website: z.union([z.literal(''), z.undefined()]).optional(),

  // Solved captcha, when one is configured (see common/captcha.ts). Checked
  // in the route, not here, because the check is asynchronous.
  captchaToken: z.string().max(5000).optional(),
})
  .refine((v) => Boolean(v.emergencyContactName) === Boolean(v.emergencyContactPhone), {
    message: 'Emergency contact needs both name and phone, or neither',
    path: ['emergencyContactPhone'],
  })

export const ConfirmMembershipApplication = z.object({
  token: z.string().min(20).max(100),
})

export type RawMembershipApplication = typeof membershipApplications.$inferSelect
export type InsertMembershipApplicationType = z.infer<typeof InsertMembershipApplication>
