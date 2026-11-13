export type SequenceType = 'FRST' | 'RCUR' | 'OOFF' | 'FNAL'

export type SepaParty = {
  name: string
  iban: string
  bic?: string | null
}

export type SepaTransaction = {
  endToEndId: string
  /** Integer cents, > 0 */
  amountCents: number
  mandateId: string
  /** YYYY-MM-DD */
  mandateSignedOn: string
  debtor: SepaParty
  remittance: string
  amendment?: {
    originalIban?: string
    /** Debtor changed bank within the same IBAN-less scheme: "SMNDA" marker */
    originalDebtorAgentSmnda?: boolean
  }
}

export type Pain008Input = {
  msgId: string
  createdAt: Date
  initiatingPartyName: string
  creditor: SepaParty & { creditorId: string }
  /** YYYY-MM-DD, must be a TARGET business day */
  collectionDate: string
  localInstrument?: 'CORE'
  /** Default RCUR (all collections since the SDD Core rulebook 2016) */
  sequenceType?: SequenceType
  transactions: SepaTransaction[]
}

export type SepaProblem = {
  /** e.g. `transactions[3].debtor.iban` */
  path: string
  code: string
}

/** Lists every problem at once; messages carry paths and codes, never IBANs or names */
export class SepaValidationError extends Error {
  readonly problems: SepaProblem[]

  constructor(problems: SepaProblem[]) {
    super(`Invalid SEPA input: ${problems.map((p) => `${p.path} (${p.code})`).join(', ')}`)
    this.name = 'SepaValidationError'
    this.problems = problems
  }
}
