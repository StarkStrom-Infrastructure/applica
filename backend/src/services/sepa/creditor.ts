import type { getConfig } from '../../config'
import type { SepaParty } from './types'

type SepaConfig = ReturnType<typeof getConfig>['sepa']

/**
 * The club's side of a pain.008 file, from the SEPA_* settings (SEPA PR 3 uses it).
 * Null while IBAN or creditor id are unset; the address only when a town is set.
 */
export function sepaCreditorFromConfig(sepa: SepaConfig): (SepaParty & { creditorId: string }) | null {
  if (!sepa.creditorIban || !sepa.creditorId) return null
  const a = sepa.creditorAddress
  return {
    name: sepa.creditorName,
    iban: sepa.creditorIban,
    bic: sepa.creditorBic ?? null,
    creditorId: sepa.creditorId,
    address: a.town
      ? { street: a.street ?? null, buildingNumber: a.buildingNumber ?? null, postCode: a.postcode ?? null, town: a.town, country: a.country }
      : null,
  }
}
