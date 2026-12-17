# Design: architecture, API, data, security, UI and motion

Stack items marked **proposed** await owner confirmation (`DECISIONS.md`, ADR-1 and ADR-3). Everything else is decided.

## 1. Architecture

```
 Visitor browser
   |  static HTML, CSS, small Preact islands (S)
   v
+---------------------------------------------------------------+
| One Cloudflare Worker (proposed)                              |
|  static assets  <- apps/web build output (Astro)              |
|  /api/*  /auth/*  /discord/*  /join/*  /internal/*   (W)      |
|  scheduled() tick  (cron)                                     |
+-----+-------------+-------------+------------------+----------+
      |             |             |                  |
   D1 (data and  R2 (media)   KV (rare flags)   Cache API (only on a
   shared cache)                                 custom domain)
      |
      v
 Discord REST + OAuth2 (bot token held server-side)

 Discord --signed HTTP--> /discord/interactions (slash commands, buttons)
 Browser --direct, public, no secret--> discord.com widget and invite lookup, Lanyard, detectable apps list
 Optional bot (B) --shared secret--> /internal/ingest
```

- **Static site (S):** Astro, static output. Interactive parts are small Preact islands that load when visible. No secrets, ever.
- **API layer (W):** Hono router. Owns the Discord client, caching, rate limiting, OAuth, webhook relay, moderation, interactions and the scheduled jobs.
- **D1:** data and the shared cache. **R2:** mirrored media and showcase images. **KV:** rarely changing flags only (free tier allows 1,000 writes per day). **Cache API:** hot reads, but it does nothing on `*.workers.dev`, so D1 is the shared cache unless a custom domain is added.
- **Direct browser calls** are allowed only for public, secret-free endpoints: the guild widget JSON, the invite lookup, Lanyard, Discord's detectable-applications list. Everything else MUST go through W.

## 2. Stack decisions (summary, details in DECISIONS.md)

| Area | Choice | Status |
|---|---|---|
| Hosting | Cloudflare Worker with static assets (Cloudflare now recommends this for new projects over Pages) | proposed |
| Site framework | Astro, static-first, with Preact islands (Svelte 5 is an acceptable alternative) | proposed |
| API | Hono and Zod inside the same Worker | proposed |
| Language | TypeScript strict | decided |
| Storage | D1, R2, KV (rare), Cache API (custom domain only) | decided |
| Auth | OAuth2 authorization code with PKCE (S256), opaque server-side sessions stored hashed in D1, roles re-checked server-side (`SECURITY.md` section 4) | decided |
| Bot | HTTP interactions first, gateway only for K1 | decided |
| Abuse control | Cloudflare Turnstile | decided |
| Tests | Vitest (Workers pool), msw, Playwright, axe, Lighthouse CI | decided |
| CI | GitHub Actions | decided |
| Animation | CSS plus one IntersectionObserver. No animation library | decided |

## 3. Repository layout (proposed)

```
/
├─ AGENTS.md  README.md  hub.config.ts  wrangler.jsonc
├─ docs/                      # these documents
├─ apps/web/                  # Astro (static output)
│  └─ src/{pages,layouts,components,islands,styles,i18n,lib}   # pages/id and pages/en
├─ apps/api/                  # Hono Worker
│  └─ src/{routes,services,discord,cache,auth,interactions,scheduled}
├─ packages/shared/           # Zod schemas, types, config schema, constants
├─ packages/bot-gateway/      # optional (K1)
├─ migrations/                # D1 SQL, numbered, forward-only
├─ tests/{unit,integration,e2e,fixtures}
└─ .github/workflows/         # ci.yml, deploy.yml
```

## 4. Configuration

One typed, validated file holds all non-secret, server-specific values. Channel and role IDs are not secrets. Webhook URLs are secrets: config refers to them by key and the value lives in `WEBHOOK_<KEY>`. Values marked TODO come from the human (`SETUP.md`). The validator allows TODO only for modules that are switched off.

```ts
// hub.config.ts (Barudak Waluh)
export default defineConfig({
  site: { name: 'Barudak Waluh', url: 'https://barudakwaluh.netlify.app', defaultLocale: 'id', locales: ['id', 'en'], timezone: 'Asia/Jakarta' },
  discord: {
    guildId: '1542413934403915876',
    applicationId: 'TODO',
    inviteUrl: 'https://discord.gg/HnkvEJ7T9c',
    botCount: 13,
    hiddenMembers: ['Arcane', 'CIEL', 'Discortics', 'Dyno', 'FlaviBot', 'Jockie Music', 'Jockie Music (1)',
      'Jockie Music (2)', 'Jockie Music (3)', 'Koya', 'Make it a Quote', 'OwO', 'ProBot'],
    roleIds: { owner: 'TODO', staff: 'TODO', customer: 'TODO', serverBot: 'TODO', memberOfTheWeek: 'TODO' },
    staffCanBan: false,
  },
  channels: {
    lobby: 'TODO',            // public guest chat channel (#chat-web)
    peek: 'TODO',             // chat-su
    announcements: 'TODO', quotes: 'TODO', rules: 'TODO', welcome: 'TODO', media: 'TODO',
    lfg: 'TODO',              // forum channel for mabar posts
    ideas: 'TODO',            // forum channel for suggestions
    birthdays: 'TODO', giveaways: 'TODO',
  },
  webhooks: { tamu: 'WEBHOOK_TAMU', staffAlert: 'WEBHOOK_STAFFALERT', staff: 'WEBHOOK_STAFF', bugs: 'WEBHOOK_BUGS' },
  forms: { contact: { webhook: 'staff' }, bug: { webhook: 'bugs', forumThread: true } },
  presence: { lanyardUsers: {} },     // { 'Display Name': 'user id' }, opt-in per person
  welcome: { autoRole: false },
  raid: { joinsInWindow: 5, windowMinutes: 10, youngAccountDays: 3, youngAccountCount: 3, allowVerificationLevelChange: false },
  limits: { feedItems: 10, formsPerWindow: 5, formsWindowMinutes: 10, guestMessagesPerDay: 20, guestChars: 200 },
  modules: { home: true, live: true, guestChat: true, peek: false, dashboard: false, community: false },
  theme: { preset: 'dark-red' },
});
```

## 5. Environment and secrets

| Name | Visibility | Used by | Notes |
|---|---|---|---|
| DISCORD_BOT_TOKEN | SECRET | W | Never logged, never sent to the client |
| DISCORD_CLIENT_ID | public | W, S | OAuth2 and Activity |
| DISCORD_CLIENT_SECRET | SECRET | W | OAuth2 token exchange |
| DISCORD_PUBLIC_KEY | public | W | Verifies interaction signatures |
| SESSION_PEPPER | SECRET | W | At least 32 random bytes. Keyed hash of session IDs stored in D1 |
| TOKEN_ENC_KEY | SECRET | W | Only if Discord tokens are stored (auto-join, linked accounts). AES-GCM key |
| ENVIRONMENT | public | W | production, preview or local. Production refuses to start with missing or malformed values |
| OAUTH_REDIRECT_URI | public | W | Must match the Developer Portal exactly |
| WEBHOOK_<KEY> | SECRET | W | One per webhook key in config (WEBHOOK_TAMU, WEBHOOK_STAFFALERT, ...) |
| TURNSTILE_SITE_KEY | public | S | Form and guest chat widget |
| TURNSTILE_SECRET | SECRET | W | Server-side token verification |
| INGEST_SECRET | SECRET | W, B | Authenticates the optional gateway bot |

Store secrets with the platform secret store (Wrangler secrets). Locally use `.dev.vars`, git-ignored. Commit `.dev.vars.example` with empty values only. **`apps/web` has no secrets at all:** only `PUBLIC_` or declared public values may exist there. Environment values are validated with Zod at startup. Rotation, inventory and scanning rules are in `SECURITY.md` section 3.

## 6. API contract

General rules:

- JSON only, UTF-8. Timestamps ISO 8601 UTC in responses, Unix seconds in D1. Snowflake IDs are always strings.
- Every error uses the envelope below. Every response sets an explicit `Cache-Control`. Personal data uses `private, no-store`.
- State-changing routes need the `__Host-session` cookie, the session-bound `X-CSRF-Token` header and a passing `Origin` check (`SECURITY.md` section 4.3). Dangerous actions also need a fresh login.
- No wildcard CORS. The API is same-origin.
- Form payloads have one Zod schema per type with hard length limits and control characters stripped.

```ts
type ErrorCode = 'BAD_REQUEST' | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND'
  | 'RATE_LIMITED' | 'UPSTREAM_ERROR' | 'UNAVAILABLE' | 'INTERNAL';
type ApiError = { error: { code: ErrorCode; message: string; retryAfter?: number } };

type StatusResponse = {
  guild: { id: string; name: string; description: string | null;
           iconUrl: string | null; bannerUrl: string | null; boostCount: number | null };
  counts: { members: number | null; online: number | null; humans: number | null };
  voice: Array<{ id: string; name: string; position: number;
                 members: Array<{ name: string; avatarUrl: string | null }> }>;
  inviteUrl: string | null;
  updatedAt: string;   // ISO 8601
  stale: boolean;      // true when served from an expired cache entry
};
```

### 6.1 Base routes

| Method | Path | Auth | Cache-Control | Rate limit | Purpose |
|---|---|---|---|---|---|
| GET | /api/health | none | no-store | 60/min/IP | ok, version, time |
| GET | /api/status | none | public, max-age=30, s-maxage=60, stale-while-revalidate=300 | 120/min/IP | StatusResponse |
| GET | /api/feed/:key | none | public, max-age=30, s-maxage=120 | 60/min/IP | Messages of a configured channel |
| GET | /api/events | none | public, s-maxage=300 | 60/min/IP | Scheduled events |
| GET | /api/roster | none | public, s-maxage=600 | 30/min/IP | Opted-in staff and role legend |
| GET | /api/quotes | none | public, s-maxage=300 | 60/min/IP | Quote wall (D3) |
| GET | /api/staff/quotes | staff | private, no-store | 60/min/user | List all curated quotes including hidden items (D3) |
| PATCH | /api/staff/quotes/:messageId | staff and CSRF | no-store | 20/min/user | Hide or unhide a curated quote with audit log (D3) |
| POST | /api/forms/:type | Turnstile token | no-store | 5 per 10 min/IP | Relay to webhook, 202 |
| GET | /auth/login | none | no-store | 30/min/IP | Redirect to Discord authorize with state and PKCE |
| GET | /auth/callback | state | no-store | 30/min/IP | Exchange code, set cookie, redirect |
| POST | /auth/logout | cookie and CSRF | no-store | 30/min/user | End this session and clear the cookie |
| POST | /auth/logout-all | cookie and CSRF | no-store | 5/hour/user | End every session of the user |
| GET | /api/me | cookie | private, no-store | 60/min/user | Profile |
| POST | /api/consent | cookie and CSRF | no-store | 20/min/user | Grant or revoke a consent scope |
| DELETE | /api/me | cookie and CSRF | no-store | 3/day/user | Delete all stored data of the user |
| POST | /api/roles/self | cookie and CSRF | no-store | 10/min/user | Toggle an allow-listed role |
| GET | /api/mod/audit | moderator | private, no-store | 30/min/user | Audit log viewer |
| POST | /api/mod/members/:id/action | moderator and CSRF | no-store | 20/min/user | timeout, kick, ban, unban |
| ANY | /api/mod/automod/* | moderator and CSRF | no-store | 30/min/user | AutoMod CRUD |
| POST | /api/admin/announce | admin and CSRF | no-store | 10/hour | Post and publish |
| POST | /discord/interactions | Ed25519 signature | no-store | none | Slash commands, buttons, modals |
| GET | /linked-roles/verify | OAuth | no-store | 30/min/IP | Linked Roles verification URL |
| POST | /internal/ingest | shared secret | no-store | 600/min | Events from the optional gateway bot |

### 6.2 Barudak Waluh routes

| Method | Path | Auth | Cache-Control | Purpose |
|---|---|---|---|---|
| POST | /api/guest/session | Turnstile | no-store | Create a guest session with a nickname |
| POST | /api/guest/messages | guest cookie | no-store | Send a guest message |
| GET | /api/guest/thread | none | public, s-maxage=4 | Last 30 messages of the guest channel |
| GET | /api/peek | none | public, s-maxage=30 | Blurred or readable bubbles, delayed 60 s |
| GET, PUT | /api/profile | cookie and CSRF | private, no-store | My profile colour and privacy switches |
| GET, PATCH | /api/staff/queue | staff | no-store | Reports, appeals, tickets and their status |
| POST | /api/staff/guests/:hash/mute | staff and CSRF | no-store | Mute a guest session |
| POST | /api/staff/messages/:id/delete | staff and CSRF | no-store | Delete a guest chat message |
| PUT | /api/staff/guest-chat | staff and CSRF | no-store | Close or open the guest chat |
| GET | /api/content | none | public, s-maxage=300 | Public website text overrides by locale |
| GET | /api/owner/health | owner | no-store | Health and quota meter |
| GET | /api/owner/content | owner | private, no-store | Active website text overrides and edit history |
| PUT | /api/owner/content/:key | owner and CSRF | no-store | Edit website text |
| PUT | /api/owner/flags/:key | owner and CSRF | no-store | Module switches |
| GET, PUT | /api/owner/bots | staff view, owner edit | private, no-store | Bot list |
| POST | /api/metrics/pageview | same-origin | no-store | Increment privacy-friendly daily page-view counter for allow-listed public paths (BW-18; zero cookies, zero IP stored) |
| GET | /api/owner/pageviews | owner | private, no-store | Aggregate 7-day and 30-day page-view summary by allow-listed path (BW-18) |

### 6.3 Round-2 routes

| Route | Auth | Purpose |
|---|---|---|
| GET, POST /api/lfg | none, member | List open mabar posts, create one |
| POST, DELETE /api/lfg/:id/join | member | Join or leave |
| GET /api/motw | none | Nominees and voting state. Vote counts hidden until the winner is announced |
| POST /api/motw/nominate, POST /api/motw/vote | member | Nominate, vote |
| GET, POST /api/ideas, POST /api/ideas/:id/vote | none, member | Suggestion board |
| PATCH /api/staff/ideas/:id | staff | Set status, merge duplicates |
| GET /api/stats/hours | none | Average people online by hour (cache 10 min) |
| GET /api/giveaways | none | Active giveaways and polls, results of ended ones |
| POST /api/staff/giveaways | staff | Create or end a giveaway or poll |
| POST /api/owner/giveaways/:id/reroll | owner | Draw again |
| GET, PUT /api/birthday | member | My birthday |
| GET /api/birthdays/today | none | Public birthdays only |
| GET, POST /api/songs, POST /api/songs/:id/vote | none, member | Playlist suggestions and votes |
| GET /api/live/streams | none | Opted-in members who are streaming |
| GET /join, GET /join/:source | none | Redirect to the invite and count the click |
| GET /api/owner/links | owner | Clicks per source |
| GET /api/boosters | none | Perks and booster wall (cache 10 min) |
| GET, POST /api/showcase | none, member | Approved items, upload |
| PATCH /api/staff/showcase/:id | staff | Approve or reject |
| GET, PATCH /api/welcome | member | Checklist progress and self-reported steps |
| GET /api/staff/raid, POST /api/staff/raid/lockdown | staff | Raid state, quick actions with undo |
| GET /api/my/reports | member | Status of my reports, appeals and tickets |
| POST /discord/interactions | signature | Handlers: mabar Join and Leave, giveaway Enter, poll vote, /mabar, /intip, Message context menu "Send to website" (J2) |

## 7. Data model (D1)

All timestamps Unix seconds UTC.

```sql
-- migrations/0001_init.sql
CREATE TABLE cache_entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, fetched_at INTEGER NOT NULL, ttl_seconds INTEGER NOT NULL);
CREATE TABLE consents (user_id TEXT NOT NULL, scope TEXT NOT NULL, granted_at INTEGER NOT NULL, PRIMARY KEY (user_id, scope));
CREATE TABLE mod_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE appeals (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
CREATE TABLE quotes (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL, content TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE invites (code TEXT PRIMARY KEY, source TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE snapshots (day TEXT PRIMARY KEY, members INTEGER, online INTEGER);
CREATE TABLE media (attachment_id TEXT PRIMARY KEY, message_id TEXT NOT NULL, r2_key TEXT NOT NULL, content_type TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, webhook_key TEXT NOT NULL, payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, csrf_token TEXT NOT NULL, ua_hash TEXT, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, idle_expires INTEGER NOT NULL, absolute_expires INTEGER NOT NULL);
CREATE TABLE oauth_states (state_hash TEXT PRIMARY KEY, code_verifier TEXT NOT NULL, return_to TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, user_id TEXT, detail TEXT, created_at INTEGER NOT NULL);
CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT, created_at INTEGER NOT NULL);

-- migrations/0002_barudak_waluh.sql
CREATE TABLE guest_messages (message_id TEXT PRIMARY KEY, session_hash TEXT NOT NULL, nickname TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE guest_mutes (session_hash TEXT PRIMARY KEY, until INTEGER, by_user_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE profiles (user_id TEXT PRIMARY KEY, accent TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE site_content (key TEXT NOT NULL, locale TEXT NOT NULL, value TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (key, locale));
CREATE TABLE bot_roster (name TEXT PRIMARY KEY, purpose TEXT, link TEXT, hidden INTEGER NOT NULL DEFAULT 1);
CREATE TABLE queue_items (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', assignee_id TEXT, payload TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE staff_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, subject_id TEXT NOT NULL, author_id TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE flags (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL);

-- migrations/0003_round2.sql
CREATE TABLE lfg_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, author_id TEXT NOT NULL, game TEXT NOT NULL, note TEXT, starts_at INTEGER NOT NULL, slots INTEGER NOT NULL, thread_id TEXT, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
CREATE TABLE lfg_joins (post_id INTEGER NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (post_id, user_id));
CREATE TABLE motw_nominations (week TEXT NOT NULL, nominee_id TEXT NOT NULL, nominator_id TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (week, nominator_id));
CREATE TABLE motw_votes (week TEXT NOT NULL, voter_id TEXT NOT NULL, nominee_id TEXT NOT NULL, PRIMARY KEY (week, voter_id));
CREATE TABLE motw_winners (week TEXT PRIMARY KEY, user_id TEXT NOT NULL, announced_at INTEGER NOT NULL);
CREATE TABLE ideas (id INTEGER PRIMARY KEY AUTOINCREMENT, author_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', thread_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE idea_votes (idea_id INTEGER NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (idea_id, user_id));
CREATE TABLE hourly_stats (day TEXT NOT NULL, hour INTEGER NOT NULL, people_online INTEGER NOT NULL, voice_people INTEGER NOT NULL, PRIMARY KEY (day, hour));
CREATE TABLE giveaways (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, options TEXT, winners INTEGER, ends_at INTEGER NOT NULL, message_id TEXT, status TEXT NOT NULL DEFAULT 'open', created_by TEXT NOT NULL);
CREATE TABLE giveaway_entries (giveaway_id INTEGER NOT NULL, user_id TEXT NOT NULL, choice TEXT, PRIMARY KEY (giveaway_id, user_id));
CREATE TABLE birthdays (user_id TEXT PRIMARY KEY, day INTEGER NOT NULL, month INTEGER NOT NULL, public INTEGER NOT NULL DEFAULT 0);
CREATE TABLE songs (id INTEGER PRIMARY KEY AUTOINCREMENT, author_id TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, url TEXT, created_at INTEGER NOT NULL);
CREATE TABLE song_votes (song_id INTEGER NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (song_id, user_id));
CREATE TABLE link_clicks (source TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (source, day));
CREATE TABLE showcase (id INTEGER PRIMARY KEY AUTOINCREMENT, author_id TEXT NOT NULL, kind TEXT NOT NULL, r2_key TEXT, url TEXT, caption TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL);
CREATE TABLE welcome_progress (user_id TEXT NOT NULL, step TEXT NOT NULL, done_at INTEGER NOT NULL, PRIMARY KEY (user_id, step));
ALTER TABLE queue_items ADD COLUMN reporter_id TEXT;
ALTER TABLE queue_items ADD COLUMN public_note TEXT;
```

Rules:

- Add indexes only for queries that exist. Migrations are numbered, forward-only, tested against an empty database.
- Retention (confirm with the owner): appeals and reports 90 days after closing, mod_actions 1 year, expired cache entries purged after 24 h, quotes until hidden or the author asks for removal, guest rows 7 days, lfg and giveaway rows 90 days after they close, hourly_stats 8 weeks, showcase rows until removed. Everything tied to a member goes when the member deletes their data. Sessions live until they expire, oauth_states 10 minutes, security_events 90 days, audit_log 1 year. audit_log is append-only for the app.
- Never store: tokens, IP addresses, or message content (except curated quotes and opt-in archives). Rate-limit counters use a hashed IP with a daily salt and expire within 1 hour. Birthdays never store the year.

## 8. Key flows

1. **Login.** Browser calls `/auth/login`. W creates a random state and a PKCE (S256) verifier, stores their hashes and the allow-listed return path in `oauth_states` (single use, 10 minutes), sets the `__Host-oauth` cookie and redirects to Discord with the minimal scopes. Discord returns to `/auth/callback`. W checks the state against the cookie and the stored record, checks the `iss` parameter, deletes the record, exchanges the code with the verifier and the client secret, reads the user and the guild member, then calls Discord's token revocation and discards the tokens. It creates a new session (random 256-bit ID, only its keyed hash is stored in `sessions`), sets `__Host-session`, writes a security event and redirects to the allow-listed same-origin path. Full rules: `SECURITY.md` section 4.
2. **Moderation action.** Client posts with CSRF. W verifies the session, fetches the actor's guild member with the bot token (cache at most 60 s), and requires a role in the configured staff roles. It validates the body (reason 5 to 512 characters, action from an enum, timeout at most 28 days), refuses to act on self, the owner, or equal or higher moderators, calls Discord with the audit-log reason header, inserts a `mod_actions` row, and returns the result.
3. **Form submit.** Client gets a Turnstile token and posts. W validates the schema, verifies Turnstile server-side, checks the per-IP counter, builds an escaped embed with `allowed_mentions` none and Discord length limits, then calls the webhook. On 429 or 5xx it writes to `outbox` for retry. W returns 202 only after the message is delivered or durably stored.
4. **Cached read.** Build the key from route and params. Fresh hit: return it. Otherwise one shared upstream fetch (single-flight), write the cache, return. If upstream fails, serve the expired entry with `stale: true` for up to 24 h. If nothing exists, return 503 UNAVAILABLE with Retry-After.
5. **Interactions.** Verify the Ed25519 signature headers with `DISCORD_PUBLIC_KEY`, 401 on failure. Answer PING with PONG. Route by command name or custom ID. Respond within 3 s or defer and send the follow-up through the interaction webhook.
6. **Guest chat.** See `BARUDAK-WALUH.md` section 4.
7. **Scheduled tick.** See section 9.

## 9. Caching, rate limits, quota budget and scheduler

Rules:

- Read order: shared cache (D1, plus the Cache API on a custom domain), then Discord. Route handlers MUST NOT call Discord directly. They call `discordFetch()`.
- `discordFetch()` adds the bot authorization header and a descriptive User-Agent, honours Retry-After and rate-limit headers, retries at most twice with jitter, never logs secrets, and redacts webhook URLs from logs.
- Concurrent requests for the same key share one upstream call (single-flight).
- Parse and sanitize Markdown at cache-fill time, never on the hot path (the free plan allows about 10 ms of CPU per invocation).
- At most 10 upstream subrequests per invocation.
- Clients poll no faster than every 30 s (the guest chat has its own adaptive schedule) and stop polling while the tab is hidden.

| Resource | Free-tier limit (re-verify, see FACTS.md) | Rule |
|---|---|---|
| Worker requests | 100,000 per day, account-wide | Target at most 60,000. About 3 API calls per page view |
| CPU time | 10 ms per invocation | No heavy parsing on the hot path |
| Subrequests | 50 per run | At most 10 per request, at most 50 per scheduled run |
| Cron triggers | 5 per account | Use one trigger |
| KV | 100,000 reads and 1,000 writes per day | Writes only for rare flags |
| D1 | 5 million rows read and 100,000 rows written per day | Cache refresh at most once a minute per key, at most 20 keys |
| R2 | 10 GB storage | Thumbnails at most 200 KB |
| Discord bot REST | 50 requests per second global | Cache first, back off on 429 |
| Webhook | 5 requests per 2 seconds per webhook | Outbox queue and retry |
| Announcement publish | About 10 per hour per channel (community-reported) | Queue and show remaining quota |

Alerts: log a quota-counter line every hour. When estimated daily usage passes 70 percent, post one warning per day to the staff alert webhook.

**Scheduler.** One trigger `*/5 * * * *` branches by time. Every 5 minutes: raid check and giveaway end check. Every 15 minutes: stats snapshot (hourly_stats). Daily at midnight in the configured time zone: birthdays. Weekly on Sunday at 20:00: the Member of the week tally. Each run does one small job, batches its work and stays inside 10 ms CPU and 50 subrequests. If a job does not fit, split it across runs. Start the snapshot job in release R1 so the Jam ramai chart has data later (it needs at least 7 days).

## 10. Security design

The complete security specification is `SECURITY.md`. This section is a summary.

| Threat | Control |
|---|---|
| Secret leak | Secrets only in the platform secret store. Secret scan in CI and pre-commit. Bundle scan for token patterns. Rotation runbook |
| XSS from Discord text or embeds | Own minimal Discord-markdown parser into an allow-listed tree, rendered with createElement and textContent. No innerHTML with remote data. Strict CSP |
| CSRF | SameSite=Lax cookies, a session-bound CSRF token and an Origin check on every state-changing route |
| Privilege escalation | Roles read from Discord server-side on every privileged call (cache at most 60 s). Never trust IDs or roles sent by the client |
| OAuth abuse | State plus PKCE, exact redirect URI, return-to allow-list |
| Open redirect or SSRF | Redirect and fetch targets come from config allow-lists only. Mirror jobs accept Discord CDN hosts only |
| Webhook and form abuse | Turnstile, per-IP and per-user limits, length limits, no mentions, no webhook URLs in any response |
| Forged interactions | Ed25519 signature check on every request, 401 on failure |
| Spoofed ingest | Shared secret in a header, constant-time compare |
| Data exposure | Opt-in consent for member listings, bots hidden, no message content in logs |
| Unsafe uploads | Type and size limits, re-encoding, metadata stripping, staff approval, R2 only through the Worker |
| Dependency attack | Lockfile, review every new package, avoid versions published in the last 14 days |

Starting CSP (tighten per page, full header set in `SECURITY.md` section 7):

```
default-src 'self'; script-src 'self' https://challenges.cloudflare.com;
style-src 'self'; img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net;
font-src 'self'; connect-src 'self' https://discord.com https://api.lanyard.rest;
frame-src https://challenges.cloudflare.com; frame-ancestors 'none';
form-action 'self'; base-uri 'none'; object-src 'none'; upgrade-insecure-requests
```

Notes: no inline scripts and no inline `style` attributes in production markup. Dynamic values are set from script with the CSS object model or CSS custom properties. Astro may inline small bootstrap scripts for islands: use CSP hashes or external scripts and verify in task T-080. Fonts are self-hosted. The Activity route (L1) needs its own CSP allowing the Discord proxy origin. Add the Spotify and YouTube embed hosts only when BW-26 ships (verify the exact hosts first). Verify the WidgetBot embed host before enabling E1.

Markdown renderer: bold, italic, underline, strikethrough, inline code, code blocks, block quotes, links (http and https only, rel noopener noreferrer), custom emoji as images with alt text, mentions as plain names, spoilers as click-to-reveal. Everything else is escaped. The server never fetches link previews.

Consent scopes: `roster`, `connections`, `quote-author`, plus the dashboard switches (name in guest chat, messages in Intip obrolan, song and game, booster, Live badge, birthday public). Delete-on-request removes consents and appeals and anonymizes authored quotes.

## 11. UI/UX design system

**Principles.** Conventional community website, fresh and warm, content first, mobile first, accessible by default. Real interactivity and tasteful motion.

### 11.1 Tokens (Dark Red, fixed)

| Token | Value | Use |
|---|---|---|
| --bg | #1C0809 | Page background |
| --alt | #240C0E | Alternate sections |
| --card | #301216 | Cards, chips, inputs |
| --tx | #FFEFE8 | Main text |
| --mu | #D2AEA8 | Secondary text |
| --ln | #4A1D22 | Lines and borders |
| --rd | #C81E27 | Red fill (buttons, red sections). White text sits on it |
| --rt | #FF5A61 | Red text, icons, outlines, focus ring |
| --dp | #E03640 | Hover for red fill |
| --tn | #4A1A20 | Tint for bubbles and chips |
| --tt | #FFC2C6 | Text on tint |
| --bd | #0E0304 | Dark band (Live section, footer) |
| --b2 | #25090C | Cards on the band |
| --bt | #FFEFE8 | Text on the band |
| --bm | #D2AEA8 | Muted text on the band |
| --cb | #3F1A1F | Neutral tag background |
| --tr | #5B2A30 | Switch track when off |
| --gb, --gt | #123D26, #9BE8B8 | Success tag background and text |

Fixed extras: green dot `#1F9D55`, banner outline `#000`, profile colours `#D7252C`, `#17110F`, `#F2A900`, `#1F9D55` (member card text is dark on the last two).

Contrast: white on --rd about 5.7:1, --rt on --bg about 6.3:1, --tx on --bg above 14:1, --mu on --card about 8.5:1. Small white text goes only on --rd. Never use --rt as a fill behind small white text.

### 11.2 Type, shape, layout

- **Type.** Bricolage Grotesque 600 to 800 for headings (tight tracking -0.02em), DM Sans 400 to 700 for body. Sizes: hero 88 px, section titles 56 px, card titles 26 to 30 px, body 16 to 20 px. No monospace for UI text. Self-host WOFF2 Latin subsets (required by the CSP), and record licenses.
- **Shape.** Radius 24 px for cards, 99 px for buttons and chips, 14 px for inputs. Soft shadows. Cards lift 4 px on hover, buttons 2 px.
- **Layout.** Container up to 1200 px with 32 px padding. Hero in two columns: text left, two slightly tilted cards over a red circle on the right. Sections alternate --bg and --alt. Live and the footer sit on the --bd band. Join is a full-width --rd section. A red scrolling banner (NONGKRONG • MABAR • MUSIK • GAME) with a 3 px black outline sits between hero and Isi server. Mobile first: every row wraps and every section stacks at 360 px.
- **Sitemap.** `/` (home with the sections below), `/dashboard` (role-based), `/privacy`, `/404`, `/join` and `/join/:source` (redirects), English under `/en`.
- **Home sections in order:** navigation, hero, banner, Isi server, Live, Tanya, Seru-seruan bareng (Komunitas), Event, Tim (with booster wall), FAQ, Join (with short links), footer.

### 11.3 Components and states

StatusPanel, VoiceChannelList, MiniAvatarStack, MemberRow, InviteChip, FeedCard, QuoteCard, EventCard, RoleBadge, FormField, ConfirmDialog, Skeleton, EmptyState, ErrorState, StaleNotice, chips and tabs, switches, accordion, chat bubbles, progress bar, status tags, bar chart, member card. Every data component MUST implement loading (skeleton), empty, error with retry, and a stale notice. No spinner-only states.

### 11.4 Interactions (all shown in the preview)

Category chips filter the cards. Live tabs (Voice, Game, Event, Jam ramai). Tanya: send a message, quick-question chips, a labelled sample reply with a typing bubble, and the Intip obrolan tab. Komunitas tabs (Mabar, Saran, Member of the week, Giveaway dan poll, Playlist, Showcase) with join, support and vote buttons. Ikut toggles to Terdaftar. FAQ accordion. Salin copies the invite. Dashboard: role switcher (demo only), privacy switches, profile colour picker, queue status that advances on click, approve and reject buttons, delete and mute buttons, the Tutup chat tamu switch, a homepage headline editor with live preview, giveaway and poll creator.

### 11.5 Avoid

Neon or glow effects, scanlines, HUD frames, terminal-style monospace, glass and gradient washes, 3D, parallax, cursor trails, emoji as icons, roleplay wording, light theme.

### 11.6 Accessibility

Real buttons and links. Every input has a label. Touch targets at least 44 px. Focus ring 2 px in --rt. Status is never shown by colour alone. Switches use role switch with aria-checked. Accordion buttons set aria-expanded. Blurred bubbles are hidden from screen readers and replaced by a text summary. Decorative avatars have empty alt. The reduced-motion setting is respected.

### 11.7 Internationalization

Message catalogs `id.json` and `en.json`, key-based lookup, plurals with `Intl.PluralRules`, dates and numbers with `Intl`. Locale from the path (`/en` prefix) with Indonesian as default. Discord content is never auto-translated. All copy is in `CONTENT.md`.

## 12. Motion system

One coordinated entrance, consistent scroll reveals and clear feedback on every interaction. Motion explains what changed. It is not decoration.

| Moment | Behaviour |
|---|---|
| Page load (hero) | Badge, headline words, pitch, buttons and status fade up in sequence. The word nongkrong gets an underline that draws in. The two hero cards rise in, then float gently (about 10 px over 7 to 8 s). The red circle breathes (5 percent scale) |
| Scroll reveal | Section headings, intro text, cards and grids fade up as they enter the screen. Grid children stagger 70 ms apart. Each element reveals once |
| Tab and filter changes | The new content slides up and fades in (about 450 ms). Applies to Live, Isi server, Komunitas and the chat tabs |
| Chat | New messages pop in. The preview shows a three-dot typing bubble before its labelled sample reply (preview only: production never fakes typing) |
| Live signals | The online dot pings. Occupied voice rooms show equalizer bars. The Jam ramai bars grow from the bottom with a stagger |
| Buttons, cards, links | Buttons lift 2 px and cards 4 px on hover, and both shrink to 97 percent when pressed. A card arrow slides in. The primary arrow nudges right. Nav links underline from the left. Ikut, Salin and vote buttons pop once when they change state |
| FAQ | The answer expands smoothly and the plus turns into a cross |
| Marquee | Scrolls continuously, pauses on hover |
| Dashboard | Cards rise in with a stagger. Switches have a springy knob. Status tags pop when they change. The quota meter fills on load. Chart bars grow. The raid banner drops in. Privacy changes show a Tersimpan note. The checklist has a progress bar. The member card colour fades when the profile colour changes |

Implementation rules:

- Animate only transform, opacity, translate, scale and grid-template-rows (plus the quota meter fill and the checklist bar width).
- Hover lift uses the individual `translate` property and press uses `scale`, so they compose with reveal transforms.
- CSS only, plus one IntersectionObserver for scroll reveals (about 15 lines, no animation library, no scroll listeners). Hidden start states apply only after that script has run (a `rvon` class on body), so all content is visible without JavaScript. A fallback timer reveals anything already on screen.
- Never put a reveal class on an element created later (tab content, list items). Those use the swap animation, which restarts by switching between two identical keyframe names (`sa` and `sb`) on every tab change.
- Durations 200 to 900 ms. Entrances use cubic-bezier(.2,.8,.2,1). Toggles and pops use a small overshoot.
- Idle loops are limited to the hero cards, the red circle, the online dot, the equalizer bars and the marquee.
- Forbidden: parallax, scroll hijacking, cursor trails, full-screen transitions, anything flashing more than 3 times per second.
- Reduced motion: every animation and transition is off and everything shows in its final state.
- Acceptance: with reduced motion nothing moves and the page is complete. With JavaScript off all content is visible. Animations cause no layout shift. The performance budgets still pass.

## 13. Degradation matrix

| Failure | What the visitor sees | Technical behaviour |
|---|---|---|
| Discord API 5xx or 429 | Last known data with updated X ago | Serve stale up to 24 h, set stale true |
| Widget disabled or 403 | Voice panel hidden, invite still shown | Live renders the invite-only state |
| Message Content intent off | Neutral placeholder in feeds | Health reports missing_intent, staff-only warning |
| D1 unavailable | Static pages and snapshot data | Fall back to the build-time snapshot |
| Turnstile unreachable | Form asks to retry later | Never post without verification |
| Webhook invalid (401 or 404) | Temporary error on the form | Mark the key unhealthy, alert staff through another key |
| Free quota exhausted | Static pages and snapshot data keep working | API returns 503 with Retry-After, UI reads snapshot.json |
| Lanyard or detectable list down | No songs or icons | Hide the song line, show the fallback glyph |

Snapshot: CI fetches the public `/api/status` and `/api/feed/*` endpoints (no secrets) on deploy and daily, and stores the result as `public/snapshot.json`, the last-resort data source. In every degraded state the site shows real cached data marked as outdated, or an honest unavailable or empty state. It never shows invented data (rule R15).

## 14. Testing strategy

| Level | Tool | Scope |
|---|---|---|
| Unit | Vitest | Schemas, sanitizer, cache wrapper, rate limiter, config validator, scheduler branching |
| Integration | Vitest Workers pool and msw | Each route with mocked Discord and an in-memory D1 |
| Contract | Vitest and fixtures | Zod schemas against synthetic fixtures shaped like real Discord responses |
| End to end | Playwright | Home with mocked API, guest chat, form submit, login stub, dashboards per role, reduced motion |
| Accessibility | axe in Playwright | Zero serious or critical violations per page |
| Security | Scripts and CI | Negative auth tests, CSRF and Origin tests, IDOR tests, CSP and headers present, secret scan of diff, history and dist, dependency audit, ZAP baseline on the preview, no-demo scan |
| Performance | Lighthouse CI | Budgets from PRD.md section 8 |

Test data is synthetic only. Never use real tokens, real user IDs or real message content.

## 15. Design preview (reference)

The approved visual source is an interactive design preview (owner access): https://claude.ai/artifact/7UeLGeRSvM1JaWzThvxv1G.

- **Artboard A, Hangat dan ramah (approved):** the full home page in Dark Red with every section and interaction above, plus the motion system.
- **Dashboard artboard (approved):** Member, Staff and Owner views with a demo role switcher.
- **Rejected alternatives (kept for reference only):** B Editorial (Fraunces serif on paper #F6F1E9, red #C8102E, three-column layout), C Bento (Plus Jakarta Sans, modular tiles), D Pop (thick outlines, hard shadows, stickers, marquee).
- Preview limits: desktop only, all names and numbers are sample data.
- The preview is a visual reference only. Nothing in it is code to copy (`PRODUCTION.md` section 2).

## 16. Assets plan

- Logo mark: a simple waluh (pumpkin) shape in SVG. The preview draws a placeholder.
- An Open Graph image for sharing. Staff photos and bios only with each person's written consent.
- No video, no audio, no illustration beyond the logo. Fonts self-hosted as WOFF2 subsets. Record the source and license of every asset in `docs/ASSETS.md`.
- Until real assets exist use clearly labelled placeholders. Never use copyrighted images, audio, code or text.
