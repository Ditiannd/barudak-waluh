# Barudak Waluh Web Hub

A free-to-run community website for the **Barudak Waluh** Discord server, built as a reusable Discord-to-web kit called **Discord Web Hub (DWH)**. The first deployment serves one server. Nothing server-specific may be hard-coded: it all lives in `hub.config.ts` and environment secrets.

The owner wants a **conventional community website**: clear sections, a fresh and warm look in a fixed **Dark Red** palette, real interactivity and tasteful animation. It is not a themed or roleplay site, and it avoids a futuristic look.

It is a **public production website** from the first release: no demo code, no sample data, no placeholders, no prototype structure, and a security-first design (`docs/SECURITY.md`, `docs/PRODUCTION.md`).

## Status

| Layer | State |
|---|---|
| Live today | A single-page widget (`index.html`) at https://barudakwaluh.netlify.app showing live server status. See `docs/WIDGET.md` |
| Designed | An interactive design preview (home page and three dashboards) in Dark Red. Owner-only link: https://claude.ai/artifact/7UeLGeRSvM1JaWzThvxv1G |
| Specified | This documentation set, which is the source of truth. (An earlier editable copy at https://claude.ai/artifact/6QxUf78F4NgAJbNv5xenba is no longer maintained.) |
| Not built yet | The full site, the API, the bot interactions, the dashboards |

## Document map

| File | What it holds |
|---|---|
| `AGENTS.md` | Rules every AI agent MUST follow, including the skills rules (section 14) |
| `CLAUDE.md`, `GEMINI.md` | Entry points for Claude Code and Gemini. Both point to `AGENTS.md` |
| `docs/GIT.md` | Branches, commits, PRs, merge and release rules, and what agents may do in Git |
| `.github/PULL_REQUEST_TEMPLATE.md` | The PR template |
| `docs/SKILLS.md` | Skill allow-list and the install runbook the agent follows |
| `skills/` | Vault of skill packs added by hand. Not active until installed by `docs/SKILLS.md` |
| `docs/SECURITY.md` | Security requirements: secrets, Discord login and sessions, headers, abuse controls, supply chain, launch checklist |
| `docs/PRODUCTION.md` | Production readiness: no-demo rules, preview-to-production mapping, legal pages, operations, launch checklist |
| `docs/PRD.md` | Product requirements: goals, personas, every feature with acceptance criteria, NFRs, risks |
| `docs/DESIGN.md` | Architecture, stack, API, data model, security, design system, motion system, testing |
| `docs/BARUDAK-WALUH.md` | Everything specific to this server: facts, pages, guest chat, dashboards, round-2 features, scheduler |
| `docs/CONTENT.md` | All UI copy (Indonesian first, English second) |
| `docs/WORKFLOW.md` | Build order (releases R1 to R5), task lists, agent loop, CI gates, release checklist |
| `docs/DECISIONS.md` | Decisions (ADRs), rejected directions, project history, open questions |
| `docs/FACTS.md` | Researched platform facts with confidence level and where to re-check them |
| `docs/SETUP.md` | Human-only setup steps (Discord, Cloudflare, secrets) |
| `docs/RUNBOOK.md` | Incident procedures |
| `docs/WIDGET.md` | The widget page that is live today |

## Reading order

- **Agent:** `AGENTS.md`, `docs/SECURITY.md`, `docs/PRODUCTION.md`, `docs/BARUDAK-WALUH.md`, `docs/PRD.md`, `docs/DESIGN.md`, `docs/WORKFLOW.md`, then the rest.
- **Precedence when statements conflict:** `AGENTS.md` > `docs/SECURITY.md` > `docs/PRODUCTION.md` > `docs/BARUDAK-WALUH.md` > `docs/PRD.md` > `docs/DESIGN.md` > `docs/WORKFLOW.md` > `docs/FACTS.md`. Record the conflict in `docs/DECISIONS.md`.
- **Human:** `README.md`, `docs/SETUP.md`, `docs/DECISIONS.md` (open questions), then `docs/WORKFLOW.md`.

## Proposed stack (confirm before building)

Astro (static-first) with small Preact islands, a Hono API in the same Cloudflare Worker (static assets plus API routes), Cloudflare D1 (data and shared cache), R2 (media), Turnstile (abuse control), Zod, TypeScript strict, Vitest, msw, Playwright, axe, GitHub Actions. Details and the reasoning are in `docs/DESIGN.md` and `docs/DECISIONS.md`. Status: **recommended, not yet confirmed by the owner.**

## Key decisions at a glance

- Dark Red palette is fixed for the whole site and dashboards. No light theme, no theme switcher.
- Indonesian is the default language, English is secondary.
- The hero feature is the guest chat: visitors can talk to members before joining.
- Everything runs on free tiers. No paid service, no paid dependency.
- Secrets never reach the browser. Every privileged action is authorized on the server.
- Production from day one: nothing demo, sample or placeholder ever ships. A CI guard enforces it.
- Login uses Discord OAuth2 with PKCE and opaque server-side sessions. The web app contains no secrets at all.
- Moderation, privacy and consent come before engagement features.
- Release order: R1 public site, R2 members, R3 team tools and safety, R4 community play, R5 extras.

## Starter prompt for the coding agent

```
You are an AI coding agent building Barudak Waluh Web Hub.
Read AGENTS.md first, then docs/SECURITY.md, docs/PRODUCTION.md, docs/BARUDAK-WALUH.md,
docs/PRD.md, docs/DESIGN.md, docs/WORKFLOW.md and docs/FACTS.md.
This is a public production website: never write demo code, sample data or placeholders,
and follow docs/SECURITY.md for anything that touches auth, sessions, secrets or headers.
Confirm the stack with the owner (docs/DECISIONS.md, ADR-1 and ADR-3) before T-001.
Follow the agent loop in docs/WORKFLOW.md and obey every rule in AGENTS.md.
Start with Release R1. Do one task per PR.
Never ask me for secrets. If a task needs a human-only step, stop and list the
matching items from docs/SETUP.md.
After each task, report: what changed, how you verified it (commands and results),
what is next, and any risks.
Before relying on any Discord or hosting limit, re-check it in docs/FACTS.md.
```
