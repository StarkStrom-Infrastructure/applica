export type SepaRunStatus = 'draft' | 'prenotified' | 'exported' | 'cancelled'

export type SepaRun = {
  id: number
  createdBy: string
  createdAt: string
  collectionDate: string
  remittanceInfo: string
  status: SepaRunStatus
  msgId: string
  itemCount: number
  totalCents: number
  exportedAt: string | null
  xmlSha256: string | null
  /** A mail worker is running for this run */
  prenotifying?: boolean
}

export type SepaRunItem = {
  id: number
  /** null once the member was deleted */
  memberId: number | null
  membershipNumber: string | null
  name: string
  amountCents: number
  mandateRef: string
  mandateSignedOn: string
  endToEndId: string
  prenotifiedAt: string | null
  prenotificationError: string | null
  /** Taken out after its notice: not exported */
  removedAt: string | null
  returnStatus: string | null
}

export type SepaExcluded = { memberId: number; name: string; membershipNumber: string | null; reasons: string[] }

export type SepaRunDetail = { run: SepaRun; items: SepaRunItem[]; excluded: SepaExcluded[] }

export type SepaSettings = {
  configured: boolean
  prenotificationDays: number
  defaultAmountCents: number
  defaultRemittance: string
  creditorId: string | null
}

