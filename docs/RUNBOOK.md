# Runbook

Incident procedures. Every action that changes Discord settings or production secrets needs human approval (AGENTS.md rule R14).

## 1. Incidents

| Incident | Immediate action | Follow-up |
|---|---|---|
| Bot token leaked | Reset the token in the Developer Portal, set the new secret, redeploy, check the audit log for unknown actions | Find the leak source, add a scan rule |
| Webhook URL leaked or spammed | Delete the webhook in Discord, create a new one, set the secret, redeploy | Tighten rate limits, review logs |
| Guest chat abuse | Delete the messages in the guest channel in Discord, then close the guest chat (section 2). Staff dashboard tools take over from release R3 | Tighten limits, review filters, mute the session |
| Raid | Close the guest chat, raise the verification level by hand in Discord (or with the dashboard button if enabled), pause invites in Discord if available | Review joins, adjust thresholds |
| Discord outage | Confirm stale mode works | Review the messages shown to visitors |
| Free quota near the limit | Raise cache TTLs, disable heavy modules by config flag | Review traffic, consider a custom domain or more caching |
| Personal data exposed | Disable the module by config flag, purge cache keys and D1 rows, redeploy | Notify affected members, fix, add a test |
| Bad deploy | Roll back to the previous deployment | Add a regression test |
| Scheduler failing | Check the hourly counter line, run the job once by hand, reduce batch sizes | Split the job across runs |

## 2. Closing the guest chat before the Staff dashboard exists

Run one of these exact single-line commands (requires Owner approval per `AGENTS.md` R14 and authenticated `wrangler` CLI) to toggle the `guest_chat_closed` flag in D1 immediately without redeploying:

**Close the guest chat (read-only mode):**

```bash
wrangler d1 execute DB --remote --command "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('guest_chat_closed', 'true', 'owner-cli', unixepoch()) ON CONFLICT(key) DO UPDATE SET value='true', updated_by='owner-cli', updated_at=unixepoch();"
```

**Reopen the guest chat:**

```bash
wrangler d1 execute DB --remote --command "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('guest_chat_closed', 'false', 'owner-cli', unixepoch()) ON CONFLICT(key) DO UPDATE SET value='false', updated_by='owner-cli', updated_at=unixepoch();"
```

**How to verify:**
1. Call `GET /api/guest/thread` and confirm `"closed":true` (when closed) or `"closed":false` (when reopened).
2. Confirm `POST /api/guest/messages` returns HTTP `503` (`UNAVAILABLE`) while closed and the website displays the calm read-only banner (`"Chat tamu lagi ditutup sementara..."`) with input controls disabled.

### 2.1 Global read-only kill switch (`read_only_mode`)

During a flood, DDoS, or incident, enable global read-only mode so every state-changing `/api/*` request returns HTTP `503` (`UNAVAILABLE`, `Retry-After: 60`) immediately without redeploying while public reads (`/`, `/api/health`, `/join`) remain available:

**Enable read-only mode:**

```bash
wrangler d1 execute DB --remote --command "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('read_only_mode', 'true', 'owner-cli', unixepoch()) ON CONFLICT(key) DO UPDATE SET value='true', updated_by='owner-cli', updated_at=unixepoch();"
```

**Disable read-only mode:**

```bash
wrangler d1 execute DB --remote --command "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('read_only_mode', 'false', 'owner-cli', unixepoch()) ON CONFLICT(key) DO UPDATE SET value='false', updated_by='owner-cli', updated_at=unixepoch();"
```

## 3. Rotating secrets

For each secret in `DESIGN.md` section 5: create the new value at the source, set it with the platform secret store, redeploy, verify the smoke list (`WORKFLOW.md` section 10), then revoke the old value.

## 4. Security incidents

| Incident | Immediate action | Follow-up |
|---|---|---|
| OAuth client secret leaked | Reset the secret in the Developer Portal, set the new secret, redeploy, then end all sessions | Check security events for unusual logins, find the leak |
| Session pepper leaked, or suspected session theft | Generate a new `SESSION_PEPPER`, redeploy (every session ends), or use the Owner button to end all sessions | Review security events and the audit log, tighten lifetimes if needed |
| Staff or Owner account compromised | Revoke that user's sessions, remove the role in Discord, reset the Discord account, review the audit log for actions taken | Rotate any secret the account could reach, re-check 2FA |
| Secret found in a commit or a build | Rotate that secret first, then remove it from the repository and history, redeploy | Add a scan rule, review who had access |
| Dependency or CI compromise | Stop deploys, revoke the CI token, pin the last good version, rotate every secret that CI could read | Audit the lockfile diff, post-mortem |
| Personal data breach | Switch the affected module off, preserve logs, assess what was exposed | Notify affected members and Discord as appropriate, fix, add a regression test |
| Flood or DDoS | Turn on the read-only mode and close the guest chat, use the edge protections in the Cloudflare dashboard | Review rate limits, add rules |
| Restore from backup | Follow the D1/R2 restore procedures in section 5 | Verify data integrity, record elapsed RTO in the restore drill log (section 5.5) |

## 5. Backups, restore drill, rollback, and migrations (`T-086`)

Recovery objectives (`docs/PRODUCTION.md` section 7): **RPO ≤ 24 hours**, **RTO ≤ 4 hours**. All production restore and rollback commands require explicit Owner approval (`AGENTS.md` rule R14).

### 5.1 Backup plan (D1 and R2)

- **D1 automatic point-in-time recovery (Time Travel):** Always on by default on Cloudflare D1 with a **7-day retention window** on the Workers Free plan (30 days on Paid), restoring to any minute (`docs/FACTS.md` #40). Data is encrypted at rest with AES-256 (`docs/FACTS.md` #42).
- **D1 off-platform SQL export (weekly / pre-release):** Run during off-peak hours (export briefly locks incoming writes) and store the `.sql` file in an encrypted private location (never commit `backup-*.sql` to Git; ignored in `.gitignore`):
  ```bash
  pnpm db:export:remote
  # Equivalent: wrangler d1 export DB --remote --output=backup-remote.sql
  ```
  Delete local unencrypted copies once archived. Remember that user-deleted data (`DELETE /api/me`) must fall out of archived backups within the backup retention period (`docs/SECURITY.md` section 10; keep off-platform exports at most 30 days).
- **R2 media backup (active once R5 showcase uploads ship):** Cloudflare R2 encrypts objects at rest with AES-256-GCM (`docs/FACTS.md` #42). Before each release and monthly, mirror the R2 bucket to an encrypted private archive using `rclone sync` with a read-only R2 API token (never store the token in the repository).

### 5.2 Restoring D1

**Option A — Point-in-time restore via D1 Time Travel (fastest, within 7 days):**
1. Inspect the bookmark closest to the target UTC timestamp (RFC3339 or Unix seconds):
   ```bash
   wrangler d1 time-travel info DB --timestamp=2026-12-03T00:00:00Z
   ```
2. Restore the database in place (Wrangler prints an undo bookmark in case you need to revert the restore):
   ```bash
   wrangler d1 time-travel restore DB --timestamp=2026-12-03T00:00:00Z
   ```

**Option B — Restore from an off-platform SQL dump (beyond 7 days or fresh database):**
1. Apply schema migrations if targeting a fresh D1 database: `pnpm db:migrate:remote`.
2. Execute the verified SQL dump against the target database:
   ```bash
   wrangler d1 execute DB --remote --file=backup-remote.sql
   ```

**Post-restore verification checklist:**
- Confirm `/api/health` returns HTTP 200 `{ "ok": true }`.
- Spot-check row counts in `audit_log`, `security_events`, `consents`, and `cache_entries`.
- Record the incident, restore method, and elapsed RTO in section 5.5.

### 5.3 Worker deployment rollback

Cloudflare retains the **100 most recent Worker versions** (`docs/FACTS.md` #49). Rolling back creates a new deployment routing 100% of traffic to the chosen version:

1. List recent deployments and pick the last known good version ID:
   ```bash
   wrangler deployments list
   ```
2. Roll back immediately (or use Cloudflare Dashboard -> Workers & Pages -> `barudak-waluh` -> Deployments -> `...` -> **Rollback**):
   ```bash
   wrangler rollback <DEPLOYMENT_ID>
   ```
3. Verify `/api/health`, `/`, and `/privacy` return HTTP 200 with expected security headers.

### 5.4 Expand-then-contract migration rules

Every migration in `migrations/` must keep the **previous** Worker version working so a rollback never breaks production (`docs/PRODUCTION.md` section 7):

1. **Expand phase (PR 1):** Add new tables, nullable columns, or indexes only. Deploy code that reads/writes both old and new shapes if needed.
2. **Contract phase (PR 2, only after PR 1 is stable and no rollback to older code is needed):** Remove obsolete columns or tables in a separate migration tagged with `-- expand-then-contract: contract-phase-approved`.
3. Never edit an already-applied migration (`AGENTS.md` section 5).
4. Automated enforcement: `pnpm db:check-migrations` (`scripts/check-migrations.mjs`) runs inside `pnpm verify` and CI, failing on gaps in 4-digit numbering or unapproved `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, or `ALTER TABLE ... RENAME` statements.

### 5.5 Restore drill log (run before launch and every quarter)

| Date (UTC) | Scope | Command / Method | Elapsed time | Result |
|---|---|---|---|---|
| 2026-12-03 | Local D1 full wipe & restore across 6 critical tables (`cache_entries`, `consents`, `audit_log`, `security_events`, `outbox`, `rate_limits`) | `pnpm exec vitest run tests/integration/restore-drill.test.ts` + `pnpm db:check-migrations` | 143 ms (RTO target ≤ 4 h) | Pass — 100% row-count and column integrity verified; 3 migrations expand-safe |

## 6. Uptime monitoring and alert verification (`T-088`)

### 6.1 External uptime monitor (free tier)

Configure a free external uptime monitor (for example UptimeRobot or Better Stack free tier) targeting the production health route:

- **URL:** `https://<production-domain>/api/health`
- **Method:** `GET`
- **Interval:** Every 5 minutes (288 requests/day — < 0.3% of the 100,000/day Worker budget)
- **Expected response:** HTTP `200` with JSON containing `"ok":true` and `"d1":"ok"`
- **Alert contact:** A human who is actively reachable (Owner email/phone + private `#staff-alert` Discord channel)

When the D1 health probe fails, `/api/health` returns HTTP `503` (`UNAVAILABLE`), triggers the external uptime monitor, and dispatches a deduplicated critical alert via `WEBHOOK_STAFFALERT`.

### 6.2 Quota and failed-job alerts

- **Quota counters (`checkQuotaThreshold`):** Emits a structured `quota_counter` log line with Worker request, D1 read, and D1 write percentages against `docs/DESIGN.md` section 9 free-tier limits. Reaching **≥ 70%** dispatches a deduplicated `WARNING` alert (`CRITICAL` at **≥ 90%**) to `WEBHOOK_STAFFALERT` (deduplicated for 1 hour).
- **Scheduled job wrapper (`runMonitoredJob`):** Wraps scheduled jobs (such as `TB-016` snapshots and retention purges). Any unhandled exception logs `scheduled_job_failed`, records a `job_failed` row in `security_events`, and dispatches a deduplicated `CRITICAL` alert to `WEBHOOK_STAFFALERT`.

### 6.3 Testing a real alert before launch

1. Ensure `WEBHOOK_STAFFALERT` is set in the Cloudflare Worker secret store (`docs/SETUP.md` H-23).
2. Run the automated alert test suite locally: `pnpm exec vitest run tests/integration/monitoring-alerts.test.ts`.
3. Confirm the external uptime monitor sends a real test notification to the Owner's contact and that a test alert arrives in the private `#staff-alert` Discord channel.
