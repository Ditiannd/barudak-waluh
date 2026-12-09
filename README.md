# Barudak Waluh Web Hub

Community website for the **Barudak Waluh** Discord server, live at [barudakwaluh.dpdns.org](https://barudakwaluh.dpdns.org).

Built to run entirely on free tiers with a fixed **Dark Red** palette, Indonesian (`id`) default and English (`/en`) secondary copy, strict server-side authorization, and WCAG 2.2 AA accessibility. All server-specific IDs and settings live in [`hub.config.ts`](hub.config.ts) and environment secrets, making the codebase reusable for any Discord community.

## Features

- **Live Server Status** — Real-time voice rooms, active games, scheduled Discord events, busiest hours, and online human count (excluding server bots).
- **Tanya dulu & Intip obrolan** — Visitors can chat directly with `#chat-web` without creating an account (protected by on-demand Cloudflare Turnstile and rate limits) or peek at `#chat-su` with privacy-by-default blurred bubbles unless members opt in.
- **Community Hub** — Mabar (LFG) finder with Discord forum threads and interactive buttons, suggestion board, Member of the Week voting, cryptographic giveaways and polls, community playlist, moderated clips/screenshots showcase, booster wall, and opt-in birthdays (day and month only).
- **Member, Staff & Owner Dashboards (`/dashboard`)** — Discord OAuth2 (PKCE) sign-in with opaque server-side sessions, granular privacy switches, JSON data export and full account data deletion, client-side PNG member card generator, staff moderation and raid lockdown tools, and owner kill switches and website text editor.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | [Astro](https://astro.build) (static-first), [Preact](https://preactjs.com) islands, Dark Red CSS design tokens |
| API & Runtime | [Hono](https://hono.dev) on [Cloudflare Workers](https://workers.cloudflare.com) (Static Assets + Cron Triggers) |
| Data & Storage | Cloudflare D1 (SQLite), Cloudflare R2, Cloudflare Images |
| Security & Validation | [Zod](https://zod.dev), Cloudflare Turnstile, Ed25519 Discord HTTP Interactions, strict SHA-256 CSP |
| Quality & Testing | TypeScript strict, Vitest (Workers pool), Playwright + axe-core, ESLint, Prettier |

## Repository Structure

```text
├── apps/
│   ├── web/            # Astro pages, Preact islands, i18n (id/en), CSS tokens
│   └── api/            # Hono Worker API, OAuth2, Discord client, interactions, cron jobs
├── packages/
│   └── shared/         # Shared Zod schemas, config validator, sanitizers, CSP & headers
├── migrations/         # Cloudflare D1 SQLite migrations
├── tests/              # Unit, Workers-pool integration, and Playwright E2E/a11y tests
├── scripts/            # Build, CSP sync, bundle budget, secret-scan, and migration checks
├── docs/               # Architecture, security, setup, and operational documentation
├── hub.config.ts       # Server configuration (see hub.config.example.ts to adapt)
└── wrangler.jsonc      # Cloudflare Worker bindings and routes
```

## Quick Start

### Prerequisites

- Node.js 22+
- `pnpm` 12+

### Local Development

```bash
# 1. Install dependencies
pnpm install

# 2. Create local environment variables (never commit .dev.vars)
cp .dev.vars.example .dev.vars

# 3. Apply D1 migrations locally
pnpm db:migrate:local

# 4. Start web + Worker API dev servers
pnpm dev
```

### Verification Commands

```bash
pnpm verify     # Lint, typecheck, migration check, unit & integration tests, build, budget & scans
pnpm test       # Vitest unit + Workers-pool integration tests
pnpm e2e        # Playwright E2E and WCAG 2.2 AA axe checks
pnpm build      # Production static build, CSP hash sync, and Worker dry-run
```

## Deploying for Your Own Server

1. Copy [`hub.config.example.ts`](hub.config.example.ts) to `hub.config.ts` and fill in your Discord guild, role, and channel IDs.
2. Follow [`docs/SETUP.md`](docs/SETUP.md) to configure your Discord application, Cloudflare D1/R2/Turnstile resources, and Wrangler secrets.
3. Deploy via Cloudflare Workers (`wrangler deploy` or Cloudflare Workers Builds from `main`).

## Documentation

| Document | Description |
|---|---|
| [`docs/SETUP.md`](docs/SETUP.md) | Discord, Cloudflare, and secret setup guide |
| [`docs/DESIGN.md`](docs/DESIGN.md) | Architecture, API routes, data model, design tokens, and budgets |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Security controls, auth/sessions, headers, and release checklist |
| [`docs/RUNBOOK.md`](docs/RUNBOOK.md) | Incident response, kill switches, and rollback procedures |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history and notable changes |
| [`SECURITY.md`](SECURITY.md) | Vulnerability disclosure policy |
| [`AGENTS.md`](AGENTS.md) | Engineering and workflow rules for contributors and AI agents |

## License

Released under the [MIT License](LICENSE).

*Barudak Waluh Web Hub is an independent community website and is not affiliated with Discord Inc.*
