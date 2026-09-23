# Features

Only members of the LDAP field leader group (`LDAP_LEADER_DN`) can log in -
with their LDAP password, or through single sign-on against the club's
identity provider, where two-factor authentication can be enforced
(`AUTH_MODE`, see [Configuration](4-configuration.md)). Either way the group
is checked on every request, so removing someone locks them out at once. The
app is available in German and English, and in light and dark mode; its
colors meet WCAG 2.1 AA contrast.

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

### Bulk actions

Selecting members with the checkboxes shows a bar to **terminate** or
**delete** all of them at once. The confirmation dialog protects against
accidents:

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

- **CSV import** of new members, with a preview and a list of the rows that
  would be skipped. Imported members are linked to matching LDAP users
  automatically where the match is certain.
- **Link LDAP automatically** proposes LDAP users for all unlinked members.
- **CSV export** of all member data, with the IBAN masked. A second entry in
  the export menu includes the readable bank details; every such export is
  written to the audit log.
- **SEPA export**: the direct debit files for the membership fee, split into
  first (Erstlastschrift) and recurring (Folgelastschrift) debits. Honorary
  members exempt from paying, members without IBAN/BIC and members terminated
  before a chosen date are left out.

## LDAP users

The LDAP page lists all accounts of the directory with search and a filter
for accounts with a club mail address. Accounts can be edited (name, mail,
phone, password) and deleted, one at a time or several at once, and the list
can be exported as CSV.

## Audit log

Creating, changing, terminating and deleting members, and every change to
LDAP users and links, is written to the backend log with the operator's
username (`AUDIT:` entries).
