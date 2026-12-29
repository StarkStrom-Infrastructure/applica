# Features

Only members of the LDAP field leader group (`LDAP_LEADER_DN`) can log in -
with their LDAP password, or through single sign-on against the club's
identity provider, where two-factor authentication can be enforced
(`AUTH_MODE`, see [Configuration](4-configuration.md)). Either way the group
is checked on every request, so removing someone locks them out at once. The
app is available in German and English, and in light and dark mode; its
colors meet WCAG 2.1 AA contrast. Every email it sends - the welcome mail
and the [membership application mails](6-membership-application.md#mails) -
is in both languages at once: German first, the English version below it,
and the subject in both.

With `MEMBER_SELF_SERVICE` on, ordinary club members can log in through
single sign-on too and read their own master data under "My data". They may change
address, phone numbers and emergency contact themselves and give or withdraw
the photo/video/social media consent; everything else stays with the board. Details in [Configuration](4-configuration.md#member-self-service).

## Groups

Off unless `LDAP_MANAGED_GROUPS` is set ([Configuration](4-configuration.md#group-management)). The page
**Groups** lists the members of each group the signed-in user manages (board: all listed ones) and lets
them add and remove people. Every change is in the audit log.

## Members

The members page lists all members with search, filters (membership type,
active/terminated), sorting and pagination.

Each row has a menu with the actions for that member:

- **View** and **edit** the member's data
- **Terminate** the membership. The end date defaults to the statutory date:
  terminations received by 30 June take effect on 1 October of the same
  year, later ones on 1 October of the next year. For terminated members the
  menu offers the **termination confirmation** as a PDF instead.
- **Create an LDAP user** for the member (username and a temporary password
  are shown once), **link** an existing LDAP user or **unlink** it
- **Delete** the member - together with the linked LDAP user

New members get an LDAP user automatically, and a welcome email with a link
to set their password.

### Creating and editing

The form checks its input on **Save** with the same rules as the backend.
Every missing or invalid field is marked and explained below it, the form
jumps to the first one, and a summary at the top names them all ("2 fields
are missing or invalid: Signature date, Mobile"). Should the backend still
refuse something, its errors land on the same fields, and the form stays
open with everything typed so far.

Editing requires only first name, last name and start date. Fields an old
CSV import left empty - signature date and place, birth date, address -
don't stand in the way of changing something else. What was stored in a
format the form doesn't accept does: a phone number without country code
has to be fixed before saving, and the form offers the corrected number
(`+49 …`) with one click.

The IBAN field starts empty: the form never receives the stored IBAN, only
the masked one shown below the field. Left empty, the stored IBAN is kept;
a checkbox removes the bank details.

**Payment method.** Every member pays either by **SEPA direct debit** (the
default; a new member needs account holder, IBAN and BIC) or by **bank
transfer**. For a member paying by transfer the bank fields are hidden and
no bank details are stored: switching an existing member to transfer deletes
the stored ones on save, the backend clears them as well, whatever a client
sends. While bank details are stored, only the board can switch to transfer.
Members paying by transfer are left out of SEPA runs. Existing
members are direct debit after the update. The method is independent of
*Payment active*, which still exempts a member from paying at all.

**SEPA mandate date.** A member paying by direct debit carries the day the
mandate was signed (*SEPA mandate signed on*). It is the signature day of the
online application, otherwise the entry date: paper members sign when they
join. The board can correct it in the member form; the hint under the field
names the source (application, entry date, board). Transfer payers have none.
The date must be a real day, not in the future and not before 2009-11-02
(start of SEPA direct debit). The audit log names the field, never the value.

**Country.** Each member has a country (2-letter ISO code, `DE` for existing
members with an address). Debits from non-EEA SEPA countries such as GB or CH
need the debtor's town and country, so the board sets it for foreign members.

### Bulk actions

Selecting members with the checkboxes shows a bar to **terminate** or
**delete** all of them at once. Deleting members is for the board. The
confirmation dialog protects against accidents:

- It lists every affected member. Already terminated members are skipped,
  so a termination date is never overwritten.
- The button stays disabled until the number of members is typed in.
- For more than five members, or when some selected members aren't visible
  in the current view (other page or filter), "I have reviewed the list"
  has to be ticked as well.
- It warns when the selection covers all active members, and says how many
  LDAP users a deletion removes too.

The backend enforces its own limits: at most 500 members per request, no
duplicates, and the confirmed count must match the number of members sent.

### Import and export

- **CSV import** of new members (board only), always in two steps:
  **Download the template** (UTF-8 with BOM, `;` separated, German headers,
  one example row to delete), fill it in, upload it. The **dry run** checks
  every row with the rules of the member form and writes nothing. Each row is
  *create*, *skip-duplicate* or *error* (with column and reason); an error
  report can be downloaded as CSV. **Import** then saves exactly the rows
  that were previewed, in one transaction (all or nothing), and writes one
  audit entry with counts only (`MEMBERS_IMPORTED`).
  - Reading: `;` or `,`, UTF-8 or Windows-1252, quoted fields, at most
    1 MB and 2000 rows. Unknown columns are refused. Header spelling is
    loose (`Hochschul E-Mail`) and the field names of the former import
    (`firstName`, `emailPrivate`, ...) still work.
  - Columns (required: Vorname, Nachname, Startdatum): Mitgliedsnummer,
    Vorname, Nachname, Geburtsdatum, Fakultät, Matrikelnummer, Straße,
    Hausnummer, Postleitzahl, Stadt, Land (ISO code, `DE`), Festnetz, Mobil,
    Hochschul-E-Mail, Private E-Mail, Typ (`regular`/`supporting`/`honorary`,
    also Regulär/Fördermitglied/Ehrenmitglied), Ehrenmitglied (`ja`/`nein`),
    Startdatum, Enddatum, Zahlungsweise (`direct_debit`/`transfer`, also
    Lastschrift/Überweisung; empty = direct debit), SEPA-Mandat
    unterschrieben am (empty: the start date), Unterschriftsort,
    Unterschriftsdatum, Kontoinhaber, IBAN, BIC, Notizen. Dates as
    `DD.MM.YYYY` or `YYYY-MM-DD`. IBAN and BIC are checked; a `transfer`
    row keeps no bank details.
  - Duplicates are skipped: same e-mail (private or university, case
    insensitive) as an existing member or an earlier row, or same first
    name, last name and birth date (compared case-, whitespace- and
    umlaut-form-insensitively). A row with neither e-mail nor birth date
    is imported but flagged, as later duplicates cannot be detected. A membership number already in use is an
    error; rows without a number continue after the highest one.
  - The dry run is kept on the server for 15 minutes under a token that only
    the user who ran it can use, once. A new dry run replaces the old one, a
    backend restart drops it (upload again). Should a member appear between
    dry run and import that would make a row a duplicate, the import stops
    with a conflict and nothing is saved.
  - Imported members are **database rows only**: no LDAP account is created
    and no welcome mail is sent (unlike creating a member in the form). An
    LDAP account that already exists is linked when its mail is exactly the
    member's address and whose first and last name match; name-only matches stay proposals under *Link LDAP
    automatically*. Accounts for the others are created from the member list
    afterwards.
  Phone numbers are converted to `+49…` where that is unambiguous (a number
  that is still not valid afterwards is an error in the dry run):
  - spaces, `/`, `-`, `.` and parentheses go (`0151/234 56-78`, `(089) 123456`)
  - a leading `0` becomes `+49`, `00<country>` becomes `+<country>`
  - `(0)` after a country code goes (`+49 (0)89 …` → `+4989…`)
  - German mobile numbers without their 0 (`151 …`, `176 …`, 10 or 11
    digits) and with `49` but no `+` get `+49`
  - anything else stays as it was - `89 1234567` (Munich, or a local number
    without area code?), words, two numbers in one field, fewer than 8 or
    more than 15 digits. The member form flags these when the member is
    edited.

  Numbers stored by older imports can be converted the same way, once:
  [Cleaning up phone numbers](5-deployment.md#cleaning-up-phone-numbers).
- **Link LDAP automatically** proposes LDAP users for all unlinked members.
- **CSV export** of all member data (including `paymentMethod`), with the IBAN masked. There is no
  export with readable IBANs; direct debits go through [SEPA runs](8-sepa.md).

## Dunning

For members of the board group (`LDAP_BOARD_DN`), who may log in even outside the field-leader group. The board picks the members
itself, for example those whose direct debit was returned: select them in the
member list and choose **Dunning notice**. Nothing is sent automatically.

- **Notice:** semesters, optional charges for the returned debit, due date
  (14 days by default), signature phone (prefilled from the signer's LDAP
  `mobile`) and optional free text. The preview shows the mail and the PDF.
- **Text:** former members get the variant naming the end of their membership.
  Amount and due date are in the mail, the PDF is attached. Replies go to
  `SMTP_BOARD_EMAIL`.
- **Second notice:** on the **Dunning** page, once the due date has passed.
- **Overview:** the member list shows the open notice per member; the page
  lists all cases, with date and sender of each notice, and marks them paid or
  cancelled. A member with an open case for a semester gets no further case for
  it, and none for a paid one unless explicitly overridden. Cases are deleted
  with their member.
- **Sending:** a dry run counts the notices and names the members left out
  (honorary members, members whose membership does not cover every claimed
  semester, exempt members, no address, duplicates); the send must present the
  hash of that dry run, so a changed selection or claim is refused. Semesters
  run from 2000 to next year.
- **Recording manual notices:** the **Dunning** page has **Record reminder**
  for notices sent outside Applica (manual e-mail or letter), so the state
  matches reality. Pick member and semesters (as for a normal notice), the
  amount (prefilled from the semester fee, editable), the stage reached, the
  date and due date of each notice, the channel and an optional note. It
  creates a normal case with origin `manual`: no e-mail, no PDF and no stored
  letter (the row says "sent manually" instead of offering a PDF); the sender
  is the board user. The open/paid duplicate checks of a normal notice apply
  both ways, so the member gets no second case for those semesters. Afterwards
  the case is like any other: the second notice can be sent from Applica once
  the due date has passed (its text names the first notice's date and due
  date), and it can be marked paid or cancelled. A recorded case can be
  corrected or deleted from its menu, only while it is open and Applica has sent nothing for
  it; both are audit logged (`DUNNING_MANUAL_RECORDED`, `_UPDATED`,
  `_DELETED`). Other cases cannot be deleted this way.
- **Status:** an open case becomes paid or cancelled; a closed one only goes
  back to open, with a reason (written to the audit log).
- **PDF:** the notice is stored as sent (address, name, bank details, amounts)
  and downloaded from that. Cases from before this have no stored letter; their
  PDF is rebuilt from current data (response header `X-Letter-Rebuilt`).
- **Signature:** the signer's name is the LDAP `cn` of the sending board member.
- **Returned direct debits** (from the SEPA run view, [8-sepa.md](8-sepa.md#return-debits)) open a case with origin `sepa_return` (or add to the member's return case that has no notice yet). The board sends the Rücklastschrift-Info from this page (never automatically); after it the normal second notice applies.

## LDAP users

The LDAP page lists all accounts of the directory with search and a filter
for accounts with a club mail address. Accounts can be edited (name, mail,
phone) and deleted, one at a time or several at once, and the list
can be exported as CSV. Members reset their password through the single
sign-on provider's recovery.

Field leaders cannot change, delete, link or unlink accounts of the leader and board
groups, or accounts outside `LDAP_PEOPLE_OU`; changing a mail address,
switching a mailbox on or off, setting a password and deleting LDAP users (also by
deleting a member) is for the board. Changing a
member's email updates the LDAP mail only when the board does it, and only the
address changed in that save. **Set password**
(row action for the board, normal users only: nobody sets the password of a leader or board account) sets a user's password by hand, through
Authentik when configured (see Configuration). An LDAP user
belongs to at most one member. The link also stores the account's `entryUUID`:
if the uid is later reused by another account, the member page (`/me`) answers
409 instead of showing the old member's data.

## Audit log

Creating, changing, terminating and deleting members, and every change to
LDAP users and links, is written to the backend log with the operator's
username (`AUDIT:` entries).

Every entry is also stored in the `audit_log` table, because the container
logs are size-limited. It holds the time, the action, the operator's LDAP uid
(`system` for jobs), the affected ids, the request id and non-personal
metadata such as counts or the names of changed fields - never IBAN/BIC, names,
email addresses or tokens. Failed logins are stored without the typed username
and IP address. A failing insert is logged and never blocks the action. Rows
older than `AUDIT_LOG_RETENTION_MONTHS` (default 24) are deleted by the daily
retention job. Only the board can read the log, on the *Audit log* page
(`GET /api/audit-log`); reading it is not logged itself.

## Instructions

Safety and club instructions with signature, confirmation by an instructor, validity and versions: see [Instructions](9-instructions.md).
