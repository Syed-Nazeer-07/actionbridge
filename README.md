<div align="center">

<img src="apps/web/app/icon.svg" width="72" alt="" />

# ActionBridge

**One MCP endpoint for your apps, with approval rules for each action.**

Let Claude Code, Cursor or VS Code search GitHub issues and ask before opening a new one.

[![CI](https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Syed-Nazeer-07/actionbridge/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-000000?logo=nextdotjs&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-24-5FA04E?logo=nodedotjs&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Streamable_HTTP-19E68C)

[**Try the interactive demo**](https://actionbridge-app.vercel.app) · [Quick start](#quick-start) · [Documentation](#documentation)

</div>

## Try an approval without connecting an account

On the [homepage](https://actionbridge-app.vercel.app), wait for the demo request, inspect its arguments and select **Approve once** or **Deny**. The demo uses sample data and runs in the page. It sends nothing to your accounts.

In a connected workspace, each client uses its own revocable token. You set a rule for each action. When a rule requires approval, the client must retry the same request after you approve it. Changing the arguments requires a fresh approval.

> **Hosted beta** · The API can take about a minute to wake after inactivity. The homepage demo works while it starts. Use a test account for your first integration.

## Features

| | |
| --- | --- |
| **One endpoint** | 29 built-in apps and 211 actions behind a single MCP URL |
| **Allow, Ask or Block** | A rule for every action, and new writes are blocked by default |
| **Single-use approvals** | Bound to the exact arguments, expiring, and refused if replayed |
| **Any MCP server** | Add a remote server by URL and its tools follow the same rules |
| **Automations** | Manual, schedule, web address, GitHub or Slack triggers, with HTTP request steps |
| **Workflow studio** | Build from 18 templates, preview steps, inspect runs and restore saved versions |
| **Permission simulator** | Preview decisions for a token or one of six profiles without executing a tool |
| **Activity log** | Inspect outcomes, latency and redacted records. Export filtered results |
| **Notifications** | A Telegram or Slack message when something is waiting |

## Screenshots

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
  <img src="docs/images/home-light.png" alt="Home: AI clients, the request waiting for approval, and connected apps" width="900">
</picture>
</div>

| Approvals | Apps |
| :---: | :---: |
| <img src="docs/images/approvals-dark.png" alt="Reviewing a GitHub issue before it is created" width="440"> | <img src="docs/images/apps-dark.png" alt="Connected and available apps" width="440"> |

| Automations |
| :---: |
| <img src="docs/images/automations-dark.png" alt="Saved automations and ready-made templates" width="900"> |

<sub>Screenshots use demo data.</sub>

## How it works

```mermaid
sequenceDiagram
    participant AI as AI client
    participant AB as ActionBridge
    participant You
    participant App as App (e.g. GitHub)

    AI->>AB: List repositories
    AB->>App: Allowed, run it
    App-->>AI: Result

    AI->>AB: Create an issue
    AB-->>AI: Approval required
    You->>AB: Review and approve
    AI->>AB: Same request with the approval
    AB->>App: Run once
    App-->>AI: Issue created
```

## Connect your AI client

Create an account, connect an app, then create a token on the **AI clients** page. Start with a test repository. Set the rule for creating an issue to **Ask** and review the repository, title and body before approving. The **AI clients** page provides the endpoint and token for the examples below.

```bash
claude mcp add --transport http actionbridge <YOUR_ENDPOINT>/mcp \
  --header "Authorization: Bearer <YOUR_TOKEN>"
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

Keep files that contain a token out of version control. OAuth 2.1 sign-in is supported for clients that use it; see the [MCP guide](docs/MCP_GUIDE.md).

## Integrations

The built-in registry contains 134 read actions and 77 write or destructive actions. Available tools depend on the server configuration, connected account, client permissions and individual action rules.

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

See the [full tool reference](docs/TOOLS_REFERENCE.md) and [provider setup guide](docs/PROVIDERS_OAUTH_SETUP.md). Tests use simulated provider responses. Verify a real connection in **Apps** before relying on an integration.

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

**Stack:** TypeScript, Next.js, React, Tailwind CSS, Fastify, PostgreSQL, Drizzle ORM, Redis, BullMQ, the official MCP SDK, Vitest and Playwright.

## Quick start

You need Node.js 24 and Docker.

```bash
git clone https://github.com/Syed-Nazeer-07/actionbridge.git
cd actionbridge
cp .env.example .env
node -e "console.log('1:' + require('node:crypto').randomBytes(32).toString('hex'))"
```

Put the printed key in `ENCRYPTION_MASTER_KEYS` in `.env`, then:

```bash
docker compose up --build
```

Open http://127.0.0.1:3000. To run without Docker, see [local development](docs/DEPLOYMENT.md#local-development-without-docker).

## Testing

```bash
npm ci
npm run build
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

## Project structure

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
tests/          Integration and browser tests
docs/           Guides
```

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

## Author

Built by [Syed Nazeer](https://github.com/Syed-Nazeer-07).

## Licence

[MIT](LICENSE)
