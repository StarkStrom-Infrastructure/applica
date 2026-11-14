import { z } from 'zod'

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
/** One fee; far below the 11 digit limit of the file, above is a typo */
const AmountCents = z.number().int().min(1).max(100_000)
/** Remittance text; the builder transliterates and cuts it to 140 characters */
const Remittance = z.string().trim().min(1).max(140)

export const SepaRunCreate = z.object({ collectionDate: IsoDate, amountCents: AmountCents, remittanceInfo: Remittance })
export const SepaRunUpdate = z
  .object({ collectionDate: IsoDate, amountCents: AmountCents, remittanceInfo: Remittance })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' })
