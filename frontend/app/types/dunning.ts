export type DunningStatus = 'open' | 'paid' | 'cancelled'

export type DunningAccess =
  | { allowed: false }
  | { allowed: true; signerName: string; signerPhone: string; semesterFeeCents: number }

export type DunningCase = {
  id: number
  memberId: number
  firstName: string
  lastName: string
  membershipNumber: string | null
  membershipEndDate: string | null
  semesters: string[]
  amountCents: number
  chargebackFeeCents: number
  stage: number
  /** 'sepa_return': opened by a returned direct debit, no notice sent yet */
  origin?: 'notice' | 'sepa_return'
  /** false for a return case until the Rücklastschrift-Info went out */
  noticeSent?: boolean
  dueDate: string
  status: DunningStatus
  recipientEmail: string
  firstSentAt: string | null
  firstSentBy: string | null
  secondSentAt: string | null
  secondSentBy: string | null
  closedAt: string | null
  closedBy: string | null
}

export type DunningPreview = { recipient: string | null; subject: string; text: string }

export type DunningNoticeBody = {
  dueDate: string
  signerPhone?: string
  freeText?: string
  semesters?: string[]
  chargebackFeeCents?: number
}

export type DunningSendResult =
  | { memberId: number; status: 'sent'; caseId: number }
  | { memberId: number; status: 'skipped'; reason: string }

export type DunningDryRun = {
  count: number
  total: number
  hash: string
  skipped: Array<{ memberId: number; reason: string }>
}
