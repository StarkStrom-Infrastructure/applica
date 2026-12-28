// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { mandateReference } from './mandate'
import { addDays, isTargetBusinessDay, parseIsoDate } from './targetCalendar'
import { validatePain008 } from './validate'
import type { Pain008Input, SepaParty, SepaTransaction } from './types'

/**
 * Pure rules of a SEPA run (no database, no mail): collection date check and
 * member eligibility. The service in services/sepaRuns.ts applies them.
 */

export type CollectionDateProblem = 'invalid' | 'not_target_business_day' | 'too_early'

/**
 * The date must be a TARGET business day and at least `prenotificationDays`
 * calendar days after `today` (the prenotification must reach the member in time).
 */
export const collectionDateProblem = (date: string, today: string, prenotificationDays: number): CollectionDateProblem | null => {
  if (!parseIsoDate(date)) return 'invalid'
  if (!isTargetBusinessDay(date)) return 'not_target_business_day'
  return date < addDays(today, prenotificationDays) ? 'too_early' : null
}

export type MemberForRun = {
  id: number
  membershipNumber: string | null
  firstName: string
  lastName: string
  accountHolder: string | null
  /** Decrypted; null if none or unreadable */
  iban: string | null
  bic: string | null
  email: string | null
  country: string | null
  street: string | null
  houseNumber: string | null
  postalCode: string | null
  city: string | null
  paymentMethod: 'direct_debit' | 'transfer'
  /** false = opted out of fee collection */
  payment: boolean | null
  sepaMandateSignedOn: string | null
  membershipEndDate: string | null
  /** Set by a return debit (MD01/MD06): the mandate signed on this day is void; a different date clears it */
  invalidMandateSignedOn?: string | null
  /** Set by a return debit (AC01/AC04/AC06): fingerprint of the IBAN that failed; a different IBAN clears it */
  invalidIbanFingerprint?: string | null
}

type Fingerprint = (iban: string, asStored?: boolean) => string

/** A flag from before 1.33.0 carries the fingerprint of the IBAN as stored, spaces included */
const isFlaggedIban = (iban: string, flag: string | null | undefined, fingerprintOf: Fingerprint): boolean =>
  !!flag && (fingerprintOf(iban) === flag || fingerprintOf(iban, true) === flag)

export type ExclusionReason =
  | 'no_membership_number'
  | 'invalid_mandate_reference'
  | 'no_mandate_date'
  | 'no_iban'
  | 'no_email'
  | 'invalid_iban'
  | 'invalid_bic'
  | 'invalid_name'
  | 'missing_bic_or_address'
  | 'invalid_address'
  | 'in_other_run'
  | 'mandate_invalid'
  | 'iban_invalid'

export type RunCandidate = { member: MemberForRun; mandateRef: string; transaction: SepaTransaction }
export type Excluded = { memberId: number; reasons: ExclusionReason[] }

/** Active: no end date, or one still ahead (like memberService) */
export const isActiveOn = (member: Pick<MemberForRun, 'membershipEndDate'>, today: string): boolean =>
  !member.membershipEndDate || member.membershipEndDate > today

/** Members who are expected to pay by direct debit; everybody else is not part of a run and not "excluded" */
export const isDirectDebitMember = (member: MemberForRun, on: string): boolean =>
  member.paymentMethod === 'direct_debit' && member.payment !== false && isActiveOn(member, on)

export const debtorOf = (m: MemberForRun): SepaParty => ({
  name: m.accountHolder?.trim() || `${m.firstName} ${m.lastName}`.trim(),
  iban: m.iban ?? '',
  bic: m.bic,
  address: m.city && m.country ? { street: m.street, buildingNumber: m.houseNumber, postCode: m.postalCode, town: m.city, country: m.country } : null,
})

const REASON_BY_CODE: Record<string, ExclusionReason> = {
  'debtor.iban:invalid_iban': 'invalid_iban',
  'debtor.bic:invalid_bic': 'invalid_bic',
  'debtor.bic:required_non_eea': 'missing_bic_or_address',
  'debtor.address:required_non_eea': 'missing_bic_or_address',
  'debtor.name:empty_name': 'invalid_name',
  'debtor.address.town:empty_town': 'invalid_address',
  'debtor.address.country:invalid_country': 'invalid_address',
}

export type RunContext = {
  today: string
  collectionDate: string
  amountCents: number
  remittance: string
  mandatePrefix: string
  creditor: SepaParty & { creditorId: string }
  msgId?: string
  /** Members who are already in another open run with this collection date */
  inOtherRun?: ReadonlySet<number>
  /** Keyed IBAN fingerprint; needed to apply `invalidIbanFingerprint` */
  fingerprintOf?: Fingerprint
  endToEndId: (member: MemberForRun) => string
}

/**
 * Splits the direct-debit members into those that go into the file and those
 * that don't, each with its reasons. The pain.008 validation runs once over
 * all candidates; its `transactions[i]` paths are mapped back to member ids,
 * so the treasurer sees names instead of indices. Problems that are not a
 * member's (creditor, date) come back as `global` and block the run.
 */
export const planRun = (
  members: MemberForRun[],
  ctx: RunContext
): { candidates: RunCandidate[]; excluded: Excluded[]; global: string[] } => {
  const excluded: Excluded[] = []
  const prepared: RunCandidate[] = []

  for (const member of members.filter((m) => isDirectDebitMember(m, ctx.collectionDate))) {
    const reasons: ExclusionReason[] = []
    let mandateRef = ''
    if (!member.membershipNumber) reasons.push('no_membership_number')
    else {
      try {
        mandateRef = mandateReference(ctx.mandatePrefix, member.membershipNumber)
      } catch {
        reasons.push('invalid_mandate_reference')
      }
    }
    if (!member.sepaMandateSignedOn) reasons.push('no_mandate_date')
    else if (member.invalidMandateSignedOn && member.invalidMandateSignedOn === member.sepaMandateSignedOn) reasons.push('mandate_invalid')
    if (!member.iban) reasons.push('no_iban')
    else if (ctx.fingerprintOf && isFlaggedIban(member.iban, member.invalidIbanFingerprint, ctx.fingerprintOf)) reasons.push('iban_invalid')
    if (!member.email) reasons.push('no_email')
    if (ctx.inOtherRun?.has(member.id)) reasons.push('in_other_run')
    if (reasons.length > 0) {
      excluded.push({ memberId: member.id, reasons })
      continue
    }
    prepared.push({
      member,
      mandateRef,
      transaction: {
        endToEndId: ctx.endToEndId(member),
        amountCents: ctx.amountCents,
        mandateId: mandateRef,
        mandateSignedOn: member.sepaMandateSignedOn as string,
        debtor: debtorOf(member),
        remittance: ctx.remittance,
      },
    })
  }

  const problems = validatePain008({
    msgId: ctx.msgId ?? 'PLAN',
    createdAt: new Date(),
    initiatingPartyName: ctx.creditor.name,
    creditor: ctx.creditor,
    collectionDate: ctx.collectionDate,
    transactions: prepared.map((c) => c.transaction),
  })
  const reasonsOf = new Map<number, Set<ExclusionReason>>()
  const global: string[] = []
  for (const p of problems) {
    const m = /^transactions\[(\d+)\]\.(.+)$/.exec(p.path)
    const candidate = m ? prepared[Number(m[1])] : undefined
    if (!m || !candidate) {
      // An empty list is no creditor problem, the caller reports it
      if (p.path !== 'transactions') global.push(`${p.path}:${p.code}`)
      continue
    }
    // endToEndId, amount and mandate id are ours and valid by construction; a hit is a bug, keep it visible
    const reason = REASON_BY_CODE[`${m[2]}:${p.code}`]
    if (!reason) global.push(`${p.path}:${p.code}`)
    else {
      const set = reasonsOf.get(candidate.member.id) ?? new Set()
      set.add(reason)
      reasonsOf.set(candidate.member.id, set)
    }
  }
  for (const [memberId, set] of reasonsOf) excluded.push({ memberId, reasons: [...set] })

  return { candidates: prepared.filter((c) => !reasonsOf.has(c.member.id)), excluded, global }
}

/** The file input for a run (also used by the export, from the frozen items) */
export const runInput = (
  run: { msgId: string; createdAt: Date; collectionDate: string },
  creditor: SepaParty & { creditorId: string },
  transactions: SepaTransaction[]
): Pain008Input => ({
  msgId: run.msgId,
  createdAt: run.createdAt,
  initiatingPartyName: creditor.name,
  creditor,
  collectionDate: run.collectionDate,
  localInstrument: 'CORE',
  sequenceType: 'RCUR',
  transactions,
})

export type ExportProblem = { memberId: number | null; code: string }

/**
 * Re-check of an item at export time: the member must still be the one the
 * notice went to. `fingerprintOf` is the keyed IBAN fingerprint (never the IBAN).
 */
export const exportRecheck = (
  member: (MemberForRun & { minimisedAt: Date | null }) | null,
  item: { ibanFingerprint: string | null; mandateSignedOn?: string },
  collectionDate: string,
  fingerprintOf: Fingerprint
): string | null => {
  if (!member) return 'member_gone'
  if (member.minimisedAt) return 'member_minimised'
  if (member.paymentMethod !== 'direct_debit' || member.payment === false) return 'not_direct_debit'
  if (!isActiveOn(member, collectionDate)) return 'membership_ended'
  if (!member.iban) return 'no_iban'
  if (!item.ibanFingerprint || fingerprintOf(member.iban) !== item.ibanFingerprint) return 'iban_changed'
  // Cleared or changed since the notice: the file would carry a mandate that no longer stands
  if (item.mandateSignedOn && member.sepaMandateSignedOn !== item.mandateSignedOn) return 'mandate_invalid'
  // A return debit (in another run) voided the mandate or the IBAN after this item was noticed
  const voidMandate = member.invalidMandateSignedOn
  if (voidMandate && (voidMandate === member.sepaMandateSignedOn || voidMandate === item.mandateSignedOn)) return 'mandate_invalid'
  if (isFlaggedIban(member.iban, member.invalidIbanFingerprint, fingerprintOf)) return 'iban_invalid'
  return null
}
