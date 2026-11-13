# Configuration

Both apps are configured with environment variables. In production they come
from the `.env` file next to `docker-compose.yml` - start from
[`.env.example`](https://github.com/GoliathLabs/applica/blob/master/.env.example).

`docker-compose.yml` lists each service's environment explicitly, so a
variable in `.env` only reaches a container if compose names it. Every
variable below is listed there; a new one has to be added to
`docker-compose.yml` and this page, or the tests fail
(`backend/src/__tests__/composeEnv.test.ts`,
`frontend/__tests__/composeEnv.test.ts`). A local override of the compose
file has to pass them as well.

## Backend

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
| `LDAP_PEOPLE_OU` | `ou=people` | Where new user accounts are created, relative to the base DN |
| `LDAP_DEFAULT_GROUPS` | empty | Semicolon-separated group DNs new users are added to |
| `LDAP_START_TLS` | `false` | Upgrade an `ldap://` connection with STARTTLS. In production either this or an `ldaps://` URL is required, otherwise the backend logs an error at startup. |
| `LDAP_OP_TIMEOUT` | `5000` | Timeout of LDAP operations in ms |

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

### Rate limits

Every limit counts per client address.

| Variable | Default | Applies to |
| --- | --- | --- |
| `RATE_LIMIT_MAX` | `60` | Requests per window, across the whole API |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Length of that window in milliseconds |
| `LOGIN_RATE_LIMIT` | `10` | Login attempts a minute |
| `APPLICATION_RATE_LIMIT` | `5` | Applications submitted an hour |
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
| `TRUST_PROXY` | `false` | Read the client address from `X-Forwarded-For` instead of the socket |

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
| `CAPTCHA_HMAC_KEY` | `DATA_ENCRYPTION_KEY` | Signs Altcha challenges. Any secret will do; it needs no backup, an old one only invalidates challenges that are in flight. |
| `CAPTCHA_ALTCHA_COST` | `2000` | How much work the browser does. About 1-2 seconds on a laptop; raise it to make mass submissions dearer, at the cost of slow phones. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | required for Turnstile | From the Cloudflare dashboard |

**`altcha`** runs entirely on our own servers: the browser solves a small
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
| `COOKIE_DOMAIN` | unset | Domain for the login cookie the backend sets after an SSO login. Needed when the portal and the API run on different subdomains, e.g. `.example.org`. |

Misconfigured OIDC stops the backend at startup instead of at the first
login attempt.

### Authentication and CORS

| Variable | Default | Description |
| --- | --- | --- |
| `JWT_SECRET` | required in production | Secret for the login tokens. Without it the backend exits in production. |
| `FRONTEND_ORIGIN` | `http://localhost:3000` | Allowed CORS origin(s), comma-separated. The first one is the portal's public address, used for links in mails. |
| `ALLOW_NO_ORIGIN` | `true` | Accept requests without an `Origin` header (curl, server-to-server). Set to `false` to allow browsers only. |

### Mail

Used for the welcome mail to new members.

| Variable | Description |
| --- | --- |
| `SMTP_HOST`, `SMTP_PORT` | SMTP server. Port 465 uses implicit TLS. |
| `SMTP_USER`, `SMTP_PASS` | Login. Leave `SMTP_USER` empty for relays without authentication. |
| `SMTP_FROM_NAME`, `SMTP_FROM_EMAIL`, `SMTP_REPLY_TO` | Sender and reply address |
| `SMTP_TIMEOUT_MS` | Timeout for connecting, the greeting and the socket in ms. Unset: `10000` for connecting and the greeting, `20000` for the socket. |

### Password mail through Authentik

Optional. Authentik only knows a new member after its LDAP source sync, so its
recovery flow sends nothing for someone who clicks too early. With these set,
the backend asks Authentik itself to send the "set your password" mail as soon
as the user exists (retrying for up to 30 minutes; open requests are kept in
the database and survive a restart). The welcome mail then announces that mail
and keeps the recovery flow link as a fallback. Jobs are claimed in the database, so several backend instances do not send twice. A job that fails for good logs the fixed message `authentik recovery mail failed` at error level (alert on it); that member has to use the recovery link. Unset: the welcome mail links
to the recovery flow, as before.

| Variable | Description |
| --- | --- |
| `AUTHENTIK_URL` | Base URL of Authentik, e.g. `https://idp.example.org` |
| `AUTHENTIK_TOKEN` | API token of a service account. Keep it in a secret. Needed permissions: view users, send the recovery email (`recovery_email`), view the LDAP source, view and send (trigger) schedules. Without the last two the sync is not nudged and users appear with the regular 15-minute sync. |
| `AUTHENTIK_RECOVERY_STAGE` | UUID of the email stage the recovery mail is sent with |
| `AUTHENTIK_LDAP_SOURCE_SLUG` | Optional. Slug of the LDAP source; its sync is triggered while the user is still missing. |

### Logging

| Variable | Default | Description |
| --- | --- | --- |
| `LOG_LEVEL` | `info` | `debug` adds the debug lines; anything else logs from `info` up |

## Frontend

| Variable | Description |
| --- | --- |
| `NUXT_PUBLIC_API_BASE_URL` | Public URL of the backend API, as the browser reaches it, e.g. `https://api.example.org/api`. `docker-compose.yml` sets it from `PUBLIC_API_BASE_URL`. |
| `NUXT_API_BASE_URL` | Optional. API URL for requests the frontend server makes itself (server-side rendering), when the public URL isn't reachable from there - e.g. `http://backend:8080/api` inside Docker. Defaults to the public URL. |
| `NUXT_PUBLIC_IMPRINT_URL`, `NUXT_PUBLIC_PRIVACY_URL` | Imprint and privacy policy of the club, shown in the footer and on the application form. Required by law once the form is public; a link that isn't configured is left out. `docker-compose.yml` sets them from `IMPRINT_URL` / `PRIVACY_URL`. |

## Deployment

| Variable | Default | Description |
| --- | --- | --- |
| `IMAGE_TAG` | `latest` | Image tag `docker-compose.yml` pulls: a release version (`1.2.3`, `1.2`, `1`), `latest` for `master`, or a short commit SHA - see [Deployment](5-deployment.md) |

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
