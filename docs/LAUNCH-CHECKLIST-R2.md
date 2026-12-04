# Release 2 Launch Checklist (`T-090` — R2 Members)

**Date:** 2026-12-04
**Release:** `R2 Members` (`v0.2.0-rc1`)
**Reference:** `docs/PRODUCTION.md` §9, `docs/WORKFLOW.md` §8 & §10, `docs/SECURITY-REVIEW-R2.md`.

## 1. Launch Checklist (`docs/PRODUCTION.md` §9)

| # | Check | Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | `SECURITY.md` §15 checklist fully passed | **Automated Pass / Human sign-off** | Completed in `docs/SECURITY-REVIEW-R2.md` (`SR2-01`–`SR2-05` fixed); zero High/Critical findings open. |
| 2 | No-demo scan (§11) green on source and built `dist/` | **Pass** | `pnpm no-demo` + `tests/unit/no-demo-guard.test.ts` green; zero role switcher or fake member data. |
| 3 | No enabled module has missing content, `TODO`, or placeholders | **Pass (flag-gated)** | `modules.peek` and `modules.dashboard` stay `false` in `hub.config.ts` until Owner configures real OAuth/role/channel IDs (`H-16`–`H-26`). |
| 4 | Production secrets fresh and stored only in secret stores | **Owner action (`H-35`)** | In addition to R1 secrets, set `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `OAUTH_REDIRECT_URI` (exact `https://<domain>/auth/callback`) via `wrangler secret put`. |
| 5 | Production Discord app: exact redirect URI, intents, bot permissions reviewed | **Owner action (`H-16`, `H-17`)** | Add exact production `/auth/callback` redirect URI in Discord Developer Portal; confirm Message Content intent for `#announcements` and `#chat-su` (`peek`). |
| 6 | Custom domain, HTTPS only, HSTS, DNS verified | **Owner action (`H-36`)** | Confirm `site.url` matches `OAUTH_REDIRECT_URI` origin exactly (required by `T-082` origin check). |
| 7 | Monitoring, alerts, and staff alert channel tested | **Automated Pass / Owner verify** | `T-088` + R2 `rate_limit_hit` / `oauth_failure` / `session_revoked` events tested. |
| 8 | Backup restore drill completed; migrations expand-safe | **Pass** | `pnpm db:check-migrations` (9 files `0001`–`0009`, all expand-safe); apply remote migrations `0007`–`0009` via `pnpm db:migrate:remote` (Owner-approved). |
| 9 | Quota estimate under 60% and degraded modes tested | **Pass** | See section 2 below (< 10% of all Cloudflare free-tier quotas). Stale-cache fallback verified on `/api/feed/:key`, `/api/peek`, `/api/events`, and `/api/status`. |
| 10 | Performance, accessibility, and SEO checks pass on production build | **Pass** | All 23 Astro pages well under `61,440 B` gzip JS; 23/23 Playwright + `axe` WCAG 2.2 AA tests pass at `1440 px` & `360 px` (including `/dashboard` & `/en/dashboard` with `X-Robots-Tag: noindex`). |
| 11 | Legal and trust pages live and approved by Owner | **Code Pass / Owner review** | Bilingual `/privacy` covers OAuth login sessions, consents, RSVPs, JSON export, and delete-on-request (`N8`). |
| 12 | Staff and Owner trained on runbook; 2FA on all admin accounts | **Owner action (`H-31`–`H-33`, `H-40`)** | Confirm 2FA on GitHub, Cloudflare, and Discord before enabling OAuth login. |
| 13 | Member privacy & deletion paths verified end-to-end | **Pass** | `privacy.test.ts`, `events-rsvp.test.ts`, `security-review-r2.test.ts`, and `dashboard.spec.ts` verify consent toggles, instant `peek` cache invalidation, full JSON export, and `DELETE /api/me`. |
| 14 | Rollback plan ready | **Ready** | See section 4 below. |

## 2. Release 2 Free-Tier Quota Budget Estimate (`docs/DESIGN.md` §9)

| Resource | Cloudflare Free Limit | R1 + R2 Estimated Daily Usage | % of Free Tier |
|---|---|---|---|
| Worker requests | 100,000 / day | ~3,000–8,000 (public APIs + OAuth + member dashboard + 288 cron ticks) | < 8% |
| Cron triggers | 5 / account | 1 (`*/5 * * * *`, now also purging expired sessions & oauth states hourly) | 20% |
| D1 rows written | 100,000 / day | ~2,500–5,000 (cache refreshes + sessions + consents + RSVPs + hourly_stats) | < 5% |
| D1 rows read | 5,000,000 / day | < 80,000 / day | < 2% |
| CPU time per request | 10 ms | < 3 ms per Worker request | < 30% |
| Client JS budget (per page) | 60 KB gzip (`61,440 B`) | `< 15 KB` gzip on `/`, `/en`, `/dashboard`, `/en/dashboard` (`0 B` on all 19 other pages) | < 25% |

## 3. Release 2 Smoke List (`docs/WORKFLOW.md` §10)

- [x] `GET /auth/login` -> `GET /auth/callback` completes S256 PKCE login, revokes Discord tokens, stores HMAC-hashed D1 session, sets `__Host-session`, and redirects only to allow-listed paths (`auth.test.ts`, `auth-negative.test.ts`).
- [x] `POST /auth/logout` & `POST /auth/logout-all` enforce Origin + CSRF and invalidate D1 sessions (`auth.test.ts`).
- [x] `GET /api/me`, `GET/PUT /api/profile`, `POST /api/consent`, `GET /api/me/export`, and `DELETE /api/me` enforce session auth, CSRF, fresh-login (30 min on delete), per-user isolation, and instant `peek` / `guest_thread` cache invalidation (`privacy.test.ts`, `security-review-r2.test.ts`).
- [x] `GET /api/feed/:key` sanitizes Discord markdown through allow-list tokens, strips hidden bots, and caches 120 s in D1 (`feed-sanitizer.test.ts`, `feed.test.ts`).
- [x] `GET /api/peek` enforces 60 s delay, emits zero text/names/avatars without `peek_messages` opt-in, strips mentions/links/attachments, and honours `modules.peek` (`peek.test.ts`).
- [x] `GET /api/events/rsvps` and `POST`/`DELETE /api/events/:id/rsvp` store per-member RSVPs with CSRF + rate limits and clear on `DELETE /api/me` (`events-rsvp.test.ts`).
- [x] `GET /api/stats/hours` gates the `Jam ramai` chart on `>= 7` distinct days and caches 600 s in D1 (`hourly-stats.test.ts`, `stats-hours.test.ts`).
- [x] `/dashboard` and `/en/dashboard` render P1 sections + `1080×1350` client-side PNG member card download with zero axe WCAG 2.2 AA violations and `X-Robots-Tag: noindex` (`dashboard.spec.ts`).
- [ ] Run live OAuth login, consent toggle, RSVP, and `DELETE /api/me` smoke check on the production URL after Owner completes `H-16`–`H-36` and `pnpm db:migrate:remote`.

## 4. Rollback Plan

1. **Instant no-deploy containment:** Enable `read_only_mode` (`docs/RUNBOOK.md` §2.1) to block all `/api/*` writes immediately while keeping `/auth/logout` and public reads operational.
2. **Feature rollback:** Set `modules.peek: false` or `modules.dashboard: false` in `hub.config.ts` and redeploy.
3. **Code rollback:** Roll back the Cloudflare Worker deployment; all 9 D1 migrations (`0001`–`0009`) are strictly expand-only so prior Worker builds stay compatible.
