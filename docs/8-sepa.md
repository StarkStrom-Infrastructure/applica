# SEPA direct debit

`backend/src/services/sepa/` is a pure builder for SEPA Core direct-debit files (no database, no routes). `services/sepaRuns.ts`, `routes/sepa.ts` and the board page `/sepa` build runs on it.

## Workflow (board only)

1. **Draft.** Collection date, amount per member and remittance text (defaults from `DUNNING_SEMESTER_FEE_CENTS` and the club name). The date must be a TARGET business day and at least `SEPA_PRENOTIFICATION_DAYS` (default 14) calendar days ahead. All members who are still members on the collection date, pay by direct debit (not opted out) with membership number, mandate date, email address and a valid IBAN go into the run. Everybody else who pays by direct debit is listed by name with the reason (missing mandate date, invalid IBAN, no email, BIC/address missing outside the EEA, ...), so the treasurer can fix the data and create a new draft. Until the first mail is out, amount, date and text can change and single members can be removed.
2. **Prenotifications.** One bilingual email per member: amount, collection date, mandate reference, creditor ID, masked IBAN. The button starts a background worker (one per run, DB lock) and the page polls; one mail every 250 ms. An item is claimed before its mail goes out and counts as notified only after the mail was accepted, so a crash re-sends at most one mail (stale claims expire after 5 minutes) and never skips one. A failure is recorded as an error class and retried by the next click. The run becomes `prenotified` when every item has its notice. From the first claim on, amount, date and text are fixed; single members can still be taken out (they are then not exported, the item stays as record of the notice). A member can only be in one open (not cancelled) run per collection date.
3. **Export.** Only for a `prenotified` run, while the collection date is ahead and every notice was sent at least the lead time before it. Before the file is built every member is checked again: still a member on the collection date, not minimised, still paying by direct debit, the mandate date the item was made with, and the same IBAN as in the notice (keyed HMAC fingerprint per item, never the IBAN). Otherwise the answer is 409 with the item and member ids; the board removes those items or cancels. The file (pain.008.001.08, CORE, all RCUR) is built from the frozen items and the members' current bank details, validated, and stored encrypted with its SHA-256; downloading again returns the same bytes and is audited too. The file name is the message id (`SDD-<date>-<run>.xml`).
4. **Return debits** (exported runs only), see below.
5. **Cancel** is possible until the file is exported. Every state change is written to the audit log (ids, counts, hash, never IBANs or names).

## Return debits

The board enters a return per item of an exported run (the bank's R-transaction code, the date the bank returned it, optional bank fee in cents). Codes: AC01, AC04, AC06, AG01, AM04, AM05, BE05, MD01, MD06, MS02, MS03, RC01, SL01. The date lies between the collection date and today. A camt.054 import is not built yet.

- **Dunning:** in the same transaction a case with origin `sepa_return` is opened (no semesters, no semester fee, due `RETURN_DUE_DAYS` = 14 days later), or the member's return case that no notice was sent for yet is extended. Open cases of other origin are never touched. Amount and chargeback fee of a return case are the sums over its items (`sepa_run_items.dunning_case_id`: item amount plus fee).
- **Rücklastschrift-Info:** nothing is sent automatically. The board sends it from the dunning page (preview, PDF, send; signer is the board user): amount, bank fee, mandate reference, collection date, request to pay by transfer, due date. Until then the case has no PDF and no second notice; afterwards the normal second-notice flow applies (its text names the returned debit).
- **Flags** (`sepa_member_flags`, recomputed from the member's returned items): MD01/MD06 void the mandate date of that item, AC01/AC04/AC06 the IBAN (keyed fingerprint). The next run plan lists the member with `mandate_invalid` until the mandate date differs, or `iban_invalid` until the IBAN differs. Other codes only record the return.
- **Undo** works for 7 days (Berlin days) after entering and as long as no notice for the case went out: the item leaves the case (a case without items is cancelled) and the flags are recomputed. If the board already closed the case, item and flags still revert and the case stays as it is (audited as `caseLeftAlone`).
- **Export re-check:** an item of another run whose member was flagged afterwards (`mandate_invalid`, `iban_invalid`) makes the export answer 409 `members_changed`; remove the item first.
- **Run view:** per item code, date and fee; summary with collected (debited minus returned), returned and bank fees.
- Audit log: `SEPA_ITEM_RETURNED`, `SEPA_RETURN_UNDONE` with ids, code, date and cents; no IBAN, no name.

## Restarts and key rotation

- On SIGTERM the mail workers stop between two mails (up to 10 s), then give their run back (lock and unsent claims). At boot (one container, so every left-over lock belongs to a dead process) the runs that were being sent, or whose notices had started but are incomplete, are resumed automatically. A mail that was in flight during the stop can be sent again (at-least-once, never skipped).
- Export runs in one transaction under the run lock; the status only flips if the items still equal what went into the file.
- The IBAN fingerprint uses an HKDF subkey of `DATA_ENCRYPTION_KEY`. Rotating that key changes every fingerprint, so open runs fail closed at export (cancel and notify again); exported runs are unaffected.

## Retention and member deletion

- The stored XML is deleted 14 months after the collection date (13 months to refund unauthorised debits, plus one) by the daily retention job; the SHA-256, totals and items stay. The same job releases mail claims and worker locks of a crashed process.
- Deleting a member removes their items from draft and cancelled runs. Items of prenotified and exported runs stay with their frozen mandate reference, amount and end-to-end id; `member_id` becomes NULL and no name is kept.
- SMTP errors are logged with addresses redacted.

Tables `sepa_runs` and `sepa_run_items` (mandate reference, mandate date, end-to-end id, prenotification time/error class, return fields). The stored XML is encrypted with `DATA_ENCRYPTION_KEY` because it holds IBANs; storing it (instead of regenerating) makes the file the bank received provable and reproducible even if members change their data afterwards.

Routes (all board only): `GET /sepa/settings`, `GET|POST /sepa/runs`, `GET|PATCH /sepa/runs/:id`, `DELETE /sepa/runs/:id/items/:itemId`, `POST /sepa/runs/:id/prenotifications|export|cancel`, `POST|DELETE /sepa/runs/:id/items/:itemId/return`. There is no export of readable member IBANs (CSV/XLSX); the old one was removed.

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

`bun test src/services/sepa`: golden file, charset, calendar, validation and structural checks (element order per pain.008.001.08, constants, `NbOfTxs`/`CtrlSum` consistency, field lengths, charset, identifier rules, namespace). The ISO schema in `schema/` is used by the xmllint test (also for an exported run); a first real file should still go to the bank as a test with a single member. An operator can also validate locally against their own copy of the DK GBIC_5 schema (`xmllint --noout --schema <xsd> file.xml`). To refresh the golden file: `UPDATE_GOLDEN=1 bun test src/services/sepa`.
