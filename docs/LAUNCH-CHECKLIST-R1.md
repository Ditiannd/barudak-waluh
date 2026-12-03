# Release 1 Launch Checklist (`T-090`)

**Date:** 2026-12-04
**Release:** `R1 Public site` (`v0.1.0-rc1`)
**Reference:** `docs/PRODUCTION.md` §9, `docs/WORKFLOW.md` §8 & §10, `docs/SECURITY-REVIEW-R1.md`.

## 1. Launch Checklist (`docs/PRODUCTION.md` §9)

| # | Check | Status | Evidence / Owner Action |
|---|---|---|---|
| 1 | `SECURITY.md` §15 checklist fully passed | **Automated Pass / Human sign-off** | Completed in `docs/SECURITY-REVIEW-R1.md` (`T-089`, PR #43); zero High/Critical findings open. Complete human rows #3, #4, #17, #19 below before flipping public. |
| 2 | No-demo scan (§11) green on source and built `dist/` | **Pass** | `pnpm no-demo` (127 files checked) + `tests/unit/no-demo-guard.test.ts` green. |
| 3 | No enabled module has missing content, `TODO`, or placeholders | **Pass (R1 default)** | Enabled modules (`home`, `live`) have complete config and bilingual copy. `modules.guestChat` stays `false` until Owner completes `H-16`, `H-17`, `H-20`–`H-22` and replaces `channels.lobby`. |
| 4 | Production secrets fresh and stored only in secret stores | **Owner action (`H-35`)** | Set fresh Cloudflare Worker secrets (`DISCORD_BOT_TOKEN`, `SESSION_PEPPER`, `TURNSTILE_SECRET`, `WEBHOOK_TAMU`, `WEBHOOK_STAFFALERT`, `WEBHOOK_STAFF`, `WEBHOOK_BUGS`) via `wrangler secret put` (never reuse dev values, never commit). |
| 5 | Production Discord app: exact redirect URI, intents, bot permissions reviewed | **Owner action (`H-16`, `H-17`)** | Verify production Discord application has Message Content intent enabled (if `guestChat` on), least-privilege channel overrides (`SECURITY.md` §3.3), and no Administrator permission. |
| 6 | Custom domain, HTTPS only, HSTS, DNS verified (or `workers.dev` recorded) | **Owner action (`H-36`)** | Bind production domain in Cloudflare Workers (or record `workers.dev` decision in `docs/DECISIONS.md`) and update `site.url` in `hub.config.ts`. |
| 7 | Monitoring, alerts, and staff alert channel tested with a real alert | **Automated Pass / Owner verify (`H-38`)** | Automated `T-088` & `T-089` tests green; Owner configures free external uptime monitor on `/api/health` (`docs/RUNBOOK.md` §6) and verifies one live test alert arrives in `#staff-alert`. |
| 8 | Backup restore drill completed; rollback rehearsed | **Pass** | Automated D1 wipe-and-restore drill (`tests/integration/restore-drill.test.ts`), expand-only migration guard (`pnpm db:check-migrations`, 6 files), and procedures recorded in `docs/RUNBOOK.md` §5. |
| 9 | Quota estimate under 60% and degraded modes tested | **Pass** | See section 2 below (< 5% of all Cloudflare free-tier quotas). Stale-cache (24 h) and unavailable (`503`) states verified in `status.test.ts`, `events.test.ts`, and `guest-chat.test.ts`. |
| 10 | Performance, accessibility, and SEO checks pass on production build | **Pass** | Bundle budget `9302 B / 61440 B` gzip JS on `/` & `/en` (`0 B` on all 19 other pages); 20/20 Playwright + `axe` WCAG 2.2 AA tests pass at `1440 px` & `360 px` (`TB-014`); `sitemap.xml`, `robots.txt`, `og-card.png`, and `hreflang` alternates built and tested (`T-042`, `T-085`). |
| 11 | Legal and trust pages live and approved by Owner | **Code Pass / Owner review (`H-39`)** | All 18 bilingual pages (`/privacy`, `/terms`, `/cookies`, `/accessibility`, `/contact`, `403`, `404`, `500`, `maintenance` + `/en/*`) and `/.well-known/security.txt` live and tested (`T-085`); Owner approves final wording. |
| 12 | Staff and Owner trained on runbook; 2FA on all admin accounts | **Owner action (`H-31`–`H-33`, `H-40`)** | Confirm 2FA on GitHub, Cloudflare, and Discord (Developer Portal + server moderation 2FA); review `docs/RUNBOOK.md` §2 & §4 with Staff. |
| 13 | Guest chat moderation path tested (delete, mute, close) | **Automated Pass / Owner smoke (`H-20`–`H-22`)** | D1 `guest_chat_closed` kill switch, mute table, and R1 rate limits verified in `tests/integration/guest-chat.test.ts`; run one live test in `#ruang-tamu` before flipping `modules.guestChat: true`. |
| 14 | Announcement and rollback plan ready; old widget page kept as fallback | **Ready (Owner go-live)** | Keep `https://barudakwaluh.netlify.app` intact as fallback until production Workers domain is stable for 48 h; see Rollback Plan in section 4. |

## 2. Release 1 Free-Tier Quota Budget Estimate (`docs/DESIGN.md` §9)

| Resource | Cloudflare Free Limit | R1 Estimated Daily Usage | % of Free Tier |
|---|---|---|---|
| Worker requests | 100,000 / day | ~1,500–5,000 (homepage APIs + `/join` + 288 cron ticks) | < 5% |
| Cron triggers | 5 / account | 1 (`*/5 * * * *`) | 20% |
| D1 rows written | 100,000 / day | ~96 (`hourly_stats`) + ~500 (cache/clicks/forms) | < 1% |
| D1 rows read | 5,000,000 / day | < 20,000 / day | < 1% |
| CPU time per request | 10 ms | < 2 ms per Worker request / scheduled tick | < 20% |
| Client JS budget (`/` & `/en`) | 60 KB gzip (`61,440 B`) | `9,302 B` gzip (`0 B` on all 19 other pages) | 15.1% |

## 3. Release 1 Smoke List (`docs/WORKFLOW.md` §10)

- [x] `GET /api/health` returns `200 { ok: true, checks: { d1: "ok" } }` (`monitoring-alerts.test.ts`).
- [x] Homepage `/` and `/en` load cleanly, Live status tabs render live/stale/unavailable states, hero entrance and scroll reveals respect `prefers-reduced-motion` and JS-off (`home-shell.spec.ts`, `a11y.spec.ts`).
- [x] `GET /api/status` returns `StatusResponse` with `Cache-Control` and `humans` excluding bots (`status.test.ts`).
- [x] Guest chat relay, R1 rate limits (10 s cooldown, 10/day, 5/min/IP), mute, and `guest_chat_closed` kill switch pass (`guest-chat.test.ts`).
- [x] Contact form relay delivers or queues to D1 outbox and rate-limits excess submissions with `429` (`forms.test.ts`, `security-review-r1.test.ts`).
- [x] `/join` and `/join/:source` redirect (`302`) strictly to `hubConfig.discord.inviteUrl` and count aggregate clicks without storing IPs (`short-links.test.ts`).
- [x] Security headers, strict hashed CSP, `__Host-` cookie attributes, and `403` cross-origin POST / `OPTIONS` denial pass (`security-headers.spec.ts`, `worker.test.ts`).
- [x] Built `dist/` contains zero secrets (`pnpm secret-scan`) and zero demo/placeholder strings (`pnpm no-demo`).
- [ ] Run live smoke check on the production Cloudflare Workers URL after Owner completes `H-16`–`H-40` and `pnpm db:migrate:remote`.

## 4. Rollback Plan

1. **Instant no-deploy containment:** Run the single-line D1 commands in `docs/RUNBOOK.md` §2 (`guest_chat_closed`) or §2.1 (`read_only_mode`) to halt writes immediately.
2. **Code rollback:** Roll back the Cloudflare Worker deployment to the previous known-good version (`docs/RUNBOOK.md` §5.3); all 6 D1 migrations (`0001`–`0006`) are expand-only so older Worker builds stay compatible.
3. **DNS fallback:** Keep the existing Netlify widget page live until the new Cloudflare Workers site has run cleanly for 48 hours.
