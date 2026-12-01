# Product Requirements (PRD)

Layer tags: **S** browser code, **W** Worker (may hold secrets), **B** optional always-on bot. Priorities: **P0** MVP, **P1** version 1, **P2** version 1.x, **P3** later. Server-specific behaviour is in `BARUDAK-WALUH.md` and wins over this file where they differ.

## 1. Summary

Discord Web Hub (DWH) is a modular, config-driven website kit that exposes a Discord server on the web: live status, channel content used as a CMS, website-to-Discord forms, member login, role-based dashboards, a moderation panel, role sync, chat, a game Activity and archives. It runs on free tiers at small-community scale. The first deployment is the Barudak Waluh server. No server-specific value may be hard-coded.

## 2. Goals

- **G1 Coverage.** Every Discord capability that can legitimately reach a website is available as an opt-in module.
- **G2 Cost.** USD 0 per month at up to 5,000 page views per day and 50,000 API calls per day.
- **G3 Secure by default.** No secret in client code. Every privileged action is authorized server-side.
- **G4 Reusable.** Onboarding another server means editing config and secrets only.
- **G5 Resilient.** Pages stay usable when Discord or the API is down (cached or placeholder data).
- **G6 Brand.** A fixed Dark Red palette, fresh and warm, with real interactivity and tasteful motion.

## 3. Non-goals (version 1)

- Embedding or relaying Discord voice audio.
- Monetization (SKUs, entitlements, subscriptions).
- Automating user accounts (self-bots) or using any user token.
- Storing message content longer than the cache time, except explicit opt-in archives.
- Any paid service or paid dependency.
- Cloning existing bots (leveling, music, tickets). DWH integrates with them.
- A light theme or a theme switcher.
- Roleplay or futuristic styling. Heavy cinematic effects (3D, parallax, scroll hijacking).
- Demo, sample or mock modes in shipped code. The site is production from the first release (`PRODUCTION.md`).

## 4. Personas

| Persona | Description | Auth |
|---|---|---|
| Visitor | Anonymous web user. May use the guest chat | None (guest cookie for chat) |
| Member | Discord user logged in through OAuth2. Server role: Customer | Session cookie |
| Moderator | Member holding the Staff role | Session and live server-side role check |
| Admin | Owner or configured admin role. Server role: Owner | Session, role check and allow-list |
| Operator | Human who deploys and holds secrets | Platform dashboards |
| Agent | AI coding agent implementing these docs | Repo access only, never secrets |

Server roles: Owner, Staff, Customer, Server Bot. Server Bot accounts never log in.

## 5. Constraints

- Free tiers only (limits and sources in `FACTS.md`). Workers free plan: 100,000 requests per day, 10 ms CPU per invocation, 50 subrequests per run, 5 cron triggers per account. KV 1,000 writes per day. Discord: 50 requests per second per bot, webhook 5 requests per 2 s.
- Messages are readable through the REST API only with the Message Content intent enabled.
- The guild widget feed lists voice channels only if Everyone may join them, and has no roles, icon or description.

## 6. Base feature catalog

Modules: **A** Status, **B** Presence, **C** Identity, **D** Channel content (CMS), **E** Chat, **F** Website to Discord, **G** Announcement publishing, **H** Moderation, **I** Roles, **J** Bot over HTTP, **K** Realtime, **L** Activity, **M** Archive, **N** Platform. Every feature MUST be switchable in the `modules` config. A disabled module ships no code to the client and registers no routes.

| ID | Feature | Layer | Pri | Acceptance criteria |
|---|---|---|---|---|
| A1 | Live status panel | S | P0 | Reads the public guild widget JSON. Shows name, online count, voice channels sorted by position then ID with mini avatars of people inside, online member list (hides names in hiddenMembers), game and song lines. Refreshes at most every 60 s. If the fetch fails, shows the last cached data marked as outdated, or an honest unavailable state, never invented data |
| A2 | Widget image helper | S | P2 | Renders the official widget PNG with a selectable style (shield, banner1 to banner4) |
| A3 | Invite stats | W | P0 | Returns member total, online count, icon, banner, description and boost count from the invite lookup with counts. humans = total minus botCount |
| A4 | Guild extras | W | P2 | Guild preview, vanity URL, welcome screen and template link, each failing independently |
| B1 | Game icons | S | P1 | Maps a game name to an icon using Discord's public detectable-applications list, cached in memory 24 h. Manual override map. Fallback glyph |
| B2 | Presence and songs | S | P1 | For users in presence.lanyardUsers, shows the listening activity (title, artist) within 20 s using the Lanyard REST API. Opt-in per person |
| B3 | Self-hosted Lanyard | B | P3 | Optional. Documented only |
| C1 | Discord login | W | P0 | OAuth2 authorization code with S256 PKCE, bound single-use state, exact redirect URIs and the issuer check. Scopes identify and guilds.members.read. Opaque server-side session in a `__Host-session` cookie (Secure, HttpOnly, SameSite=Lax). Discord tokens are revoked after login. No tokens in browser storage |
| C2 | Member profile | W | P1 | Avatar, display name, role names and join date of the logged-in member |
| C3 | Staff roster and role legend | W | P1 | Holders of configured roles. Only opted-in members appear, except roles flagged public. Needs the Server Members intent |
| C4 | Linked accounts | W | P2 | Scope connections, shown only after an explicit consent toggle |
| C5 | Auto-join | W | P2 | Scope guilds.join. The bot adds the user to the server. Idempotent |
| D1 | Announcements feed | W | P0 | Latest N messages of a configured channel: author, safe HTML, attachments (mirrored or proxied). Cache 120 s. Discord markdown through the sanitizer |
| D2 | Content pages | W | P1 | Config maps channels to pages (rules, roles, links, FAQ) |
| D3 | Quote wall | W | P1 | Curated by a configured reaction emoji or a context-menu command. Moderators can hide items |
| D4 | Gallery | W | P2 | Media from a channel mirrored to R2, thumbnails, lazy loading |
| D5 | Highlights and votes | W | P2 | Pinned messages as highlights. Reaction counts shown read-only |
| D6 | Forum threads as FAQ | W | P2 | Active and archived threads of a forum channel with a first-post excerpt |
| D7 | Polls | W | P2 | Displays poll results. Creating a poll from the admin UI is optional |
| D8 | Events calendar | W | P1 | Scheduled events with interested counts and ICS export. Create and edit from the admin UI is P2 |
| D9 | Live stage badge | W | P2 | Shows a Live now badge while a stage instance is active |
| D10 | Expression gallery | W | P2 | Emoji and sticker gallery with copy-shortcode. Soundboard player only if the API allows it |
| E1 | WidgetBot embed | S | P1 | Optional iframe from config, lazy-loaded and consent-gated. Free tier: basic chat, 30-message history |
| E2 | Custom chat bridge | W | P2 | Cached polling endpoint for reading, webhook with Turnstile and per-IP limits for sending. Mentions disabled |
| F1 | Forms | W | P0 | POST /api/forms/:type (contact, ticket, bug, suggestion, staff application). Schema, Turnstile, rate limit (5 per 10 min per IP). Webhook embed. Returns 202. Never exposes the webhook URL |
| F2 | Forum posts | W | P1 | Bug and suggestion forms can create forum threads through the webhook thread-name option |
| F3 | Site notifications | W | P1 | Internal notify(event) posts to a webhook with de-duplication |
| F4 | Tracked invites | W | P2 | One invite per source with a uses dashboard |
| G1 | Publish from admin UI | W | P2 | Admin posts through the bot and publishes (crosspost). Queue under the per-channel publish limit |
| G2 | Follow call-to-action | S | P2 | Instructions and button to follow the announcement channel |
| H1 | Moderation gate | W | P1 | Every /api/mod and dashboard staff route requires a session and a live role check (cached at most 60 s) |
| H2 | Member actions | W | P1 | Timeout, kick, ban, unban. Mandatory reason, confirm step, rate limit, audit row in D1, audit-log reason header to Discord |
| H3 | AutoMod rules | W | P2 | List, create, modify, delete rules (needs Manage Guild). Preview before save |
| H4 | Audit log viewer | W | P2 | Read-only, paginated, filterable |
| H5 | Ban appeal | W | P1 | A banned user logs in (identify) and submits an appeal to the staff channel. One open appeal per user |
| H6 | Reports | W | P1 | Visitor reports go to the staff channel |
| I1 | Linked Roles | W | P2 | Up to 5 metadata fields, verification URL, role connection updated from website data |
| I2 | Self-assign roles | W | P2 | Members toggle roles from an allow-list |
| J1 | Interactions endpoint | W | P1 | POST /discord/interactions verifies the Ed25519 signature and timestamp. Commands /link, /site, /event. Responds in under 3 s or defers |
| J2 | Context menu | W | P2 | Message command: Send to website (quote wall or highlight) |
| K1 | Gateway listener | B | P3 | Optional bot on a free VM. Pushes events to /internal/ingest with a shared secret |
| L1 | Discord Activity | S+W | P3 | Wraps a site game with the Embedded App SDK. Relative URLs only. CSP allows the Discord proxy |
| M1 | Transcripts | W or B | P2 | Ticket or channel transcripts as private static HTML |
| M2 | Media mirror | W | P2 | Attachments copied to R2 and URLs rewritten |
| N1 | Config-driven modules | all | P0 | hub.config.ts validated by a Zod schema at build and runtime |
| N2 | Cache and rate-limit layer | W | P0 | All Discord reads go through one cache wrapper. Stale on error. HTTP 429 handled |
| N3 | Observability | W | P1 | /api/health, structured logs, quota counters |
| N4 | Internationalization | S | P1 | Indonesian and English. No hard-coded UI strings |
| N5 | Theme | S | P0 | Dark Red tokens (DESIGN.md section 11), fixed, no toggle |
| N6 | SEO and sharing | S | P1 | Meta tags, Open Graph image, sitemap, robots |
| N7 | Accessibility | S | P0 | WCAG 2.2 AA |
| N8 | Privacy | W | P0 | Consent store, delete-on-request endpoint, privacy page |
| N9 | Security baseline | W, S | P0 | Everything in `SECURITY.md`: PKCE login, server-side sessions, CSRF and Origin checks, strict CSP and headers, secret scanning, rate limits, kill switches. The security checklist passes before launch |
| N10 | Legal and trust pages | S | P0 | Privacy policy, terms and rules, cookie information, accessibility statement, contact, security.txt, error and maintenance pages, in both languages |
| N11 | Backups and restore | W | P1 | A backup plan for D1 and R2 content, a tested restore drill, rollback of deployments and migrations |
| N12 | Monitoring and alerting | W | P0 | External uptime check, security events, quota alerts and failed-job alerts reach a human through the staff alert channel |
| N13 | No-demo guard | CI | P0 | A CI scan fails the build when demo, sample or placeholder content, TODO or fake IDs appear in source or built output |
| N14 | Audit trail | W | P0 | Every privileged action writes an immutable audit_log row (actor, action, target, details, time) |

## 7. Barudak Waluh features

### 7.1 Site features (BW-01 to BW-19)

| ID | Feature | Builds on | Pri | Acceptance criteria |
|---|---|---|---|---|
| BW-01 | Home shell | N5, N7 | P0 | Navigation, hero and footer use the Dark Red tokens. Anchor links work. Readable with JavaScript off |
| BW-02 | Isi server cards | BW-01 | P0 | Six cards from config. Category chips filter them. An empty category shows a friendly message |
| BW-03 | Live status tabs | A1, A3, B1 | P0 | Voice, Game, Event tabs show live data, or an honest empty or unavailable state. No layout shift |
| BW-04 | Tanya dulu guest chat | E2, F1, N2 | P0 | All criteria in BARUDAK-WALUH.md section 4 pass |
| BW-05 | Intip obrolan | D1 | P1 | Criteria in BARUDAK-WALUH.md section 5 pass |
| BW-06 | Events with RSVP | D8 | P1 | Events from Discord scheduled events. Ikut is stored per signed-in member. Signed-out visitors are asked to log in |
| BW-07 | Team cards | none | P1 | Owner and staff cards from site_content, with consent |
| BW-08 | FAQ accordion | none | P1 | One item open at a time, aria-expanded set, content editable by the Owner (BW-14) |
| BW-09 | Join section | C1, C5 | P0 | Invite chip with a working copy button. Join Discord opens the invite. OAuth auto-join is optional |
| BW-10 | Dashboard Member | C1, C2, N8 | P1 | P1 sections of BARUDAK-WALUH.md section 6 work. Privacy switches take effect within 60 s |
| BW-11 | Dashboard Staff | H1, H2, H5, H6 | P1 | Staff only (403 otherwise). Every action logged, with a reason where required |
| BW-12 | Dashboard Owner | N3, G1, H3, H4 | P1 | Owner only. Quota meter shows usage. The guest chat switch works in under 10 s |
| BW-13 | Bot list | A1 | P1 | Roster with online state. Bots excluded from people counts everywhere |
| BW-14 | Website text editor | N1 | P2 | Owner edits text. Changes appear within 5 min. History kept |
| BW-15 | Language | N4 | P0 | Indonesian default, English complete, the switch persists |
| BW-16 | Guest chat switch | BW-04, BW-12 | P1 | Staff or Owner closes the guest chat. Guests see a calm banner |
| BW-17 | SEO and sharing | N6 | P1 | Meta tags, Open Graph image, sitemap. Lighthouse SEO and accessibility at least 95 |
| BW-18 | Privacy-friendly counters | N3 | P2 | Aggregate page counts only. No cookies, no third-party scripts |
| BW-19 | Responsive layout | BW-01 | P0 | Every row wraps and every section stacks at 360 px. No horizontal scroll |

### 7.2 Round-2 features (BW-20 to BW-34)

| ID | Feature | Builds on | Pri | Acceptance criteria |
|---|---|---|---|---|
| BW-20 | Mabar finder (looking-for-group board) | C1, J1, F2 | P1 | A signed-in member posts game, note, start time and slots. A thread opens in the LFG forum with Join and Leave buttons. The board lists open posts with the joined count. Posts close when full, cancelled, removed by staff, or 2 h after start. Limits: 3 open posts per member, 1 new post per 5 min |
| BW-21 | Member of the week | C1, J1 | P1 | Nominations and votes run Monday to Saturday. One vote per member per week, no self-votes. The Sunday job announces the winner and moves the role. The Owner can announce early or undo |
| BW-22 | Suggestion board with voting | C1, F2 | P1 | Members submit ideas and upvote once each. Staff set New, Planned, Doing, Done or Declined. Each idea has a Discord thread that receives status updates |
| BW-23 | Best time to join | N3, BW-03 | P1 | The Live section shows average people online by hour for the last 4 weeks, with a text hint and an estimate label. Snapshots every 15 min, kept 8 weeks. Under 7 days of data shows a neutral note |
| BW-24 | Giveaways and polls | J1, G1 | P1 | Staff or Owner creates one in the dashboard. Members enter or vote with a button. Winners drawn at the end and announced. One entry per account. The Owner can reroll |
| BW-25 | Birthdays (opt-in) | C1, N8 | P2 | Day and month only. The Today strip shows only members who chose public. A greeting posts at midnight in the configured time zone. Deleted with the member's data |
| BW-26 | Community playlist | C1 | P2 | Members suggest songs and vote. Top 10 of the month shown. The Owner sets one embedded Spotify or YouTube playlist. Staff can remove entries |
| BW-27 | Live stream badge | B2 | P2 | A Lagi live badge with a link for opted-in members who are streaming. Only Twitch and YouTube links. Refresh every 60 s |
| BW-28 | Short invite links | F4 | P1 | /join redirects to the invite. /join/source is counted per day. No IP addresses stored. The Owner sees clicks per source |
| BW-29 | Shareable member card | C2 | P2 | The card image is drawn in the browser (name, role, member since, favourite game, colour, short link). Download and share. Nothing uploaded |
| BW-30 | Booster wall and perks page | A3 | P2 | Perks table from config, boost count from the invite lookup, a wall of boosters with an opt-out. Cache 10 min |
| BW-31 | Clip and screenshot showcase | C1, M2 | P2 | Members upload an image or paste a clip link. Staff approve before anything is public. Images resized, metadata stripped, stored in R2. Approved items also post to the media channel |
| BW-32 | Newcomer welcome flow | C1, C5 | P2 | After login a checklist shows. Steps the site can verify tick automatically, the others are self-reported. Optional auto-role at the rules step |
| BW-33 | Raid alert and quick lockdown | H1, N3 | P1 | Alert in the staff channel and a banner in the Staff dashboard when joins spike. One-click actions with a reason and undo: close the guest chat, optionally raise the verification level |
| BW-34 | Report status for members | H5, H6 | P1 | Members see the status of their own reports, appeals and tickets with a public staff note. Optional Discord DM when the status changes |

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | LCP at most 2.5 s on 4G. At most 60 KB gzip JavaScript per page (islands load on demand). API p95 at most 400 ms cached and 1.5 s uncached |
| Availability | Static pages never depend on the API. Degradation rules in DESIGN.md section 13 |
| Security | `SECURITY.md`, DESIGN.md section 10 and AGENTS.md rules R1 to R20. The checklist in SECURITY.md section 15 passes before launch and every release |
| Privacy | Only public or consented data. No message content stored beyond cache time unless an archive module is enabled |
| Accessibility | WCAG 2.2 AA, fully keyboard operable, reduced motion honoured, text contrast at least 4.5:1 |
| Compatibility | Last two versions of Chrome, Edge, Firefox, Safari. Phone layouts from 360 px |
| Cost | Stay inside free quotas. Alert at 70 percent of any daily quota |
| Maintainability | TypeScript strict. At least 80 percent unit coverage in apps/api |
| Operability | Monitoring, alerts, runbook, kill switches, rollback in minutes (`PRODUCTION.md` section 7) |
| Reliability | Data loss at most 24 hours, recovery within 4 hours, restore drill before launch and every quarter |
| Compliance | Privacy policy, terms and cookie information published before launch (`PRODUCTION.md` section 6) |

## 9. Success metrics

- A new server is onboarded in under 30 minutes.
- Free-quota use stays under 60 percent at target traffic.
- Form delivery success at least 99 percent.
- Zero secrets in the repo or bundles (CI secret scan).
- Lighthouse performance, accessibility and best-practices at least 90 on content pages and dashboards, performance at least 80 is acceptable for the animated home page if it is the only page below 90.
- The security checklist and the no-demo scan pass before the first public release and every release after it.
- Zero demo, sample or placeholder strings in the built output.

## 10. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Discord rate limits (HTTP 429) | Stale or missing data | One central client, caching, single-flight, Retry-After backoff |
| Free-tier exhaustion | API or site pause | Budget model, caches, static snapshot fallback, alerts at 70 percent |
| Token or webhook leak | Server compromise | Secrets only in the platform secret store, CI secret scan, rotation runbook |
| Policy violations | Bot or app ban | Official API only, no user tokens, minimal intents, public or consented data |
| Privileged intent not enabled | Empty message content | Document the toggle, show an admin warning, prefer bot-authored messages as fallback |
| Attachment URLs expire | Broken images | Mirror to R2 (M2, BW-31) |
| Cache API unavailable on workers.dev | No edge cache | D1 as shared cache, or a custom domain |
| Guest chat abuse | Spam or harm | Strict limits, Turnstile, filters, staff tools, closing switch |
| Broad bot permissions (Manage Server, Manage Roles) | Server damage if the bot is compromised | Least privilege, optional features off by default, role hierarchy review |
| Unsafe uploads (BW-31) | Malicious files | Type and size limits, re-encoding, metadata stripping, staff approval |
| Scheduler overrun | Missed jobs | One tick with time branching, small batches, 10 ms CPU and 50 subrequest budget |
| Free VM unavailable (optional bot) | Realtime off | K1 optional, polling fallback |
| Session theft or OAuth misconfiguration | Account takeover, Staff or Owner abuse | PKCE, bound single-use state, exact redirect URIs, opaque hashed server-side sessions, short staff lifetimes, fresh login for dangerous actions (`SECURITY.md` section 4) |
| Secret exposed in the repo, bundle or logs | Server compromise | `apps/web` holds no secrets, four-point secret scanning, redaction, rotation runbook |
| Poisoned dependency or CI action | Remote code in production | Frozen lockfile, install scripts off, audit, pinned actions, scoped tokens, branch protection |
| Demo leftovers reach production | Fake data shown to the public | R15, the no-demo guard in CI, the launch checklist |

## 11. Open questions

All open questions are tracked in `DECISIONS.md` section 5.
