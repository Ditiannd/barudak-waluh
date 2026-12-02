# Workflow: build order, tasks, agent loop, CI, release

Task sizes: S small PR, M medium PR, L large PR (split if it grows past about 400 changed lines). Status values: todo, doing, done (add the PR link when done).

## 1. Build order (releases)

This is the order for the Barudak Waluh site. Each release can ship on its own. Run TB-014 (responsive and accessibility pass) at the end of every release.

| Release | Goal | Build (tasks) | Human setup (`SETUP.md`) | Ship when |
|---|---|---|---|---|
| R1 Public site | Replace the widget page with the full public site. Newcomers can ask questions before joining | T-001 to T-008, T-010, T-013, T-014, T-020, T-042, T-080, T-081, T-083, T-084, T-085, T-086, T-087, T-088 and TB-001, TB-002, TB-003, TB-004, TB-007, TB-008 (copy button only), TB-013, TB-015, TB-016 (scheduler plus a silent snapshot job), TB-030 (hero entrance and scroll reveals) | H-16, H-17, H-20, H-21, H-22, H-31 to H-40, the stack confirmation and the hosting move | The home page matches artboard A, the guest chat passes `BARUDAK-WALUH.md` section 4, /join works, snapshots are being collected, and the security checklist and the no-demo scan pass (T-089, T-090) |
| R2 Members | Login and a personal dashboard | T-009, T-011, T-012, T-082 and TB-005, TB-006, TB-009, TB-017, TB-029 | H-18 | A member can log in, set privacy, see events and share a card. The Jam ramai chart has 7 days of data. The auth negative tests and the security review (T-089) pass |
| R3 Team tools and safety | Staff and Owner can run the site and the community | T-027, T-028, T-029, T-041 and TB-010, TB-011, TB-022, TB-023, TB-024 | H-19, H-23 (staff alert channel and webhook only), H-26 | Staff handle the queue and the guest chat from the dashboard. A raid alert fires in a test |
| R4 Community play | Things members do together | T-040 and TB-018, TB-019, TB-020, TB-021 | H-23 (forum channels), H-24, H-25, H-27, H-28 | A full mabar, suggestion, Member of the week and giveaway cycle works in a test server |
| R5 Extras | Nice-to-haves | TB-025, TB-026, TB-027, TB-028, TB-012 | H-29, H-30 | Each item passes its own acceptance criteria |

Every release ends with the security review (T-089) and the launch checklist (T-090). The first public launch (R1) also needs `PRODUCTION.md` section 9 complete.

Why this order:

- R1 needs no login, so the riskiest parts (OAuth and permissions) come later and newcomers get value on day one.
- The scheduler and the snapshot job start in R1 because the Jam ramai chart needs at least 7 days of data, and that data can only be collected going forward.
- Staff tools come before member-written features. Mabar, suggestions, showcase and giveaways all create content that staff must be able to moderate.
- The interactions endpoint (T-040) is built once in R4 and reused by mabar, Member of the week and giveaways.
- Showcase is last because uploads carry the most risk and the heaviest storage use.

Guest chat before the Staff dashboard exists (R1 and R2): moderation happens in Discord (staff delete messages in the channel, AutoMod rules guard it). Limits are tighter (1 message per 10 s, 10 per day per session). The agent MUST write the exact one-line command that closes the guest chat into `RUNBOOK.md`.

Cut line if time is short: ship R1 to R3 plus mabar and suggestions from R4. Member of the week, giveaways, birthdays, playlist, Live badge, showcase and the text editor can wait.

Watch list:

| Release | Main risk | Guard |
|---|---|---|
| R1 | Guest chat abuse | Strict limits, Turnstile, filters, closing command in the runbook |
| R2 | OAuth redirect mismatch, CSRF | Exact redirect URIs for preview and production, CSRF tests |
| R3 | Role hierarchy, over-broad permissions | The bot role must sit above roles it manages. Keep Manage Server off unless the lockdown option is wanted |
| R4 | Interaction timeouts, thread permissions | Answer within 3 s or defer, grant thread permissions only to the forum channels |
| R5 | Unsafe uploads, storage growth | Size and type limits, re-encoding, staff approval, a storage usage alert |
| Every release | Security regressions, demo leftovers | T-089 security review, T-087 no-demo guard in CI |

## 2. Task table: platform tasks

| ID | Task | Depends on | Size | Done when |
|---|---|---|---|---|
| T-001 | Scaffold the repo: Astro web app, Hono API Worker, shared package, TypeScript, ESLint, Prettier, scripts from section 5 | none | M | `pnpm verify` runs and passes on an empty app |
| T-002 | CI: lint, typecheck, test, build, secret scan, preview deploy | T-001 | M | PR shows green checks and a preview URL |
| T-003 | Config schema, validator, example config (N1) | T-001 | M | Invalid config fails the build with a clear message. TODO or placeholder values fail for enabled modules and in production |
| T-004 | Dark Red tokens, base CSS, fonts (N5) | T-001 | S | Token page renders, contrast checks pass |
| T-005 | discordFetch client, shared D1 cache, single-flight, 429 handling (N2) | T-001 | L | Unit and integration tests with mocked Discord pass |
| T-006 | Health route, error envelope, logger, CSP and security headers | T-005 | M | Headers verified in tests, /api/health returns ok |
| T-007 | Live status panel island (A1) | T-004 | M | Matches the widget behaviour. When Discord fails it shows cached data marked as outdated, or an unavailable state |
| T-008 | Invite stats route and counts (A3) | T-005 | S | humans count excludes botCount |
| T-009 | Announcements feed, sanitizer, island (D1) | T-005, T-004 | L | XSS test corpus passes, stale state shown |
| T-010 | Forms relay with Turnstile, rate limit, outbox (F1) | T-005 | L | Delivered or stored in outbox, webhook URL never exposed |
| T-011 | Discord login with PKCE, opaque server-side sessions, CSRF and Origin checks, logout (C1, C2), exactly as `SECURITY.md` section 4 | T-006, T-080 | L | Login works against a test app, sessions are hashed in D1, no tokens in browser storage |
| T-012 | Consent, privacy page, delete-on-request (N8) | T-011 | M | Delete removes all rows for the user |
| T-013 | i18n framework, Indonesian and English (N4) | T-004 | M | Lint rule blocks hard-coded strings |
| T-014 | Accessibility pass and axe in CI (N7) | T-007, T-009 | S | Zero serious or critical violations |
| T-020 | Game icons and Lanyard presence (B1, B2) | T-007 | M | Icon and song shown, graceful fallbacks |
| T-021 | Roster and role legend (C3) | T-011, T-012 | M | Only opted-in members or public roles appear |
| T-022 | Content pages from channels (D2) | T-009 | M | Rules and FAQ pages render from config |
| T-023 | Quote wall and context-menu command (D3, J2) | T-040 | L | Right-click adds a quote, moderators can hide it |
| T-024 | Events calendar with ICS (D8) | T-005 | M | ICS imports into a calendar app |
| T-025 | WidgetBot embed (E1) | T-004 | S | Lazy, consent-gated, CSP updated |
| T-026 | Forum-thread forms (F2) | T-010 | S | Bug form creates a forum thread in a test server |
| T-027 | Moderation gate with live role check (H1) | T-011 | M | Non-moderators get 403, test covers cache expiry |
| T-028 | Moderation actions with audit rows (H2) | T-027 | L | Reason required, self and owner protected, audit row written |
| T-029 | Ban appeals and reports (H5, H6) | T-011, T-010 | M | One open appeal per user |
| T-030 | Site notifications (F3) | T-010 | S | De-duplicated and rate-limited |
| T-040 | Interactions endpoint: /link, /site, /event (J1) | T-006 | L | Signature tests pass, responds within 3 s |
| T-041 | Observability and quota counters (N3) | T-006 | S | Hourly counter line, alert at 70 percent |
| T-042 | SEO, Open Graph, sitemap (N6) | T-004 | S | Link previews render in Discord and WhatsApp |
| T-050 | Gallery and R2 mirror (D4, M2) | T-005 | L | Thumbnails served from R2, URLs do not expire |
| T-051 | AutoMod UI (H3) | T-028 | M | Create, edit, delete a rule in a test server |
| T-052 | Audit log viewer (H4) | T-027 | M | Paginated and filterable |
| T-053 | Polls and highlights (D5, D7) | T-009 | M | Results display correctly |
| T-054 | Forum FAQ (D6) and expression gallery (D10) | T-009 | M | Threads and emoji listed |
| T-055 | Linked Roles (I1) | T-011, T-040 | L | Role granted from website data in a test server |
| T-056 | Self-assign roles (I2) | T-011 | M | Allow-list enforced server-side |
| T-057 | Tracked invites (F4) | T-005 | M | Uses count per source |
| T-058 | Announcement publishing (G1, G2) | T-027 | M | Queue respects the publish limit |
| T-059 | Stage badge (D9) and widget image helper (A2) | T-005 | S | Badge toggles with a stage |
| T-060 | Transcripts (M1) | T-005 | M | Private HTML transcript generated |
| T-061 | Chat bridge (E2) | T-010 | L | Messages relayed both ways within limits |
| T-062 | Linked accounts and auto-join (C4, C5) | T-011 | M | Consent gate enforced |
| T-070 | Gateway listener and ingest (K1) | T-006 | L | Events reach /internal/ingest with the secret |
| T-071 | Discord Activity wrapper (L1) | T-004 | L | Game runs as an Activity in a voice channel |
| T-072 | Self-hosted Lanyard guide (B3) | none | S | Guide reviewed by a human |
| T-080 | Security headers, strict CSP (hashes for Astro scripts), cookie attributes, CORS policy, header tests (`SECURITY.md` section 7) | T-006 | M | Header and CSP tests pass on the preview, no inline script or style |
| T-081 | Secret hygiene: gitleaks pre-commit, CI diff scan, weekly history scan, built-output scan, `.gitignore`, `.dev.vars.example`, public-only env schema for `apps/web` | T-001 | M | A planted fake secret fails each of the four scans, `dist/` has no secret |
| T-082 | Auth hardening and negative test suite: tampered or reused state, missing PKCE, wrong `iss`, wrong redirect, session fixation, expiry, CSRF, IDOR, staff-on-owner (`SECURITY.md` section 14) | T-011 | M | All negative tests pass |
| T-083 | Repository and CI hardening: branch protection notes, CODEOWNERS, pinned actions, least-privilege workflow permissions, dependency audit, update bot with a waiting period, SBOM | T-002 | M | CI runs with read-only default permissions, actions pinned to SHAs |
| T-084 | Audit log and security events: tables, writers, redaction, alerts to the staff alert channel (`SECURITY.md` section 12) | T-005, T-006 | M | Privileged actions and auth events are recorded, an alert is received in a test |
| T-085 | Legal and trust pages: privacy policy, terms and rules, cookie information, accessibility statement, security.txt, robots, 403/404/500 and maintenance pages (`PRODUCTION.md` section 6) | T-013 | M | Pages live in both languages and approved by the Owner |
| T-086 | Backups and restore: backup plan for D1 and R2, restore drill, rollback and expand-then-contract migration rules | T-005 | M | A restore drill is completed and documented in `RUNBOOK.md` |
| T-087 | No-demo guard: CI script and exceptions file (`PRODUCTION.md` section 11), startup environment validation, config validator rules | T-003 | S | A planted placeholder or TODO fails the build, production refuses to start with bad config |
| T-088 | Monitoring and alerting: external uptime check, health route integration, quota and failed-job alerts | T-006, T-041 | M | A test failure triggers a real alert to a human |
| T-089 | Security review: run the checklist in `SECURITY.md` section 15, ZAP baseline, threat table review, fix findings | all tasks of the release | M | Every checklist row is checked, no high finding open |
| T-090 | Launch checklist: execute `PRODUCTION.md` section 9 | T-089 | S | Every row checked and recorded in the PR or release notes |

## 3. Task table: Barudak Waluh tasks

| ID | Task | Depends on | Size | Done when |
|---|---|---|---|---|
| TB-001 | Home shell: tokens, navigation, hero, footer, responsive container | T-004, T-013 | L | Matches artboard A at 1440 px and stacks at 360 px |
| TB-002 | Isi server cards and filter (BW-02) | TB-001 | M | Chips filter six cards |
| TB-003 | Live status tabs (BW-03) | TB-001, T-007, T-008, T-020 | L | Voice, Game and Event tabs show live data |
| TB-004 | Tanya dulu guest chat (BW-04) | TB-001, T-005, T-006, T-010 | L | Criteria in `BARUDAK-WALUH.md` section 4 pass in a test server |
| TB-005 | Intip obrolan (BW-05) | TB-004, T-009, T-012 | M | No message text without opt-in |
| TB-006 | Events with RSVP (BW-06) | TB-001, T-024 | M | Ikut is stored per member |
| TB-007 | Team and FAQ (BW-07, BW-08) | TB-001 | S | Cards and accordion work |
| TB-008 | Join section, OAuth, auto-join (BW-09) | TB-001, T-011 | M | Copy works. OAuth, then join, then dashboard |
| TB-009 | Dashboard Member (BW-10) | T-011, T-012 | L | P1 sections work |
| TB-010 | Dashboard Staff (BW-11) | T-027, T-028, T-029, TB-004 | L | Staff only, actions logged |
| TB-011 | Dashboard Owner and bot list (BW-12, BW-13) | TB-010, T-041 | L | Owner only, guest chat switch under 10 s |
| TB-012 | Website text editor (BW-14) | TB-011 | M | Owner edits text |
| TB-013 | SEO and sharing (BW-17) | TB-001 | S | Link previews render in Discord and WhatsApp |
| TB-014 | Responsive and accessibility pass (BW-19) | TB-001 to TB-012 | M | axe clean, 360 px layout verified |
| TB-015 | Short links and click counter (BW-28) | T-006 | S | /join redirects and clicks are counted per source |
| TB-016 | Scheduler tick with time branching (shared by BW-21, 23, 24, 25, 33) | T-005, T-006 | M | One trigger runs the right job per time slot inside 10 ms CPU and 50 subrequests |
| TB-017 | Best time to join (BW-23) | TB-016, TB-003 | M | The chart appears after 7 days of data |
| TB-018 | Mabar finder (BW-20) | T-040, T-011, T-026 | L | Post, thread, join and leave work in a test server |
| TB-019 | Suggestion board (BW-22) | T-011, T-026 | M | Submit, vote, and status updates reach the thread |
| TB-020 | Member of the week (BW-21) | TB-016, T-040 | L | A full week cycle works in a test server |
| TB-021 | Giveaways and polls (BW-24) | TB-016, T-040 | L | Create, enter, draw and reroll work |
| TB-022 | Report status for members (BW-34) | T-029, TB-009 | S | A member sees status and the public note |
| TB-023 | Raid alert and quick lockdown (BW-33) | TB-016, TB-010 | M | Alert and undoable actions work in a test server |
| TB-024 | Newcomer welcome flow (BW-32) | T-011, TB-009 | M | Checklist and optional auto-role work |
| TB-025 | Birthdays (BW-25) | TB-016, TB-009 | S | Opt-in, today strip and greeting work |
| TB-026 | Booster wall and perks (BW-30) | T-008 | S | Wall shows with opt-out |
| TB-027 | Showcase (BW-31) | T-050, TB-010 | L | Upload, approval, R2 storage and posting work |
| TB-028 | Community playlist and Live badge (BW-26, BW-27) | TB-009, T-020 | M | Votes and badge work |
| TB-029 | Shareable member card (BW-29) | TB-009 | S | The PNG downloads and shares |
| TB-030 | Motion system (`DESIGN.md` section 12) | TB-001 | M | Hero entrance and scroll reveals ship with R1, the rest with the feature it belongs to. Reduced motion and no-JavaScript checks pass |

## 4. Agent loop (repeat for every task)

1. Pick the lowest-numbered task whose dependencies are done and that belongs to the current release.
2. Read the feature rows (`PRD.md`), the design sections (`DESIGN.md`), `BARUDAK-WALUH.md` and `FACTS.md`.
3. Re-verify any external fact you will rely on. Record it in `FACTS.md`.
4. Write a short plan in the PR description: files, risks, budget impact.
5. Create the branch from the latest `main` (`GIT.md` section 8).
6. Write failing tests from the acceptance criteria.
7. Implement the smallest change that passes.
8. Run `pnpm verify`.
9. Run e2e and manual checks at 1440 px and 360 px, with and without reduced motion. Capture evidence.
10. Update docs, the route table, the config schema and the CHANGELOG.
11. Commit and push after each green step. Open a draft PR after the first push, then mark it ready with the template (section 7) once `pnpm verify` passes.
12. Fix review comments with new commits. The owner merges (squash) after green CI. The agent never merges. Mark the task done with the PR link.
13. Check the preview or production deployment with the smoke list (section 10) and note the results.

## 5. Command contract (created in T-001)

| Command | Purpose |
|---|---|
| pnpm dev | Local web app plus Worker |
| pnpm verify | Lint, typecheck, unit, integration, build, secret scan |
| pnpm test | Unit and integration tests |
| pnpm e2e | Playwright and axe |
| pnpm build | Production build |
| pnpm db:migrate:local | Apply migrations to the local D1 |
| pnpm db:migrate:remote | Apply migrations to remote D1 (needs human approval) |
| pnpm deploy:preview | Deploy a preview |

## 6. CI gates

| Stage | Checks | Blocks merge |
|---|---|---|
| Lint and types | ESLint, Prettier check, tsc | Yes |
| Tests | Unit, integration, contract | Yes |
| Build | Astro build, bundle budget of 60 KB gzip JavaScript per page | Yes |
| Security | Secret scan (diff, full history weekly, built output), dependency audit, CSP and header tests, no-demo scan, ZAP baseline on the preview, pinned actions | Yes |
| E2E and accessibility | Playwright, axe (including reduced motion) | Yes |
| Performance | Lighthouse CI on the preview | Blocks on a drop of more than 5 points |
| Preview deploy | One per PR | No |

Environments: **local** (`.dev.vars`, local D1), **preview** (per PR, a separate test Discord server, test bot and test webhooks only, never production tokens), **production** (the real server; merging to main deploys after CI; remote migrations need human approval).

## 7. PR template

Summary · Task ID and feature IDs · Plan · Verification (commands, results, screenshots at 1440 and 360 px) · Budget impact · Security notes (new origins, secrets, permissions) · Docs updated · Risks and rollback.

## 8. Release checklist

- All CI checks green.
- Free-tier estimate under 60 percent of each daily quota.
- CSP lists no unused origins.
- Secret scan clean.
- Lighthouse thresholds met (`PRD.md` section 9).
- Smoke list (section 10) passed on the preview.
- Module flags reviewed. Rollback plan written: disable the module by config flag and redeploy, or roll back the deployment.
- Privacy page is current.
- The security checklist (`SECURITY.md` section 15) is fully checked.
- The no-demo scan is green on source and on the built output.
- For the first public release, the launch checklist in `PRODUCTION.md` section 9 is complete.

## 9. Change management

Spec changes are recorded as an entry in `DECISIONS.md` (date, context, decision, consequences). Use semantic versioning. Keep `CHANGELOG.md` updated in every PR. Breaking config changes need a migration note.

## 10. Smoke tests

1. `GET /api/health` returns ok and a version.
2. The home page loads, the status panel shows live data (or the outdated or unavailable state when Discord is down), and the hero entrance and scroll reveals work (and everything is visible with reduced motion on).
3. `GET /api/status` returns the StatusResponse shape with a Cache-Control header.
4. A guest chat message arrives in the test channel once. The next messages beyond the limits return 429.
5. A contact form posted to the test server arrives once. The 6th submission within 10 minutes returns 429.
6. Login with a test account works, `/api/me` returns the profile, logout clears the cookie.
7. A non-moderator calling a moderation route gets 403.
8. The interactions endpoint rejects a request with a bad signature (401).
9. `/join/test` redirects to the invite and counts one click.
10. Disabling a module in config makes its route return 404 and removes its code from the bundle.
11. Security headers and the CSP are present, there is no inline script or style, and the cookies carry the `__Host-` prefix and the right attributes.
12. A login with a tampered or reused state is rejected, and a cross-origin POST to a state-changing route returns 403.
13. The built output contains no secret pattern and no demo, sample or placeholder string.
