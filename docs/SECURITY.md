# Security

This is a **public production website** with real users, a real Discord server and real credentials. Security is a requirement of every task, not a phase at the end. The standards followed are the IETF OAuth 2.0 Security Best Current Practice (RFC 9700) for login, and the OWASP Application Security Verification Standard (target: Level 2) for authentication, sessions, access control and input handling.

`AGENTS.md` rules R1 to R20 apply. Where this file is stricter than another document, this file wins. Any change to authentication, sessions, cookies, CSRF, CSP, security headers, secrets handling, bot permissions or the interactions endpoint needs the checklist in section 15 in its PR and **explicit human approval** (rule R14).

## 1. Principles

1. **Never trust the client.** Every decision about identity, role, ownership and limits is made on the server.
2. **Secrets never reach the browser, the repo, the build output or the logs.** The static web app contains no secret at all.
3. **Assume any token can leak.** Design for fast rotation, short lifetimes and small blast radius.
4. **Least privilege everywhere:** Discord permissions, API tokens, database access, CI permissions.
5. **Fail closed.** If a check cannot run (Discord down, signature missing), deny the action.
6. **Boring and standard.** Use platform primitives (Web Crypto, HTTP-only cookies, parameterized SQL, CSP) rather than clever custom schemes.
7. **Defence in depth.** No single control is the only thing between an attacker and the server.

## 2. Assets, attackers and main threats

| Asset | Why it matters |
|---|---|
| Bot token | Full bot power in the Discord server (kick, ban, roles, messages) |
| OAuth client secret | Lets an attacker impersonate the login flow |
| Session store | Possession of a session means being that member, staff or the Owner |
| Webhook URLs | Anyone with one can post to that channel |
| Turnstile and ingest secrets | Bypass abuse controls, spoof gateway events |
| D1 and R2 data | Member IDs, consents, reports, uploads, guest nicknames |
| The Discord server itself | The real prize: reputation and members |

Attackers considered: anonymous visitor, malicious guest, malicious member, compromised staff or Owner account, secret scraper (bots that scan public repos and bundles), supply-chain attacker (a poisoned dependency or CI action), and volumetric abuse or bots.

| Threat | Controls (details in the sections named) |
|---|---|
| Secret in repo, bundle or logs | Section 3 |
| Stolen authorization code, login CSRF, open redirect, mix-up | Section 4 (PKCE S256, state bound to the browser, exact redirect URIs, issuer check) |
| Session theft, fixation, replay | Section 4 (opaque server-side sessions, rotation, short lifetimes, `__Host-` cookies, revocation) |
| Privilege escalation or IDOR | Section 5 |
| XSS, injection, SSRF, unsafe uploads | Section 6 |
| Clickjacking, mixed content, data sniffing | Section 7 |
| Spam, flooding, scraping, DDoS | Section 8 |
| Bot or webhook abuse, forged interactions | Section 9 |
| Privacy breach | Section 10 |
| Poisoned dependency or CI | Section 11 |
| Undetected attack | Section 12 |

## 3. Secrets management

### 3.1 Inventory

| Secret | Lives in | Rotation | If leaked | Revoke |
|---|---|---|---|---|
| DISCORD_BOT_TOKEN | Worker secret | Every 90 days, or when staff with access change | Attacker acts as the bot within its permissions | Reset Token in the Developer Portal, set the new secret, redeploy |
| DISCORD_CLIENT_SECRET | Worker secret | Every 90 days | Attacker can complete OAuth code exchanges | Reset secret in the Developer Portal |
| SESSION_PEPPER | Worker secret | Every 180 days (rotating logs everyone out) | Stolen D1 session hashes become guessable offline | Generate a new value, redeploy, all sessions end |
| TOKEN_ENC_KEY (only if Discord tokens are stored) | Worker secret | Every 180 days with re-encryption | Stored Discord tokens readable | Rotate key, re-encrypt or delete tokens |
| WEBHOOK_* | Worker secret | On suspicion or staff change | Anyone can post to that channel | Delete the webhook, create a new one |
| TURNSTILE_SECRET | Worker secret | Yearly | Abuse controls bypassed | Rotate in the Cloudflare dashboard |
| INGEST_SECRET | Worker secret (and the gateway bot host) | Every 90 days | Forged gateway events | Rotate on both sides |
| CLOUDFLARE_API_TOKEN (CI) | GitHub encrypted secret, scoped token | Every 90 days | Attacker deploys code or reads data | Delete the token in Cloudflare |
| GitHub access | Accounts with 2FA | Review quarterly | Repository takeover | Remove access, rotate secrets |

Generate secrets with a cryptographically secure source (for example `openssl rand -base64 48`). Minimum 32 random bytes. Never reuse a secret across environments.

### 3.2 Rules

- Secrets exist only in the platform secret store (Cloudflare Worker secrets) and CI encrypted secrets. Never in the repo, `.env` files that are committed, tickets, chat, screenshots or logs.
- `.dev.vars` is git-ignored. `.dev.vars.example` lists names with empty values.
- **The web app (`apps/web`) has zero secrets.** Only variables with the `PUBLIC_` prefix, or declared public in the Astro `astro:env` schema, may be read there. The schema never declares a secret client variable (Astro does not support it, and nothing secret may be inlined at build time because Vite statically replaces env values). All secrets are read only inside `apps/api` from Worker bindings.
- Separate Discord applications, bots, webhooks, databases and buckets for **local or preview** and for **production**. Preview never receives a production secret.
- Secret scanning runs at four points: pre-commit hook, every CI run on the full diff, a weekly scheduled run on the full git history, and a scan of the built `dist/` output. Patterns include Discord bot tokens, Discord webhook URLs, Cloudflare tokens, private keys and high-entropy strings. A finding fails the build.
- Logs and error messages redact `Authorization` headers, cookies, tokens, webhook URLs and request bodies of auth routes. Message content is never logged.
- If a secret is exposed anywhere, treat it as compromised: rotate it first, then investigate (`RUNBOOK.md`). Removing it from git history is not enough.

### 3.3 Discord bot permissions (least privilege)

| Feature | Permission | Scope |
|---|---|---|
| Feeds, guest chat read, peek | View Channel, Read Message History | Only the channels that are read |
| Guest chat moderation | Manage Messages | Only the guest channel (channel override, not server-wide) |
| Mabar and ideas threads | Create Public Threads, Send Messages in Threads, Manage Threads | Only the two forum channels |
| Member of the week, welcome auto-role | Manage Roles | Role hierarchy: the bot role sits above only the roles it manages |
| Moderation actions | Moderate Members, Kick Members, Ban Members | Only if the moderation module is on |
| Lockdown verification level | Manage Server | **Off by default**, broad permission |

Never grant Administrator. Prefer channel-level overrides to server-wide permissions. If the moderation module is enabled, **split the bot in two Discord applications**: a read-only web bot (feeds, status, guest chat) and a moderation bot used only by Staff routes. A leak of the read-only bot then cannot ban or change roles.

## 4. Login (Discord OAuth2) and sessions

### 4.1 OAuth flow

1. **Authorization code with PKCE (S256).** Discord's published metadata supports S256. Never use the implicit grant.
2. `/auth/login` creates a random 128-bit `state`, a PKCE `code_verifier` and the requested return path. It stores `hash(state)`, the verifier and the return path in D1 (`oauth_states`, single use, TTL 10 minutes) and sets a `__Host-oauth` cookie carrying the state so the callback can be bound to the same browser.
3. **Exact redirect URIs.** Register only the exact callback URL per environment in the Developer Portal. No wildcards. HTTPS only (localhost excepted in dev). Remove unused URIs.
4. `/auth/callback` rejects the request unless: the `state` matches both the cookie and the stored record, the record is unused and unexpired, and the response has `code` and no `error`. The record is deleted on first use whatever the outcome.
5. **Issuer check.** Discord returns an `iss` parameter in the authorization response. Verify it equals the issuer in Discord's published metadata before exchanging the code (defence against mix-up attacks).
6. The code exchange is server-side only, with the client secret (never in the browser) and the PKCE verifier, using `application/x-www-form-urlencoded` as Discord requires. Errors return a generic message and never echo upstream details.
7. Request the **minimum scopes**: `identify` and `guilds.members.read`. Add `guilds.join` only for the optional auto-join, `connections` only with consent. Never request `email`.
8. **Do not keep Discord access or refresh tokens.** After reading the user and the guild member, call Discord's token revocation endpoint and discard the tokens. If a feature must store a token (auto-join, linked accounts), store it encrypted with AES-GCM (key from `TOKEN_ENC_KEY`, fresh nonce per record) and revoke it on logout and on data deletion.
9. `return_to` is a relative same-origin path chosen from an allow-list. Never redirect to a URL taken from a request.
10. Responses on auth routes use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

### 4.2 Sessions

- **Opaque server-side sessions.** The cookie holds a random 256-bit ID. D1 stores only `HMAC-SHA256(SESSION_PEPPER, id)`, so a database leak does not give working sessions. There is no signed or encrypted client-side session and no JWT.
- Cookie `__Host-session`: `Secure; HttpOnly; SameSite=Lax; Path=/`, no `Domain`. The `__Host-` prefix forces those attributes (local development over plain HTTP may drop the prefix).
- **Rotation:** a new session ID on login, and on any privilege change. Never accept a session ID chosen by the client.
- **Lifetimes (idle / absolute):** Member 7 days / 30 days. Staff 2 hours / 12 hours. Owner 1 hour / 8 hours.
- **Fresh login for dangerous actions** (ban, publishing announcements, flag or module changes, bot roster, website text, deleting data): the session must be less than 30 minutes old, otherwise the user is sent through login again.
- **Revocation:** logout deletes the row. `Log out everywhere` deletes all rows of the user. The Owner can revoke any user's sessions, and can end all sessions at once (incident button).
- The session row stores `user_id`, hashed ID, CSRF token, created, last seen, idle expiry, absolute expiry and a hash of the user agent. Roles are **never** stored in the session: they are read from Discord on every privileged request (cache 60 s).
- Identity is the Discord user ID (a string). Display names are never used for access decisions.

### 4.3 CSRF and cross-origin protection

- Every state-changing request needs the session-bound `X-CSRF-Token` header (the token is returned by `GET /api/me`) **and** must pass an `Origin` check: the `Origin` header equals the site origin, and when `Sec-Fetch-Site` is present it is `same-origin`. Otherwise respond 403.
- State-changing operations are never `GET`. Logout is `POST`.
- There is no CORS: the API is same-origin. Never answer with `Access-Control-Allow-Origin: *`, and never with credentials for another origin.
- Guest routes use the guest cookie, Turnstile, rate limits and the same `Origin` check.

### 4.4 Account-level protections

- Turn on Discord's server setting that requires two-factor authentication for moderation actions, and require 2FA on every Staff and Owner Discord account (`SETUP.md`).
- Rate limit `/auth/login` and `/auth/callback` per hashed IP, and cap the creation of `oauth_states` so the table cannot be flooded.
- Log every login, failed callback, session revocation and role-check denial as security events (section 12).

## 5. Authorization

- Deny by default. One `requireRole()` middleware guards every staff, owner and member route. No route is added without declaring its role in the route table.
- Roles come from the live guild member lookup with the bot token (cache at most 60 s). The client's claims are ignored.
- Every query that touches user-owned data is scoped to the session user (for example `WHERE id = ? AND author_id = ?`) to prevent insecure direct object references. Tests cover cross-user access.
- Staff cannot act on the Owner, on themselves, or on a member with an equal or higher role. Ban is Owner-only unless `staffCanBan` is set.
- Every privileged action writes an `audit_log` row (actor, action, target, details, time) and is never editable from the app.
- 403 for authenticated users without the role, 401 for unauthenticated. Error bodies never reveal why in detail.

## 6. Input, output and files

- **Validate everything with Zod at the boundary:** body, query, params, headers, Discord responses, config, environment. Reject unknown fields. Hard length limits. JSON bodies at most 16 KB (uploads separately, section below).
- Normalize text with NFKC, strip control and bidirectional-override characters, and check reserved words after normalization (guests cannot imitate Owner, Staff or a bot).
- **SQL:** parameterized statements only (`prepare().bind()`). No string concatenation, ever.
- **Output:** render untrusted text only with text nodes. The Discord-markdown renderer is an allow-list. Links are `http` or `https` only with `rel="noopener noreferrer"`. No `innerHTML`, no `dangerouslySetInnerHTML`, no `eval`, no `new Function`.
- **SSRF and open redirects:** the server never fetches a URL supplied by a user (no link previews). Playlist and clip links are parsed with `URL` and checked against a host allow-list, and are only displayed or embedded, never fetched.
- **Uploads (BW-31):** PNG, JPEG or WebP only (no SVG), up to 5 MB, 4000 px per side. Verify the file signature, decode and **re-encode** the image, strip metadata, store under a random key (never the user's file name), serve with the correct `Content-Type` and `X-Content-Type-Options: nosniff`, and only after staff approval.
- Timeouts (5 s) and cancellation on every upstream call. Every list endpoint has a `LIMIT` and a maximum page size.

## 7. HTTP security headers and cookies

Set by the Worker on every response (some per route):

| Header | Value |
|---|---|
| Strict-Transport-Security | `max-age=31536000; includeSubDomains` (add `preload` once the custom domain is stable) |
| Content-Security-Policy | See below |
| X-Content-Type-Options | `nosniff` |
| Referrer-Policy | `strict-origin-when-cross-origin` (`no-referrer` on auth routes) |
| Permissions-Policy | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()` |
| Cross-Origin-Opener-Policy | `same-origin` |
| Cross-Origin-Resource-Policy | `same-origin` for API responses |
| Cache-Control | `no-store` for anything personal or auth-related |
| X-Robots-Tag | `noindex` on `/dashboard`, `/api`, `/auth` |

CSP (start here, then tighten; verify the Astro hydration scripts with hashes in task T-080):

```
default-src 'self'; script-src 'self' https://challenges.cloudflare.com;
style-src 'self'; img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net;
font-src 'self'; connect-src 'self' https://discord.com https://api.lanyard.rest;
frame-src https://challenges.cloudflare.com; frame-ancestors 'none';
form-action 'self'; base-uri 'none'; object-src 'none'; upgrade-insecure-requests
```

- **No inline `style` attributes and no inline scripts** in the production markup. Dynamic values (chart bar heights, delays) are set from script with the CSS object model or CSS custom properties, which CSP allows. This keeps `style-src` strict.
- **Fonts are self-hosted** (no Google Fonts request), which also removes a third-party request from every page view.
- The only third-party script is Cloudflare Turnstile. Add Spotify or YouTube embed hosts only when BW-26 ships. WidgetBot is not used unless E1 is enabled.
- The Discord Activity route (L1) gets its own CSP.
- Publish `/.well-known/security.txt` (contact, expiry, policy) and a `robots.txt`.

Cookie summary:

| Cookie | Purpose | Attributes | Lifetime |
|---|---|---|---|
| `__Host-session` | Login session ID | Secure, HttpOnly, SameSite=Lax, Path=/ | Section 4.2 |
| `__Host-oauth` | Binds the login callback to the browser | Secure, HttpOnly, SameSite=Lax, Path=/ | 10 minutes |
| `__Host-guest` | Guest chat session ID | Secure, HttpOnly, SameSite=Lax, Path=/ | 24 hours |

These are strictly necessary cookies. There are no analytics, advertising or tracking cookies, and none may be added without an ADR.

## 8. Abuse and availability

- Per-endpoint rate limits (`DESIGN.md` section 6) keyed by hashed IP and by user, with progressive back-off. Turnstile on the guest chat and forms.
- Global kill switches that work without a deploy: **guest chat closed**, **read-only mode** (all writes return 503), and per-module flags. The Owner and Staff dashboards and the runbook describe them.
- Request size limits, query limits, bounded loops, a circuit breaker for Discord outages (serve cached data, then an honest unavailable state).
- Enable Cloudflare's free edge protections for the zone (bot protection and rate-limiting rules within the free allowance, managed rules where available). Verify exactly what the free plan offers in the dashboard before relying on it.
- Scheduled jobs are idempotent and bounded (10 ms CPU, 50 subrequests).

## 9. Discord-specific controls

- **Interactions endpoint:** verify the Ed25519 signature on the **raw body** with `X-Signature-Ed25519` and `X-Signature-Timestamp`. Respond 401 on any failure (Discord tests this). Reject timestamps older than 5 minutes and remember recent interaction IDs to block replays. Acknowledge within 3 s or defer.
- **Webhooks:** treat every URL as a secret. Always send `allowed_mentions` with nothing parsed, strip `@everyone`, `@here` and role mentions from relayed text, cap lengths to Discord's limits, and use a fixed prefix for guest usernames. Never put a guest-supplied URL in a relayed message.
- **Gateway bot (optional):** authenticates to the Worker with `INGEST_SECRET` over HTTPS, constant-time comparison, rate limited, payloads validated.
- **Message Content intent:** enabled only because feeds and the guest chat need it. Message content is cached briefly and never logged.
- **Role hierarchy:** the bot role sits above only the roles it manages. Review it every quarter.
- **Server hygiene:** require 2FA for moderation actions, keep the Owner role on as few accounts as possible, and give Staff no permission the dashboards do not need.

## 10. Privacy and data protection

- Collect the minimum: Discord user ID and display name for logged-in members, a hashed session or guest ID, guest nicknames, consent flags, and content members submit. No IP addresses are stored (only short-lived hashed counters). Birthdays store day and month only.
- Everything is transported over HTTPS only. Data at rest is stored in Cloudflare D1 and R2 (verify the provider's encryption-at-rest statement and record it in `FACTS.md`). Any stored Discord token is additionally encrypted by the app.
- Consent, export and deletion are real features (N8). Deleting a member's data removes rows and R2 objects tied to them, and it must also fall out of backups within the backup retention period.
- A public **privacy policy** and **terms/community rules** page are required before launch (`PRODUCTION.md` section 6). They describe what is stored, why, for how long, and how to ask for access or deletion.
- Retention periods are in `DESIGN.md` section 7. A scheduled job deletes expired rows.

## 11. Supply chain, repository and CI

- Package manager lockfile committed, installs with `--frozen-lockfile`, integrity hashes verified. **Install scripts of dependencies are disabled** except an explicit allow-list.
- Dependency audit (npm audit or OSV scanner) in CI: fail on high or critical findings. Automated update pull requests (Dependabot or Renovate) with a waiting period of at least 14 days for new versions, reviewed before merge. New dependencies follow `AGENTS.md` section 7.
- GitHub Actions are **pinned to full commit SHAs**. Workflows declare `permissions: contents: read` by default and grant more only per job. Never use `pull_request_target` with untrusted code. Fork pull requests never receive secrets.
- Deploys run from `main` only, through a protected GitHub environment with a scoped Cloudflare API token (Workers, D1, R2 of this account only).
- Branch protection on `main`: required status checks, at least one review for changes to protected paths, no force pushes, linear history. `CODEOWNERS` covers `apps/api/src/auth`, `apps/api/src/interactions`, `.github`, `migrations`, `docs/SECURITY.md`.
- Static analysis in CI (ESLint security rules and an open-source scanner such as Semgrep, plus CodeQL if the repository is public). A software bill of materials is produced for each release.
- Everyone with access uses two-factor authentication on GitHub, Cloudflare, Discord (Developer Portal and server), and any DNS or registrar account.

## 12. Logging, monitoring and alerts

- **Security events** (table `security_events`, kept 90 days): login success and failure, callback anomalies, session revocations, role-check denials, signature failures, rate-limit hits, webhook failures, flag changes, secret-scan or CSP violations. No personal data beyond the user ID.
- **Audit log** (`audit_log`, kept 1 year) for every privileged action.
- **Alerts** go to the private staff alert webhook: signature-failure bursts, login error spikes, repeated 403 on staff routes, bot token rejected (HTTP 401 from Discord), webhook 401 or 404, quota above 70 percent, raid detection, and any failed scheduled job.
- External uptime monitoring on `/api/health` (a free monitor). Alert contact is a human who is actually reachable.
- A CSP `report-to` endpoint collects violations (rate limited, sampled).

## 13. Incident response

See `RUNBOOK.md`. Summary: contain (kill switches, revoke sessions), rotate the affected secret, investigate with the security events, notify affected members when personal data was exposed, then write a short blameless post-mortem and add a regression test.

## 14. Security testing

- **Unit and integration tests** for the state machine of the OAuth flow, session rotation and expiry, CSRF and Origin checks, role checks, IDOR scoping, Zod rejection of malformed input, signature verification and replay protection.
- **Negative tests (must exist):** tampered or reused `state`, missing PKCE verifier, wrong `iss`, wrong redirect URI, cross-origin POST, expired session, session of another user, Staff acting on Owner, oversize body, upload with a wrong magic number, guest message with mentions, webhook URL leaked into a response.
- **Automated gates in CI:** secret scan (diff, history, `dist`), dependency audit, header test against the preview, a no-demo scan (`PRODUCTION.md`), and a dynamic scan of the preview with the OWASP ZAP baseline.
- **Before each release:** run the checklist in section 15 and review the threat table in section 2 for anything new that the release adds.

## 15. Security checklist (every release, and mandatory before the public launch)

| # | Check | Done |
|---|---|---|
| 1 | No secret in the repo, its history, `dist/`, logs or screenshots (scans green) | ☐ |
| 2 | `apps/web` reads only public variables. No secret in `astro:env` client schema | ☐ |
| 3 | Production uses its own Discord application, bot, webhooks, D1 and R2 | ☐ |
| 4 | Bot permissions match section 3.3. No Administrator. Role hierarchy reviewed | ☐ |
| 5 | OAuth: S256 PKCE, bound single-use state, exact redirect URIs, `iss` check, minimal scopes | ☐ |
| 6 | Discord tokens revoked after login (or stored encrypted with revocation on logout) | ☐ |
| 7 | Sessions: opaque IDs, hashed in D1, rotation, role-based lifetimes, logout everywhere | ☐ |
| 8 | CSRF token and Origin checks on every state-changing route. No wildcard CORS | ☐ |
| 9 | Every route declares its role. Cross-user (IDOR) tests pass | ☐ |
| 10 | All inputs validated by Zod with limits. Parameterized SQL only | ☐ |
| 11 | CSP strict with no inline script or style. Headers table in section 7 present | ☐ |
| 12 | Cookies use `__Host-` and the attributes in section 7 | ☐ |
| 13 | Interactions signature verification and replay protection tested | ☐ |
| 14 | Webhooks: `allowed_mentions` none, mention stripping, URLs never exposed | ☐ |
| 15 | Rate limits, Turnstile, kill switches and read-only mode tested | ☐ |
| 16 | Uploads re-encoded, stripped, approved before publishing | ☐ |
| 17 | Audit log and security events written. Alerts reach a human | ☐ |
| 18 | Dependency audit clean. Actions pinned to SHAs. Branch protection on | ☐ |
| 19 | 2FA on GitHub, Cloudflare, Discord (portal and server) for everyone with access | ☐ |
| 20 | Privacy policy, terms, security.txt published. Backups tested | ☐ |
| 21 | ZAP baseline scan has no high findings. Negative tests pass | ☐ |
| 22 | The no-demo scan passes and no placeholder or sample data is shipped | ☐ |

## 16. Disclosure

Publish a security contact in `/.well-known/security.txt`. Acknowledge reports within 3 days, fix or mitigate critical issues first, and thank reporters publicly if they agree. There is no paid bounty.
