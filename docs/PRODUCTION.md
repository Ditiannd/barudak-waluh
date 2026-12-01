# Production readiness

This website is built **to run in public from the first release**: real visitors, real members, real Discord server, real data. There is no demo mode, no prototype structure, and no throwaway code. Everything that ships is production code. Security requirements are in `SECURITY.md` and apply together with this file.

## 1. What production means here

- Real data only: live Discord data, the Owner's real content, real members.
- Real structure: the repository layout in `DESIGN.md` section 3, typed config, validated environment, tests, docs.
- Real operations: monitoring, alerts, backups, rollback, runbook, an owner who knows how to use them.
- Real compliance: privacy policy, terms and rules, accessible pages, a security contact.
- Real limits only: limits exist for security, abuse prevention, privacy or free-tier safety, each is documented, and none is an artificial "demo" restriction.

## 2. No-demo rules

| Do not ship | Do instead |
|---|---|
| Sample or invented data (names, counts, messages, dates, events, songs, scores) | Real data from Discord or from the Owner. If it does not exist, **hide the section** or show an honest empty state (for example "Belum ada event") |
| A sample-data fallback when Discord is unreachable | Last cached data marked as outdated, or an honest "sementara tidak tersedia" state. Never fabricate members or messages |
| Bracketed placeholders such as `[NAMA]`, `[TANGGAL]`, `[JAM]`, `[ISI]`, `[HADIAH]` | Content supplied through config or the Owner's text editor. A module whose content is missing stays **disabled** |
| Labels such as "contoh", "sample", "demo", "preview", "Preview desain" | None. They exist only in the design preview |
| A labelled sample reply or a typing indicator in the guest chat | Real replies from members, and nothing else |
| The role switcher ("Lihat sebagai") | The dashboard comes from the logged-in user's role |
| Hard-coded fake users, IDs, tokens, URLs, emails | Config and environment, validated at startup |
| `TODO`, `FIXME`, commented-out code, `console.log`, dead code | Finish the work or remove it. Open a task instead of leaving a TODO in main |
| Mock servers, fixture data or test credentials in runtime code | Fixtures live only under `tests/` and never reach the build |
| Single-file pages, everything inline, copied preview markup | Real components, scoped CSS, typed islands, the structure in `DESIGN.md` |
| Feature flags that only exist to hide unfinished demo parts | Flags for real operational switches only (`DESIGN.md` section 4) |
| Artificial limits ("only 3 items", "first 5 only") to keep something small | The limits written in the spec, no others |
| The design preview files (`*.dc.html`) or their structure | Nothing from them is copied. They are a visual reference only |

## 3. From the design preview to production

| In the preview | In production |
|---|---|
| "2 orang online sekarang (contoh)" | The live people count from the API (`BW-03`, `A3`) |
| Chat sample reply and typing dots | Real members' replies read from the guest channel. No typing indicator |
| Role switcher on the dashboard | Role from the session, re-checked on the server |
| Event cards with `[TGL]` and `[NAMA EVENT]` | Discord scheduled events. No events means the section shows an empty state or is hidden |
| Team cards with `[NAMA]` and `[Bio singkat...]` | Owner-supplied, consented content (`site_content`). Hidden until supplied |
| Booster wall with `[NAMA]` | Real boosters who have not opted out. Hidden when there are none |
| Jam ramai chart with sample numbers | Real snapshots. Hidden until at least 7 days of data exist |
| Queue, approvals and reports with sample rows | Real rows from D1. Empty states when there are none |
| Giveaway, poll, playlist and showcase items | Real items created through the dashboards |
| Quota meter fill at a fixed percentage | Real usage from the quota counters |
| Footer "Preview desain..." and "contoh" labels | Removed |
| Settings that did nothing in the mock (Export, Delete, Share) | Fully implemented (N8, BW-29) |
| Language label "ID / EN" | A working language switch (BW-15) |

## 4. Code structure and quality

- The repository layout, config validation and conventions in `DESIGN.md` and `AGENTS.md` apply from the first commit. No "scratch" folder, no prototype directory.
- Typed config (`hub.config.ts`) is validated at build time **and at startup**. Production refuses to start if a secret is missing, a value is malformed, or an enabled module has an unresolved value.
- Every route, island and module has tests, types, error and empty states, and documentation. No code path exists only for demonstration.
- Semantic versioning, a `CHANGELOG.md`, conventional commits, protected `main`.
- No dead code, no unused dependencies, no commented-out blocks. Dependencies follow `AGENTS.md` section 7.
- All user-facing text comes from i18n catalogs. No hard-coded copy, no placeholder copy.

## 5. Environments and configuration

| Environment | Purpose | Data | Discord |
|---|---|---|---|
| Local | Development | Local D1 and R2 emulation, synthetic data in tests only | A test server and test bot |
| Preview | One per pull request, for review and automated scans | A separate preview D1 and R2 | The test server and test bot |
| Production | The public site | Production D1 and R2 | The real server, a production-only application and bot |

- Same code and same config shape everywhere. Differences are environment variables only.
- Production secrets are set only for production. Preview and local never see them.
- Production Discord application: only the production redirect URI registered, intents set per `SETUP.md`, owners and team with 2FA.
- A custom domain with HTTPS only is **strongly recommended** for the public launch: it enables the Cache API, HSTS preloading and cleaner cookies, and it is easier to trust. The free `workers.dev` address works but is a weaker public identity.

## 6. Legal and trust pages (required before launch)

The Owner reviews and approves all wording (this document is not legal advice, and local requirements may apply).

| Page | Must contain |
|---|---|
| Privacy policy | What is stored (see `SECURITY.md` section 10), why, how long (`DESIGN.md` section 7), who can see it, how to export or delete it, contact for requests, that cookies are strictly necessary only, third parties involved (Discord, Cloudflare), and that guests may be of any age |
| Terms and community rules | Link to the server rules, acceptable use of the guest chat and uploads, moderation and appeals, a statement that the site is not affiliated with Discord Inc. |
| Cookie information | The three strictly necessary cookies (`SECURITY.md` section 7) and nothing else |
| Accessibility statement | Target WCAG 2.2 AA, known gaps, how to report problems |
| Security contact | `/.well-known/security.txt` with a monitored email and an expiry date |
| Contact | How to reach the Owner or staff |
| Error pages | Friendly 403, 404 and 500 pages and a maintenance page in both languages |

## 7. Reliability and operations

- **Monitoring:** an external uptime check on `/api/health`, structured logs, the hourly quota counter line, and alerts to the private staff alert channel (`SECURITY.md` section 12).
- **Backups:** D1 point-in-time restore if the plan offers it (verify in `FACTS.md`), plus a scheduled or manual export stored privately. Targets: data loss at most 24 hours, recovery within 4 hours. A **restore drill** is done before launch and then every quarter.
- **Rollback:** every deployment can be rolled back to the previous version in minutes. Database migrations are written as expand-then-contract so the previous code still works after a migration.
- **Capacity:** stay under 60 percent of every free quota at expected traffic, alert at 70 percent, and have the degraded behaviour from `DESIGN.md` section 13 tested.
- **Kill switches:** guest chat closed, read-only mode, per-module flags, all usable without a deploy and documented in `RUNBOOK.md`.
- **Runbook and ownership:** `RUNBOOK.md` is complete, the Owner has done at least one drill, and two people can operate the site.

## 8. SEO, performance, accessibility, content readiness

- Sitemap, `robots.txt`, canonical URLs, Indonesian and English alternates, Open Graph and social images, descriptive titles and meta descriptions.
- Budgets in `PRD.md` section 8 are met on mobile and desktop with the motion system on and with reduced motion.
- WCAG 2.2 AA: automated axe checks plus a manual keyboard and screen-reader pass of the home page and every dashboard.
- Content: all copy approved by the Owner in both languages, team bios and photos with written consent, no placeholder text anywhere, legal pages approved.

## 9. Launch checklist (gate for the first public release and a short version for every later release)

| # | Check | Done |
|---|---|---|
| 1 | `SECURITY.md` section 15 checklist fully passed | ☐ |
| 2 | The no-demo scan (section 11) is green on source and on the built output | ☐ |
| 3 | No enabled module has missing content, TODO or placeholder values | ☐ |
| 4 | Production secrets are fresh (not used in development) and stored only in the secret stores | ☐ |
| 5 | Production Discord application: production redirect URI only, intents set, bot permissions reviewed | ☐ |
| 6 | Custom domain, HTTPS only, HSTS, DNS verified (or the decision to use workers.dev recorded) | ☐ |
| 7 | Monitoring, alerts and the staff alert channel tested with a real alert | ☐ |
| 8 | Backup restore drill completed. Rollback rehearsed | ☐ |
| 9 | Quota estimate under 60 percent and degraded modes tested | ☐ |
| 10 | Performance, accessibility and SEO checks pass on the production build | ☐ |
| 11 | Legal and trust pages live and approved by the Owner | ☐ |
| 12 | Staff and Owner trained on the dashboards and the runbook. 2FA on all admin accounts | ☐ |
| 13 | Guest chat moderation path tested (delete, mute, close) | ☐ |
| 14 | Announcement and rollback plan ready, old widget page kept as a fallback until stable | ☐ |

## 10. After launch

- **Weekly:** review security events and alerts, check quota usage, check the status of scheduled jobs.
- **Monthly:** apply reviewed dependency updates, review dashboards' audit log, check the bot's permissions and role hierarchy.
- **Quarterly:** rotate secrets due (`SECURITY.md` section 3.1), run the restore drill, review who has access to every system, and re-run the security checklist.
- **Always:** every change goes through a pull request with tests, a security note and the smoke list (`WORKFLOW.md` section 10).

## 11. Automated no-demo guard

A script (`scripts/no-demo-check`, built in task T-087) runs in CI and in the pre-deploy step. It fails the build when any of these appear in `apps/`, `packages/` or the built `dist/` output (tests and docs are excluded):

- The words and phrases: `contoh`, `sample`, `demo`, `preview`, `lorem`, `placeholder text`, `Preview desain`, `data contoh`, `contoh balasan`.
- Bracketed placeholders matching `\[[A-Z][A-Z0-9 ]{2,}\]` (for example `[NAMA EVENT]`).
- `TODO`, `FIXME`, `XXX`, `console.log`, `debugger`, `.only(`.
- Known fake IDs and the all-zero snowflake `000000000000000000`.
- Files named `*.dc.html`, `index.html` copies of the widget, or any `mock`, `fixture`, `stub` module imported from runtime code.

Legitimate exceptions (for example the HTML `placeholder` attribute, or the word "preview" in a Cloudflare environment name) are listed in an exceptions file with a reason, reviewed by a human.
