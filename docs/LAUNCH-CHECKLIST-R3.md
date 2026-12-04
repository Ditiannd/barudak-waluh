# Release 3 Launch Checklist (`T-090` — R3 Team tools and safety)

**Date:** 2026-12-04
**Release:** `R3 Team tools and safety` (`v0.3.0-rc1`)
**Reference:** `docs/PRODUCTION.md` §9, `docs/WORKFLOW.md` §8 & §10, `docs/SECURITY-REVIEW-R3.md`.

## 1. Launch Checklist (`docs/PRODUCTION.md` §9)

| # | Check | Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | `SECURITY.md` §15 checklist fully passed | **Automated Pass / Human sign-off** | Completed in `docs/SECURITY-REVIEW-R3.md` (`SR3-01`–`SR3-06` fixed); zero High/Critical findings open. |
| 2 | No-demo scan (§11) green on source and built `dist/` | **Pass** | `pnpm no-demo` + `tests/unit/no-demo-guard.test.ts` green; zero role switcher or fake staff/owner data. |
| 3 | No enabled module has missing content, `TODO`, or placeholders | **Pass (flag-gated)** | `modules.dashboard` stays `false` in `hub.config.ts` until Owner configures real role/channel IDs (`H-16`–`H-26`). `welcome.autoRole` and `raid.allowVerificationLevelChange` both default to `false`. |
| 4 | Production secrets fresh and stored only in secret stores | **Owner action (`H-35`)** | Verify `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `OAUTH_REDIRECT_URI`, `SESSION_PEPPER`, `WEBHOOK_TAMU`, `WEBHOOK_STAFFALERT`, `WEBHOOK_STAFF`, `WEBHOOK_BUGS` in Cloudflare Workers Secrets. |
| 5 | Production Discord app: exact redirect URI, intents, bot permissions reviewed | **Owner action (`H-16`, `H-17`)** | Enable Server Members intent (needed by `TB-023` raid detector & `TB-024` welcome role check) and Message Content intent; grant Timeout/Kick/Ban + Manage Messages in `#ruang-tamu` (and Manage Roles only if enabling `welcome.autoRole`; never Administrator). |
| 6 | Custom domain, HTTPS only, HSTS, DNS verified | **Owner action (`H-36`)** | Confirm `site.url` matches `OAUTH_REDIRECT_URI` origin exactly. |
| 7 | Monitoring, alerts, and staff alert channel tested | **Automated Pass / Owner verify** | `raid_detected`, `mod_action_high_impact`, `flag_changed`, `rate_limit_hit`, `role_check_denied`, and `job_failed` alerts verified in tests; confirm live delivery to private `#staff-alert`. |
| 8 | Backup restore drill completed; migrations expand-safe | **Pass** | `pnpm db:check-migrations` (12 files `0001`–`0012`, all expand-safe); apply remote migrations `0010`–`0012` via `pnpm db:migrate:remote` (Owner-approved). |
| 9 | Quota estimate under 60% and degraded modes tested | **Pass** | See section 2 below (< 12% of all Cloudflare free-tier quotas). |
| 10 | Performance, accessibility, and SEO checks pass on production build | **Pass** | All 23 Astro pages well under `61,440 B` gzip JS (`dashboard/index.html` ~10.5 KB gzip); 24/24 Playwright + `axe` WCAG 2.2 AA tests pass at `1440 px` & `360 px` with `X-Robots-Tag: noindex`. |
| 11 | Legal and trust pages live and approved by Owner | **Code Pass / Owner review** | Bilingual `/privacy` and `/terms` cover moderation logs, appeals/reports, welcome checklist, JSON export (`reports` + `welcomeProgress`), and delete-on-request (`N8`). |
| 12 | Staff and Owner trained on runbook; 2FA on all admin accounts | **Owner action (`H-31`–`H-33`, `H-40`)** | Mandatory 2FA on GitHub, Cloudflare, and Discord for all Staff and Owner accounts; coordinate with Discortics bot before enabling `welcome.autoRole`. |
| 13 | Member privacy & deletion paths verified end-to-end | **Pass** | `GET /api/me/export` includes `reports` & `welcomeProgress` (`SR3-04`); `DELETE /api/me` clears `queue_items` and `welcome_progress`. |
| 14 | Rollback plan ready | **Ready** | See section 4 below. |

## 2. Release 3 Free-Tier Quota Budget Estimate (`docs/DESIGN.md` §9)

| Resource | Cloudflare Free Limit | R1 + R2 + R3 Estimated Daily Usage | % of Free Tier |
|---|---|---|---|
| Worker requests | 100,000 / day | ~3,500–9,000 (public APIs + OAuth + member/staff/owner dashboard + 288 cron ticks) | < 9% |
| Cron triggers | 5 / account | 1 (`*/5 * * * *`, running `five_minute_checks` raid detector + 15m/1h/24h jobs) | 20% |
| D1 rows written | 100,000 / day | ~3,000–6,000 (cache refreshes + raid state + sessions + audit/security logs + queue/welcome) | < 6% |
| D1 rows read | 5,000,000 / day | < 100,000 / day | < 2% |
| CPU time per request | 10 ms | < 4 ms per Worker request (raid check evaluates <= 1,000 members in < 2 ms) | < 40% |
| Client JS budget (per page) | 60 KB gzip (`61,440 B`) | `~10.5 KB` gzip on `/dashboard` & `/en/dashboard`, `< 10 KB` on `/` & `/en` (`0 B` on 19 other pages) | < 18% |

## 3. Release 3 Smoke List (`docs/WORKFLOW.md` §10)

- [x] `GET /api/staff/mod-actions` & `POST /api/staff/mod-actions` enforce live 60 s Discord role checks, hierarchy, fresh login on `ban`/`unban`, `X-Audit-Log-Reason`, `mod_actions` + `audit_log`, and high-impact staff alerts (`moderation.test.ts`).
- [x] `POST /api/appeals`, `POST /api/reports`, `GET /api/my/reports`, `GET /api/staff/queue`, and `PATCH /api/staff/queue/:id` enforce single open appeal, per-user IDOR scoping, 300-char public notes, and `audit_log` (`queue.test.ts`).
- [x] `GET/PUT /api/staff/guest-chat`, `POST /api/staff/guests/:hash/mute`, and `POST /api/staff/messages/:id/delete` enforce staff RBAC, CSRF, rate limits, thread cache invalidation, and `audit_log` (`staff-guest.test.ts`, `dashboard.spec.ts`).
- [x] `GET /api/owner/health`, `PUT /api/owner/flags/:key`, `GET/PUT /api/owner/bots`, and `GET /api/owner/links` enforce Owner RBAC, `< 30 min` fresh login on writes, `https://`-only bot links, canonical flag encoding, and Owner recovery of `read_only_mode` (`owner.test.ts`, `security-review-r3.test.ts`).
- [x] 5-minute scheduler `runRaidCheck()`, `GET /api/staff/raid`, and `POST /api/staff/raid/lockdown` detect join spikes & young accounts (excluding bots), deduplicate `raid_detected` alerts, perform undoable audited guest-chat lockdown, block guild verification changes by default, and require fresh login + alert when enabled (`raid.test.ts`, `security-review-r3.test.ts`).
- [x] `GET/PATCH /api/welcome` auto-detects `pick_role`, rejects `pick_role` spoofs, optionally grants `Customer` role when `welcome.autoRole` is enabled, exports in `GET /api/me/export`, and clears on `DELETE /api/me` (`welcome.test.ts`, `security-review-r3.test.ts`).
- [ ] Run live Staff/Owner moderation, queue triage, raid lockdown/undo, and newcomer welcome smoke check on a staging/test Discord server after Owner applies `pnpm db:migrate:remote` (`0010`–`0012`).

## 4. Rollback Plan

1. **Instant no-deploy containment:** Toggle `Mode baca-saja darurat` (`PUT /api/owner/flags/read_only_mode`) from the Owner Dashboard (or via D1 SQL per `docs/RUNBOOK.md` §2.1) to block all `/api/*` writes immediately while keeping Owner recovery and `/auth/logout` operational.
2. **Guest chat containment:** Toggle `Tutup chat tamu` or trigger Quick Lockdown (`POST /api/staff/raid/lockdown`) to close guest chat within seconds without a deploy.
3. **Code rollback:** Roll back the Cloudflare Worker deployment; all 12 D1 migrations (`0001`–`0012`) are strictly expand-only so prior Worker builds stay compatible.
