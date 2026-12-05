# Decisions, rejected directions, history and open questions

## 1. Architecture decisions (ADR)

Status: **decided**, **proposed** (recommended, awaiting owner confirmation), **superseded**.

| ADR | Decision | Status | Reason | Alternative |
|---|---|---|---|---|
| 1 | Host the site and API as one Cloudflare Worker with static assets | decided | Free, same origin (no CORS), and Cloudflare recommends Workers with static assets for new projects over Pages. Confirmed by owner 2026-12-01 | Netlify for static plus a separate Worker (then D1 is the cache). Original choice was Cloudflare Pages with Pages Functions (superseded) |
| 2 | TypeScript strict everywhere | decided | Safer agent edits, shared types | none |
| 3 | Astro (static-first) with small Preact islands | decided | Pages are mostly static, so SEO and speed are best and almost no CPU is spent per request on the 10 ms free plan. Islands cover the interactive parts. Confirmed by owner 2026-12-01 | Vite with vanilla custom elements (original, superseded), Next.js via OpenNext (heavier, community adapter), SvelteKit or Nuxt (server rendering uses the CPU budget) |
| 4 | Hono router and Zod validation | decided | Tiny, runs on Workers, typed | itty-router |
| 5 | Storage split: D1 (data and shared cache), R2 (media), KV (rare flags), Cache API only on a custom domain | decided | Matches free-tier read and write limits. The Cache API does nothing on workers.dev | Durable Objects |
| 6 | OAuth2 authorization code with PKCE (S256), opaque server-side sessions stored hashed in D1, roles re-checked server-side | decided (revised) | Sessions can be revoked at once, a database leak gives no usable session, roles never trusted from the client. Replaces the earlier stateless signed-cookie idea | Stateless signed or encrypted cookies, JWT sessions (rejected: cannot be revoked) |
| 7 | Bot over HTTP interactions first, gateway only for K1 | decided | No always-on server needed | discord.js gateway bot |
| 8 | Vitest (Workers pool), msw, Playwright, axe | decided | Standard and scriptable | Jest |
| 9 | GitHub Actions for CI | decided | Free for small projects | Cloudflare Git integration only |
| 10 | Cloudflare Turnstile for abuse control | decided | Free and privacy-friendly (verify, see FACTS.md) | hCaptcha |
| 11 | Dashboards are a separate route group (`/dashboard`) with their own bundle | decided | No home-page code in dashboards | none |
| 12 | No animation library. CSS plus one IntersectionObserver | decided | Keeps the bundle small and the motion consistent | GSAP (was allowed in the abandoned cinematic concept) |
| 13 | Fixed Dark Red palette. No light theme, no theme switcher | decided | Owner choice after comparing four palettes | System light and dark |
| 14 | One cron trigger with time branching | decided | Free plan allows 5 triggers, 10 ms CPU and 50 subrequests per run | One trigger per job |
| 15 | Guest chat is a public Discord channel mirrored to the site: guests write through a webhook, the site reads the channel through the bot | decided | Members reply in Discord with no new tool. Moderation uses Discord tools | A separate chat service (WidgetBot paid tiers) |
| 16 | The site is production from the first release: no demo code, sample data, placeholders or prototype structure. A CI no-demo guard enforces it | decided | Owner requirement: the website is public and ready to use | A demo build first (rejected) |
| 17 | Security baseline in `SECURITY.md` is mandatory: strict CSP with no inline script or style, `__Host-` cookies, CSRF token plus Origin check, rate limits, kill switches | decided | Owner requirement: no key exposure, no cracked login | Weaker headers for convenience (rejected) |
| 18 | `apps/web` holds no secrets. Secret scanning at four points (pre-commit, CI diff, weekly history, built output) | decided | Static bundles are public | Trusting reviews alone |
| 19 | When the moderation module is enabled, split the bot into a read-only web bot and a moderation bot | proposed | Limits the blast radius of a leaked token | One bot with all permissions |
| 20 | Fonts are self-hosted | decided | Strict CSP, privacy, one less third-party request | Google Fonts |
| 21 | Agent tooling: Antigravity or Gemini CLI first, then Codex and Claude Code. `AGENTS.md` is the single rules source (`CLAUDE.md` imports it, `GEMINI.md` points to it) and `.agents/skills/` the single skills source (`.claude/skills` is a symlink). Skills are limited to the allow-list in `docs/SKILLS.md`. Agents may install allow-listed skills under a review procedure | proposed | One repo works in all three tools, so switching costs nothing. Skills stay below the project rules and are reviewed as supply chain | Separate rule files per tool (drift), a full lifecycle pack plus a second one (ambiguous routing), installing every added pack (token cost, name collisions, network-calling scripts) |
| 22 | Repository management: trunk-based flow, protected `main`, short-lived branches, Conventional Commits, one task per PR, squash merge and linear history. Agents commit, push their own branches and open PRs; only the owner merges, tags and releases. Rules in `docs/GIT.md` | decided | Every change is traceable, reviewed and reversible. Limits what a compromised agent or skill can do. Confirmed by owner 2026-12-01 | Agents merging their own PRs (rejected, R14), long-lived release branches, committing straight to `main` |
| 23 | Initial production origin (H-37 / `PRODUCTION.md` §9 #6): launch on the free Cloudflare Workers domain `https://barudak-waluh.langittcerah-tn.workers.dev` | decided | Stays strictly inside free tiers ($0/month) with HTTPS, same-origin Worker + static assets, and D1 (`barudak-waluh-db`) serving as the shared cache because Cloudflare's Cache API is inactive on `*.workers.dev`. `barudakwaluh.dpdns.org` is not currently an active Cloudflare zone; can migrate to a custom domain later by updating `hub.config.ts`, `wrangler.jsonc`, and Discord OAuth/Interactions URLs. Confirmed 2026-12-05 | Active custom domain zone (`barudakwaluh.dpdns.org` or purchased domain — deferred as optional future upgrade for Cache API and HSTS preloading) |

## 2. Rejected directions (do not reintroduce)

| Direction | Why it was rejected |
|---|---|
| School metaphor (gate, hallway, canteen, classroom) | Owner asked to remove the school concept |
| Rumah Waluh house metaphor (porch, knock gate, living room, CCTV room, window, floor plan, residents) and its dashboard names (Kamar Saya, Pos Jaga, Menara Kendali, Ruang Mesin) | Owner wanted a usual server website, not a themed roleplay site |
| Cinematic scrollytelling with a quality selector, sound, GSAP, 3D (inspired by Ocean School, The Goonies, a Ceros documentary, Hi Fly, Blacknegative, Deadwater) | Dropped with the house concept. Owner dislikes a futuristic feel |
| Futuristic styling (neon, scanlines, monospace terminal look, HUD) | Owner dislikes it |
| System light and dark theme, theme toggle, and the four-palette preview picker (Merah Segar, Merah Gelap, Hitam Putih, Oranye Waluh) | Owner fixed Merah Gelap (Dark Red) |
| Design B Editorial, C Bento, D Pop | Not chosen. Kept in the preview for reference only |
| Outlined (hollow) banner text and a cream banner outline | Owner clarified: keep the text plain and the banner outline black |
| MEE6 leaderboard API | Unofficial, and the server uses Arcane |
| Levels, XP and activity leaderboards on the site | Leveling bots hold those. They would need an always-on bot |
| Demo mode, sample-data fallback, placeholder content in production | Owner requires a public, ready-to-use site |
| Stateless, client-side or JWT sessions | They cannot be revoked and expose more on a leak |
| Google Fonts, inline scripts and inline style attributes | They force a weak CSP |

## 3. Project history

1. The owner asked for a custom red and black version of Discord's server widget. It became `index.html` (see `WIDGET.md`) and was refined: custom invite link and copy chip, server icon and description from the invite lookup, hiding the 13 server bots, voice channels in Discord's order, mini avatars of people in voice, game logos, optional song lines through Lanyard, and a theme that follows the visitor's system setting. The owner deployed it to Netlify.
2. Research on everything Discord can integrate into a website (widget, OAuth2, webhooks, announcements, events, AutoMod, Activities, Linked Roles, interactions, Lanyard, WidgetBot and more) produced the base feature catalog (`PRD.md` section 6).
3. A specification pack in English for AI agents was written: PRD, design, agent rules, workflow.
4. Concept exploration (school metaphor, house metaphor, cinematic references) was rejected in favour of a usual community website that is fresh, interactive and not futuristic.
5. An interactive design preview was built (home page and three role dashboards). Four colour palettes were compared and Dark Red was fixed. Three alternative layouts were shown and not chosen. The banner got a black outline.
6. Fifteen round-2 features were added (mabar finder, member of the week, suggestions, best time to join, giveaways and polls, birthdays, playlist, Live badge, short links, member card, booster wall, showcase, welcome flow, raid alert, report status) and a release order R1 to R5 was set.
7. A stack recommendation was made after checking Cloudflare's guidance: Astro with Preact islands and Hono on a Worker.
8. A motion system was added to make the site more animated and interactive.
9. These repository documents were generated from all of the above.
10. The owner stated that the site will be public and ready to use, with no demo code or restrictions, and with strong security (no exposed keys, no weak login). `SECURITY.md` and `PRODUCTION.md` were added, sessions became server-side, and a no-demo guard was specified.

## 4. How to change a decision

Add a row or an entry here with the date, context, decision and consequences. Never silently swap a stack choice. If a rejected direction should return, move it out of section 2 with a reason.

## 5. Open questions (the agent MUST ask before the work that depends on them)

1. (Stack confirmed 2026-12-01: ADR-1 Cloudflare Worker with static assets, ADR-3 Astro + Preact islands; H-37 decided 2026-12-05: launch initially on `https://barudak-waluh.langittcerah-tn.workers.dev` per ADR-23, with D1 as shared cache and option to migrate to a custom domain later.)
2. Which time zone, and does the week start on Monday? (Default Asia/Jakarta, Monday.)
3. What should the two forum channels (mabar and ideas) be called?
4. What name and colour should the Member of the Week role have?
5. Do you accept giving the bot Manage Server for the lockdown option, or should that action stay manual?
6. Should the site's welcome auto-role stay off so the Discortics bot keeps verifying newcomers?
7. Is the guest chat channel readable by everyone on Discord? (Assumed yes, so the public display is transparent.)
8. Tone of the Indonesian copy: casual (lo and gue), friendly (aku and kamu) or neutral?
9. Which real events and which arcade game ship first?
10. Who makes the logo and supplies team photos and bios (with consent)?
11. Retention periods for appeals, reports and quotes (defaults in `DESIGN.md` section 7).
12. Languages beyond Indonesian and English?
13. Which staff may ban (default none) and who approves announcements?
14. Should the rejected alternatives (B, C, D) be removed from the design preview?
15. Which Spotify or YouTube playlist to embed, and what booster perks text?
16. Which modules go live first? (Default: the release order in `WORKFLOW.md`.)
17. Keep the standalone widget page as a fallback route (for example `/widget`) after R1?
18. (Decided) Fonts are self-hosted, required by the strict CSP.
19. (Decided 2026-12-05 — H-37 / ADR-23) Launch initially on the free Cloudflare Workers origin `https://barudak-waluh.langittcerah-tn.workers.dev` (`barudakwaluh.dpdns.org` is not an active Cloudflare zone), relying on D1 (`cache_entries`) for shared caching since Cloudflare's Cache API is inactive on `*.workers.dev`, with the option to migrate to a custom domain later.
20. Which monitored email goes into `security.txt` and the privacy policy for access and deletion requests?
21. Who reviews and approves the privacy policy, terms and cookie information before launch?
22. Which backup approach for D1 (point-in-time restore if the plan offers it, plus a private export)?
23. Split the bot in two now, or when the moderation module ships (R3)?
24. Policy: is two-factor authentication mandatory for every Staff and Owner Discord account? (Recommended: yes.)
