# 27. The open-source console has a built-in login with named accounts

## Status

Accepted. Applies to the open-source edition only (no `ee/src`). The Cloud edition keeps its own
sign-in and never loads this one.

## Context

Until now the open-source console had no login: whoever reached it was the "local operator",
admin of the one organization. The installer kept it on 127.0.0.1, or put Caddy with basic auth in
front of it. That is not safe by default: one shared password, no idea who did what, and a console
that is open to anyone on the network when it is started without the installer.

Three questions had to be answered:

- **D1, how people sign in:** nothing (as before), one admin password, OIDC (GitHub, Google, any
  issuer), or full accounts.
- **D2, who they are:** one shared operator, or named people.
- **D3, email:** whether the install needs a mail server.

The seam is the `SessionPort` (`web/src/lib/contracts/session.ts`). The core reads who is signed in
only through it, and no `ee/` code may be used.

## Decision

**D1: a built-in sign-in with an email and a password, and OIDC on the same accounts** (below). Passwords are hashed with scrypt (N=2^15, r=8, p=1). An unknown email costs the same
check as a wrong password. Each email and each client address get 10 tries a minute.

**D2: named accounts in one organization, each an admin or a member.** The accounts are the
open-source session adapter's tables (`web/src/lib/adapters/oss/accounts/schema.ts`):
`local_accounts`, `local_sessions`, `local_setup_tokens` and `local_demo_launches`. The `local_` prefix keeps them apart
from the Cloud edition's own users. The core reads none of them.

**D3: no mail server.** An admin invites a person with a single-use link that they copy, from
Organization › Members. The link is `/join?token=…`, works once, within 7 days, and gives the role
the admin chose. Only its hash is kept (`local_invites`). Email invites can come later.

**Members.** An admin lists the people, makes a person an admin or a member, removes a person
(their sessions end at once) and revokes an open link. The last admin can be neither removed nor
made a member. A member cannot open Members. The same actions are MCP operations (`list_members`,
`change_member_role`, `remove_member`, `revoke_member_invite`), open to an admin who signed in and
never to a project key. Making an invite link is console-only: the link is a secret, and an
operation never returns one.

**OIDC sign-in** is on when `RATEL_OIDC_ISSUER`, its client id and secret, and an allowed list
(`RATEL_OIDC_ALLOWED_DOMAINS` or `RATEL_OIDC_ALLOWED_EMAILS`) are set; an issuer without a list
stops the boot, so a provider never lets in all of its users. The console uses the authorization
code flow as a confidential client (`client_secret_basic`), with PKCE (S256), a state and a nonce
kept in a 10-minute HTTP-only cookie, and checks the ID token's signature against the provider's
published keys (RSA, RSA-PSS, ECDSA or EdDSA; never `none` or HMAC), its issuer, audience, expiry
and nonce. Only a provider-verified email (`email_verified: true`) is used, because the email
names the account: an unverified one could name someone else's. The person signs in to the
account with that email, or joins as a member when there is none. OIDC never makes the first
admin. Email and password sign-in stays on beside it. A removed person whose domain is allowed can
sign in again as a new member; the provider or the address list keeps them out. The callback's
errors are codes, and the sign-in page has the words, so a link cannot put text on the page. The
code is `web/src/lib/adapters/oss/accounts/oidc.ts`, with no library: Node's `crypto` checks the
signature.

**The first admin** is made in one of two ways, and only while the install has no account:

1. **Headless:** `RATEL_ADMIN_EMAIL` and `RATEL_ADMIN_PASSWORD` (at least 12 characters). The boot
   makes the admin from them. The installer generates the password and prints it once.
2. **Setup page:** without those settings, the boot prints a one-time link to `/setup` in the
   server log. The token works once, for 24 hours. A restart prints a new token and the old one
   stops working. With more than one web process, only the last printed token works, so use the
   headless settings there.

**A lost password** is reset by the operator, not by email: `scripts/reset-password.sh <email>`, run
in the install directory, makes a new password, stores its hash, ends the account's sessions and
prints the password once. It needs shell access to the host, which already gives full access to
the data. The runtime image has no script runner, so the hash is made by `node` in the `web`
container and written by `psql` in the `db` container; a test holds the hash to `verifyPassword`.

A laptop install works the same way: there is no mode that opens the console without a login, on
127.0.0.1 or anywhere else. The one exception is the demo launch link below, and it opens only
demo data.

**Demo launch link.** `install.sh --demo` on a private install opens the demo with no password.
It sets `RATEL_DEMO_LAUNCH=1` in `.env` and runs `scripts/demo-link.sh`, which makes a token inside
Postgres, keeps only its SHA-256 in `local_demo_launches` and prints `/demo?token=…`. The page has
one button, so a browser that loads the address ahead of time does not use the link. The button
uses the token once, within 15 minutes, and signs the browser in with a normal session as the
*demo visitor*: the account `demo-visitor`, a member with no password (`demo@ratel.invalid`), made
on the first launch. A launch is refused, and every session of the demo visitor ends, unless all
of these are true on each request:

1. `RATEL_DEMO_LAUNCH=1`. The installer sets it only for a private install with `--demo` and
   removes it for `--access public`. Cloud never loads this login.
2. The install has an admin, so the setup page stays first.
3. Every project is a demo (`projects.is_demo`), and one exists. A real project closes the demo.

The demo visitor is always a member, whatever its row says, and cannot be made an admin. On the
sample project it has a member's permissions, under the same checks, quotas and budgets: it writes,
makes API keys, runs evaluations and the playground, and talks to the project agent, which calls
the configured model. It cannot create a project (`SessionPort.mayCreateProjects`): a new project
would end its demo, and the key that comes with one would outlive the demo in a project that is
not a sample. Its keys are keys of a demo project, so they never reach a real project. A closed
demo deletes the visitor's sessions, so they do not come back when the real project goes or the
setting returns. OIDC never signs in as it. Work
with no session (an agent's background run) does not reach it once the demo closes. Making a link
needs shell access to the host, as a password reset does. No request header opens it: the token
is the only credential. A demo visitor on an install with real data would need a project scope in
the core. The demo-only rule keeps the demo apart without one.

**Sessions** are rows in `local_sessions`. The cookie `ratel_session` holds a random token, and the
row holds only its SHA-256. A session lasts 14 days. Sign-out (`POST /logout`) deletes the row. The
cookie is HTTP-only and SameSite=Lax, and Secure when `APP_PUBLIC_URL` or `BASE_URL` is https.

**The proxy** guards every request. Next.js reads it only from `web/src/proxy.ts`, which is
gitignored. `scripts/link-ee.mjs` copies the open-source one
(`web/src/lib/adapters/oss/proxy-entry.ts`) there when `ee/src` is absent, and the Cloud edition's
proxy when it is present. Never both. Without a live session:

- a page load goes to `/login` (or to `/setup` while the install has no account);
- a server action, any other POST and any console API route get 401;
- a database error gets 503, never a pass.

**Open routes** pass without a session, because they check their own credential:

| Route | Credential |
|---|---|
| `/v1/**`, `/v2/**`, `/api/v1/**`, `/api/v2/**` | a project API key (SDK, ingest, catalog) |
| `/api/mcp` | a project API key |
| `/api/health` | none: it says nothing private |
| `/api/integrations/slack/**` | Slack's signature, or the state of a sign-in that started in the console |
| `/api/cron/**` | `CRON_SECRET` |
| `/api/internal/**` | `RATEL_INTERNAL_SECRET` |
| `/share/**` | the token in the shared link |
| `/init.sh` | none: a public script; the connect code it sends to `/api/v1/connect` is the credential |
| `/login`, `/setup`, `/join`, `/logout`, `/maintenance` | none: the login's own pages |
| `/demo` | the token of a one-time demo launch link |
| `/_next/**` | none: Next's build output |
| `/icon.png`, `/og.png`, `/favicon.ico`, `/robots.txt`, and the images in `/agent/` and `/badgers/` | none: the files of `web/public` |

The first seven rows are the contract with the integrations epic (RAT-1046). A new route that a third
party calls without a browser session must be added to `OPEN_ROUTES`
(`web/src/lib/adapters/oss/accounts/routes.ts`) and to this table.

**An upgrade** from a release without a login keeps all data and keys. It has no account, so the
console shows the setup page. The first admin takes the `externalId` `local-operator`, the identity
of the old single operator, so the rows keyed on that person (agent threads, the author of a
change) stay theirs.

## Consequences

- The console is closed by default on every open-source install, and a person is named in each
  session.
- SDKs, MCP clients, webhooks and the cron route work as before, with their own credentials.
- The installer's Caddy basic auth (public mode) still works. It is now a second login in front
  of the console, so an invited person needs it too before `/join` opens: the installer and the
  README tell the admin to send it with the invite link. Opening `/join` alone would not help,
  because the console behind it asks for the same login. Removing it is a follow-up.
- A project key is no person, so it is never an organization admin over MCP, even with full
  access: the open-source session has no `keysActAsAdmin`. The operations that need an admin
  (repository link, unlink and setup, the Ratel Cloud switch, the agent's Slack card channel, a
  system routine) refuse a key. A key keeps every project-level operation its scopes allow. An
  admin does the refused actions in the console; the same operations work for an admin who signs
  in over MCP, where the edition offers that (Cloud). The Project Agent still applies a card that
  an admin accepted.
- The rate limit of sign-in is per process. Several web processes allow that many more tries.
- The login keeps its own small database pool (3 connections), because the adapters are the lowest
  layer and may not import the platform's client (ADR-0004).
