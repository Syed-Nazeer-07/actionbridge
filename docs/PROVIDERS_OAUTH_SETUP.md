# Provider OAuth & Credential Setup Guide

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
- **Alternative:** **Fine-Grained PAT** validated live against `GET /user`.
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
