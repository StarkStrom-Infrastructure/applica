import type { Pain008Input } from '../types'

/** Synthetic data only (test IBAN of the German Bundesbank examples, test creditor ID) */
export const baseInput = (): Pain008Input => ({
  msgId: 'MSG-2027-01-0001',
  createdAt: new Date('2027-01-04T09:30:15.123Z'),
  initiatingPartyName: 'Beispielverein e.V.',
  creditor: {
    name: 'Beispielverein e.V.',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
    creditorId: 'DE98ZZZ09999999999',
  },
  collectionDate: '2027-01-18',
  transactions: [
    {
      endToEndId: 'BV-2027-0001',
      amountCents: 1500,
      mandateId: 'BEISPIEL1001',
      mandateSignedOn: '2024-10-01',
      debtor: { name: 'Erika Mustermann', iban: 'DE89 3704 0044 0532 0130 00', bic: 'COBADEFFXXX' },
      remittance: 'Mitgliedsbeitrag 2027',
    },
    {
      endToEndId: 'BV-2027-0002',
      amountCents: 1999,
      mandateId: 'BEISPIEL1002',
      mandateSignedOn: '2025-03-15',
      debtor: { name: 'Max Mustermann', iban: 'DE02120300000000202051' },
      remittance: 'Mitgliedsbeitrag 2027',
      amendment: { originalIban: 'DE02500105170137075030', originalDebtorAgentSmnda: true },
    },
  ],
})
