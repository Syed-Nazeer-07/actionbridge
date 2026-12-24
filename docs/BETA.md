# Beta operations

## Release evidence

Record the commit, date, deployment revisions for API, web and worker, client version, pass or failure and a sanitized observation for each test. Keep credentials, provider responses, messages and account identifiers out of the evidence. Automated provider tests use simulated responses. No row below establishes a live pass.

| Service | Authentication and access | Health and read | Supervised write | Live verification |
| --- | --- | --- | --- | --- |
| GitHub | Fine-grained token scoped to a disposable repo, metadata read | Check identity, list repositories | Separate grant for issues, close test issue | Pending |
| Slack | Bot OAuth with channels:read and channels:history | Check identity, list conversations | Add chat:write only in a test channel, remove message manually | Pending |
| Drive | OAuth drive.file, enable Docs and Sheets APIs | Inspect an app-authorized document and spreadsheet | Skip | Pending |
| Gmail | OAuth gmail.metadata | Profile and labels | None | Pending |
| Outlook | Delegated User.Read and Mail.ReadBasic | Profile and folders | None | Pending |
| Vercel, Netlify, Railway | Scoped Vercel token, Netlify PAT, Railway account token | Account and project or site names | None | Pending |
| Linear, Jira Cloud, Trello | Read API key, cloudId:email:scopedApiToken, key:token respectively | Account and teams, projects or boards | None | Pending |
| Calendar, YouTube, Discord, Todoist, Notion | Use the minimum read grant in Integrations | Check connection and one list operation | Skip | Pending |

Configure GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, OUTLOOK_CLIENT_ID and OUTLOOK_CLIENT_SECRET on the API for the corresponding apps. Register the API origin plus `/api/oauth/gmail/callback` or `/api/oauth/outlook/callback`. Keep Google account login and cancellation tests separate from connecting a provider. A read-only adapter can still receive credentials with wider permissions. Limit grants at the provider. Disconnect, revoke and reconnect each disposable account.

## Pilot gates

1. For each of two MCP clients, create a token limited to github_list_repositories. Compare diagnostics with discovery, make a read and confirm Activity and Overview. Revoke the token, confirm denial and reconnect. Measure time to first read, active days and repeat use with five consenting developers.
2. Preview the GitHub issue to Slack template with fixtures. Check the target and approval summary. Deny one run and confirm zero messages. Approve a new run once, confirm one message and redeliver its event. Verify no duplicate. Record the decision and run from Approvals. Stop if the outcome is uncertain.
3. Use an always-running worker with a dedicated Redis database. Probe /ready separately from /ready/automation. A missing heartbeat expires after 20 seconds. A dispatcher older than 20 seconds or scheduler older than 75 seconds signals delay. Local memory mode reports 503 for automation. Track actionbridge_oldest_queued_seconds, actionbridge_schedule_delay_seconds, actionbridge_pending_approvals and the needs_review run gauge. Alert on actionbridge_metrics_read_error. Gauges reflect retained records and must not be summed across API replicas.
4. On disposable services, stop the worker during a simulated write, restart Redis and interrupt Postgres separately. Check probe failures, restore connectivity, restart the worker and compare provider history against each interrupted run. The account owner records reconciliation before any new write. Check schedule catch-up and duplicate events before opening unattended access.

## Cleanup and restore

After building the backend set DATABASE_URL explicitly. Run `node scripts/retention.mjs` to count one batch, then use `--apply` only after checking the target and backup. Each transaction removes at most 500 expired sessions, 500 expired OAuth states and 500 expired successful replay records. Recheck until empty. Schedule daily if appropriate. The database retains unresolved writes, decisions and run history. Trigger bodies, step snapshots and logs remain until an owner-approved retention policy is applied. Minimize inputs and restrict operator access.

Take an encrypted PostgreSQL custom-format backup and preserve the matching encryption key versions separately. Restore to an empty isolated database with all workers stopped, outbound calls disabled and a fresh Redis namespace. Verify migrations, compare record counts, test sign-in and confirm pending approvals and uncertain writes are preserved. Never attach a restored copy to production queues. Record recovery time and destroy the disposable copy after verification.
