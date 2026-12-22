# Membership application (spec)

Status: **implemented**. This page stays as the description of how the
feature works.

The paper form has three pages: membership data, SEPA direct debit mandate,
and a non-disclosure plus privacy declaration - four signature fields in
total.

The form itself is not kept in this repository - ask the board for the
current draft.

## Goal

An applicant fills in the form on a public page, confirms their email
address, and the application appears in the portal. A field leader reviews
it and accepts it, which creates the member exactly as creating one by hand
does today, including the LDAP account and the welcome mail.

## Data model

### New table `membership_applications`

Holds the application until it is accepted or deleted. Field names mirror
`members` so accepting is a plain copy.

| Group | Columns |
| --- | --- |
| Person | `first_name`, `last_name`, `birth_date`, `faculty`, `student_id` |
| Address | `street`, `house_number`, `postal_code`, `city` |
| Contact | `phone_landline`, `phone_mobile`, `email_university`, `email_private` |
| Studies | `course_id` or `course_other` ([courses of study](5-deployment.md#courses-of-study)), `degree`, `semester`, fields of interest (join table `membership_application_fields`) |
| Emergency contact | `emergency_contact_name`, `emergency_contact_phone` (optional, only as a pair) |
| SEPA | `account_holder`, `iban_encrypted`, `bic_encrypted` |
| Signature | `signature_png` (data URL of the drawn signature), `signed_place`, `signed_at` |
| Consents | `consent_statutes_at`, `consent_sepa_at`, `consent_nda_at`, `consent_privacy_at`, and the voluntary `consent_publication_at` (timestamps, NULL = not given) |
| Process | `status`, `confirmation_token_hash` (kept after confirming, cleared on rejection), `confirmation_expires_at`, `confirmed_at`, `rejection_reason`, `reviewed_by`, `reviewed_at`, `member_id`, `submitted_ip`, `created_at`, `updated_at` |

`status`: `unconfirmed` → `pending` → `accepted` | `rejected`.

### Changes to `members`

- `emergency_contact_name`, `emergency_contact_phone` - the paper form asks
  for them, the member record has nowhere to put them
- `iban`/`bic` become encrypted columns (see below)
- `publication_consent_at` - the voluntary publication consent, carried over from the application on accept; the board can clear it (withdrawal, audited as a member update), nobody can set it later
- `application_id` - which application a member came from

## Encryption of bank details

IBAN and BIC are encrypted at rest, in the applications table and in
`members`.

- **How:** AES-256-GCM (`node:crypto`), one key from the environment
  (`DATA_ENCRYPTION_KEY`, 32 bytes base64). Stored as
  `<iv>:<ciphertext>:<tag>`, base64 each.
- **Back up the key** together with the database. Without it the stored
  IBANs are lost.
- **Where it is decrypted:** the application detail view, and inside the SEPA run service (prenotification
  mail check and the pain.008 file; never logged). There is no endpoint that
  lists readable member IBANs. Everything else (member list, member detail,
  CSV export) only ever shows `DE89 **** 3000`.
- **Editing a member:** the form never receives the real IBAN, so an empty
  field means "keep what is stored"; a checkbox removes a stored account.
- **Encryption key:** without `DATA_ENCRYPTION_KEY` the backend refuses to
  start in production, so no one silently writes plaintext.
- **Key rotation:** a second variable `DATA_ENCRYPTION_KEY_OLD` lets the
  migration script re-encrypt; not needed for the first version.

## Flow

1. **Fill in** - public page `/mitgliedsantrag`, in steps: person → address
   and contact → studies and interests → emergency contact → SEPA →
   declarations → review. The data lives in the browser until it is sent.
2. **Sign** - the applicant draws their signature once on a canvas. The four
   declarations (statutes, SEPA mandate, NDA, privacy notice) are shown in full,
   each with its own checkbox and its own timestamp. A fifth, the
   publication of photos and name, is voluntary and unticked.
3. **Send** - `POST /api/membership-applications` stores the application as
   `unconfirmed` and sends a mail with a confirmation link to the portal
   page `/mitgliedsantrag/bestaetigen?token=…` (valid 7 days).
4. **Confirm** - the page shows a button; pressing it
   (`POST /api/membership-applications/confirm`) sets the status to
   `pending` and notifies the board. Opening the link alone changes nothing
   (see [the confirmation link](#the-confirmation-link-and-mail-scanners)).
5. **Review** - a field leader opens the application in the portal and
   accepts or rejects it.
6. **Accept** - creates the member through the existing service, including
   membership number, LDAP account and welcome mail, and mails the applicant
   their signed application as a PDF (evidence of the mandate). The start date follows
   the statutes (see below). The application keeps `status = accepted` and
   the `member_id`.
7. **Reject** - with a reason, which is sent to the applicant.

### The confirmation link and mail scanners

Mail servers and mail clients open the links in incoming mail before the
recipient does - with `HEAD`, `GET`, sometimes in a full browser - to check
them for malware. When opening the link confirmed the application, such a
scanner confirmed it first, and the applicant clicking a few seconds later
was told the link was invalid (seen in production, 16.10.2026: a `HEAD`
confirmed, six attempts of the applicant failed). The board in turn thought
the link was broken.

So:

- **Opening the link changes nothing.** It leads to a page that looks the
  token up (`GET /membership-applications/confirm/status`, read-only) and
  shows a button. Only the button's `POST` confirms. Hono answers `HEAD`
  with the `GET` handler, so nothing reachable by `GET` confirms anything.
- **Confirming is idempotent.** The token hash stays on the application
  after confirming. Opening the link again, or pressing the button twice,
  shows "already confirmed" for 30 days after the confirmation
  (`CONFIRMED_LINK_DAYS` in the service), also once the application was
  accepted. Unknown and expired tokens, rejected applications, and links
  confirmed longer ago still show the error.
- The board is notified only by the confirmation that changed the status.
- Links in mails sent before the button existed point at
  `GET /api/membership-applications/confirm?token=…`. That route now only
  redirects to the page with the button.

Why the button and not only an idempotent link: the mail says that without
confirmation the data is deleted automatically. A scanner on the side of
someone who never applied - their address was typed in by someone else -
would otherwise confirm for them.

### Start date and probation

The business year runs 1 October to 30 September, and membership starts
after a three-month probation period. The dialog proposes the date from
those rules and stays editable, like the termination dialog does today.

## API

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/membership-applications` | public | submit |
| `GET` | `/membership-applications/confirm/status` | public (token) | what a confirmation link stands for, read-only: `unconfirmed`, `confirmed` or `invalid` |
| `POST` | `/membership-applications/confirm` | public (token in the body) | confirm the email address: `confirmed`, `already-confirmed`, or 400 `invalid` |
| `GET` | `/membership-applications/confirm` | public (token) | links of older mails; redirects to the confirmation page, changes nothing |
| `GET` | `/membership-applications` | field leader | list |
| `GET` | `/membership-applications/:id` | field leader | detail, including signature |
| `GET` | `/membership-applications/:id/pdf` | field leader | the application as a PDF |
| `POST` | `/membership-applications/:id/accept` | field leader | create the member |
| `POST` | `/membership-applications/:id/resend-confirmation` | field leader | new confirmation link and mail for an `unconfirmed` application (the old link stops working); 404 unknown, 409 other status, 502 if the mail fails; 10 per minute |
| `POST` | `/membership-applications/:id/reject` | field leader | reject with a reason |
| `DELETE` | `/membership-applications/:id` | field leader | delete |

The public endpoints are the first ones reachable without a login, so:

- a stricter rate limit than the global 60/minute (e.g. 5 submissions per IP
  per hour, 20 confirmation attempts - status lookups and button presses;
  `HEAD` requests are not counted)
- a honeypot field plus a minimum fill-in time against bots
- optionally a captcha (`CAPTCHA_PROVIDER`, see the configuration page)
- the body size limit that already exists, lowered for these routes
- the confirmation token only as a hash in the database, compared in
  constant time
- every submission in the audit log, with a shortened IP

## Portal

New page **Applications**, built like the members page: table with status,
name, date and a burger menu (view, PDF, resend the confirmation mail for
unconfirmed applications, accept, reject, delete). The detail
dialog shows all data, the signature and the consents with their
timestamps. The header has a badge with the number of pending applications.

Accepting opens a dialog with the proposed start date; rejecting asks for
the reason that goes into the mail.

## Mails

| Trigger | To | Content |
| --- | --- | --- |
| Submitted | applicant | confirmation link |
| Confirmed | board (`SMTP_BOARD_EMAIL`, else `SMTP_REPLY_TO`) | notice of a new application, in German and English like every mail |
| Accepted | applicant | the existing welcome mail with the LDAP account |
| Accepted | applicant | the signed application as a PDF, as evidence of the mandate |
| Rejected | applicant | reason |

Every mail Applica sends is bilingual, whatever language the form or the
portal was used in: German first, then English, in the same mail. The
subject is "German / English"; the body has a hint "English version below"
at the top, then the German block, a separator (a horizontal rule in the
HTML part, a line of dashes in the plain text) and the English block. Links
and buttons are in both blocks and lead to the same address. Both versions
are rendered from `backend/src/i18n/locales/{de,en}/application.json` (the
welcome mail from `email.json`). The attached application PDF is not
bilingual; it is rendered in the language of the board member who accepted.

## Data protection

- The form shows the privacy notice (a notice, acknowledged with a
  checkbox - not a consent) and links to the club's privacy policy.
  **`NUXT_PUBLIC_PRIVACY_URL` is required in production**: the frontend
  server refuses to start without it (it is a runtime variable, so the
  image build cannot check it).
- Publication of photos and name is a separate, optional consent. Ticking
  it is not a condition of the membership. Field leaders and the board see
  it in the member list (column, filter) and the member detail.
  Time and text version are stored (`publication_consent_at`,
  `publication_consent_version`); members withdraw in the portal, the board
  in the member form. Consents given bundled with the mandatory declarations
  are not valid: list their text versions as `"reconfirmPublication": [...]`
  in the current `declarations.json` (members without a stored version count
  as well). They show as "to be re-confirmed" (list, filter, detail, CSV
  columns `publicationReconfirm`, `publicationConsentVersion`) and in the
  portal with a banner; the member confirms again or declines. No e-mails
  are sent and no migration is needed, the flag is derived.
- Only the fields of the paper form are asked for. The landline stays
  optional, as are course, degree, semester, fields of interest and the
  emergency contact (name and phone only together); the university mail
  address is required.
- **Retention:** unconfirmed applications are deleted after 14 days,
  rejected ones 180 days after the decision (submission if there is none) (`APPLICATION_UNCONFIRMED_DAYS` /
  `APPLICATION_REJECTED_DAYS`). A job in the backend runs at startup and
  then daily.
- Accepted applications keep the signature and the consents as evidence of
  the mandate; they are deleted together with the member (same transaction),
  and stripped of bank details, address and signature when the member is
  minimised (see Data protection below). Accepted applications whose member
  is already gone are removed by the retention job as well.

## Data protection

- **Readable bank data is for the board.** Field leaders see the masked IBAN
  and a shortened BIC; the readable IBAN, BIC and signature (application
  detail and PDF) need the board group,
  and every read is written to the audit log (application id). IBAN, BIC and account holder can only be set or changed
  by the board (create, import and edit; 403 otherwise).
- **SEPA runs:** the stored pain.008 file is deleted 14 months after its collection date, the hash and totals stay (docs/8-sepa.md).
- **Former members** (`RETENTION_MEMBER_MINIMISE_MONTHS`, suggested 14):
  the personal data is cleared, the membership record stays (id, number,
  names, membership dates, fee flags, dunning cases). Both email addresses
  go too: a dunning case keeps its own recipient address, and a member with
  an open case is never minimised. After `RETENTION_MEMBER_DELETE_YEARS`
  (suggested 10) the member is deleted. Both are off unless set; start with
  `RETENTION_DRY_RUN=true`, which only logs counts.
- **Deleting a member** removes its accepted application and closed dunning
  cases, the LDAP user and (opt-in `AUTHENTIK_DELETE_USERS`) the Authentik
  user. It is refused with 409 while a dunning case is open; the foreign key
  from `dunning_cases` is `RESTRICT` as the safety net behind that check.

## The declarations

The wording belongs to the club, not to the software: the operator supplies
it in a directory (`LEGAL_TEXTS_DIR`), taken word for word from the paper form.
`backend/src/common/declarations.ts` is the typed access to it. The public form
fetches it with the rest of the form metadata and shows it in full above each
checkbox; the application PDF prints the same text next to the moment it was
accepted. They cannot drift apart, so the PDF is evidence of what the applicant
actually agreed to.

```text
<LEGAL_TEXTS_DIR>/
  declarations.json                 current texts, contains "version"
  declarations-archive/<version>.json   one file per earlier version (name = version id)
```

The files are validated once at startup (zod); an invalid file stops the
backend with the file name and the problem. A complete real-world example,
including its archive, is in `docs/examples/legal-texts/`: copy it as a
starting point. Without `LEGAL_TEXTS_DIR` the backend uses built-in **sample**
texts of a fictional "Musterverein e.V." (development and tests); in
production it refuses to start without it.

`{name}` in the non-disclosure declaration is the blank of the paper form and
is filled with the applicant's name, in the form and in the PDF alike.

The `version` is stored with every application
(`membership_applications.declarations_version`, at most 20 characters) and
printed on the PDF. The PDF prints the texts of the application's own version.

**Adding a new version.** A version that an application has used is
immutable. To change a wording:

1. Copy the current `declarations.json` to `declarations-archive/<old version>.json`.
2. Edit `declarations.json` and give it a new `version`.
3. Restart the backend.

**Unknown versions.** An application whose version has no file (current or
archive) does not silently get the current texts: the PDF route answers with
HTTP 500 and the missing version, and the log names it. At startup and in
`/api/ready` the backend compares the stored versions with the loaded texts;
a missing one is logged as an error and reported as the degraded component
`legalTexts` (HTTP 200). Applications without a stored version (from before
versions existed) keep getting the current texts.

The declarations are German only; the German wording is the binding one, and
the English PDF says so.

## Legal notes

⚠️ **The SEPA mandate is the weak spot.** A direct debit mandate has to be
signed by the account holder. Fully electronic, it is only beyond doubt with
a qualified electronic signature; a signature drawn in a browser is weaker
evidence. If a member objects to a debit, the club bears the risk. That is
the deliberate decision here, for a smooth application process - the board
should know about it.

Two ways to reduce it later, if it ever matters: hand in the generated PDF
signed on paper, or have the first debit confirmed in writing.

⚠️ The NDA is a contractual declaration. Whether a drawn signature is
enough is for the board to decide; the data model keeps signature and
timestamp either way.

## Open questions

- Where do board notifications go - `SMTP_REPLY_TO` or a separate address?
- Should applications be visible to every field leader, or only to the
  board?
- Faculty: fixed list from the form (mechanical engineering, electrical
  engineering, computer science, business, design, other) or free text, as
  `members.faculty` is today?
- ~~Do we want a captcha if the honeypot turns out not to be enough?~~
  Answered: `CAPTCHA_PROVIDER` switches one on, Altcha (self-hosted, no third
  party) or Cloudflare Turnstile. Off by default.

## Implementation stages

1. ✅ Database, encryption, API, mails, public form (without the portal page)
2. ✅ Portal page with accept/reject, application PDF, badge in the header
3. ✅ Retention, and migration of the existing IBANs in `members`
