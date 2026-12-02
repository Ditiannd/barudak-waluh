# Git and repository management

Applies to every agent (Gemini, Codex, Claude Code) and every human. Short rules are in `AGENTS.md` section 9. This file holds the detail. Branch protection and CI are in `SECURITY.md` section 11 and `WORKFLOW.md` section 6.

## 1. Principles

- `main` is always releasable and always protected. It deploys to production after CI (`WORKFLOW.md` section 6), so nothing reaches it without a reviewed PR.
- Trunk-based flow: short-lived branches from `main`, one task per branch, one PR per branch, squash merge, linear history.
- Everything is on GitHub. A change that exists only on a local disk does not count as done.
- History is part of the product: small commits, clear messages, no secrets, no noise.

## 2. Branches

| Pattern | Use | Example |
|---|---|---|
| `feat/<TASK-ID>-slug` | New feature task | `feat/T-014-guest-chat-feed` |
| `fix/<TASK-ID>-slug` | Bug fix | `fix/T-052-session-expiry` |
| `docs/slug` | Documentation only | `docs/update-runbook` |
| `chore/slug` | Tooling, config, skills, dependencies | `chore/skills-install` |
| `ci/slug` | Workflows | `ci/pin-actions` |
| `test/`, `refactor/`, `perf/`, `build/` + `slug` | As named | `perf/trim-home-bundle` |

Rules: lowercase, hyphens, under 50 characters, always cut from the latest `main`. Rebase on `main` before opening the PR for review. Delete the branch after merge (GitHub setting H-48). One branch per task: do not mix tasks.

## 3. Commits

Format: Conventional Commits.

```
<type>(<scope>): <summary in the imperative, lower case, no final period, up to 72 characters>

<body: why the change was made, what it affects. Wrap at 72.>

Refs: T-014
```

- **Types:** `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- **Scope:** the module or area (`guest-chat`, `auth`, `api`, `web`, `skills`, `docs`). Use the feature ID when there is one (`feat(BW-31): ...`).
- **Breaking change:** add `!` after the scope and a `BREAKING CHANGE:` footer with a migration note.
- **Security fix:** `fix(security): ...`. Do not describe an exploit in a public commit before the fix is released (`SECURITY.md` section 16).
- **Cadence:** commit after each green logical step (a failing test written, the code that passes it, a refactor). Push after every commit. Never commit a broken build to `main`. A WIP commit on a branch is fine, because the PR is squashed.
- **Hooks:** the secret-scan and lint hooks (T-081) must pass. Never use `--no-verify`.
- **Identity:** use the Git identity already configured on the machine. An agent never changes global Git config and never invents an author. If no identity is set, stop and ask.
- **What to stage:** files by name. Check `git status` and `git diff --staged` first. Never commit `.dev.vars`, secrets, `dist/`, `node_modules/`, `.wrangler/`, the `skills/` vault, or media over 1 MB.

## 4. Pull requests

1. Push the branch after the first commit and open a **draft** PR: `gh pr create --draft --fill` (or the compare URL if `gh` is unavailable).
2. Title: the Conventional Commit summary of the final squash (`feat(guest-chat): show live member replies`).
3. Body: the template in `.github/PULL_REQUEST_TEMPLATE.md` (`WORKFLOW.md` section 7). Link the task ID.
4. Mark ready for review only when `pnpm verify` passes locally and the Definition of Done in `AGENTS.md` section 11 is met.
5. Fix review comments with new commits (no force-push after review starts). Push each fix.
6. The agent stops here. The owner merges with **Squash and merge** after green CI and the required review for protected paths. The squash message is the PR title plus a short body.
7. After merge: the branch is deleted by GitHub, the task row gets the PR link, and the agent updates its local `main` before starting the next task.

PR size: under about 400 changed lines. A larger task is split into stacked PRs, each mergeable on its own.

## 5. Merging and history

- Squash merge only. Merge commits and rebase merges are disabled in repository settings. History stays linear (`SECURITY.md` section 11).
- No force-push to `main`, ever. On a feature branch, force-push (with lease) is allowed only before review starts and only by the branch author, a human.
- A bad change is undone with a `revert` PR, not by rewriting history.

## 6. Releases and versions

- Semantic versioning (`WORKFLOW.md` section 9). The owner decides each version number.
- `CHANGELOG.md` is updated in every PR under "Unreleased" (Keep a Changelog format).
- A release is a GitHub Release on a `vMAJOR.MINOR.PATCH` tag on `main`, created by the owner after the release checklist (`WORKFLOW.md` section 8). Agents never create tags or releases.
- Hotfix: branch `fix/<ID>-slug` from `main`, same PR rules, same CI. There are no long-lived release branches.

## 7. Repository files

| File | Purpose | Task |
|---|---|---|
| `.github/PULL_REQUEST_TEMPLATE.md` | PR body (included) | now |
| `.github/CODEOWNERS` | Review required for protected paths (`SECURITY.md` section 11). Needs the real GitHub handle of the owner | T-083, H-33 |
| `.github/workflows/` | CI with pinned actions and read-only default permissions | T-002, T-083 |
| `.github/dependabot.yml` | Update PRs with a waiting period | T-083 |
| `.gitignore` | Must list `.dev.vars`, `.env*` (except examples), `node_modules/`, `dist/`, `.wrangler/`, `/skills/` | T-001 |
| `.gitattributes`, `.editorconfig` | Line endings (LF) and formatting | T-001 |
| `CHANGELOG.md`, `LICENSE`, `SECURITY.md` (root, short, points to `docs/SECURITY.md`) | Standard project files | T-001 |

The `skills/` vault (about 40 MB with images) stays out of Git. Active skills are copied to `.agents/skills/` and committed there (`SKILLS.md`).

## 8. What an agent does, step by step

1. `git switch main && git pull --ff-only`
2. `git switch -c <type>/<TASK-ID>-slug`
3. Work in small steps. After each green step: stage files by name, review the diff, commit, `git push -u origin HEAD` (first time) or `git push`.
4. Open the draft PR after the first push.
5. Finish with the report in `AGENTS.md` section 10, including the PR link and the CI status.
6. If any Git or GitHub step fails (authentication, a rejected push, a failed hook), stop, report the exact error, and list the matching `SETUP.md` item. Do not work around it.
