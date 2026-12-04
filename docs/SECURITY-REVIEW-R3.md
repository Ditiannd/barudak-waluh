# Release 3 Security Review (`T-089` — R3 Team tools and safety)

**Date:** 2026-12-04
**Scope:** Release 3 (`R3 Team tools and safety` — `T-027` live-role moderation gate, `T-028` audited moderation actions, `T-029` ban appeals/reports & staff queue, `TB-022` member report status, `TB-010` Dashboard Staff & guest-chat moderation, `T-041` + `TB-011` Dashboard Owner, bot roster, health/quota & short-link analytics, `TB-023` 5-minute raid alert & quick lockdown, and `TB-024` newcomer welcome flow & optional auto-role).
**Reference:** `docs/SECURITY.md` sections 2, 4, 5, 7, 8, 9, 10, 12, 14, and 15.

## 1. Findings identified & remediated in R3 `T-089`

| ID | Severity | Finding | Remediation |
|---|---|---|---|
| SR3-01 | High | Boolean flags in D1 `flags` used inconsistent string encodings across modules: `owner.ts` and `staff-guest.ts` wrote/checked `'true'`, whereas `raid.ts` and `welcome.ts` wrote/checked `'1'`. As a result, Owner flag toggles (`welcome_auto_role`, `raid_lockdown_verify`) were ignored by `welcome.ts` and `raid.ts`, and Raid Lockdown's `guest_chat_closed` write was unseen by `GET /api/staff/guest-chat` and `GET /api/owner/health`. | Centralized boolean flag reads/writes in `apps/api/src/lib/kill-switch.ts` (`parseFlagBoolean`, `readBooleanFlag`, `writeBooleanFlag`) accepting `'true'`/`'1'` on read and writing canonical `'true'`/`'false'` across `owner.ts`, `staff-guest.ts`, `raid.ts`, `welcome.ts`, and `kill-switch.ts`. |
| SR3-02 | High | Enabling the global `read_only_mode` kill switch via `PUT /api/owner/flags/read_only_mode` blocked every subsequent non-GET `/api/*` request with `503` — locking the Owner out of disabling `read_only_mode` from the Owner Dashboard without emergency D1 CLI access. | Exempted `PUT /api/owner/flags/read_only_mode` from the global `read_only_mode` middleware in `apps/api/src/index.ts`, while keeping it strictly gated by live-role `owner` check, Origin + CSRF, and `< 30 min` fresh login (`SR3-03`). |
| SR3-03 | Medium | High-impact Owner mutations (`PUT /api/owner/flags/:key`, `PUT /api/owner/bots`) and guild-wide Discord verification-level changes (`raise_verification` / `restore_verification` in `POST /api/staff/raid/lockdown`) did not enforce the `< 30 min` fresh-login gate (`SECURITY.md` §4.2). | Enabled `requireFreshLogin: true` on `handlePutOwnerFlag` and `handlePutOwnerBot` (`apps/api/src/routes/owner.ts`) and checked `isSessionFresh(authorized.session, now)` before verification-level changes in `apps/api/src/routes/raid.ts`. |
| SR3-04 | Medium | `GET /api/me/export` (`N8` data portability) omitted Release 3 member-owned `reports` (`queue_items`) and `welcomeProgress` (`welcome_progress`), even though `DELETE /api/me` deleted both. | Added `reports` and `welcomeProgress` to `MemberDataExportSchema` (`packages/shared/src/privacy.ts`) and queried them with strict `WHERE reporter_id = ?1` / `WHERE user_id = ?1` scoping (never exposing internal `staff_notes`) in `apps/api/src/routes/privacy.ts`. |
| SR3-05 | Medium | Release 3 write routes (`PATCH /api/welcome`, `POST /api/staff/raid/lockdown`, `PUT /api/staff/guest-chat`, `POST /api/staff/guests/:hash/mute`, `POST /api/staff/messages/:id/delete`, and `PATCH /api/staff/queue/:id`) lacked per-user rate limits and `rate_limit_hit` telemetry (`SECURITY.md` §9, §12). | Added per-user `consumeRateLimit()` checks + `recordSecurityEvent('rate_limit_hit')` on `429` across all six routes (`welcome.ts`, `raid.ts`, `staff-guest.ts`, `queue.ts`). |
| SR3-06 | Low | High-impact guild verification-level changes in `POST /api/staff/raid/lockdown` wrote `audit_log` and `security_events` but did not dispatch a private staff alert webhook notification (unlike `ban`/`unban`). | Added best-effort `sendStaffAlert({ kind: 'mod_action_high_impact', severity: 'warning', ... })` on `raise_verification` / `restore_verification` in `apps/api/src/routes/raid.ts`. |

All 6 findings are fixed and covered by automated Workers-pool D1 regression tests in `tests/integration/security-review-r3.test.ts`. Zero High or Critical findings remain open.

## 2. Threat Table Review (`docs/SECURITY.md` §2 — Release 3 additions)

- **Privilege escalation & stale staff sessions (`T-027`, `T-028`, `T-041`, `TB-010`, `TB-011`, `TB-023`):** Mitigated via centralized `requireAuthorizedUser()` performing live Discord guild member lookups (60 s D1 cache max), hierarchy protection (`assertCanModerateTarget()` blocking self, Owner, equal/higher roles, and staff bans unless `staffCanBan` is true), `< 30 min` fresh-login enforcement on `ban`/`unban`, Owner settings, and guild verification changes (`SR3-03`), and server-side RBAC on every route.
- **Abuse of moderation, raid lockdown, or welcome endpoints (`T-028`, `TB-023`, `TB-024`):** Mitigated via mandatory 5–512 char reasons forwarded in `X-Audit-Log-Reason`, permanent `mod_actions` + `audit_log` rows with `previousValue`/`newValue`, default-off `Manage Server` verification automation and default-off `welcome.autoRole`, server-only `pick_role` detection (`400` on client spoof), per-user rate limits (`SR3-05`), and deduplicated staff alerts (`SR3-06`).
- **Secret / internal note leakage (`T-029`, `TB-022`, `T-041`):** Verified that `GET /api/owner/health` returns only presence booleans (never tokens or webhook URLs), `GET /api/my/reports` and `GET /api/me/export` strictly scope to `reporter_id = ?1` and never expose `staff_notes` or other members' items (`SR3-04`), and `PUT /api/owner/bots` rejects non-`https://` links (`javascript:`, `http:`).
- **Emergency containment lockout (`T-041`, `SR3-01`, `SR3-02`):** Verified canonical boolean flag handling across all kill switches and Owner recovery on `PUT /api/owner/flags/read_only_mode`.

## 3. Security Checklist Status (`docs/SECURITY.md` §15 — Release 3)

| # | Check | R3 Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | No secret in repo, history, `dist/`, logs or screenshots | **Pass** | `pnpm secret-scan` (249+ files) + CI diff & weekly history scans |
| 2 | `apps/web` reads only public variables; no secret in `astro:env` | **Pass** | Verified (`PUBLIC_SITE_NAME`, `PUBLIC_TURNSTILE_SITE_KEY` only) |
| 3 | Production uses its own Discord app, bot, webhooks, D1 and R2 | **Owner setup (`H-16`–`H-35`)** | Verified per `docs/LAUNCH-CHECKLIST-R3.md` |
| 4 | Bot permissions match §3.3; no Administrator; role hierarchy reviewed | **Owner setup (`H-16`, `H-17`)** | Bot role positioned below Owner, above Customer; `Manage Server` NOT required while `allowVerificationLevelChange: false` |
| 5 | OAuth: S256 PKCE, bound state, exact redirect URIs, `iss` check, minimal scopes | **Pass** | `auth.test.ts`, `auth-negative.test.ts` |
| 6 | Discord tokens revoked after login | **Pass** | `auth.test.ts` |
| 7 | Sessions: opaque IDs, hashed in D1, rotation, role lifetimes, logout everywhere | **Pass** | `auth.test.ts`, `auth-negative.test.ts`, `< 30 min` fresh login verified in `security-review-r3.test.ts` |
| 8 | CSRF token & Origin checks on every state-changing route; no wildcard CORS | **Pass** | Enforced across all R1, R2, and R3 `POST`/`PUT`/`PATCH`/`DELETE` routes |
| 9 | Every route declares role; cross-user (IDOR) & staff-on-owner tests pass | **Pass** | `moderation.test.ts`, `queue.test.ts`, `staff-guest.test.ts`, `owner.test.ts`, `raid.test.ts`, `welcome.test.ts`, `security-review-r3.test.ts` |
| 10 | All inputs validated by Zod with limits; parameterized SQL only | **Pass** | Verified across all `packages/shared/src/*` and `apps/api/src/*` |
| 11 | Strict CSP (no inline script/style) & §7 headers present | **Pass** | `scripts/sync-csp.mjs`, `security-headers.ts`, `security-headers.spec.ts` |
| 12 | Cookies use `__Host-` and §7 attributes | **Pass** | `apps/api/src/lib/cookies.ts`, `cookies-and-csp.test.ts` |
| 13 | Interactions signature verification & replay protection | **N/A in R3 (R4 `T-040`)** | Scheduled for Release 4 |
| 14 | Webhooks: `allowed_mentions` none, mention stripping, URLs never exposed | **Pass** | `postDiscordWebhook()` + `alerts.ts` + `owner.test.ts` |
| 15 | Rate limits, Turnstile, kill switches and read-only mode tested | **Pass** | Canonical flags + Owner recovery + R3 rate limits verified in `security-review-r3.test.ts` |
| 16 | Uploads re-encoded, stripped, staff-approved | **N/A in R3 (R5 `TB-027`)** | Scheduled for Release 5 |
| 17 | Audit log and security events written; alerts reach a human | **Pass (code) / Owner verify** | `mod_*`, `queue_item_updated`, `guest_*`, `owner_flag_updated`, `bot_roster_updated`, `raid_lockdown_*`, `welcome_auto_role_granted`, `raid_detected`, `mod_action_high_impact`, `rate_limit_hit` tested |
| 18 | Dependency audit clean; actions pinned to SHAs; branch protection on | **Pass (CI) / Owner (`H-33`)** | `pnpm audit --audit-level high` (0 vulns), `tests/unit/ci.test.ts` |
| 19 | 2FA on GitHub, Cloudflare, Discord for everyone with access | **Owner verify (`H-31`–`H-32`)** | Mandatory before enabling Staff/Owner moderation routes |
| 20 | Privacy policy, terms, `security.txt` published; backups tested | **Pass** | 23-page build, 12 expand-safe migrations (`0001`–`0012`), `restore-drill.test.ts` |
| 21 | Dynamic preview baseline scan & negative tests pass | **Pass (tests) / Preview ZAP** | 59 Vitest suites + 24 Playwright E2E/axe tests pass; run ZAP baseline on preview before launch |
| 22 | No-demo scan passes; no placeholder or sample data shipped | **Pass** | `pnpm no-demo` + `tests/unit/no-demo-guard.test.ts` green |
