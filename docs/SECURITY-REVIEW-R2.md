# Release 2 Security Review (`T-089` — R2 Members)

**Date:** 2026-12-04
**Scope:** Release 2 (`R2 Members` — `T-011` Discord OAuth2 PKCE + opaque D1 sessions, `T-082` auth hardening & role/IDOR guards, `T-012` consent/profile/export/delete, `T-009` Discord-markdown sanitizer & `/api/feed/:key`, `TB-005` Intip obrolan `/api/peek`, `TB-006` Events RSVP `/api/events/rsvps` & `/api/events/:id/rsvp`, `TB-009` bilingual `/dashboard` & `/en/dashboard`, `TB-017` `/api/stats/hours` `Jam ramai`, and `TB-029` client-side `1080×1350` member card).
**Reference:** `docs/SECURITY.md` sections 2, 4, 5, 7, 10, 14, and 15.

## 1. Findings identified & remediated in R2 `T-089`

| ID | Severity | Finding | Remediation |
|---|---|---|---|
| SR2-01 | Medium | Revoking `peek_messages` consent via `POST /api/consent` or `PUT /api/profile` (or calling `DELETE /api/me`) did not immediately invalidate `peek:${channelId}` in `cache_entries`, allowing readable messages to persist until the 30 s TTL expired (or 24 h stale fallback). | Updated `apps/api/src/routes/privacy.ts` (`invalidateConsentCachesIfNeeded`) to immediately delete `peek:${channelId}` on any `peek_messages` update and on `DELETE /api/me` (alongside `guest:thread:${lobbyId}`), verified in `tests/integration/security-review-r2.test.ts`. |
| SR2-02 | Medium | `GET /api/me/export` (`N8` data portability) omitted member-owned `event_rsvps` rows introduced in `TB-006`. | Added `eventRsvps` to `MemberDataExportSchema` (`packages/shared/src/privacy.ts`) and queried `event_rsvps WHERE user_id = ?1` in `handleExportMyData()` (`apps/api/src/routes/privacy.ts`), verified with cross-user isolation tests. |
| SR2-03 | Low | `MemberDashboard.tsx` only checked HTTP `403` for the 30-min fresh-login requirement on `DELETE /api/me`, whereas `handleDeleteMyData()` returns HTTP `401` (`UNAUTHENTICATED`). | Updated `apps/web/src/islands/MemberDashboard.tsx` to handle both `401` and `403` with the inline fresh-login re-authentication prompt. |
| SR2-04 | Medium | `/en/dashboard` was missing `X-Robots-Tag: noindex` in `security-headers.ts`, and `apps/web/public/_headers` only covered `/dashboard/*` (missing exact `/dashboard`, `/en/dashboard`, and `/en/dashboard/*`). | Added `/en/dashboard` to `isNoIndexPath()` (`apps/api/src/middleware/security-headers.ts`) and added explicit `/dashboard`, `/dashboard/*`, `/en/dashboard`, and `/en/dashboard/*` `noindex` + `no-store` rules to `apps/web/public/_headers`. |
| SR2-05 | Low | Authenticated RSVP and consent write routes did not record `rate_limit_hit` entries in `security_events` when returning `429` (`SECURITY.md` §12). | Added `recordSecurityEvent('rate_limit_hit')` on `429` rejections in `apps/api/src/routes/events.ts` and `apps/api/src/routes/privacy.ts`, verified in `tests/integration/security-review-r2.test.ts`. |

Zero High or Critical findings remain open.

## 2. Threat Table Review (`docs/SECURITY.md` §2 — Release 2 additions)

- **Account takeover / OAuth attacks (`T-011`, `T-082`):** Mitigated via S256 PKCE (`43–128` chars verified before exchange), browser-bound `__Host-oauth` cookie, single-use hashed state in D1, RFC 9207 `iss` check, exact `/auth/callback` redirect URI validation (rejecting wildcards/cross-origin/HTTP), allow-listed `return_to` paths, pre-login session rotation, immediate Discord token revocation, and keyed HMAC-SHA256 opaque sessions with role-based lifetimes.
- **Privilege escalation / IDOR (`T-082`, `T-012`, `TB-006`):** Mitigated via server-side `requireAuthorizedUser()`, `assertResourceOwnership()`, `assertCanModerateTarget()`, live 60 s cached guild member role resolution, strict `WHERE user_id = ?1` SQL scoping across all member endpoints, and zero role switcher in production (`R15`).
- **Stored/reflected XSS from Discord messages (`T-009`, `TB-005`):** Mitigated via linear-time allow-list markdown tokenizer (`packages/shared/src/markdown.ts`, zero raw HTML, `http:`/`https:` links only), mention/URL stripping on `/api/peek`, zero `innerHTML`/`dangerouslySetInnerHTML`, strict hashed CSP (`scripts/sync-csp.mjs`), and XSS corpus unit tests (`tests/unit/feed-sanitizer.test.ts`).
- **Privacy leak in Intip obrolan (`TB-005`) or member card (`TB-029`):** Verified that with zero opted-in members, `/api/peek` contains zero message text, author names, or avatars in JSON/HTML/logs, enforces a strict 60 s delay, excludes all bots and attachments, and immediately purges cache on consent revocation (`SR2-01`). Member cards render `1080×1350` PNGs 100% client-side with zero upload or storage.

## 3. Security Checklist Status (`docs/SECURITY.md` §15 — Release 2)

| # | Check | R2 Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | No secret in repo, history, `dist/`, logs or screenshots | **Pass** | `pnpm secret-scan` + CI diff & weekly history scans |
| 2 | `apps/web` reads only public variables; no secret in `astro:env` | **Pass** | `apps/web/astro.config.mjs` (`PUBLIC_SITE_NAME`, `PUBLIC_TURNSTILE_SITE_KEY` only) |
| 3 | Production uses its own Discord app, bot, webhooks, D1 and R2 | **Owner setup (`H-16`–`H-35`)** | Verified per `docs/LAUNCH-CHECKLIST-R2.md` |
| 4 | Bot permissions match §3.3; no Administrator; role hierarchy reviewed | **Owner setup (`H-16`, `H-17`)** | Verified in Discord Developer Portal & server settings |
| 5 | OAuth: S256 PKCE, bound state, exact redirect URIs, `iss` check, minimal scopes | **Pass** | `apps/api/src/auth/oauth.ts`, `tests/integration/auth.test.ts`, `auth-negative.test.ts` |
| 6 | Discord tokens revoked after login | **Pass** | Immediate revocation in `handleAuthCallback()` verified in `auth.test.ts` |
| 7 | Sessions: opaque IDs, hashed in D1, rotation, role lifetimes, logout everywhere | **Pass** | `apps/api/src/auth/sessions.ts`, `POST /auth/logout`, `POST /auth/logout-all`, `auth-negative.test.ts` |
| 8 | CSRF token & Origin checks on every state-changing route; no wildcard CORS | **Pass** | Enforced across `/auth/logout*`, `/api/consent`, `/api/profile`, `DELETE /api/me`, `/api/events/:id/rsvp`, `/api/forms/*`, `/api/guest/*` |
| 9 | Every route declares role; cross-user (IDOR) tests pass | **Pass** | `auth-negative.test.ts`, `privacy.test.ts`, `events-rsvp.test.ts`, `security-review-r2.test.ts` |
| 10 | All inputs validated by Zod with limits; parameterized SQL only | **Pass** | Verified across all `packages/shared/src/*` and `apps/api/src/*` |
| 11 | Strict CSP (no inline script/style) & §7 headers present | **Pass** | `scripts/sync-csp.mjs`, `security-headers.ts`, `public/_headers`, `security-headers.spec.ts` |
| 12 | Cookies use `__Host-` and §7 attributes | **Pass** | `apps/api/src/lib/cookies.ts`, `cookies-and-csp.test.ts`, `auth.test.ts` |
| 13 | Interactions signature verification & replay protection | **N/A in R2 (R4 `T-040`)** | Scheduled for Release 4 |
| 14 | Webhooks: `allowed_mentions` none, mention stripping, URLs never exposed | **Pass** | `postDiscordWebhook()` + R1/R2 tests |
| 15 | Rate limits, Turnstile, kill switches and read-only mode tested | **Pass** | `read_only_mode` + `rate_limit_hit` verified across R1 & R2 write endpoints |
| 16 | Uploads re-encoded, stripped, staff-approved | **N/A in R2 (R5 `TB-027`)** | Member card (`TB-029`) is 100% client-side with zero uploads |
| 17 | Audit log and security events written; alerts reach a human | **Pass (code) / Owner verify** | `member_data_deleted`, `session_revoked`, `rate_limit_hit`, `role_denied`, `oauth_failure` tested |
| 18 | Dependency audit clean; actions pinned to SHAs; branch protection on | **Pass (CI) / Owner (`H-33`)** | `pnpm audit --audit-level high` (0 vulns), `tests/unit/ci.test.ts` |
| 19 | 2FA on GitHub, Cloudflare, Discord for everyone with access | **Owner verify (`H-31`–`H-32`)** | Required before flipping R2 modules live |
| 20 | Privacy policy, terms, `security.txt` published; backups tested | **Pass** | 23-page build, 9 expand-safe migrations, `restore-drill.test.ts` |
| 21 | Dynamic preview baseline scan & negative tests pass | **Pass (tests) / Preview ZAP** | 168 Vitest + 23 Playwright tests pass; run ZAP baseline on preview before launch |
| 22 | No-demo scan passes; no placeholder or sample data shipped | **Pass** | `pnpm no-demo` + `tests/unit/no-demo-guard.test.ts` green |
