# Release 5 Launch Checklist (`T-090` — R5 Extras & Final Release Launch)

**Date:** 2026-12-05
**Release:** `R5 Extras` (`v1.0.0-rc1` — full R1–R5 feature set complete)
**Reference:** `docs/PRODUCTION.md` §9, `docs/WORKFLOW.md` §8 & §10, `docs/SECURITY-REVIEW-R5.md`.

## 1. Launch Checklist (`docs/PRODUCTION.md` §9)

| # | Check | Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | `SECURITY.md` §15 checklist fully passed | **Automated Pass / Human sign-off** | All 22 rows of `docs/SECURITY.md` §15 verified in `docs/SECURITY-REVIEW-R5.md` (`SR5-01`–`SR5-05` remediated; row #16 Uploads now **Pass**; zero High/Critical findings open). |
| 2 | No-demo scan (§11) green on source and built `dist/` | **Pass** | `pnpm no-demo` + `tests/unit/no-demo-guard.test.ts` green; zero fake birthdays, boosters, uploads, songs, streams, or placeholder copy. |
| 3 | No enabled module has missing content, `TODO`, or placeholders | **Pass (flag-gated)** | `modules.community` and `modules.dashboard` stay `false` in `hub.config.ts` until Owner fills real snowflakes for `discord.applicationId`, `discord.roleIds.*`, and `channels.*` (`birthdays`, `media`, `lfg`, `ideas`, `giveaways`). |
| 4 | Production secrets fresh and stored only in secret stores | **Owner action (`H-35`)** | Verify all Cloudflare Workers Secrets (`DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_PUBLIC_KEY`, `SESSION_PEPPER`, `TOKEN_ENC_KEY`, `OAUTH_REDIRECT_URI`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET`, `WEBHOOK_*`) plus `MEDIA` R2 bucket binding and `IMAGES` Cloudflare Images binding in production `wrangler.jsonc`. |
| 5 | Production Discord app, R2 bucket & Cloudflare Images verified | **Owner action (`H-16`–`H-24`)** | Confirm R2 bucket (`MEDIA`) is **private** (no public `r2.dev` domain; served strictly via `/api/media/:prefix/:filename`), Cloudflare Workers `IMAGES` binding is enabled, and bot can post in `#birthdays` and `#media` (no Administrator permission). |
| 6 | Custom domain, HTTPS only, HSTS, DNS verified | **Owner action (`H-36`)** | Confirm `site.url` matches `OAUTH_REDIRECT_URI` origin, Discord Interactions URL origin, and showcase link base URL. |
| 7 | Monitoring, alerts, and staff alert channel tested | **Automated Pass / Owner verify** | 70% R2 storage warning (`7 GB`), `signature_failure` bursts, `job_failed`, and `rate_limit_hit` alerts verified in tests; confirm live delivery to private `#staff-alert`. |
| 8 | Backup restore drill completed; migrations expand-safe | **Pass** | `pnpm db:check-migrations` (20 files `0001`–`0020`, all expand-safe); apply remote migrations `0017`–`0020` via `pnpm db:migrate:remote` (Owner-approved). |
| 9 | Quota estimate under 60% and degraded modes tested | **Pass** | See section 2 below (< 20% of all Cloudflare free-tier quotas). |
| 10 | Performance, accessibility, and SEO checks pass on production build | **Pass** | All 23 Astro pages well under `61,440 B` gzip JS; 25/25 Playwright + `axe` WCAG 2.2 AA tests pass at `1440 px` & `360 px`; `/api/*`, `/dashboard*`, `/discord/*`, and `/tokens*` emit `X-Robots-Tag: noindex`. |
| 11 | Legal and trust pages live and approved by Owner | **Code Pass / Owner review** | Bilingual `/privacy`, `/terms`, `/cookies`, `/accessibility`, `/contact`, and `/.well-known/security.txt` live; `/privacy` documents day/month-only birthdays, staff-approved media uploads, JSON export, and full deletion including R2 objects (`N8`). |
| 12 | Staff and Owner trained on runbook; 2FA on all admin accounts | **Owner action (`H-31`–`H-33`, `H-40`)** | Mandatory 2FA on GitHub, Cloudflare, and Discord for all Staff and Owner accounts; review showcase approval/rejection, playlist moderation, and website text editor rollback steps. |
| 13 | Member privacy & deletion paths verified end-to-end | **Pass** | `GET /api/me/export` includes `birthday`, `showcaseItems`, and `songs`; `DELETE /api/me` deletes member rows across every D1 table AND deletes uploaded R2 objects + invalidates `booster_wall`, `song_and_game`, `live_badge`, `peek_messages`, and `guest_chat_anon` caches. |
| 14 | Rollback plan ready | **Ready** | See section 4 below. |

## 2. Full R1–R5 Free-Tier Quota Budget Estimate (`docs/DESIGN.md` §9)

| Resource | Cloudflare Free Limit | Full R1–R5 Estimated Daily Usage | % of Free Tier |
|---|---|---|---|
| Worker requests | 100,000 / day | ~5,500–13,500 (public pages + 5m cached `/api/content`, `/api/birthdays/today`, 10m `/api/boosters`, 60s `/api/live/streams`, dashboards, community boards, media serving, Interactions, 288 cron ticks) | < 14% |
| Cron triggers | 5 / account | 1 (`*/5 * * * *`, running raid checks + due giveaway draws + hourly stats/maintenance + midnight retention & birthday greeting + Sunday 20:00 MOTW) | 20% |
| D1 rows written | 100,000 / day | ~4,000–8,500 (caches + community features + site content edits + audit/security logs + retention purges) | < 9% |
| D1 rows read | 5,000,000 / day | < 180,000 / day | < 4% |
| R2 storage & Class A/B ops | 10 GB · 1M Class A · 10M Class B / month | < 0.5 GB/month (<= 1600 px WebP, 3 uploads/member/day, staff-approved; automatic alert at 70% = 7 GB) · < 5,000 Class A / < 50,000 Class B | < 5% |
| Workers Images transforms | 5,000 / month free | < 500 / month (only on explicit screenshot uploads & mirrored gallery attachments) | < 10% |
| CPU time per request | 10 ms | < 4 ms per Worker request | < 40% |
| Client JS budget (per page) | 60 KB gzip (`61,440 B`) | `< 16 KB` gzip on `/dashboard` & `/en/dashboard`, `< 11 KB` on `/` & `/en` (`0 B` on 19 other pages) | < 27% |

## 3. Release 5 Smoke List (`docs/WORKFLOW.md` §10)

- [x] **Birthdays (`TB-025`):** `GET/PUT/DELETE /api/birthday` (rejects any `year` field), `GET /api/birthdays/today` (`public = 1` only), and `daily_midnight` greeting with `allowed_mentions` none + `read_only_mode` guard (`birthdays.test.ts`, `security-review-r5.test.ts`).
- [x] **Booster wall (`TB-026`):** `GET /api/boosters` lists only opted-in (`booster_wall`) currently boosting humans (bots excluded), 10-min D1 cache invalidated on consent revocation and `DELETE /api/me`, and `BoosterWall.tsx` hides cleanly when unavailable (`boosters.test.ts`).
- [x] **Showcase & R2 media mirror (`TB-027`, `T-050`):** Magic-byte + dimension validation, fail-closed `IMAGES` WebP re-encoding/EXIF stripping, streaming 5 MB ceiling + `redirect: 'error'` on CDN mirroring, pending-only staff approval (`PATCH /api/staff/showcase/:id`), Worker-gated `GET /api/media/:prefix/:filename` with MIME allow-list & `nosniff`, report-to-pending flow, 3/day cap, orphan R2 cleanup, and `DELETE /api/me` R2 cleanup (`showcase.test.ts`, `security-review-r5.test.ts`).
- [x] **Playlist & Live streams (`TB-028`):** `GET/POST /api/songs` (1/day cap, Spotify/YouTube HTTPS allow-list, canonical `playlistEmbedUrl` verified against CSP `frame-src`), `POST /api/songs/:id/vote`, `DELETE /api/songs/:id`, and `GET /api/live/streams` requiring both `song_and_game` + `live_badge` consents with `redirect: 'error'` (`playlist-streams.test.ts`, `security-review-r5.test.ts`).
- [x] **Website text editor (`TB-012`):** `GET /api/content?locale=id|en` (`s-maxage=300` + D1 cache), `GET /api/owner/content`, and `PUT /api/owner/content/:key` (28 allow-listed keys, `< 30 min` fresh login, CSRF, 20/min limit, immediate cache invalidation, `site_content_history`, `audit_log`), `OwnerSiteContentEditor.tsx` live view & history restore, and `.textContent`-only `SiteContentHydrator.tsx` (`site-content.test.ts`, `dashboard.spec.ts`).
- [ ] After Owner applies remote migrations `0017`–`0020` (`pnpm db:migrate:remote`) and provisions `MEDIA` R2 + `IMAGES` bindings in Cloudflare, run one live smoke test on staging/production: upload & approve/reject a screenshot, set `flags.playlist_url` to verify Spotify/YouTube iframe playback under live CSP, toggle a birthday & booster consent, and save + restore one homepage headline via the Owner Website Text Editor.

## 4. Rollback Plan

1. **Instant no-deploy containment:** Toggle `Mode baca-saja darurat` (`PUT /api/owner/flags/read_only_mode`) from the Owner Dashboard (or via D1 SQL per `docs/RUNBOOK.md` §2.1) to block all `/api/*` writes, mutating Discord Interactions, and midnight birthday greetings immediately while keeping Owner recovery and `/auth/logout` operational.
2. **Per-feature rollback:**
   - Set `modules.community: false` in `hub.config.ts` and redeploy to turn off Birthdays, Boosters, Showcase, Playlist, and all R4 community boards cleanly.
   - Set `modules.dashboard: false` to disable `/api/owner/content*` edits; click **Kembalikan bawaan / Restore default** on any edited key (or clear `site_content` rows) to revert homepage copy to static catalog defaults immediately.
3. **Code rollback:** Roll back the Cloudflare Worker deployment; all 20 D1 migrations (`0001`–`0020`) are strictly expand-only so prior Worker builds remain compatible.
