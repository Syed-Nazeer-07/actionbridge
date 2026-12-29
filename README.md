<div align="center">

<img src="apps/web/app/icon.svg" width="80" alt="ActionBridge logo" />

# ActionBridge

### Your AI does the work. You approve what matters.

One MCP endpoint for your apps. Reads run straight away, and changes follow the rule you set for each action.

[![CI](https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml)
![Apps](https://img.shields.io/badge/apps-29-19E68C?labelColor=0B0C0E)
![Actions](https://img.shields.io/badge/actions-211-C8FF3D?labelColor=0B0C0E)
![MCP](https://img.shields.io/badge/MCP-Streamable_HTTP-19E68C?labelColor=0B0C0E)
![Status](https://img.shields.io/badge/status-early_beta-C8FF3D?labelColor=0B0C0E)

**[Live app](https://actionbridge-app.vercel.app)** · [Get started](#get-started) · [Integrations](#integrations) · [Self-host](#self-host) · [Docs](#documentation)

<a href="https://actionbridge-app.vercel.app">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/landing-dark.png">
  <img src="docs/images/landing-light.png" alt="ActionBridge homepage with a live demo asking to approve a GitHub issue" width="900">
</picture>
</a>

</div>

## Why ActionBridge

An AI assistant is more useful when it can act in your apps, and riskier too. ActionBridge sits between the two, so you get the help without handing over a free hand.

- **One connection.** Claude Code, Cursor, VS Code and other MCP clients reach every connected app through one URL.
- **You decide.** Each action is set to **Allow**, **Ask** or **Block**. New write actions start blocked.
- **Approve exactly what runs.** An approval covers those arguments only, works once and expires.
- **Tokens stay private.** AI clients never see your app credentials.
- **Everything is recorded.** The activity log keeps outcomes and timings, with secrets redacted.

The [homepage demo](https://actionbridge-app.vercel.app) lets you approve or deny a sample request without an account.

## How it works

```mermaid
sequenceDiagram
    participant AI as AI client
    participant AB as ActionBridge
    participant You
    participant App as Your app

    AI->>AB: List repositories
    AB->>App: Allowed, run it
    App-->>AI: Result

    AI->>AB: Create an issue
    AB-->>AI: Approval required
    You->>AB: Review and approve
    AI->>AB: Same request, with the approval
    AB->>App: Run once
    App-->>AI: Issue created
```

## Features

| | |
| --- | --- |
| **Approvals** | Review the client, account, destination and arguments before a write runs |
| **Permission profiles** | Apply a ready-made set of rules, and preview decisions before any tool runs |
| **Custom MCP servers** | Add a remote server by URL and its tools follow the same rules |
| **Automations** | Start on demand, on a schedule, from a web address, GitHub or Slack |
| **Workflow studio** | 18 templates, step previews, run inspection and version history |
| **Activity log** | Filter and export redacted records |
| **Notifications** | A Telegram or Slack message when something is waiting |

## Screenshots

| Home | Approvals |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png"><img src="docs/images/home-light.png" alt="Home with a request waiting for approval" width="440"></picture> | <img src="docs/images/approvals-dark.png" alt="Reviewing a GitHub issue before it is created" width="440"> |
| **Apps** | **Automations** |
| <img src="docs/images/apps-dark.png" alt="Connected and available apps" width="440"> | <img src="docs/images/automations-dark.png" alt="Saved automations and the template library" width="440"> |

<sub>Screenshots use demo data.</sub>

## Get started

1. [Create an account](https://actionbridge-app.vercel.app/register) and connect an app. Start with a test account or repository.
2. On the **AI clients** page, create a token and copy your endpoint.
3. Write actions start blocked, so set the ones you want to **Ask**.
4. Add ActionBridge to your AI client.

**Claude Code**

```bash
claude mcp add --transport http actionbridge <YOUR_ENDPOINT>/mcp --header "Authorization: Bearer <YOUR_TOKEN>"
```

<details>
<summary><b>Cursor</b> (<code>~/.cursor/mcp.json</code>)</summary>

```json
{
  "mcpServers": {
    "actionbridge": {
      "url": "<YOUR_ENDPOINT>/mcp",
      "headers": { "Authorization": "Bearer <YOUR_TOKEN>" }
    }
  }
}
```

</details>

<details>
<summary><b>VS Code</b> (<code>.vscode/mcp.json</code>)</summary>

```json
{
  "servers": {
    "actionbridge": {
      "type": "http",
      "url": "<YOUR_ENDPOINT>/mcp",
      "headers": { "Authorization": "Bearer <YOUR_TOKEN>" }
    }
  }
}
```

</details>

Keep files that contain a token out of version control. Clients that support OAuth 2.1 can sign in instead; see the [MCP guide](docs/MCP_GUIDE.md).

## Integrations

29 built-in apps with 134 read actions and 77 write or destructive actions.

| Area | Apps |
| --- | --- |
| Code and hosting | GitHub, GitLab, Vercel, Netlify, Railway, Render, Supabase |
| Messaging and meetings | Slack, Discord, Telegram, Microsoft Teams, Gmail, Outlook, Google Meet, Zoom |
| Planning and projects | Linear, Jira, Trello, Asana, Todoist, Google Calendar |
| Documents and files | Notion, Google Drive, Google Docs, Google Forms, Dropbox, Figma |
| Media | YouTube, Spotify |

<details>
<summary><b>Actions and sign-in method for each app</b></summary>

| App | Read | Write or destructive | Connection |
| --- | ---: | ---: | --- |
| YouTube | 12 | 5 | Google sign-in or API key |
| GitHub | 14 | 8 | OAuth, GitHub App or token |
| Notion | 7 | 5 | OAuth or token |
| Slack | 7 | 4 | OAuth or bot token |
| Google Calendar | 8 | 4 | Google sign-in |
| Discord | 5 | 4 | Bot token |
| Todoist | 5 | 5 | API token |
| Google Drive | 7 | 8 | Google sign-in |
| Vercel | 5 | 1 | API token |
| Netlify | 4 | 1 | API token |
| Railway | 3 | 1 | API token |
| Linear | 3 | 2 | API key |
| Trello | 3 | 2 | Key and token |
| Jira | 3 | 2 | Scoped API token |
| Gmail | 6 | 2 | Google sign-in |
| Outlook | 5 | 0 | Microsoft sign-in |
| Telegram | 3 | 3 | Bot token |
| Supabase | 4 | 2 | Personal access token |
| Render | 4 | 2 | API key |
| Google Docs | 2 | 3 | Google sign-in |
| Spotify | 3 | 2 | Spotify sign-in |
| Microsoft Teams | 3 | 1 | Microsoft sign-in |
| GitLab | 4 | 2 | Personal access token |
| Google Meet | 2 | 1 | Google sign-in |
| Dropbox | 2 | 2 | Dropbox sign-in or token |
| Asana | 3 | 2 | Personal access token |
| Figma | 3 | 1 | Personal access token |
| Google Forms | 2 | 1 | Google sign-in |
| Zoom | 2 | 1 | Zoom sign-in |

</details>

Which apps you can connect depends on how the server is configured. See the [tool reference](docs/TOOLS_REFERENCE.md) and [provider setup guide](docs/PROVIDERS_OAUTH_SETUP.md).

## Security

- App credentials are encrypted with AES-256-GCM.
- ActionBridge client tokens are stored only as hashes and can be revoked one at a time.
- Approvals are bound to a hash of the exact arguments and consumed on first use.
- Custom servers and HTTP steps require HTTPS and cannot reach private network addresses.

Read the [security model and its limitations](docs/SECURITY.md). To report a problem, follow the [security policy](SECURITY.md).

## Architecture

```mermaid
flowchart LR
    Client["AI client"] -->|MCP| API["API (Fastify)"]
    Web["Web app (Next.js)"] --> API
    API --> Engine["Rules, approvals, execution"]
    Worker["Worker (BullMQ)"] --> Engine
    Engine --> Apps["Apps and MCP servers"]
    API --> DB[("PostgreSQL")]
    Worker --> DB
    API --> Queue[("Redis")]
    Queue --> Worker
```

**Built with** TypeScript, Next.js, React, Tailwind CSS, Fastify, PostgreSQL, Drizzle ORM, Redis, BullMQ, the official MCP SDK, Vitest and Playwright.

## Self-host

You need Node.js 24 and Docker.

```bash
git clone https://github.com/Syed-Nazeer-07/actionbridge.git
cd actionbridge
cp .env.example .env
node -e "console.log('1:' + require('node:crypto').randomBytes(32).toString('hex'))"
```

Put the printed key in `ENCRYPTION_MASTER_KEYS` in `.env`, then start it:

```bash
docker compose up --build
```

Open http://127.0.0.1:3000. To run without Docker, see [local development](docs/DEPLOYMENT.md#local-development-without-docker).

## Development

```bash
npm ci
npm run build          # build first: packages provide each other's types
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

```text
apps/
  web/          Landing page, sign-in and workspace
  api/          REST API, OAuth and MCP endpoints
  worker/       Scheduled and queued automation runs
packages/
  mcp-server/   Rules, approvals and tool execution
  providers/    App adapters
  workflows/    Automation engine
  db/           Schema and migrations
  shared/       Types, encryption and safety checks
evals/mcp/      Tool-choice and safety evals
tests/          Integration and browser tests
docs/           Guides
```

## Project status

ActionBridge is in early beta.

- Automated tests use simulated app responses. Test a connection in **Apps** before relying on it.
- The project has not had an independent security assessment.
- The hosted API runs on a free plan, so the first request after a quiet spell can take about a minute.

## Documentation

| Guide | Covers |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | System design and trade-offs |
| [MCP guide](docs/MCP_GUIDE.md) | Client setup, token limits, custom servers |
| [Automations](docs/AUTOMATIONS.md) | Triggers, approvals, schedules and recovery |
| [App setup](docs/PROVIDERS_OAUTH_SETUP.md) | Credentials and permissions per app |
| [Tool reference](docs/TOOLS_REFERENCE.md) | Every action, its type and required scope |
| [Deployment](docs/DEPLOYMENT.md) | Running and operating it |
| [Database](docs/DATABASE_SCHEMA.md) | Tables and migrations |
| [Security](docs/SECURITY.md) | Controls and limitations |
| [Testing](docs/TESTING.md) | What is covered |

---

<div align="center">

Built by [Syed Nazeer](https://github.com/Syed-Nazeer-07)

</div>
