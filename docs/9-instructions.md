# Instructions (Unterweisungen)

Club and safety instructions that members confirm by signature, configured in
the app: a new instruction needs no code change. Typical set: club and
workshop instruction (everyone), plus Mechanics, Electric and HV.

## Model

| Setting | Meaning |
| --- | --- |
| Version | Raised by the board when the content changes ("new version"); everyone has to sign again, unconfirmed signatures of the old version are deleted |
| Validity (months) | Counts from the confirmation; empty = once |
| Applies to all | Every active member |
| Areas | Members of these areas (`fields`) get it automatically |
| Manual assignment | The board adds single members (e.g. HV for some Electric members) |
| Active | Inactive instructions are hidden and not tracked |

Instructions are never deleted, only deactivated (the signatures stay as proof).

## Flow

1. The member opens **My data**, reads the instruction, enters the place and
   signs with the same signature pad as the membership application. The server
   applies the same checks (PNG data URL, size and dimension limits,
   `backend/src/common/signature.ts`). The signed version must be the current one.
2. The signature is *signed* (waiting). An **instructor** (member of
   `INSTRUCTION_CONFIRMER_GROUPS`) or the board confirms that the instruction took
   place, or rejects it (the unconfirmed signature is deleted and the member
   signs again). Nobody confirms their own signature, and only signatures of the
   current version can be confirmed or rejected (else 409).
3. Only then it counts: *done* until confirmation + validity.

Status per member and instruction: `open`, `signed` (awaiting confirmation),
`done`, `expired` (validity over), `outdated` (only older versions signed).

## Paper entries

Instructions given on paper are recorded by the board on the member
(Members, "Instructions") or in the instruction overview: instruction (current
version), the date received, an optional note. Stored in the same table with
`method = paper`, no signature, confirmed at once by the board user; validity
counts from the paper date. The board can correct or delete such an entry.

## Who sees what

| Role | Source | May |
| --- | --- | --- |
| Member | member group | sign own instructions |
| Instructor | `INSTRUCTION_CONFIRMER_GROUPS` | confirm or reject signatures (list without images) |
| Field leader (area lead) | `LDAP_LEADER_DN` | read the overview and CSV: statuses and dates only |
| Board | `LDAP_BOARD_DN` | everything, incl. definitions, assignments, paper entries, PDF records |

Field leaders are the existing area leads, so no extra setting is needed.
They cannot change anything and never get signature images or PDFs.

## Board page

*Instructions* in the navigation: definitions (create, edit, new version,
areas), manual assignments, the overview matrix of active members and
instructions with the filter "missing or expired", CSV export, the PDF record
of the entry that counts ("PDF" next to the status; same letterhead and
signature rendering as the application PDF, every download is audited as
`INSTRUCTION_RECORD_READ`), and the confirmation list. Instructors without portal access see the
confirmation list on **My data**.

## Data protection

- The signature image and place are personal data like the application's:
  shown only in the PDF record for the board, never in lists.
- Deleted with the member (cascade); when a member is minimised after
  `RETENTION_MEMBER_MINIMISE_MONTHS` the images, places and notes are removed and only
  who confirmed what, when and in which version stays.
- Retention: confirmed records (all versions) stay as proof as long as the
  member exists; unconfirmed ones go on rejection or with a new version.
- The audit log holds ids, versions and field names only (`INSTRUCTION_*`).

## Setup

Run the migration, then add the instructions on the page (the dev/test seed
`bun run db:seed` creates the five above: Verein and Werkstatt for all,
Mechanics, Electric, and HV by hand). Set `INSTRUCTION_CONFIRMER_GROUPS`
(see [Configuration](4-configuration.md)).
