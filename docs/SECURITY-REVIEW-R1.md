# Release 1 Security Review (`T-089`)

**Date:** 2026-12-04
**Scope:** Release 1 (`R1 Public site` — public homepage `/`, `/en`, legal/trust/error pages, `/api/health`, `/api/status`, `/api/events`, `/api/forms/:type`, `/api/guest/*` gated behind `modules.guestChat: false`, `/join`, `/join/:source`, and single-trigger `*/5 * * * *` scheduler).
**Reference:** `docs/SECURITY.md` sections 2, 14, and 15.

## 1. Findings identified & remediated in `T-089`

| ID | Severity | Finding | Remediation |
|---|---|---|---|
| SR1-01 | Medium | Global `read_only_mode` kill switch (`SECURITY.md` §8, §15 #15) was not enforced on state-changing `/api/*` routes. | Added `apps/api/src/lib/kill-switch.ts` (`isReadOnlyMode(db)`) enforced in `apps/api/src/index.ts` for all non-GET/HEAD/OPTIONS `/api/*` writes (returns `503` + `Retry-After: 60`), documented exact D1 CLI commands in `docs/RUNBOOK.md` §2.1, and verified in `tests/integration/security-review-r1.test.ts`. |
| SR1-02 | Medium | Expired `rate_limits` (1 h), `security_events` (90 d), and `audit_log` (1 y) retention purgers were not wired into the scheduler (`SECURITY.md` §10, `DESIGN.md` §7). | Wired `purgeExpiredRateLimits` into `hourly_maintenance` and `purgeExpiredSecurityEvents` + `purgeExpiredAuditLog` into `daily_midnight` in `apps/api/src/scheduler/tick.ts`, verified in integration tests. |
| SR1-03 | Medium | `forms.ts` and `guest-chat.ts` fell back to client-spoofable `X-Forwarded-For` in `production`, did not mix a daily rotating UTC salt into rate-limit IP hashes (`DESIGN.md` §7), and `forms.ts` silently fell back to a static salt when `SESSION_PEPPER` was unset in `production`. | Restricted `production` IP extraction to `CF-Connecting-IP` only, mixed UTC `YYYY-MM-DD` daily salt (`${utcDay}:${pepper}`) into rate-limit hashes, and made missing `SESSION_PEPPER` fail closed (`503`) in `production`. |
| SR1-04 | Medium | `rate_limit_hit` and `webhook_failure` (HTTP 401/404) security events and staff alerts (`SECURITY.md` §12) were not emitted from `forms.ts` / `guest-chat.ts`. | Added non-blocking `recordSecurityEvent('rate_limit_hit')` on 429 rejections (without raw IPs) and `recordSecurityEvent('webhook_failure')` + `sendStaffAlert` on Discord webhook 401/404 responses, verified in integration tests. |

Zero High or Critical findings remain open.

## 2. Threat Table Review (`docs/SECURITY.md` §2 — Release 1)

- **Secret in repo, bundle, or logs:** Mitigated via 4-point secret scanner (`T-081`), `astro:env` public-only client schema (`R19`), structured logger/audit redaction, and verified zero webhook/secret leakage in responses.
- **XSS, injection, SSRF, open redirects:** Verified zero `innerHTML`, `dangerouslySetInnerHTML`, `eval`, `new Function`, or string-concatenated SQL across `apps/` and `packages/`. Zod validates every HTTP body, param, Discord payload, config, and env binding. `/join` and `/join/:source` redirect strictly to validated `hubConfig.discord.inviteUrl`.
- **Clickjacking, mixed content, data sniffing:** Enforced via strict hashed CSP (`T-080`, zero inline author scripts/styles), `frame-ancestors 'none'`, HSTS, `nosniff`, COOP, CORP, and `X-Robots-Tag: noindex` on `/api`, `/auth`, `/dashboard`, `/tokens`.
- **Spam, flooding, scraping, DDoS:** Enforced via Turnstile server-side verification, hashed-IP D1 rate limits with daily salt, 16 KB body cap, `guest_chat_closed` & `read_only_mode` no-deploy kill switches, and shared D1 caching with 24 h stale fallback.
- **Privacy breach:** Bots excluded everywhere; zero IP addresses stored in `link_clicks`, `hourly_stats`, `security_events`, or `guest_messages`; automated retention purgers match published `/privacy` policy.
- **Supply chain & CI:** `--frozen-lockfile`, `pnpm audit --audit-level high` (0 vulnerabilities), Dependabot 14-day cooldown, CycloneDX SBOM, GitHub Actions pinned to full SHAs, read-only default permissions, and `CODEOWNERS`.

## 3. Security Checklist Status (`docs/SECURITY.md` §15)

| # | Check | R1 Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | No secret in repo, history, `dist/`, logs or screenshots | **Pass** | `pnpm secret-scan` + `tests/unit/secret-hygiene.test.ts` + CI diff & weekly history scans |
| 2 | `apps/web` reads only public variables; no secret in `astro:env` client schema | **Pass** | `apps/web/astro.config.mjs` (`PUBLIC_SITE_NAME`, `PUBLIC_TURNSTILE_SITE_KEY` only) |
| 3 | Production uses its own Discord app, bot, webhooks, D1 and R2 | **Human setup (`T-090`)** | Owner completes `docs/SETUP.md` (`H-16`, `H-17`, `H-20`–`H-22`, `H-35`) before launch |
| 4 | Bot permissions match §3.3; no Administrator; role hierarchy reviewed | **Human setup (`T-090`)** | Owner verifies in Discord Developer Portal & server settings (`H-16`, `H-17`) |
| 5 | OAuth: S256 PKCE, bound state, exact redirect URIs, `iss` check, minimal scopes | **N/A in R1 (R2 `T-011`)** | No login routes shipped in R1 (`/auth/*` returns 404) |
| 6 | Discord tokens revoked or stored encrypted | **N/A in R1 (R2 `T-011`)** | No user OAuth tokens handled in R1 |
| 7 | Sessions: opaque IDs, hashed in D1, rotation, role lifetimes | **N/A in R1 (R2 `T-011`)** | No member sessions in R1; guest sessions use signed `__Host-guest` cookie |
| 8 | CSRF & Origin checks on state-changing routes; no wildcard CORS | **Pass** | `assertSameOrigin` + `Sec-Fetch-Site` on `/api/forms/*` & `/api/guest/*`; `OPTIONS` returns 403; CORS headers stripped |
| 9 | Every route declares role; IDOR tests pass | **Pass (R1 scope)** | All R1 routes are public (`DESIGN.md` §6); member/staff/owner routes ship in R2–R3 |
| 10 | All inputs validated by Zod with limits; parameterized SQL only | **Pass** | Verified across all `apps/api/src/routes/*`, `packages/shared/src/*`, and static scan |
| 11 | Strict CSP (no inline script/style) & §7 headers present | **Pass** | `scripts/sync-csp.mjs`, `security-headers.ts`, `tests/e2e/security-headers.spec.ts` |
| 12 | Cookies use `__Host-` and §7 attributes | **Pass** | `apps/api/src/lib/cookies.ts` + `tests/unit/cookies-and-csp.test.ts` |
| 13 | Interactions signature verification & replay protection | **N/A in R1 (R4 `T-040`)** | No `/discord/interactions` route in R1 |
| 14 | Webhooks: `allowed_mentions` none, mention stripping, URLs never exposed | **Pass** | `postDiscordWebhook()` default + `forms.ts` / `guest-chat.ts` + `security-review-r1.test.ts` |
| 15 | Rate limits, Turnstile, kill switches and read-only mode tested | **Pass** | `tests/integration/forms.test.ts`, `guest-chat.test.ts`, `security-review-r1.test.ts` |
| 16 | Uploads re-encoded, stripped, staff-approved | **N/A in R1 (R5 `TB-027`)** | No upload routes in R1 |
| 17 | Audit log and security events written; alerts reach a human | **Pass (code) / Human verify (`T-090`)** | `T-084`, `T-088`, `T-089` tests green; Owner verifies live `WEBHOOK_STAFFALERT` delivery in `T-090` |
| 18 | Dependency audit clean; actions pinned to SHAs; branch protection on | **Pass (CI) / Human verify (`H-33`)** | `pnpm audit --audit-level high` (0 vulns), `tests/unit/ci.test.ts`; Owner confirms branch protection on `main` |
| 19 | 2FA on GitHub, Cloudflare, Discord for everyone with access | **Human setup (`T-090`)** | Owner verifies 2FA across accounts (`H-31`–`H-32`) |
| 20 | Privacy policy, terms, `security.txt` published; backups tested | **Pass** | `T-085` (18 bilingual pages + `security.txt`) & `T-086` (`restore-drill.test.ts`, `RUNBOOK.md` §5) |
| 21 | Dynamic preview baseline scan & negative tests pass | **Pass (tests) / Preview scan (`T-090`)** | All unit, D1 integration, and 20 Playwright E2E negative/security tests pass; run ZAP baseline on live preview URL in `T-090` |
| 22 | No-demo scan passes; no placeholder or sample data shipped | **Pass** | `pnpm no-demo` + `tests/unit/no-demo-guard.test.ts` green |
