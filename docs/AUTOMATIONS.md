# Automations

An automation is a trigger followed by up to 20 steps. Steps run in order and can read the trigger's data and earlier results through `{{trigger.*}}` and `{{steps.*}}`. No language model is involved.

## Triggers

| Trigger | Starts when |
| --- | --- |
| Manual | You press **Run** |
| Schedule | A five-field UTC cron expression matches |
| Web address | Another service sends a `POST` to the automation's secret URL |
| GitHub | A signed GitHub event arrives |
| Slack | A signed Slack event arrives |

## Write approvals

A write step needs one of two settings: standing permission to write, or approval on every run. Destructive tools are not available to automations.

- A gated run pauses before the write and stores a redacted preview of the resolved values. Approve or decline it in **Approvals** or in run history.
- An approval expires after ten minutes. Expiry or denial fails the run without performing the write.
- The approval is bound to the tool, the exact values and the current definition, and is used once.
- Resuming does not repeat steps that already succeeded. Completed writes are not rolled back.

## Recovery

Writes carry a stable run and step key. Once a write has reached the provider, a failure is treated as uncertain: the run is marked for review and is never replayed automatically.

1. Check the run, its timestamp, the destination and the provider's own history.
2. Record what you found in the run's review note. Recording a review neither retries nor reverses anything.
3. Start a new run only after confirming it is safe to repeat every earlier effect.

## Web address trigger

The address has the form `/api/hooks/<automation id>/<secret>`.

- It is shown once. Creating a new address or removing it disables the old one immediately. Only a hash of the secret is stored, and application logs hide it. Proxies in front of the API may still record full URLs.
- Accepts JSON or form data up to 256 KB, at most 30 calls a minute per address and caller.
- A repeated `Idempotency-Key`, `webhook-id` or `X-GitHub-Delivery` header runs the automation once.
- Anyone holding the address can start the automation and choose its data. Keep approval on for writes that matter.

## HTTP request step

Calls a public HTTPS API with `GET`, `POST`, `PUT` or `PATCH`. `DELETE` is not offered.

- Anything other than `GET` needs the same consent as an app write.
- The host must be fixed text. Variables may fill the path, query and body, and are URL-encoded in the URL.
- Private and reserved addresses and redirects are refused. Responses are limited to 256 KB and 30 seconds.
- A saved API key is encrypted, tied to one host and removed from responses before they are stored.

## Schedules

The worker checks for due schedules every 30 seconds and records each run in the same transaction that advances the schedule, so concurrent workers cannot create duplicates. `triggerConfig.missedPolicy` controls what happens after downtime:

| Policy | Behaviour |
| --- | --- |
| `skip` (default) | Runs only if the current minute matches |
| `run_latest` | Runs the most recent missed time from the last 24 hours |
| `catch_up` | Runs up to 10 missed times from the last 24 hours, oldest first |

Paused automations are not backfilled.

## GitHub and Slack events

**Registered GitHub Issues endpoint.** Choose it in the editor, save, then enter `owner/name` under **Manage webhook**. ActionBridge confirms you administer the repository and returns a URL and a one-time signing secret. Add both to the repository's webhook settings with JSON content and Issues events only. Every delivery is verified against the signature, the repository ID and your current administrator access.

**Operator-managed routes.** `/api/webhooks/github` and `/api/webhooks/slack` verify provider signatures and route events through `GITHUB_WEBHOOK_OWNER_BINDINGS` (repository ID to user ID) and `SLACK_WEBHOOK_OWNER_BINDINGS` (team ID to user ID). Unmapped sources are rejected. Automations can narrow further by repository, team or channel ID.
