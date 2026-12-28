// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'
import { isValidPhone, PHONE_FORMAT_MESSAGE } from '../common/phone'

/** Winter semesters as "WS 2025/26", summer semesters as "SS 2026" */
export const SEMESTER_PATTERN = /^(WS \d{4}\/\d{2}|SS \d{4})$/

/** First year a semester fee can have been owed, and how far ahead one may be claimed */
const FIRST_SEMESTER_YEAR = 2000

const isConsistentSemester = (semester: string, now = new Date()): boolean => {
  const winter = /^WS (\d{4})\/(\d{2})$/.exec(semester)
  if (winter && (Number(winter[1]) + 1) % 100 !== Number(winter[2])) return false
  const year = Number(/\d{4}/.exec(semester)?.[0])
  return year >= FIRST_SEMESTER_YEAR && year <= now.getFullYear() + 1
}

/** First and last calendar day of a semester: WS 1 Oct - 31 Mar, SS 1 Apr - 30 Sep */
export function semesterPeriod(semester: string): { start: string; end: string } {
  const year = Number(/\d{4}/.exec(semester)?.[0])
  return semester.startsWith('WS')
    ? { start: `${year}-10-01`, end: `${year + 1}-03-31` }
    : { start: `${year}-04-01`, end: `${year}-09-30` }
}

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Phone = z
  .string()
  .trim()
  .max(50)
  .refine((v) => v === '' || isValidPhone(v), { message: PHONE_FORMAT_MESSAGE })
const FreeText = z.string().trim().max(2000)

const NoticeOptions = z.object({
  dueDate: IsoDate,
  signerPhone: Phone.optional(),
  freeText: FreeText.optional(),
})

const Semesters = z
  .array(z.string().regex(SEMESTER_PATTERN).refine(isConsistentSemester))
  .min(1)
  .max(12)
  .refine((list) => new Set(list).size === list.length, { message: 'Duplicate semester' })

const Claim = NoticeOptions.extend({
  semesters: Semesters,
  chargebackFeeCents: z.number().int().min(0).max(100_000).default(0),
  /** Send even to a member whose notice for the semester was already paid */
  overridePaid: z.boolean().default(false),
})

export const DunningPreview = Claim.extend({ memberId: z.number().int().positive().max(2_147_483_647) })
export const DunningDryRun = Claim.extend({
  memberIds: z.array(z.number().int().positive().max(2_147_483_647)).min(1).max(200),
})
/** confirmHash is the answer of the dry run for exactly this selection and claim */
export const DunningSend = DunningDryRun.extend({ confirmHash: z.string().regex(/^[0-9a-f]{64}$/) })

/**
 * A notice sent outside Applica, recorded afterwards. Stage 2 needs the date
 * and due date of both notices; `dueDate` is the due date of the last one.
 */
const ManualFields = z.object({
  semesters: Semesters,
  amountCents: z.number().int().min(1).max(10_000_000),
  stage: z.union([z.literal(1), z.literal(2)]),
  firstSentOn: IsoDate,
  firstDueDate: IsoDate,
  secondSentOn: IsoDate.optional(),
  secondDueDate: IsoDate.optional(),
  channel: z.enum(['email', 'letter']),
  note: FreeText.optional(),
})
type ManualInput = z.infer<typeof ManualFields>

/** Dates in order, sent dates not in the future; the stage-2 fields only with stage 2 */
export const manualIssues = (v: ManualInput, today: string): string | null => {
  if (v.firstSentOn > today) return 'The date of the first notice is in the future'
  if (v.firstDueDate < v.firstSentOn) return 'The due date is before the date of the first notice'
  if (v.stage === 1) return v.secondSentOn || v.secondDueDate ? 'Stage 1 has no second notice' : null
  if (!v.secondSentOn || !v.secondDueDate) return 'Stage 2 needs the date and the due date of the second notice'
  if (v.secondSentOn > today) return 'The date of the second notice is in the future'
  if (v.secondSentOn < v.firstSentOn) return 'The second notice is dated before the first'
  if (v.secondDueDate < v.secondSentOn) return 'The due date is before the date of the second notice'
  return null
}

export const DunningManualUpdate = ManualFields
export const DunningManual = ManualFields.extend({ memberId: z.number().int().positive().max(2_147_483_647) })

export const DunningSecondNotice = NoticeOptions
export const DunningStatusUpdate = z.object({
  status: z.enum(['open', 'paid', 'cancelled']),
  /** Required to reopen a closed case */
  reason: z.string().trim().min(3).max(500).optional(),
})
export const DunningFilter = z.object({ status: z.enum(['open', 'paid', 'cancelled']).optional() })

export type DunningManualInput = ManualInput
export type DunningClaim = z.infer<typeof Claim>
export type DunningNoticeOptions = z.infer<typeof NoticeOptions>
export type DunningSkipReason =
  | 'notFound'
  | 'noEmail'
  | 'exempt'
  | 'honorary'
  | 'notMember'
  | 'duplicate'
  | 'alreadyPaid'
  | 'sendFailed'
