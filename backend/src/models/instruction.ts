// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'
import { signatureDataUrl, signedPlace } from '../common/signature'

const InstructionFields = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().max(20_000),
  // NULL = once, never expires
  validityMonths: z.number().int().min(1).max(600).nullable(),
  appliesToAll: z.boolean(),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
  fieldIds: z.array(z.number().int().positive()).max(100),
})

export const CreateInstruction = InstructionFields.partial({ description: true, validityMonths: true, appliesToAll: true, active: true, sortOrder: true, fieldIds: true })

/** bumpVersion: the content changed, everybody has to sign again */
export const UpdateInstruction = InstructionFields.partial().extend({ bumpVersion: z.boolean().optional() })

export const SignInstruction = z.strictObject({
  // The version the member saw: a stale text must not be signed
  version: z.number().int().positive(),
  signaturePng: signatureDataUrl,
  signedPlace,
})

export const PaperEntry = z.strictObject({
  instructionId: z.number().int().positive(),
  receivedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD)')
    // Round trip: Date.parse rolls 2026-02-30 over to March
    .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, 'Invalid date')
    .refine((d) => d <= new Date().toISOString().slice(0, 10), 'Date must not be in the future'),
  note: z.string().trim().max(500).optional(),
})
export const UpdatePaperEntry = PaperEntry.omit({ instructionId: true }).partial().extend({ note: z.string().trim().max(500).nullable().optional() })
export type PaperEntryType = z.infer<typeof PaperEntry>

export const AssignInstruction = z.strictObject({ memberId: z.number().int().positive() })

export const OverviewQuery = z.object({
  missing: z.enum(['true', 'false']).default('false'),
  instructionId: z.coerce.number().int().positive().optional(),
})

export type CreateInstructionType = z.infer<typeof CreateInstruction>
export type UpdateInstructionType = z.infer<typeof UpdateInstruction>
export type SignInstructionType = z.infer<typeof SignInstruction>
