import { MAX_ID, isValidSepaIdentifier } from './charset'

/**
 * Mandate reference, identical to the member export in the frontend
 * (SepaExportDialog.vue builds `EXAMPLECLUB${membershipNumber}`): the
 * prefix directly followed by the membership number. The reference is never
 * rewritten, it must already be valid, because it has to match the mandate
 * the member signed.
 */
export const mandateReference = (prefix: string, membershipNumber: string | number): string => {
  const reference = `${prefix}${membershipNumber}`
  if (reference.length > MAX_ID) {
    throw new RangeError(`Mandate reference exceeds ${MAX_ID} characters`)
  }
  if (!isValidSepaIdentifier(reference)) {
    throw new RangeError('Mandate reference contains characters outside the SEPA identifier set')
  }
  return reference
}
