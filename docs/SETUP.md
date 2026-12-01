# Human-only setup checklist

The agent cannot do these. It MUST stop and ask for them. **Never paste secret values into chat.** Set secrets with the platform secret store (for example `wrangler secret put NAME`) and tell the agent only that the secret name is set. Secret names are in `DESIGN.md` section 5.

## 1. Base setup

| ID | Task | Where | Result |
|---|---|---|---|
| H-01 | Create a Discord application | Developer Portal, New Application | Application ID and Public Key (both public) |
| H-02 | Create the bot and reset its token | Application, Bot tab | Set the secret DISCORD_BOT_TOKEN |
| H-03 | Enable privileged intents as needed | Bot, Privileged Gateway Intents | Message Content (feeds, guest chat, peek). Server Members for the roster, raid check, booster wall and welcome check (see H-26) |
| H-04 | Add the bot to the server with least privilege | OAuth2 URL generator, scopes bot and applications.commands | View Channels and Read Message History for feed channels. Moderate Members, Kick Members, Ban Members only if the moderation module is on. Manage Roles only for roles features. Restrict the bot to the channels it needs |
| H-05 | Configure OAuth2 | Application, OAuth2 | Add exact redirect URIs for preview and production. Set the secret DISCORD_CLIENT_SECRET |
| H-06 | Set the Interactions Endpoint URL after the first deploy | Application, General Information | Discord checks the signature handling when you save |
| H-07 | Create webhooks | Channel Settings, Integrations, Webhooks | One per config key. Store each as WEBHOOK_KEY |
| H-08 | Enable the server widget, choose an invite channel, press Save Changes | Server Settings, Widget | Needed for the Live status |
| H-09 | Collect IDs | User Settings, Advanced, Developer Mode, then right-click | Guild, channel and role IDs go into hub.config.ts (not secrets) |
| H-10 | Cloudflare setup | Cloudflare dashboard | Account, a Worker with static assets, a D1 database, an R2 bucket, bindings in wrangler.jsonc, the GitHub repository connected |
| H-11 | Create a Turnstile site | Cloudflare, Turnstile | Site key (public) and secret key (set TURNSTILE_SECRET) |
| H-12 | Decide moderator and admin roles, retention periods, privacy text | Server and policy | Fill config, approve the privacy page |
| H-13 | Presence opt-in per person | Each person | Join the Lanyard server (discord.gg/lanyard), add their user ID to config |
| H-14 | Create a test environment | Discord | A separate test server, test bot and test webhooks for previews |
| H-15 | Optional: custom domain, free VM for K1 | Registrar, Oracle Cloud | Only if those modules are wanted. A custom domain also enables the Cache API |

## 2. Barudak Waluh setup

| ID | Task | Result |
|---|---|---|
| H-16 | Create the public text channel `ruang-tamu` (MAIN category, slowmode 3 s, topic stating that messages are shown on the website, pinned explainer) and its webhook | Channel ID in config, secret WEBHOOK_TAMU |
| H-17 | Provide the role IDs for Owner, Staff, Customer, Server Bot | Fill roleIds in config |
| H-18 | Choose the peek channel (default chat-su) and post a notice there that opted-in messages may appear on the website | Channel ID in config |
| H-19 | Decide which staff may ban (default none) and who approves announcements | staffCanBan and approval setting |
| H-20 | Supply staff bios and photos with consent, and the logo | Content for site_content and the asset plan |
| H-21 | Turn on the Message Content intent (needed by the guest chat and the peek) | Intent enabled |
| H-22 | Check that temporary rooms made by the Join to Create bot allow Everyone to connect if they should appear in Live | Rooms visible in the widget |

## 3. Round-2 setup

| ID | Task | Result |
|---|---|---|
| H-23 | Create two forum channels (mabar and ideas) and a private staff alert channel with its webhook | Channel IDs in config, secret WEBHOOK_STAFFALERT |
| H-24 | Create the role Member of the Week and place the bot role above it. Confirm the role used by the welcome auto-role | Role IDs in config |
| H-25 | Give the bot Manage Roles, Create Public Threads, Send Messages in Threads and Manage Threads. Optionally Manage Server for the lockdown action | Permissions set |
| H-26 | Turn on the Server Members intent | Intent enabled |
| H-27 | Choose the channels for birthdays, giveaways and winner announcements | Channel IDs in config |
| H-28 | Decide the time zone and when the nomination week starts | timezone in config |
| H-29 | Create an R2 bucket for showcase images | Binding in wrangler.jsonc |
| H-30 | Pick the Spotify or YouTube playlist to embed and write the booster perks text | Content for site_content |

## 4. Hosting move

- Keep the current Netlify widget page (`WIDGET.md`) running until R1 ships.
- After the stack is confirmed (`DECISIONS.md` ADR-1), create the Cloudflare project, deploy a preview, test, then point the public address to it. Update `site.url` in config.
- Fix the server description: add a space before the link so it is clickable.
- Free quotas, and when to re-check them, are in `FACTS.md`.

## 5. Security and production setup (required before the public launch)

| ID | Task | Result |
|---|---|---|
| H-31 | Turn on two-factor authentication for every account with access: GitHub, Cloudflare, the Discord Developer Portal, the Discord accounts of the Owner and every Staff member, the domain registrar and DNS | 2FA enabled and recovery codes stored safely |
| H-32 | In Discord, enable the server setting that requires 2FA for moderation actions (if available), review Staff permissions, and keep the Owner role on as few accounts as possible | Server hardened |
| H-33 | In GitHub, protect `main` (required status checks, review for protected paths, no force pushes), enable secret scanning and dependency alerts, add the CODEOWNERS file | Branch protection active |
| H-34 | Create a scoped Cloudflare API token for CI (Workers, D1 and R2 of this account only). Store it as an encrypted secret in a protected `production` environment with required reviewers | Token scoped and stored, never pasted in chat |
| H-35 | Create separate Discord applications and bots for production and for test or preview. When the moderation module is enabled, create the second (moderation) bot | Applications and bots separated |
| H-36 | Generate the production secrets with a secure generator and set them with `wrangler secret put` (names in `DESIGN.md` section 5). Do not paste them anywhere else | Secrets set, names only reported to the agent |
| H-37 | Choose the domain. Buy a custom domain and set DNS on Cloudflare, force HTTPS, then enable HSTS, or record the decision to stay on the free address | Domain decision and DNS done |
| H-38 | Create a monitored mailbox for security reports and privacy requests, and set the expiry date in `security.txt` | Contact live |
| H-39 | Review and approve the privacy policy, terms and rules, cookie information and accessibility statement (the Owner is responsible for the legal wording) | Legal pages approved |
| H-40 | Set up an external uptime monitor for `/api/health`, make sure at least two people receive staff alerts, and schedule the quarterly restore drill and access review | Monitoring and calendar entries set |

## 6. Agent tooling setup (Gemini, Codex and Claude Code)

Skills run with the agent's full permissions. The agent installs the allow-listed skills itself (`docs/SKILLS.md`). You approve the result and do the steps only a human can do.

| ID | Task | Result |
|---|---|---|
| H-41 | Open the repo in the first tool (Antigravity). Paste the prompt from `docs/SKILLS.md` section 6 | The agent installs the skills and sends the section 4 report |
| H-42 | Read the report. Check the review results and the conflict notes. Approve, or tell the agent to remove a skill | Skills accepted |
| H-43 | On Windows, create the Claude Code link yourself: a junction from `.claude\skills` to `.agents\skills` (or copy the folder). Run `git config core.symlinks true` first if you use symlinks | One shared skills folder |
| H-44 | In each tool you use (Antigravity or Gemini CLI, Codex, Claude Code), restart it and ask: "List the rule files and skills you loaded." The answer must include `AGENTS.md` and the installed skills. If Antigravity does not list `AGENTS.md`, copy `AGENTS.md` to `GEMINI.md` and keep both in sync, or use `.agents/rules` (12,000 characters per file) | Rules and skills confirmed in every tool |
| H-45 | Optional, human-only: add the Build with Google plugins (Antigravity settings), and the Chrome DevTools MCP server for Codex or Claude Code | Browser checks available |

## 7. GitHub and repository management

| ID | Task | Result |
|---|---|---|
| H-46 | Create the GitHub repository (private until launch, or public if the owner decides), push the first commit of `main` yourself, and add the remote | Repository exists |
| H-47 | Sign the tools in without pasting a secret into chat: run `gh auth login` (or add an SSH key) on the machine the agent runs on, and set `git config user.name` and `user.email` | Agents can push branches and open PRs |
| H-48 | In repository settings: allow squash merge only, turn on "Automatically delete head branches", require linear history | Merge policy enforced |
| H-49 | Protect `main` as in H-33. Also require pull requests, require conversation resolution and block force pushes and deletion. Give the agent account no admin rights and no permission to bypass rules | Branch protection active |
| H-50 | Add `.github/CODEOWNERS` with your real GitHub handle for the protected paths in `SECURITY.md` section 11 | Reviews routed |
| H-51 | Make sure the agent token or SSH key can only push branches (no admin, no workflow-secret access). Prefer a fine-grained token limited to this repository (contents and pull requests: read and write) | Least privilege |

