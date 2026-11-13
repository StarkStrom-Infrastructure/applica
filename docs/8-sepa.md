# SEPA direct debit

`backend/src/services/sepa/` is a pure builder for SEPA Core direct-debit files (no database, no routes). Runs, routes and mails build on it.

| File | Purpose |
|---|---|
| `pain008.ts` | `buildPain008(input)` returns the XML string, one `PmtInf` per file |
| `validate.ts` | IBAN/BIC (`ibantools`), creditor ID, amounts, TARGET collection date; throws `SepaValidationError` listing all problems by path (`transactions[3].debtor.iban`), never with IBANs or names |
| `charset.ts` | Transliteration to the SEPA Latin set, identifier rules, field lengths (names 70, remittance 140, ids 35) |
| `targetCalendar.ts` | TARGET business days (weekends, 1 Jan, Good Friday, Easter Monday, 1 May, 25/26 Dec) |
| `mandate.ts` | `mandateReference(prefix, number)`, same result as the member export (`EXAMPLECLUB<number>`); never rewritten, must already be valid |

## Format

pain.008.001.08 (DK Anlage 3, GBIC_5) is the only format; the club's bank accepts it. Sequence type is `RCUR` for all collections (since the SDD Core rulebook 2016 no `FRST` is required); `FRST`, `OOFF` and `FNAL` can be set. Counts and `CtrlSum` are computed from integer cents. Missing BIC becomes `NOTPROVIDED`. Debtors from SEPA countries outside the EEA (GB, CH, MC, SM, VA, AD, ...) need a BIC and a structured address (town and country at least), and the creditor address must be set; the builder writes a debtor address only in that case.

Texts are transliterated (`ä` to `ae`, `ß` to `ss`, other accents stripped, remaining characters replaced by a space) and cut to length. Identifiers (message, end-to-end, mandate IDs) are validated, not altered, because they must match the signed mandate.

## Tests

`bun test src/services/sepa`: golden file, charset, calendar, validation and structural checks (element order per pain.008.001.08, constants, `NbOfTxs`/`CtrlSum` consistency, field lengths, charset, identifier rules, namespace). The official schema is not in the repo and not used in CI, because its licence terms are restrictive. Schema validation happens at the bank upload (first a test file with a single member); an operator can also validate locally against their own copy of the DK GBIC_5 schema (`xmllint --noout --schema <xsd> file.xml`). To refresh the golden file: `UPDATE_GOLDEN=1 bun test src/services/sepa`.
