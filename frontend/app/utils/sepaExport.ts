/**
 * Who ends up in which SEPA file.
 *
 * This is the part of the export worth getting right: a member in the wrong
 * file means a first debit collected as a recurring one, and an unusable
 * IBAN means a returned debit and a fee. It lives here rather than in the
 * dialog so it can be tested without a browser.
 */

/** Only the fields the split actually looks at */
export type SepaCandidate = {
  membershipNumber?: string | null
  firstName?: string | null
  lastName?: string | null
  emailPrivate?: string | null
  emailUniversity?: string | null
  membershipStartDate?: string | null
  membershipEndDate?: string | null
  payment?: boolean | null
  iban: string | null
  bic: string | null
}

export type SepaSplit<T> = {
  /** First debit: the membership started after the cutoff */
  erstlastschrift: T[]
  /** Recurring debit: started on or before the cutoff */
  folgelastschrift: T[]
  /** Left out because the stored IBAN cannot be debited, named for the dialog */
  invalidIban: string[]
  /** Left out for a missing BIC, email, membership number, or no payment */
  incomplete: T[]
}

export function describeMember(member: SepaCandidate): string {
  return `${member.membershipNumber ?? '?'} ${member.lastName}, ${member.firstName}`
}

/**
 * @param isValidIban injected so this file needs no IBAN library of its own;
 *        the dialog passes the same validator the forms use
 */
export function splitForSepa<T extends SepaCandidate>(
  members: T[],
  options: {
    folgelastschriftCutoff: Date
    terminatedUntil: Date | null
    isValidIban: (iban: string) => boolean
  }
): SepaSplit<T> {
  const { folgelastschriftCutoff, terminatedUntil, isValidIban } = options

  const invalidIban = members
    .filter((m) => m.iban && !isValidIban(m.iban))
    .map(describeMember)

  const debitable = members.filter(
    (m) => m.iban && isValidIban(m.iban) && m.bic && m.membershipNumber && m.payment !== false
  )

  // A member without any address cannot be told about the debit
  const incomplete = debitable.filter((m) => !m.emailPrivate && !m.emailUniversity)
  const reachable = debitable.filter((m) => m.emailPrivate || m.emailUniversity)

  // Someone who left on or before the cutoff is not debited again. Without a
  // cutoff, nobody who has left is included at all.
  const current = reachable.filter((m) => {
    if (!m.membershipEndDate) {
      return true
    }
    return terminatedUntil ? new Date(m.membershipEndDate) > terminatedUntil : false
  })

  const erstlastschrift: T[] = []
  const folgelastschrift: T[] = []

  for (const member of current) {
    const start = member.membershipStartDate ? new Date(member.membershipStartDate) : null
    if (start && start <= folgelastschriftCutoff) {
      folgelastschrift.push(member)
    } else {
      erstlastschrift.push(member)
    }
  }

  return { erstlastschrift, folgelastschrift, invalidIban, incomplete }
}
