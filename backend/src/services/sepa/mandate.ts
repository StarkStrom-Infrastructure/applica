// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { MAX_ID, isValidSepaIdentifier } from './charset'

/**
 * Mandate reference: the prefix directly followed by the membership number
 * (`EXAMPLECLUB3001` for the club's existing mandates). The reference is never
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
