# App setup

Every provider in ActionBridge uses official APIs and OAuth 2.0 flows (or official PAT / Bot Token / API Key modes where supported). Never commit `.env` or real OAuth credentials.

## 1. YouTube (Google Cloud Console)

- **APIs to enable:** YouTube Data API v3 + YouTube Analytics API
- **OAuth Redirect URI:** `http://127.0.0.1:4000/api/oauth/youtube/callback`
- **Env vars:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI`
- **Default read scopes:** `youtube.readonly`, `yt-analytics.readonly`
- **Optional write scopes:** `youtube.force-ssl`, `youtube.upload`
- **Quotas & Policies:**
  - Data API v3 default quota is 10,000 units/day, with separate daily buckets for `search.list` and `videos.insert` (resumable uploads default to `privacyStatus: "private"`).
  - Production apps using restricted/sensitive YouTube scopes must pass Google OAuth app verification.
  - Alternative: **Google API Key** (`authMethod: "api_key"`) works only for public read tools (`youtube_search_videos`, `youtube_get_video`, `youtube_get_video_statistics`, `youtube_list_comments`, `youtube_list_comment_replies`).

## 2. GitHub (GitHub App Recommended or OAuth App / Fine-Grained PAT)

- **Recommended:** Create a **GitHub App** with repository-specific installation permissions (`Contents: Read`, `Issues: Read/Write`, `Pull requests: Read`, `Actions: Read`) and set Callback URL to `http://127.0.0.1:4000/api/oauth/github/callback`.
- **Env vars:** `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `GITHUB_REDIRECT_URI`, `GITHUB_WEBHOOK_SECRET`
- **Default OAuth scopes:** `read:user`, `public_repo` (optional write opt-in: `repo`)
- **Alternative:** **Fine-grained personal access token**, added on the Apps page with no server setup. Under **Repository access** select the repositories, then add only what you need under **Repository permissions**:

| To | Permission |
| --- | --- |
| Read files and commits | Contents: Read |
| Search issues | Issues: Read |
| Create issues and comments | Issues: Read and write |
| List pull requests | Pull requests: Read |
| List workflow runs | Actions: Read |
| Create branches | Contents: Read and write |

A token limited to public repositories can only read them.
- **Webhooks:** Configure repository/App webhook pointing to `/api/webhooks/github` with `GITHUB_WEBHOOK_SECRET` (`X-Hub-Signature-256` HMAC-SHA256 verified).

## 3. Notion

- **Developer Portal:** [https://www.notion.so/profile/integrations](https://www.notion.so/profile/integrations)
- **API Version:** `2025-09-03` (supports multi-source databases via `/v1/data_sources/{id}/query`)
- **OAuth Redirect URI:** `http://127.0.0.1:4000/api/oauth/notion/callback`
- **Env vars:** `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET`, `NOTION_REDIRECT_URI`
- **Alternative:** **Internal Integration Secret** (`ntn_...` / `secret_...`) validated live against `GET /v1/users/me`.
- **Important:** Notion integrations can access only the specific pages and databases explicitly shared by the workspace user.

## 4. Slack

- **App Portal:** [https://api.slack.com/apps](https://api.slack.com/apps)
- **OAuth Redirect URI:** `http://127.0.0.1:4000/api/oauth/slack/callback`
- **Env vars:** `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_REDIRECT_URI`, `SLACK_SIGNING_SECRET`
- **Default bot scopes:** `channels:read`, `channels:history`
- **Optional scopes:** `chat:write`, `groups:read`, `groups:history` (`search:read` requires a user token per Slack API policy)
- **Alternative:** Bot User OAuth Token (`xoxb-...`) validated live via `auth.test`.
- **Bot channel boundary:** Bots must be invited (`/invite @YourApp`) to read or post in channels; private channels are never queried without `groups:read`.
- **Events Webhook:** Point Slack Event Subscriptions to `/api/webhooks/slack` (`X-Slack-Signature` + 5-minute replay window verified).

## 5. Google Calendar

- **APIs to enable:** Google Calendar API
- **OAuth Redirect URI:** `http://127.0.0.1:4000/api/oauth/google-calendar/callback`
- **Env vars:** `GOOGLE_CALENDAR_CLIENT_ID` (or `GOOGLE_CLIENT_ID`), `GOOGLE_CALENDAR_CLIENT_SECRET` (or `GOOGLE_CLIENT_SECRET`), `GOOGLE_CALENDAR_REDIRECT_URI`
- **Separated scopes:**
  - Read-only default: `https://www.googleapis.com/auth/calendar.readonly` (also covers `calendar.freebusy`)
  - Optional write opt-in: `https://www.googleapis.com/auth/calendar.events`

## 6. Discord (Bot token)

Create your own application and bot in the [Discord Developer Portal](https://discord.com/developers/applications). Install the bot in a server where you are authorized to do so; grant only the necessary channel permissions (for example View Channel and Send Messages). Connect using the **Discord bot token** option in Integrations. ActionBridge verifies that the account is a bot. Never enter a user account token. Only server text channels are supported; outgoing messages cannot notify mentions. No OAuth client configuration is needed.

## 7. Todoist (Personal API token)

Use your own API token from Todoist Settings → Integrations → Developer. ActionBridge verifies the token against the Todoist v1 API by requesting the user resource only. A personal token may grant broad account access; ActionBridge still gates writes separately. Third-party OAuth is not implemented. Never share someone else's token or enable access on their behalf.

## 8. Google Drive (Dedicated OAuth client)

Enable Google Drive API in Google Cloud and configure OAuth consent. Create a dedicated web application OAuth client, separate from login, YouTube and Calendar. Set `GOOGLE_DRIVE_CLIENT_ID` and `GOOGLE_DRIVE_CLIENT_SECRET` on the API host. Register the exact callback: `<API_BASE_URL>/api/oauth/google-drive/callback` (local: `http://127.0.0.1:4000/api/oauth/google-drive/callback`).

Enable the Google Sheets API too, for the spreadsheet actions.

The only scope is `https://www.googleapis.com/auth/drive.file`. It permits access to files created by or explicitly authorized for the app, not the entire Drive. ActionBridge does not yet implement Google Picker, so existing-file selection is not available in the UI. Creation and rename operations require approval by default; sharing and deletion are excluded. Until dedicated OAuth credentials are configured, the integration shows Setup required. Rows can be added to spreadsheets created through ActionBridge; without Picker, older spreadsheets cannot be selected.

## 9. Gmail

Enable the Gmail API and create a web application OAuth client. Set `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` on the API host and register `<API_BASE_URL>/api/oauth/gmail/callback`. Add both scopes to the consent screen:

- `https://www.googleapis.com/auth/gmail.metadata` (always requested; Google classes it as restricted)
- `https://www.googleapis.com/auth/gmail.send` (only when the user ticks **Also allow sending email**; classed as sensitive)

Public users need Google to verify the app. Until then only test users listed on the consent screen can connect. Restricted scopes get the strictest review.

## 10. Telegram

No server setup. Each user creates a bot with [@BotFather](https://t.me/BotFather) and pastes its token on the Apps page.

## 11. Outlook

Create an OAuth client for delegated `User.Read` and `Mail.ReadBasic`. Set `OUTLOOK_CLIENT_ID` and `OUTLOOK_CLIENT_SECRET` and register `<API_BASE_URL>/api/oauth/outlook/callback`.

## 12. Token and key apps

Each user adds a credential on the Apps page. Start with read access. Enable write scopes only when a specific workflow requires them.

| App | What to paste |
| --- | --- |
| Vercel | A team-scoped access token |
| Netlify | A personal access token |
| Railway | An account token (project tokens cannot list projects) |
| Linear | A personal API key |
| Trello | `key:token`, with a read-only token |
| Jira Cloud | `cloudId:email:scopedApiToken`, with profile and project read permissions |
| Supabase | Personal access token for the management API |
| Render | Account API key |
| GitLab | Personal access token |
| Asana | Personal access token |
| Figma | Personal access token |

## 13. Additional OAuth connections

Configure each client on the API server. Register the exact callback `<API_BASE_URL>/api/oauth/<provider>/callback` using the provider ID below. Keep client secrets out of web builds. Google Docs, Meet and Forms can use the shared Google OAuth client when their dedicated credentials are absent.

| App | Provider ID | Client ID variable | Secret variable |
| --- | --- | --- | --- |
| Google Docs | `google-docs` | `GOOGLE_DOCS_CLIENT_ID` | `GOOGLE_DOCS_CLIENT_SECRET` |
| Spotify | `spotify` | `SPOTIFY_CLIENT_ID` | `SPOTIFY_CLIENT_SECRET` |
| Microsoft Teams | `microsoft-teams` | `MICROSOFT_TEAMS_CLIENT_ID` | `MICROSOFT_TEAMS_CLIENT_SECRET` |
| Google Meet | `google-meet` | `GOOGLE_MEET_CLIENT_ID` | `GOOGLE_MEET_CLIENT_SECRET` |
| Dropbox | `dropbox` | `DROPBOX_CLIENT_ID` | `DROPBOX_CLIENT_SECRET` |
| Google Forms | `google-forms` | `GOOGLE_FORMS_CLIENT_ID` | `GOOGLE_FORMS_CLIENT_SECRET` |
| Zoom | `zoom` | `ZOOM_CLIENT_ID` | `ZOOM_CLIENT_SECRET` |

Dropbox also supports a token connection. After configuration, use **Apps** to inspect readiness and required scopes. Complete consent, test a read on a sample account, then review the exact target and payload before authorizing any write.
