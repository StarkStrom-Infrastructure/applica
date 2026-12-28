# Configuration

Both apps are configured with environment variables. In production they come
from the `.env` file next to `docker-compose.yml` - start from
[`.env.example`](https://github.com/StarkStrom-Infrastructure/applica/blob/master/.env.example).

`docker-compose.yml` lists each service's environment explicitly, so a
variable in `.env` only reaches a container if compose names it. Every
variable below is listed there; a new one has to be added to
`docker-compose.yml` and this page, or the tests fail
(`backend/src/__tests__/composeEnv.test.ts`,
`frontend/__tests__/composeEnv.test.ts`). A local override of the compose
file has to pass them as well.

## Backend

The backend validates its whole environment once at startup
(`backend/src/config.ts`). On a missing or invalid variable it logs the
variable names and what is wrong with them (never the values) and exits with
status 1. An empty value counts as unset. A variable that is only needed in
some mode (OIDC, a captcha provider, Authentik) is required exactly when that
mode is on.

### Database

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL. `docker-compose.yml` builds it from `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB`, which also configure the Postgres container. |

### LDAP

| Variable | Default | Description |
| --- | --- | --- |
| `LDAP_URL` | required | `ldap://` or `ldaps://` URL of the directory |
| `LDAP_BASE_DN` | required | Base DN, e.g. `dc=example,dc=com` |
| `LDAP_ADMIN_DN` | `cn=admin,<LDAP_BASE_DN>` | DN the backend binds as |
| `LDAP_ADMIN_PASSWORD` | required | Password of `LDAP_ADMIN_DN` |
| `LDAP_LEADER_DN` | required | Group (`posixGroup` with `memberUid`) whose members may log in |
| `LDAP_BOARD_DN` | empty | Group (`posixGroup` with `memberUid`) that may use dunning. Its members may log in even outside `LDAP_LEADER_DN`. Empty turns the feature off |
| `LDAP_PROTECTED_GROUPS` | empty | Admin groups (DNs, semicolon-separated; `posixGroup` or `groupOfNames`). Their accounts (members of nested groups included) are never changed, locked or deleted, not by the board and not by jobs (one exception below), the groups are never written, and no other account can be given their mail address or alias. A group that cannot be read or has no members refuses all writes. The bind account needs read access to it |
| `LDAP_MEMBER_GROUP_DN` | empty | Group (`posixGroup` with `memberUid`) of all club members, e.g. `cn=Mitglied,ou=group,...`. Only used with `MEMBER_SELF_SERVICE` |
| `LDAP_MEMBER_GROUP_KEEP_UIDS` | empty | Semicolon-separated uids (case-insensitive) that are never offered as `orphan` for removal from the member group, e.g. service accounts |
| `LDAP_PEOPLE_OU` | `ou=people` | Where new user accounts are created, relative to the base DN |
| `LDAP_DEFAULT_GROUPS` | empty | Semicolon-separated group DNs new users are added to |
| `LDAP_MEMBER_LIST_GROUPS` | empty | Semicolon-separated group DNs (`memberUid`) that follow the member group: a uid removed from `LDAP_MEMBER_GROUP_DN` (account lifecycle lock, batch removal) is removed from these too, a rollback adds it back. Failures there are logged and never block the removal |
| `INSTRUCTION_CONFIRMER_GROUPS` | empty | Semicolon-separated group DNs (`memberUid`) of the instructors (Unterweiser) who may confirm signed instructions, besides the board. Members of these groups need no portal access: they confirm on "My data" ([Instructions](9-instructions.md)). Invalid DNs fail the start |
| `LDAP_MANAGED_GROUPS` | empty (off) | Turns on group management (`/groups`). Semicolon-separated entries `groupDN` or `groupDN\|managerGroupDN` (`posixGroup` with `memberUid`). The board manages every listed group, members of a manager group their own; both must be portal users. See [Group management](#group-management) |
| `LDAP_START_TLS` | `false` | Upgrade an `ldap://` connection with STARTTLS. In production either this or an `ldaps://` URL is required, otherwise the backend logs an error at startup. |
| `LDAP_OP_TIMEOUT` | `5000` | Timeout of LDAP operations in ms |

#### Member group clean-up

The LDAP users page lists accounts that are still in the member group (`LDAP_MEMBER_GROUP_DN`) although the membership has ended (`exited`, end date before today in Europe/Berlin) or no member is linked (`orphan`). If the group has no `memberUid` (wrong DN, or the bind account has no read access: check the LDAP ACL for `memberUid`) the list is empty and the page shows a warning. Uids are compared case-insensitively. Board and field leader group members and `LDAP_MEMBER_GROUP_KEEP_UIDS` are never orphans; an orphan must be a person in the people OU. The board can remove the selected uids from that group (`POST /ldap/users/batch/remove-member-group`); the server re-checks every uid, only `memberUid` of this one group is deleted, and the member row is read again right before each removal, uids no longer in the group are reported as `alreadyRemoved`, and each removal is written to the audit log. Needs `LDAP_MEMBER_GROUP_DN` and an LDAP ACL that lets the bind account (`LDAP_ADMIN_DN`) delete `memberUid` on that group.

#### Deleting accounts of former members

`ACCOUNT_DELETE_MODE=enforce` deletes an account only if all of this is positively known; anything unclear keeps it:

- the end date is older than the window and not before the start date
- the lifecycle job locked the account after that date and it was not unlocked since; the latest such lock is long enough ago
- it is not in the member group, and the authentik user exists and is inactive
- the LDAP entry is older than the end date and has the `entryUUID` stored at link time (a record without one is `unclear`;
  `bun run db:entry-uuid-backfill report|run` stores missing ones where mail address or name match)
- no open dunning case, and no running membership or open application with the same mail address (of the record or of the LDAP account) or uid
- not board, field leader, on the keep list or superuser
- the account has no mailbox. One with `mailEnabled=TRUE` or an address or alias in `ORG_MAIL_DOMAIN` is never deleted
  automatically: it stays locked, account and mailbox remain. The report counts these as `mailboxAccount`. A lock does
  not end the mail login (IMAP/SMTP with the LDAP password); to end it, change the password or set `mailEnabled=FALSE`
  by hand

`enforce` needs `LDAP_BOARD_DN` and `ORG_MAIL_DOMAIN`; an empty or unreadable member, board or leader group ends the run. All of this is read
again right before each deletion. A failed account does not stop the others; a run gives up after three failures.

The bind account needs to delete entries in the people OU and to delete `memberUid` on **every** group under the base DN
(only `memberUid` groups are cleaned, not `member`/`uniqueMember`). Check this with a test account before `enforce`.

Applica cannot undo a deletion: restore the entry from an LDAP backup. The deactivated authentik user stays and has to be
cleaned up separately; with the uid cleared, the later deletion of the member record does not remove it.

`db:account-lifecycle rollback <uid>` is not permanent: the lifecycle job locks the account again on its next run. To keep
an account, add it to `LDAP_MEMBER_GROUP_KEEP_UIDS`. By hand: `bun run db:account-lifecycle delete-report` (counts) and `delete-list` (the accounts that qualify now: uid and
end date). Check that list before switching to `enforce`: a record linked to the wrong account is not noticed otherwise.

### Group management

Off while `LDAP_MANAGED_GROUPS` is empty. When set, `/groups` lets the board add and remove members of
the listed groups, and members of a group's manager group those of that one group. Managers must be able
to sign in to the portal (`LDAP_LEADER_DN` or `LDAP_BOARD_DN`). Without a manager group only the board
manages an entry.

```sh
LDAP_MANAGED_GROUPS=cn=Design,ou=group,dc=example,dc=org|cn=design-leads,ou=group,dc=example,dc=org;cn=Events,ou=group,dc=example,dc=org
```

- Needs `LDAP_BOARD_DN`, `LDAP_MEMBER_GROUP_DN` and `LDAP_PROTECTED_GROUPS`. The start fails for a list
  that names a leader, board, member, default, list, instructor, protected, manager or admin group (cn
  containing `admin`, or an `AUTHENTIK_PROTECTED_GROUPS` name), or a group below the people or services tree.
  Applica cannot know what else a group grants (folders, ticket or editor roles in other services): check
  that before listing it.
- Only current members can be added, nobody can add themselves, leader and board accounts are changed by
  the board only, admin accounts not at all.
- The bind account needs write access to `memberUid` of every listed group and no other, e.g. in OpenLDAP
  `to dn.base="cn=Design,ou=group,..." attrs=memberUid by dn.exact="<bind DN>" =azrscd by * break`.
- Changes are in the audit log (`LDAP_GROUP_MEMBER_ADDED` / `_REMOVED`), refused requests as `ACCESS_DENIED`,
  changes that failed otherwise as `LDAP_GROUP_CHANGE_FAILED`.
- Only plain `posixGroup` entries work; others are refused. Do not list a group that is itself a member of
  another group. Leaving the member group does not remove a person from the listed groups.
- **Not a hard boundary towards field leaders:** they can set the password of an ordinary member and create
  accounts, and could sign in as an account that has a group's access. List a group only if you accept that
  field leaders can reach its access this way.
- With `AUTHENTIK_PROTECTED_GROUPS` set (or superusers to protect) every write asks authentik first; while it
  cannot be reached nothing is changed. No further authentik permission is needed.
- Services pick the change up at their next LDAP sync. The page shows and changes `memberUid` only: a
  service that also counts the primary group (`gidNumber`) keeps such a person in the group.

### Membership applications

| Variable | Default | Description |
| --- | --- | --- |
| `DATA_ENCRYPTION_KEY` | required | 32 bytes base64 (`openssl rand -base64 32`). Encrypts the bank details of applications. **Back this key up**: without it the stored IBANs can't be read any more. A missing or malformed key stops the backend in production. |
| `PUBLIC_API_BASE_URL` | `http://localhost:8080/api` | Public address of this API, as the browser reaches it (the captcha challenge). The confirmation link in the application mail points at the portal, the first entry of `FRONTEND_ORIGIN`. |
| `SMTP_BOARD_EMAIL` | `SMTP_REPLY_TO` | Where notifications about new applications go, and the Reply-To of dunning notices |
| `DUNNING_FROM_EMAIL` | `SMTP_FROM_EMAIL` | Sender of dunning notices. The mail server must allow `SMTP_USER` to send from it |
| `DUNNING_BANK_DETAILS` | required for dunning | Bank details in the notice, `\n` for a line break |
| `DUNNING_FOOTER` | empty | Club footer of the notice (address, register, representatives), `\n` for a line break |
| `DUNNING_SEMESTER_FEE_CENTS` | `1500` | Membership fee per semester in cents |
| `APPLICATION_UNCONFIRMED_DAYS` | `14` | After how many days an application whose email was never confirmed is deleted |
| `APPLICATION_REJECTED_DAYS` | `180` | After how many days a rejected application is deleted |
| `RETENTION_MEMBER_MINIMISE_MONTHS` | off | Months after the end of the membership after which the personal data of a former member is cleared (bank details, address, phones, birth date, emergency contact, student id, study data, notes, both email addresses; the accepted application is stripped the same way). Suggested: `14`. Members with an open dunning case are skipped |
| `RETENTION_MEMBER_DELETE_YEARS` | off | Years after the end of the membership after which a minimised member is deleted for good (with LDAP user, application, closed dunning cases). A member whose account has a mailbox is kept, with account and mailbox. Suggested: `10` |
| `RETENTION_DRY_RUN` | `false` | `true`: the member retention only logs counts and changes nothing. Use it for the first run |
| `ACCOUNT_LIFECYCLE_MODE` | `off` | Accounts of former members. `report`: the daily job logs counts only (left members with a member-group entry or an active authentik user, dormant authentik users) and writes nothing. `enforce`: locks accounts of members who left more than `ACCOUNT_LIFECYCLE_GRACE_DAYS` ago (removed from the member group, authentik user set inactive; at most 25 per run; board, field leaders and `LDAP_MEMBER_GROUP_KEEP_UIDS` are skipped; nothing is deleted). Needs `AUTHENTIK_URL`/`AUTHENTIK_TOKEN` with `view_user` + `change_user` for the authentik part. Rollback: `bun run db:account-lifecycle rollback <uid>` |
| `ACCOUNT_LIFECYCLE_GRACE_DAYS` | `30` | Days after the end of the membership before the account is locked |
| `ACCOUNT_LIFECYCLE_DORMANT_MONTHS` | `12` | Dormant = active in authentik, no active membership, never logged in (or last login) longer ago than this; counted in the report only |
| `ACCOUNT_DELETE_MODE` | `off` | Deleting the LDAP account of former members, separate from `ACCOUNT_LIFECYCLE_MODE`. `report`: the daily job logs counts per reason why an account stays and writes nothing. `enforce`: deletes the LDAP entry (and its remaining `memberUid` entries), keeps the member record and clears only its `ldap_uid`, keeps the authentik user inactive. Only for accounts the lifecycle job locked before; see below |
| `ACCOUNT_DELETE_AFTER_DAYS` | unset | Hand-over window: days after the end of the membership, at least `90`. Required for `enforce` (`report` assumes 180 while unset) |
| `ACCOUNT_DELETE_MIN_LOCKED_DAYS` | `30` | Days the account must have been locked by the lifecycle job (audit log) before it may be deleted, at least `14` |
| `ACCOUNT_DELETE_MAX_PER_RUN` | `5` | Deletions in any 24 hours, counted from the audit log over all runs (restarts, by hand), at most `25` |
| `AUDIT_LOG_RETENTION_MONTHS` | `24` | Months after which entries of the persistent audit log (`audit_log` table) are deleted by the daily retention job. At least `1` |
| `LEGAL_TEXTS_DIR` | built-in samples (development only) | Directory with the club's legal declaration texts: `declarations.json` (current version, contains its `version`) and `declarations-archive/<version>.json` for every earlier version. Read and validated once at startup. **Required in production**: the built-in texts are samples for a fictional club and the backend refuses to start with them. The bundled compose file mounts `LEGAL_TEXTS_HOST_DIR` (default `./legal-texts`) at `/legal-texts`. See [The declarations](6-membership-application.md#the-declarations) |
| `ALLOW_PUBLISHED_SECRETS` | `false` | In production the backend refuses to start when `JWT_SECRET` or `LDAP_ADMIN_PASSWORD` is a value published in this repository; `true` lifts that. Meant for the test stack. A published `DATA_ENCRYPTION_KEY` does not stop the start but is logged as an error each time, see [Secrets](5-deployment.md) |

### Rate limits

Every limit but the total counts per client address; an IPv6 client counts by
its /64.

| Variable | Default | Applies to |
| --- | --- | --- |
| `RATE_LIMIT_MAX` | `60` | Requests per window, across the whole API |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Length of that window in milliseconds |
| `LOGIN_RATE_LIMIT` | `10` | Login attempts a minute |
| `LOGIN_ACCOUNT_FAILURE_LIMIT` | `10` | Failed password logins of one account in 15 minutes, from all addresses. Above it, an address that itself failed 3 times for that account is refused until the window ends; other addresses keep their 3 attempts. So the failures of others do not keep the owner out, unless they share the owner's address. **Only with `TRUST_PROXY=true`**: otherwise addresses cannot be told apart and nothing is refused per account. Trusted networks are exempt |
| `APPLICATION_RATE_LIMIT` | `5` | Applications submitted an hour |
| `APPLICATION_TOTAL_RATE_LIMIT` | `60` | Applications stored an hour from all addresses together; `0` turns it off. Once reached, everyone outside the trusted networks is turned away until the hour ends, so a flood also holds up real applicants. Dropped duplicates and rejected requests do not count |
| `APPLICATION_CONFIRM_RATE_LIMIT` | `20` | Confirmation attempts an hour - opening the confirmation page and pressing its button count one each; HEAD requests of mail scanners don't count |
| `CAPTCHA_CHALLENGE_RATE_LIMIT` | `60` | Captcha challenges handed out an hour |
| `RATE_LIMIT_TRUSTED_NETWORKS` | empty | Addresses and CIDR ranges that skip all of the above |

⚠️ **One address is not one person where members share a network.** At a
club evening everyone registers from the same wifi: the fifth application
in an hour would lock out the sixth, and a few people browsing the portal
at once reach 60 requests a minute between them.

List that network instead of raising every limit:

```env
RATE_LIMIT_TRUSTED_NETWORKS=203.0.113.0/24,2001:db8:1234::/48
```

Plain addresses and CIDR ranges, IPv4 and IPv6, separated by commas. An
entry that cannot be read is logged and ignored, so a typo does not quietly
exempt everything.

What still applies to a trusted network: the captcha on the public form,
the limit of three open applications per email address, and every
permission check. The limiter guards against floods from strangers; it was
never the only thing between the form and abuse.

⚠️ This needs `TRUST_PROXY=true` behind a reverse proxy, otherwise every
request carries the proxy's address and listing a member network has no
effect.

### Behind a reverse proxy

| Variable | Default | Description |
| --- | --- | --- |
| `TRUST_PROXY` | `false` | Read the client address from `X-Forwarded-For` instead of the socket. The backend logs a warning at startup in production when it is not `true`. |

Every per-IP limit (60 requests a minute overall, 10 login attempts a minute,
5 applications an hour) is keyed on the client address. `X-Forwarded-For` is
an ordinary request header that anyone can set, so it is **ignored** unless
this is on - otherwise those limits could be walked around by sending a
different value with every request.

Switch it on when the backend sits behind exactly one reverse proxy that sets
the header itself; the last entry of the chain is then used, because that is
the one the proxy appended. Leave it off when the backend is reached
directly.

### Captcha on the application form

The public form is protected by a honeypot field and a rate limit of five
submissions per IP per hour. A captcha comes on top of that and is off by
default.

| Variable | Default | Description |
| --- | --- | --- |
| `CAPTCHA_PROVIDER` | `none` | `none`, `altcha` or `turnstile` |
| `CAPTCHA_HMAC_KEY` | `DATA_ENCRYPTION_KEY` | Signs Altcha challenges. Any secret will do; it needs no backup, an old one only invalidates challenges that are in flight. The fallback is not the key itself but a key derived from it. Each solved challenge is accepted once. |
| `CAPTCHA_ALTCHA_COST` | `2000` | How much work the browser does. About 1-2 seconds on a laptop; raise it to make mass submissions dearer, at the cost of slow phones. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | required for Turnstile | From the Cloudflare dashboard |

**`altcha`** is recommended for a form open to the internet. It runs entirely on our own servers: the browser solves a small
proof-of-work puzzle, nothing is loaded from a third party and no data about
the visitor leaves the club. It needs no entry in the privacy declaration and
no consent. It stops scripted mass submissions; it does not stop someone
paying people to fill in forms.

**`turnstile`** is Cloudflare's and harder to defeat, but the browser loads a
script from Cloudflare and Cloudflare sees the visitor's IP address. Put that
in the privacy declaration before switching it on.

A provider without its keys stops the backend at startup, rather than showing
a form nobody can submit.

### Login

| Variable | Default | Description |
| --- | --- | --- |
| `AUTH_MODE` | `ldap` | `ldap` = password login only, `oidc` = single sign-on only, `both` = the login page offers both |
| `OIDC_ISSUER` | required for OIDC | Issuer URL of the provider, e.g. `https://idp.example.org/application/o/applica/` |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | required for OIDC | Credentials of the application in the provider |
| `OIDC_REDIRECT_URI` | required for OIDC | Must point at this API: `https://api.example.org/api/auth/oidc/callback` |
| `OIDC_SCOPE` | `openid profile email` | Requested scopes |
| `OIDC_USERNAME_CLAIM` | `preferred_username` | The claim that holds the LDAP username. It has to match the uid, because the field leader group is still checked in LDAP. |
| `OIDC_ALLOW_INSECURE` | `false` | Allows `http` to the provider. Only for the test stack. |
| `OIDC_BUTTON_LABEL` | (empty) | Text of the single sign-on button, e.g. the name of your login. Empty shows the translated default ("Mit SSO anmelden" / "Sign in with SSO"). |
| `COOKIE_DOMAIN` | unset | Domain for the login cookie the backend sets after an SSO login. Needed when the portal and the API run on different subdomains, e.g. `.example.org`. |

### Member self-service

Lets club members log in, read their own master data ("My data" in the portal)
and change a few harmless fields. Off by default; with it off nothing changes.

| Variable | Default | Description |
| --- | --- | --- |
| `MEMBER_SELF_SERVICE` | `false` | Needs `LDAP_MEMBER_GROUP_DN` and OIDC (`AUTH_MODE=oidc` or `both`). Members log in **only** through single sign-on; the password login stays for field leaders and the board |
| `MEMBER_REQUIRE_MFA` | `false` | Refuse a member's login unless the id_token's `amr` claim contains `mfa` |

A member's token carries `role: member` and is accepted by `/api/me` only; it
is refused by every portal route. Membership of the group is checked on every
request. The record is found through `members.ldapUid` (the token's uid),
never through an e-mail address, so a member without a linked record sees
"ask the board to link your account".

`PATCH /api/me` changes only street, house number, postal code, city, both
phone numbers and the emergency contact (strict allowlist, anything else is a
400); phone numbers follow into the LDAP `mobile`. E-mail (the LDAP `mail`
carries send rights), name, membership and bank data stay with the board.
`PUT /api/me/consent/publication` gives or withdraws the photo/video/social
media consent against the current legal-text version (`publication`
declaration); time and version of consent and withdrawal are stored on the
member, and both changes go to the audit log with field names or version only.

`MEMBER_REQUIRE_MFA` relies on Authentik adding `mfa` to `amr` once the login
went through an authenticator validation stage (code or WebAuthn). Put such a
stage into the flow of the application. A browser remembered by the stage's
"last validation" setting skips the check and then carries no `mfa`, so
members would be refused: switch that setting off for this flow.

Misconfigured OIDC stops the backend at startup instead of at the first
login attempt.

### Authentication and CORS

| Variable | Default | Description |
| --- | --- | --- |
| `JWT_SECRET` | required in production | Secret for the login tokens, at least 32 bytes (`openssl rand -base64 48`). Without it, or with a shorter one, the backend exits in production. |
| `FRONTEND_ORIGIN` | `http://localhost:3000` | Allowed CORS origin(s), comma-separated. The first one is the portal's public address, used for links in mails. |
| `ALLOW_NO_ORIGIN` | `true` | Send CORS headers to requests without an `Origin` header (curl, server-to-server). Not an access control: they are served either way. |

### Mail

Used for the welcome mail to new members.

| Variable | Description |
| --- | --- |
| `SMTP_HOST`, `SMTP_PORT` | SMTP server. Port 465 uses implicit TLS. |
| `SMTP_USER`, `SMTP_PASS` | Login. Leave `SMTP_USER` empty for relays without authentication. |
| `SMTP_FROM_NAME`, `SMTP_FROM_EMAIL`, `SMTP_REPLY_TO` | Sender and reply address |
| `SMTP_TIMEOUT_MS` | Timeout for connecting, the greeting and the socket in ms. Unset: `10000` for connecting and the greeting, `20000` for the socket. |

### Welcome mail and Authentik

Optional. Authentik only knows a new member after its LDAP source sync, so the
recovery link in the welcome mail does nothing for someone who clicks too
early. With these set, the backend holds the welcome mail back until Authentik
knows the user (it asks every 30 s to 5 min) and sends it then. If the user has
not appeared after 30 minutes, or Authentik keeps failing, the mail goes out
anyway and the backend logs the error `authentik user check failed, sending the
welcome mail anyway` (alert on it). Open mails are kept in the database and
survive a restart; several backend instances do not send twice. Unset: the
welcome mail is sent at once.

| Variable | Description |
| --- | --- |
| `AUTHENTIK_URL` | Base URL of Authentik, e.g. `https://idp.example.org` |
| `AUTHENTIK_TOKEN` | API token of a service account. Keep it in a secret. Needs to view users (`authentik_core.view_user`); to set passwords from the LDAP users area also "Reset Password" (`authentik_core.reset_user_password`); with `AUTHENTIK_DELETE_USERS` also to delete them (`authentik_core.delete_user`). |
| `AUTHENTIK_DELETE_USERS` | `true`: deleting a member also deletes its Authentik user (looked up by the LDAP uid). Best effort: without the permission the backend logs `authentik user not deleted: token lacks delete_user` and deletes the member anyway. Default off |
| `AUTHENTIK_PROTECTED_GROUPS` | Admin group names in authentik (semicolon-separated); direct members (name child groups too) and all superusers are never changed, superusers also when only `LDAP_PROTECTED_GROUPS` is set. authentik group memberships are never set by Applica. If authentik cannot be asked, account writes are refused |

**Admins and their own entry.** A signed-in admin may change `givenName`, `sn`, `cn` and `mobile` of their own LDAP entry, through their member record, "My data" or the LDAP users area. "Own" is decided by the login alone (the session's username must be the entry's uid, as stored or all lowercase, and that uid unique), never by the link of a member record. Nothing else: not `mail` (password resets go there, so an admin cannot change it here), not `mailEnabled`, uid, password or groups; a write that would change any of these is refused as a whole and the operator is told which attribute. A save that changes the mail of your own member record runs into this (mailbox accounts keep their mail and are not affected); change name and phone on their own then. Who may edit whom otherwise stays as it is: a field leader who is not on the board still cannot change leader accounts, their own included, except through "My data" (phone).

**Setting a password** (LDAP users area, row action "Set password", normal users only: nobody, the board included, sets the password of a leader or board account). With Authentik configured the password is set through Authentik (`POST /api/v3/core/users/{id}/set_password/`), which writes it back to LDAP via its LDAP source (`sync_users_password`) and replaces its own password hash, so the old password stops working there. Applica then binds as the user to check the writeback; if that fails the operator gets an error saying the LDAP writeback did not happen. A user Authentik does not know yet, or no Authentik at all: the password is set directly in LDAP with the Password Modify extended operation (RFC 3062; the server hashes it, Applica sends no hash); the service account needs write access to `userPassword` below the people OU. Without the permission above the change is refused (HTTP 502), nothing is written to LDAP. The password is never logged or returned; the audit log records who changed whose password.

### Slack comparison

Optional, for the board. Shows who is in the Slack workspace without an active
membership (to deactivate by hand, which also keeps a free or nonprofit
workspace under its member limit) and which active members are not in Slack
(to invite). Applica only reads; deactivating and inviting happen in Slack's
admin UI. Accounts are matched by email address (trimmed and lower case, no plus-address or Gmail-dot normalisation; a guest account with a member's address counts as being in Slack) against the member's
private and university address, the `mail` and `mailAlias` attributes of the linked LDAP account and the club address `first.last@ORG_MAIL_DOMAIN` (not guessed if unset; only if unique). Unmatched accounts and members with the same unique name are listed as "Likely matches" for review and are not counted as matched. Ended memberships count from the day
after the end date. Bots, Slackbot and deactivated accounts are ignored; guests
are listed separately. Only the Slack user id, names, email and flags are kept,
in memory (lost on restart, fetched again at startup).

Set up in Slack:

1. Open <https://api.slack.com/apps> and create an app from scratch in the workspace.
2. Under *OAuth & Permissions* add the bot token scopes `users:read` and `users:read.email`.
3. *Install to Workspace* (a workspace admin approves) and copy the *Bot User OAuth Token* (`xoxb-...`).
4. Set it as `SLACK_BOT_TOKEN`, as a secret.

Unset: the feature is off (the endpoints answer 409, the page is hidden). The
backend fetches the list at startup and then every `SLACK_SYNC_INTERVAL_MS`;
the board can also fetch it at once on the page (audit action `SLACK_REFRESHED`). A failed fetch is retried after 10 minutes. If Slack sends no addresses (scope `users:read.email` missing) the page says so and lists nothing.

| Variable | Description |
| --- | --- |
| `SLACK_BOT_TOKEN` | Bot token (`xoxb-...`) with `users:read` and `users:read.email`. Keep it in a secret. |
| `SLACK_SYNC_INTERVAL_MS` | Interval of the background fetch in ms, at least `60000`. Default `86400000` (24 h) |

### Club identity

Who the instance runs for. The backend is the only place these are set; the
frontend reads the display values from `GET /api/public/settings`.

| Variable | Default | Description |
| --- | --- | --- |
| `ORG_NAME` | `Musterverein e.V.` outside production | Full legal name, in mails and the application form. **Required in production.** |
| `ORG_SHORT_NAME` | `ORG_NAME` | Short form for greetings. |
| `ORG_ADDRESS` | none | One line. Printed in the PDF header. |
| `ORG_LOGO_PATH` | none | PNG or JPEG file (at most 1 MB) for the PDF header and, via `GET /api/public/logo`, the portal header and the browser tab icon (a square image works best). Checked at startup: it must exist, be readable and start with PNG/JPEG magic bytes. Typically mounted next to the legal texts, e.g. `/legal-texts/logo.png`. Unset: no logo. |
| `ORG_MAIL_DOMAIN` | none | Domain of generated LDAP addresses (`first.last@domain`), of the "club mail" filter and of the Slack comparison's address guess. Unset: no address is suggested or guessed, the filter uses the mail flag only. |
| `SEPA_CREDITOR_ID` | none | SEPA creditor ID, e.g. `DE98ZZZ09999999999` (format is checked). Unset: the application PDF leaves the row out. |
| `SEPA_CREDITOR_NAME` | `ORG_NAME` | Payee in the direct-debit mandate. |
| `SEPA_MANDATE_PREFIX` | `ORG_SHORT_NAME` in capitals, A-Z0-9 only | Prefix of the mandate reference (`<prefix><membership number>`). |
| `SEPA_CREDITOR_IBAN` | none | The club's account that receives the collected fees (checked as IBAN, spaces allowed). For the direct-debit file; not shown anywhere and never logged. |
| `SEPA_CREDITOR_BIC` | none | BIC of that account (8 or 11 characters, checked). Optional. |
| `SEPA_PRENOTIFICATION_DAYS` | `14` | Days between the pre-notification to the member and the due date, 1 to 60. |
| `SEPA_CREDITOR_STREET` | none | Street of the club's postal address in the direct-debit file (structured, optional). Debits from outside the EEA (e.g. GB, CH) need the creditor's address. |
| `SEPA_CREDITOR_BUILDING_NUMBER` | none | House number of that address. |
| `SEPA_CREDITOR_POSTCODE` | none | Postcode of that address. |
| `SEPA_CREDITOR_TOWN` | none | Town of that address. Required as soon as one of the address variables is set. |
| `SEPA_CREDITOR_COUNTRY` | `DE` | Country of that address, 2-letter ISO code. |
| `APP_NAME` | `Applica` | Page title and header. "About" and the source links keep the product name. |
| `STATUTES_URL` | none | Link to the statutes in the application form. Replaces `NUXT_PUBLIC_STATUTES_URL`. |
| `PASSWORD_RECOVERY_URL` | `<AUTHENTIK_URL>/if/flow/default-recovery-flow/` | Link in the welcome mail. Neither set: the mail has no link. |
| `WELCOME_MAIL_LINKS` | none | "Useful links" of the welcome mail: `Label\|https://url` entries separated by `;` (https only, at most 10), e.g. `Wiki\|https://wiki.example.org;Chat\|https://chat.example.org`. Unset: the block is left out. |

### Logging

| Variable | Default | Description |
| --- | --- | --- |
| `LOG_LEVEL` | `info` | `debug` adds the debug lines; anything else logs from `info` up |

## Frontend

| Variable | Description |
| --- | --- |
| `NUXT_PUBLIC_API_BASE_URL` | Public URL of the backend API, as the browser reaches it, e.g. `https://api.example.org/api`. `docker-compose.yml` sets it from `PUBLIC_API_BASE_URL`. |
| `NUXT_API_BASE_URL` | Optional. API URL for requests the frontend server makes itself (server-side rendering), when the public URL isn't reachable from there - e.g. `http://backend:8080/api` inside Docker. Defaults to the public URL. |
| `NUXT_PUBLIC_IMPRINT_URL`, `NUXT_PUBLIC_PRIVACY_URL` | Imprint and privacy policy of the club, shown in the footer and on the application form. Required by law once the form is public; in production the frontend refuses to start without `NUXT_PUBLIC_PRIVACY_URL`; the imprint link is left out when not configured. `docker-compose.yml` sets them from `IMPRINT_URL` / `PRIVACY_URL`. |
| `NUXT_PUBLIC_STATUTES_URL` | Deprecated, removed in the next release: use `STATUTES_URL` (backend). Still used when the backend has none. |
| `NUXT_PUBLIC_SOURCE_URL` | Source code of the running app, linked in the footers and on the About page (GPL). Set it if you run a modified version, as a GitHub-style repository URL; default: the project's repository. `docker-compose.yml` sets it from `SOURCE_URL`. |
| `NUXT_PUBLIC_CAPTCHA_PROVIDER` | Same value as the backend's `CAPTCHA_PROVIDER`; it only decides what the frontend's Content-Security-Policy lets through (ALTCHA worker, Turnstile). `docker-compose.yml` sets it from `CAPTCHA_PROVIDER`. |

## Deployment

| Variable | Default | Description |
| --- | --- | --- |
| `IMAGE_TAG` | `latest` | Image tag `docker-compose.yml` pulls: a release version (`1.2.3`, `1.2`, `1`), `latest` (newest release), `master`, or a short commit SHA - see [Deployment](5-deployment.md) |

## Single sign-on with Authentik

Only *authentication* moves to the identity provider. Who may use the portal
is still decided by the LDAP field leader group, checked on every request -
so removing someone from that group locks them out immediately, exactly as
with the password login. Two-factor authentication, recovery and enrolment
live in Authentik; the portal never sees a password.

In Authentik:

1. **Create a provider:** Applications → Providers → *OAuth2/OpenID Provider*
   - Client type: Confidential
   - Redirect URI: `https://<api-host>/api/auth/oidc/callback` (exactly the
     value of `OIDC_REDIRECT_URI`)
   - Signing key: the usual certificate
2. **Create an application** for it and note its slug; the issuer is then
   `https://<authentik-host>/application/o/<slug>/`
3. **Enforce two-factor authentication** with an authentication flow that
   requires a second factor - this is where it is configured, not in this
   app.
4. **The username has to match the LDAP uid.** Authentik sends it as
   `preferred_username`; if yours differs, set `OIDC_USERNAME_CLAIM`.

Then in the portal's `.env`:

```bash
AUTH_MODE=both          # or oidc, once everyone has an account
OIDC_ISSUER=https://idp.example.org/application/o/applica/
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
OIDC_REDIRECT_URI=https://api.example.org/api/auth/oidc/callback
COOKIE_DOMAIN=.example.org   # only if portal and API are on different subdomains
```

Start with `AUTH_MODE=both`, check that the SSO login works for everyone,
then switch to `oidc` to turn the password login off.
