import { z } from 'zod'
import { isValidPhone, PHONE_FORMAT_MESSAGE } from '../common/phone'

/** Winter semesters as "WS 2025/26", summer semesters as "SS 2026" */
export const SEMESTER_PATTERN = /^(WS \d{4}\/\d{2}|SS \d{4})$/

const isConsistentSemester = (semester: string): boolean => {
  const winter = /^WS (\d{4})\/(\d{2})$/.exec(semester)
  return !winter || (Number(winter[1]) + 1) % 100 === Number(winter[2])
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

const Claim = NoticeOptions.extend({
  semesters: z
    .array(z.string().regex(SEMESTER_PATTERN).refine(isConsistentSemester))
    .min(1)
    .max(12)
    .refine((list) => new Set(list).size === list.length, { message: 'Duplicate semester' }),
  chargebackFeeCents: z.number().int().min(0).max(100_000).default(0),
})

export const DunningPreview = Claim.extend({ memberId: z.number().int().positive().max(2_147_483_647) })
export const DunningSend = Claim.extend({
  memberIds: z.array(z.number().int().positive().max(2_147_483_647)).min(1).max(200),
})
export const DunningSecondNotice = NoticeOptions
export const DunningStatusUpdate = z.object({ status: z.enum(['open', 'paid', 'cancelled']) })
export const DunningFilter = z.object({ status: z.enum(['open', 'paid', 'cancelled']).optional() })

export type DunningClaim = z.infer<typeof Claim>
export type DunningNoticeOptions = z.infer<typeof NoticeOptions>
export type DunningSkipReason = 'notFound' | 'noEmail' | 'exempt' | 'duplicate' | 'sendFailed'
