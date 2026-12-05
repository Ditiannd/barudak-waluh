# Release 4 Launch Checklist (`T-090` — R4 Community interactive)

**Date:** 2026-12-05
**Release:** `R4 Community interactive` (`v0.4.0-rc1`)
**Reference:** `docs/PRODUCTION.md` §9, `docs/WORKFLOW.md` §8 & §10, `docs/SECURITY-REVIEW-R4.md`.

## 1. Launch Checklist (`docs/PRODUCTION.md` §9)

| # | Check | Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | `SECURITY.md` §15 checklist fully passed | **Automated Pass / Human sign-off** | Completed in `docs/SECURITY-REVIEW-R4.md` (`SR4-01`–`SR4-06` fixed); row #13 (Interactions) now **Pass**; zero High/Critical findings open. |
| 2 | No-demo scan (§11) green on source and built `dist/` | **Pass** | `pnpm no-demo` + `tests/unit/no-demo-guard.test.ts` green; zero fake posts, ideas, nominees, or giveaways. |
| 3 | No enabled module has missing content, `TODO`, or placeholders | **Pass (flag-gated)** | `modules.community` stays `false` in `hub.config.ts` until Owner configures real snowflakes for `channels.lfg`, `channels.ideas`, `channels.giveaways`, `discord.applicationId`, and `discord.roleIds.memberOfTheWeek`. |
| 4 | Production secrets fresh and stored only in secret stores | **Owner action (`H-35`)** | Verify all R1–R3 secrets plus `DISCORD_PUBLIC_KEY` (64-hex Ed25519 Application Public Key) in Cloudflare Workers Secrets/vars. |
| 5 | Production Discord app: Interactions URL, slash commands, intents & bot permissions reviewed | **Owner action (`H-16`, `H-17`)** | Set Interactions Endpoint URL to `https://<domain>/discord/interactions` (Discord `PING`→`PONG` check); register `/site`, `/link`, `/event`, `/mabar` guild commands; grant bot forum-post permission in `#mabar`/`#saran`, Send Messages in `#giveaway`, and Manage Roles for MOTW rotation (below Owner, never Administrator). |
| 6 | Custom domain, HTTPS only, HSTS, DNS verified | **Owner action (`H-36`)** | Confirm `site.url` matches `OAUTH_REDIRECT_URI` origin and Discord Interactions URL origin. |
| 7 | Monitoring, alerts, and staff alert channel tested | **Automated Pass / Owner verify** | `signature_failure` 5-in-5m burst alert and all R1–R4 `rate_limit_hit`/`job_failed` alerts verified in tests; confirm live delivery to private `#staff-alert`. |
| 8 | Backup restore drill completed; migrations expand-safe | **Pass** | `pnpm db:check-migrations` (16 files `0001`–`0016`, all expand-safe); apply remote migrations `0013`–`0016` via `pnpm db:migrate:remote` (Owner-approved). |
| 9 | Quota estimate under 60% and degraded modes tested | **Pass** | See section 2 below (< 15% of all Cloudflare free-tier quotas). |
| 10 | Performance, accessibility, and SEO checks pass on production build | **Pass** | All 23 Astro pages well under `61,440 B` gzip JS; 24/24 Playwright + `axe` WCAG 2.2 AA tests pass at `1440 px` & `360 px`; `/discord/*` emits `X-Robots-Tag: noindex`. |
| 11 | Legal and trust pages live and approved by Owner | **Code Pass / Owner review** | Bilingual `/privacy` and `/terms` cover member-created posts/ideas/votes/entries, JSON export (`lfgPosts`, `ideas`, `giveawayEntries`), and delete-on-request (`N8`). |
| 12 | Staff and Owner trained on runbook; 2FA on all admin accounts | **Owner action (`H-31`–`H-33`, `H-40`)** | Mandatory 2FA on GitHub, Cloudflare, and Discord for all Staff and Owner accounts; review MOTW undo and giveaway reroll procedures. |
| 13 | Member privacy & deletion paths verified end-to-end | **Pass** | `GET /api/me/export` includes `lfgPosts`, `ideas`, and `giveawayEntries` (`SR4-02`); `DELETE /api/me` clears all 8 Release 4 D1 tables. |
| 14 | Rollback plan ready | **Ready** | See section 4 below. |

## 2. Release 4 Free-Tier Quota Budget Estimate (`docs/DESIGN.md` §9)

| Resource | Cloudflare Free Limit | R1 + R2 + R3 + R4 Estimated Daily Usage | % of Free Tier |
|---|---|---|---|
| Worker requests | 100,000 / day | ~4,500–11,000 (public APIs + OAuth + dashboards + community boards + Discord Interactions + 288 cron ticks) | < 11% |
| Cron triggers | 5 / account | 1 (`*/5 * * * *`, running raid checks + due giveaway draws + 15m/1h/24h/weekly Sunday 20:00 MOTW) | 20% |
| D1 rows written | 100,000 / day | ~3,500–7,500 (cache + interaction replay keys + LFG/ideas/MOTW/giveaways + audit/security logs + retention purges) | < 8% |
| D1 rows read | 5,000,000 / day | < 150,000 / day | < 3% |
| CPU time per request | 10 ms | < 4 ms per Worker request (Web Crypto Ed25519 verify < 1 ms; `crypto.getRandomValues` draw < 1 ms) | < 40% |
| Client JS budget (per page) | 60 KB gzip (`61,440 B`) | `< 14 KB` gzip on `/dashboard` & `/en/dashboard`, `< 10 KB` on `/` & `/en` (`0 B` on 19 other pages) | < 23% |

## 3. Release 4 Smoke List (`docs/WORKFLOW.md` §10)

- [x] `POST /discord/interactions` verifies Ed25519 raw-body signatures, enforces 5-minute timestamp window, checks `application_id` & `guild_id`, blocks replayed IDs in D1, alerts staff on 5+ signature failures in 5 min, answers `PING`→`PONG`, handles `/site`, `/link`, `/event`, `/mabar`, and respects `read_only_mode` on `MESSAGE_COMPONENT` buttons (`interactions.test.ts`, `security-review-r4.test.ts`).
- [x] `GET/POST /api/lfg`, `POST/DELETE /api/lfg/:id/join`, `DELETE /api/lfg/:id`, `/mabar`, and `mabar:join`/`mabar:leave` enforce 5-min cooldown, 3-open-post limit, auto-close on full or 2 h past start, bot exclusion, per-user rate limits, forum thread mirror with `allowed_mentions` none, and 90-day purge (`lfg.test.ts`, `security-review-r4.test.ts`).
- [x] `GET/POST /api/ideas`, `POST /api/ideas/:id/vote`, and `PATCH /api/staff/ideas/:id` enforce 1 vote/member toggle, staff status transitions, duplicate vote-preserving merges, Discord thread updates with `allowed_mentions` none, and `audit_log` (`ideas.test.ts`).
- [x] `GET /api/motw`, `POST /api/motw/nominate`, `POST /api/motw/vote`, `POST/DELETE /api/owner/motw/announce`, and `weekly_sunday_20` enforce hidden tallies until announced, no self-nomination/self-vote, fail-closed 7-day active-member check, bot exclusion, role rotation, and Owner undo (`motw.test.ts`, `security-review-r4.test.ts`).
- [x] `GET /api/giveaways`, `POST /api/giveaways/:id/enter`, `POST /api/staff/giveaways`, `POST /api/staff/giveaways/:id/end`, `POST /api/owner/giveaways/:id/reroll`, Discord `giveaway:enter`/`poll:vote` buttons, and 5-min auto-draw enforce `crypto.getRandomValues` draws, unique sanitized poll options, role eligibility, bot exclusion, fresh login on reroll, and 90-day purge (`giveaways.test.ts`, `security-review-r4.test.ts`).
- [ ] Run live Interactions `PING` verification, `/mabar` & button test, suggestion thread mirror, MOTW announce/undo, and giveaway auto-draw on a staging/test Discord server after Owner applies `pnpm db:migrate:remote` (`0013`–`0016`).

## 4. Rollback Plan

1. **Instant no-deploy containment:** Toggle `Mode baca-saja darurat` (`PUT /api/owner/flags/read_only_mode`) from the Owner Dashboard (or via D1 SQL per `docs/RUNBOOK.md` §2.1) to block all `/api/*` writes AND all mutating Discord `MESSAGE_COMPONENT` buttons immediately while keeping `PING`→`PONG`, Owner recovery, and `/auth/logout` operational.
2. **Feature-level disable:** Set `modules.community: false` in `hub.config.ts` and redeploy to turn off all Mabar, Ideas, MOTW, and Giveaway routes cleanly while keeping R1–R3 live.
3. **Code rollback:** Roll back the Cloudflare Worker deployment; all 16 D1 migrations (`0001`–`0016`) are strictly expand-only so prior Worker builds stay compatible.
