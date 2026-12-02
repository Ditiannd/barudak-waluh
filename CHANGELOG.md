# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Changed
- Set Wrangler Worker name to `barudak-waluh` and add `"previews": {}` in `wrangler.jsonc` for Cloudflare Workers Builds preview deployments.

### Fixed
- Harden `packages/shared/src/config.ts` validation: catch embedded bracket placeholders, restrict `WEBHOOK_*` values to official Discord webhook URLs, and reject `http://localhost` `site.url` in `production`.
- Count Astro `<astro-island>` (`component-url`, `renderer-url`), `<link rel="modulepreload">`, and dynamic `import()` chunks in `scripts/bundle-budget.mjs`, and harden directory boundary checks.
- Rename `.github/CODEOWNER` to `.github/CODEOWNERS` so GitHub enforces code owner review on protected paths (`H-33`, `H-50`).

### Security
- Override transitive `ws` dependency to patched `8.23.0` (`GHSA-37g9-w4hg-h9qr`) via `pnpm-workspace.yaml`.

### Added
- **T-020:** Game icons (`B1`) and opt-in Lanyard Spotify presence (`B2`) in `packages/shared/src/presence.ts` and `apps/web/src/lib/presence-client.ts` (24 h in-memory detectable applications cache, manual override priority, SVG gamepad fallback glyph, 20 s visibility-aware Lanyard polling with zero calls when empty), integrated into `StatusPanel.tsx` with reduced-motion-safe equalizer bars and unit tests.
- **T-014:** Playwright + `@axe-core/playwright` WCAG 2.2 AA accessibility E2E suite (`playwright.config.ts`, `scripts/serve-dist.mjs`, `tests/e2e/a11y.spec.ts`, `N7`) testing `/` and `/tokens` at `1440 px` and `360 px` plus keyboard skip-link navigation and `prefers-reduced-motion: reduce`, localized skip-to-main-content link in `BaseLayout.astro`, and `pnpm e2e` gate in `.github/workflows/ci.yml`.
- **T-013:** Indonesian (`id`, default) and English (`en`) i18n framework (`apps/web/src/i18n/id.json`, `en.json`, `index.ts`, `N4`), custom ESLint rule `barudak-i18n/no-hardcoded-strings` (`scripts/eslint-plugin-i18n.mjs`) blocking hard-coded UI strings and translatable attributes, migration of `index.astro`, `tokens.astro`, and `StatusPanel.tsx` to `createTranslator()`, and unit tests for catalog parity and lint enforcement.
- **T-010:** Forms relay Worker route (`POST /api/forms/:type`, `F1`) supporting `contact`, `ticket`, `bug`, `suggestion`, and `staff-application` with same-origin + `Sec-Fetch-Site` check, 16 KB body limit, strict Zod schemas + NFKC/bidi/mention sanitization (`packages/shared/src/forms.ts`), hashed-IP atomic D1 rate limiter (`migrations/0002_rate_limits.sql`, `apps/api/src/lib/rate-limit.ts`), server-side Cloudflare Turnstile verification (`apps/api/src/lib/turnstile.ts`), `postDiscordWebhook()` via `discordFetch()` (`R7`/`R8`), D1 `outbox` queueing + `flushOutbox()` retry, and unit + D1 integration security tests.
- **T-008:** Invite stats Worker route (`GET /api/status`, `A3`) in `apps/api/src/routes/status.ts` backed by `discordFetch` + shared D1 cache (60 s TTL, 24 h stale fallback), Zod invite/status schemas and safe CDN asset URL builder in `packages/shared/src/status.ts`, `humans = max(0, members - botCount)` count calculation, `modules.live` feature-flag gating, and unit + D1 integration tests.
- **T-007:** Live status panel Preact island (`apps/web/src/islands/StatusPanel.tsx`, `A1`), Zod-validated Discord guild widget transformer with bot filtering and snowflake ordering (`packages/shared/src/widget.ts`), Dark Red panel styles (`apps/web/src/styles/status-panel.css`), 60 s visibility-aware polling with loading/empty/stale/unavailable states, and unit tests (`tests/unit/widget.test.ts`).
- **T-006:** Strict CSP and security headers middleware (`apps/api/src/middleware/security-headers.ts`) plus matching static asset headers (`apps/web/public/_headers`), redacting structured JSON logger (`apps/api/src/lib/logger.ts`), centralized `AppError` / `onError` `ApiError` envelope mapper (`apps/api/src/lib/errors.ts`), cached Worker-wide config/env fail-closed gate (`F-04`), and `/tokens` `noindex` + production `404` guard (`F-03`).
- **T-005:** Centralized `discordFetch()` REST client (`apps/api/src/discord/client.ts`) with Bot auth, `DiscordBot` User-Agent, default `allowed_mentions` none (`R7`), 5 s timeout, 10-subrequest budget, HTTP 429 / 5xx retry with bounded jitter, and secret/webhook redaction; shared D1 cache (`apps/api/src/cache/d1-cache.ts`) with single-flight deduplication, 24 h stale-while-error fallback, and retention purge; base D1 schema migration (`migrations/0001_init.sql`); unit and Workers-pool D1 integration tests.
- **T-004:** Fixed Dark Red CSS design tokens (`apps/web/src/styles/tokens.css`), self-hosted WOFF2 Latin font subsets (`Bricolage Grotesque` and `DM Sans` in `apps/web/public/fonts/` with `docs/ASSETS.md`), accessible base styles, `/tokens` reference page, strict external stylesheet build (`build.inlineStylesheets: 'never'`), and WCAG 2.2 AA contrast unit tests.
- **T-003:** Strict Zod configuration schema and module/environment validator in `packages/shared/src/config.ts` (`N1`), Barudak Waluh `hub.config.ts` and `hub.config.example.ts`, build-time validation in `apps/web/astro.config.mjs`, Worker `/api/*` startup boundary validation in `apps/api/src/index.ts`, and unit/integration tests.
- Install and review 11 allow-listed agent skills in `.agents/skills/` with `.claude/skills` symlinked and `skills-lock.json` pinned (`docs/SKILLS.md`, `H-41`).
- **T-002:** GitHub Actions CI workflow (`.github/workflows/ci.yml`) with full-SHA pinned actions, least-privilege `contents: read` permissions, `pnpm verify`, `pnpm audit --audit-level high`, 60 KB gzip per-page JS bundle budget checker (`scripts/bundle-budget.mjs`), and non-fork PR preview upload via `wrangler versions upload --preview-alias`.
- **T-001:** Monorepo scaffold (`apps/web` Astro static + Preact, `apps/api` Hono Worker with static assets, `packages/shared` Zod contracts), strict TypeScript config, ESLint, Prettier, Vitest unit + Cloudflare Worker integration tests, secret scan script, and workspace commands (`pnpm dev`, `pnpm verify`, `pnpm test`, `pnpm e2e`, `pnpm build`, `pnpm db:migrate:local`, `pnpm db:migrate:remote`, `pnpm deploy:preview`).
- Confirmed ADR-1 (single Cloudflare Worker with static assets) and ADR-3 (Astro static-first with Preact islands) in `docs/DECISIONS.md`, and re-verified Cloudflare/Astro limits in `docs/FACTS.md`.
