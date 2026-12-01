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

TODO (the agent writes this in release R1): the exact one-line command that sets the `guest_chat_closed` flag in D1 (and the one that reopens it), how to run it, and how to confirm that the chat shows the calm closed banner.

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
| Restore from backup | Follow the restore drill steps documented here (TODO: the agent writes them in task T-086) | Verify data integrity, record the time it took |
