# ActionBridge Tool Reference (65 Tools)

All tools enforce Zod v4 schema validation, tenant connection lookup, OAuth scope verification, rate limiting, and redacted audit logging. Write/destructive tools default to **disabled** on new MCP endpoints and **require explicit approval**.

## YouTube (13 Tools)

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `youtube_search_videos` | read | `youtube.readonly` or API Key | Search public YouTube videos |
| `youtube_get_video` | read | `youtube.readonly` or API Key | Get metadata, duration, status, statistics |
| `youtube_get_video_statistics` | read | `youtube.readonly` or API Key | Public view/like/comment counts for up to 25 videos |
| `youtube_get_my_channel` | read | `youtube.readonly` | Connected user's YouTube channel metadata & totals |
| `youtube_list_my_videos` | read | `youtube.readonly` | Recent uploads or top viewed videos from connected channel |
| `youtube_list_playlists` | read | `youtube.readonly` | List owned or specified channel playlists |
| `youtube_list_comments` | read | `youtube.readonly` or API Key | List video comment threads |
| `youtube_list_comment_replies` | read | `youtube.readonly` or API Key | List replies to a parent comment |
| `youtube_get_channel_analytics` | read | `yt-analytics.readonly` | Creator-only watch time, avg view duration, subscriber gains |
| `youtube_update_video` | write | `youtube.force-ssl` | Update video title, description, tags, or visibility |
| `youtube_manage_playlist` | write | `youtube.force-ssl` | Create playlist (defaults `private`) or add video |
| `youtube_post_comment` | write | `youtube.force-ssl` | Post top-level comment or reply |
| `youtube_upload_video` | write | `youtube.upload` | SSRF-checked HTTPS media fetch + Resumable Upload (defaults `private`) |

## GitHub (10 Tools)

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `github_list_repositories` | read | `public_repo` / `repo` / App / PAT | List accessible repositories |
| `github_get_repository` | read | `public_repo` / `repo` / App / PAT | Read repository metadata |
| `github_search_issues` | read | `public_repo` / `repo` / App / PAT | Search issues and PRs |
| `github_list_pull_requests` | read | `public_repo` / `repo` / App / PAT | List repository pull requests |
| `github_list_commits` | read | `public_repo` / `repo` / App / PAT | List commits on a branch/SHA |
| `github_read_file` | read | `public_repo` / `repo` / App / PAT | Read UTF-8 file contents (<= 1 MB, path-traversal safe) |
| `github_list_workflow_runs` | read | `public_repo` / `repo` / App / PAT | Read GitHub Actions workflow runs |
| `github_create_issue` | write | `repo` / App / PAT | Create an issue (idempotent) |
| `github_add_issue_comment` | write | `repo` / App / PAT | Comment on an issue or PR (idempotent) |
| `github_create_branch` | write | `repo` / App / PAT | Create branch from base branch |

## Notion (6 Tools)

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `notion_search` | read | `notion:read_content` | Search shared pages & data sources |
| `notion_get_page` | read | `notion:read_content` | Read page properties and child blocks |
| `notion_query_data_source` | read | `notion:read_content` | Query `data_source_id` or resolve `databaseId` -> `data_sources[0]` |
| `notion_create_page` | write | `notion:write_content` | Create page under shared page or data source |
| `notion_append_blocks` | write | `notion:write_content` | Append formatted blocks to page |
| `notion_update_page_properties` | write | `notion:write_content` | Update page properties or trash state |

## Slack (5 Tools)

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `slack_list_conversations` | read | `channels:read` (+ `groups:read` for private) | List accessible channels |
| `slack_get_conversation_info` | read | `channels:read` | Read channel topic and metadata |
| `slack_read_messages` | read | `channels:history` / `groups:history` | Read messages in channels the bot joined |
| `slack_search_messages` | read | `search:read` (user token required) | Search workspace messages |
| `slack_send_message` | write | `chat:write` | Send message or `threadTs` reply |

## Google Calendar (7 Tools)

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `gcal_list_calendars` | read | `calendar.readonly` / `calendar.events` | List accessible calendars |
| `gcal_list_upcoming_events` | read | `calendar.readonly` / `calendar.events` | List upcoming events with timezone support |
| `gcal_get_event` | read | `calendar.readonly` / `calendar.events` | Read single event details |
| `gcal_check_availability` | read | `calendar.freebusy` / `calendar.readonly` | Query free/busy intervals |
| `gcal_create_event` | write | `calendar.events` | Create event with IANA timezone check & duplicate guard |
| `gcal_update_event` | write | `calendar.events` | Patch existing event |
| `gcal_delete_event` | destructive | `calendar.events` | Delete calendar event |

## Discord (4 Tools)

Requires a verified bot token; only server text channels are supported. No user account tokens, direct messages, bulk messages, or mention notifications.

| Tool Name | Action | Description |
| :--- | :--- | :--- |
| `discord_list_servers` | read | List servers the bot belongs to |
| `discord_list_channels` | read | List text channels returned by Discord for a server |
| `discord_get_channel` | read | Inspect a server text channel |
| `discord_send_message` | write | Send one message with all mentions suppressed |

## Todoist (5 Tools)

Requires the account owner's personal API token. Project and task listings use cursor pagination. OAuth is not supported.

| Tool Name | Action | Description |
| :--- | :--- | :--- |
| `todoist_list_projects` | read | List projects |
| `todoist_list_tasks` | read | List active tasks, optionally by project |
| `todoist_get_task` | read | Retrieve one task |
| `todoist_create_task` | write | Create a task with optional due date and priority |
| `todoist_complete_task` | write | Mark a task complete |

## Telegram (2 Tools)

Requires a bot token from [@BotFather](https://t.me/BotFather). The bot can only message people who have started it, and groups or channels it has been added to.

| Tool Name | Action | Description |
| :--- | :--- | :--- |
| `telegram_list_chats` | read | Chats that reached the bot in updates Telegram still holds (up to 24 hours). Not available while the bot has a webhook |
| `telegram_send_message` | write | Send plain text up to 4,096 characters to one chat |

## Google Drive (9 Tools)

Requires a dedicated Google OAuth client and `https://www.googleapis.com/auth/drive.file`. Only files authorized for this app are available; this is not full Drive search. No Google Picker, sharing, or deletion tool is provided.

| Tool Name | Action | Description |
| :--- | :--- | :--- |
| `drive_list_files` | read | List authorized files with name/folder filters |
| `drive_get_file` | read | Retrieve one authorized file's metadata |
| `drive_create_folder` | write | Create a folder |
| `drive_create_text_file` | write | Create a plain-text file up to 50,000 characters |
| `drive_rename_file` | write | Rename one file or folder |
| `sheets_create_spreadsheet` | write | Create an empty spreadsheet |
| `sheets_append_row` | write | Add one row of up to 50 values to a spreadsheet the app can access. Stored as typed, never as formulas |

## Additional read-only tools

These return selected metadata. Listing tools return the first page only. See [app setup](PROVIDERS_OAUTH_SETUP.md#12-token-and-key-apps) for credential formats.

| Tool | Connection | Result |
| --- | --- | --- |
| `docs_get_outline` | Google Drive, drive.file | Document title and top-level tabs for fileId |
| `sheets_get_tabs` | Google Drive, drive.file | Spreadsheet title and sheet names for fileId |
| `gmail_list_labels` | Gmail, gmail.metadata | Label IDs and names |
| `gmail_send_email` | Gmail, gmail.send (opt-in) | Writes: sends plain text to one recipient after approval |
| `outlook_list_folders` | Microsoft Graph, User.Read and Mail.ReadBasic | Folder IDs and names |
| `vercel_list_projects` | Vercel token | Projects |
| `netlify_list_sites` | Netlify token | Sites |
| `railway_list_projects` | Railway account token | Projects |
| `linear_list_teams` | Linear API key | Teams |
| `jira_list_projects` | Jira Cloud scoped token | Projects |
| `trello_list_boards` | Trello API key and token | Boards |
