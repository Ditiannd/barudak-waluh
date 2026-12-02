# Researched facts and where to re-check them

Researched in November 2026. Confidence: **Official** (Discord or platform documentation), **Community** (user reports), **Third-party** (guides or trackers), **Unverified** (assumed, must be checked). The agent MUST re-check a row before relying on it and update the date. Rule R11 applies to anything not listed here.

| # | Fact | Confidence | Re-check at |
|---|---|---|---|
| 1 | Without the Message Content intent, message content, embeds, attachments, components and polls arrive empty, in both Gateway events and REST responses. Exceptions: the app's own messages, DMs, and messages that mention the app. Small apps can enable it in the Developer Portal. Approval thresholds for larger apps: check the docs | Official | docs.discord.com/developers/gateway/you-might-not-need-a-privileged-intent |
| 2 | A webhook URL carries its own token and has no other authentication. Limits: 5 requests per 2 seconds per webhook, embeds up to 6,000 characters in total. The thread name option creates a forum post | Official | Discord Developer Docs, Webhook resource |
| 3 | The invite lookup with counts returns approximate member and online counts. Passing a scheduled event ID returns that event. The response includes guild icon, banner, description and boost data. It worked cross-origin from a browser for this server | Official and observed | Discord Developer Docs, Invite resource |
| 4 | The guild widget JSON is public and lists name, invite, voice channels and online members (name, status, avatar, game name). It has no roles, icon or description. Voice channels appear only when the Everyone role can join them (locked temporary rooms are hidden) | Official and Community | Discord Developer Docs, Guild widget |
| 5 | The widget image endpoint supports five styles: shield and banner1 to banner4 | Official | Discord Developer Docs, Guild widget image |
| 6 | OAuth2 scopes include identify, email, guilds, guilds.members.read, guilds.join, connections, role_connections.write, webhook.incoming and applications.commands | Official | Discord Developer Docs, OAuth2 |
| 7 | Linked Roles need the role_connections.write scope and allow at most 5 metadata records per application | Official | Discord Developer Docs, Application Role Connection Metadata |
| 8 | Slash commands and buttons can run through an HTTP interactions endpoint with Ed25519 signature verification, without a gateway connection. Discord publishes a Cloudflare Workers sample | Official | github.com/discord/cloudflare-sample-app |
| 9 | Activities run your web app in an iframe inside Discord through a proxy domain. The Embedded App SDK provides identity and participants, not game networking | Official | Discord Developer Docs, Embedded App SDK |
| 10 | The AutoMod API lists, creates, modifies and deletes rules and needs Manage Guild. Timeout actions need Moderate Members | Official | Discord Developer Docs, Auto Moderation |
| 11 | Real-time events (messages, member joins, reactions, voice state) need a Gateway connection, which needs an always-on process | Official | Discord Developer Docs, Gateway |
| 12 | Bots are limited to about 50 requests per second globally, plus per-route buckets | Official | Discord Developer Docs, Rate limits |
| 13 | Publishing a message in an announcement channel is possible through the crosspost endpoint. About 10 publishes per hour per channel is reported | Community | Discord Developer Docs, Channel and Message resources |
| 14 | Discord attachment URLs are not permanent. Mirror media you need to keep | Third-party | Tool documentation such as DiscordChatExporter |
| 15 | The public detectable-applications list (game names and icons) is not part of the documented API and may change | Unverified | Test before use, keep the manual override map |
| 16 | Lanyard offers REST and WebSocket presence (including Spotify) and a key-value store. People must join its Discord server unless you self-host with your own bot | Official project docs | github.com/Phineas/lanyard |
| 17 | WidgetBot free tier: basic chat with a 30-message history. Paid tiers start around 19.99 USD per month. Guests can post through a webhook. The embed host name is not yet confirmed | Official site | widgetbot.io/llms.txt |
| 18 | DiscordChatExporter is open source (MIT) and exports to HTML, JSON, CSV and text. Use a bot token, never a personal account token | Official project docs | github.com/Tyrrrz/DiscordChatExporter |
| 19 | Cloudflare Workers free plan: 100,000 requests per day (UTC+0 reset, account-wide) and 10 ms CPU per invocation (verified 1 Dec 2026). A limit of 50 subrequests per request is reported | Official and Third-party | developers.cloudflare.com/workers/platform/limits |
| 20 | KV free tier: 100,000 reads and 1,000 writes per day | Official | Cloudflare KV pricing docs |
| 21 | D1 free tier: about 5 million rows read and 100,000 rows written per day, 5 GB storage. R2 free tier: about 10 GB storage | Third-party | Cloudflare D1 and R2 pricing docs |
| 22 | The Cache API works on custom domains and in Pages Functions, including on pages.dev, but not on workers.dev | Official | developers.cloudflare.com/workers/runtime-apis/cache |
| 23 | Netlify free plan is credit-based: 300 credits per month, 15 per production deploy, plus bandwidth and function compute. Sites pause when credits run out | Third-party and Official | netlify.com/pricing |
| 24 | Oracle Cloud Always Free can host a small ARM VM (up to 4 cores and 24 GB reported). Sign-up needs a card, some accounts are rejected, idle instances can be reclaimed | Third-party | Oracle Cloud Free Tier page |
| 25 | Cloudflare Turnstile is free to use | Unverified | Cloudflare Turnstile docs |
| 26 | MEE6 leaderboard access is unofficial. Arcane offers a configurable public leaderboard link | Third-party | Check each bot's own documentation |
| 27 | Cron Triggers on the Workers free plan: 5 per account, 10 ms CPU per run, 50 subrequests per run (re-verified 1 Dec 2026) | Official | developers.cloudflare.com/workers/platform/limits |
| 28 | Cloudflare recommends Workers with static assets (`assets.directory`, `assets.binding`, `assets.run_worker_first`) for new projects over Pages; Astro 6 adapter removed Pages support (re-verified 1 Dec 2026) | Official and Third-party | developers.cloudflare.com and docs.astro.build |
| 29 | Discord has a Poll resource, guild member objects include the boost start date, and changing the verification level (Modify Guild) needs Manage Guild | Unverified | Discord Developer Docs, Poll, Guild Member and Guild resources |
| 30 | GSAP and all its plugins are free under the GreenSock no-charge license (not used in this project: ADR-12) | Official | github.com/greensock/GSAP |
| 31 | Astro hydration may inline small scripts, which affects the CSP | Unverified | Check in TB-001 |
| 32 | Spotify and YouTube embed hosts for the playlist CSP | Unverified | Check before shipping BW-26 |
| 33 | Discord OAuth2: PKCE with S256 is supported, the authorization response includes an `iss` parameter, a token revocation endpoint exists, and the token and revocation endpoints accept form-encoded bodies only | Official | docs.discord.com/developers/topics/oauth2 and discord.com/.well-known/oauth-authorization-server |
| 34 | Astro exposes only `PUBLIC_`-prefixed variables to client code (or `astro:env` `context: 'client', access: 'public'`), secret client variables are not supported, and Vite replaces env values statically at build time (re-verified 1 Dec 2026) | Official | docs.astro.build, Using environment variables |
| 35 | RFC 9700 (OAuth 2.0 Security Best Current Practice, 2025) recommends PKCE for all clients, exact redirect URI matching and avoiding the implicit grant | Official (IETF) | rfc-editor.org/rfc/rfc9700 |
| 36 | RFC 9207 defines the `iss` authorization response parameter as a defence against mix-up attacks | Official (IETF) | rfc-editor.org/rfc/rfc9207 |
| 37 | The `__Host-` cookie prefix requires Secure, Path=/ and no Domain attribute | Official | RFC 6265bis |
| 38 | Cloudflare Worker secrets are encrypted and cannot be read back after being set | Unverified | Cloudflare Workers docs, Secrets |
| 39 | GitHub push protection and secret scanning on private repositories may need a paid plan. gitleaks is an open-source free alternative | Unverified | GitHub docs, gitleaks repository |
| 40 | Cloudflare D1 Time Travel (point-in-time restore): availability and retention on the free plan | Unverified | Cloudflare D1 docs |
| 41 | Discord has a server setting that requires two-factor authentication for moderation actions | Unverified | Server Settings in Discord |
| 42 | Cloudflare provides encryption at rest for D1 and R2 | Unverified | Cloudflare D1 and R2 docs |
| 43 | Cloudflare free-plan edge protections (bot protection, rate limiting rules, managed rules) and their limits | Unverified | Cloudflare dashboard and docs |
| 44 | `wrangler versions upload --preview-alias <alias>` uploads an isolated Cloudflare Worker preview version URL without promoting to production; `cloudflare/wrangler-action@v4.1.3` supports custom `command` and `deployments: write` (verified 1 Dec 2026) | Official | developers.cloudflare.com/workers/wrangler/commands and github.com/cloudflare/wrangler-action |
| 45 | Discord REST rate limits return `X-RateLimit-Remaining`, `X-RateLimit-Reset-After`, `X-RateLimit-Bucket`, `X-RateLimit-Global`, `X-RateLimit-Scope`, and on HTTP 429 a JSON body with `retry_after` (float seconds) and `global` plus `Retry-After`; exceeding 10,000 invalid requests (`401`/`403`/`429`) in 10 minutes triggers a temporary Cloudflare IP ban; `User-Agent` uses `DiscordBot ($url, $versionNumber)` (verified 2 Dec 2026) | Official | discord.com/developers/docs/topics/rate-limits and discord.com/developers/docs/reference#user-agent |
| 46 | Cloudflare `workerd` isolates I/O objects and promises per request; sharing a `fetch()` promise in module-global scope across requests triggers `"Cannot perform I/O on behalf of a different request"` or cross-request promise resolution failures. Single-flight deduplication must be request/instance-scoped while D1 acts as the cross-request shared cache (verified 2 Dec 2026) | Official | developers.cloudflare.com/workers/runtime-apis/request and github.com/cloudflare/workerd |
