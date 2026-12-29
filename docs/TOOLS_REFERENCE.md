# ActionBridge tool reference

The built-in registry contains **29 apps and 211 actions**. The table lists the full catalogue. To see the subset your client can call, use `tools/list` with that client's token. Use the permission simulator to see why an action is blocked or requires approval. New writes start blocked.

## Built-in actions

| App | Read | Write | Destructive |
| --- | --- | --- | --- |
| YouTube | `youtube_compare_videos`, `youtube_get_channel_analytics`, `youtube_get_my_channel`, `youtube_get_top_videos_analytics`, `youtube_get_video`, `youtube_get_video_statistics`, `youtube_list_comment_replies`, `youtube_list_comments`, `youtube_list_my_videos`, `youtube_list_playlist_items`, `youtube_list_playlists`, `youtube_search_videos` | `youtube_manage_playlist`, `youtube_post_comment`, `youtube_reply_to_comment`, `youtube_update_video`, `youtube_upload_video` | — |
| GitHub | `github_get_issue`, `github_get_pull_request`, `github_get_repository`, `github_list_branches`, `github_list_commits`, `github_list_issue_comments`, `github_list_pull_request_files`, `github_list_pull_request_reviews`, `github_list_pull_requests`, `github_list_releases`, `github_list_repositories`, `github_list_workflow_runs`, `github_read_file`, `github_search_issues` | `github_add_issue_comment`, `github_create_branch`, `github_create_issue`, `github_create_pull_request`, `github_create_pull_request_review`, `github_create_release`, `github_rerun_workflow`, `github_update_issue` | — |
| Notion | `notion_get_database`, `notion_get_page`, `notion_list_block_children`, `notion_list_comments`, `notion_list_users`, `notion_query_data_source`, `notion_search` | `notion_append_blocks`, `notion_archive_page`, `notion_create_comment`, `notion_create_page`, `notion_update_page_properties` | — |
| Slack | `slack_get_conversation_info`, `slack_get_permalink`, `slack_list_conversations`, `slack_list_users`, `slack_read_messages`, `slack_read_thread`, `slack_search_messages` | `slack_add_reaction`, `slack_send_message`, `slack_set_channel_topic`, `slack_update_message` | — |
| Google Calendar | `gcal_check_availability`, `gcal_detect_conflicts`, `gcal_find_free_slots`, `gcal_get_calendar`, `gcal_get_event`, `gcal_list_calendars`, `gcal_list_upcoming_events`, `gcal_search_events` | `gcal_create_event`, `gcal_quick_add_event`, `gcal_update_event` | `gcal_delete_event` |
| Discord | `discord_get_channel`, `discord_list_active_threads`, `discord_list_channels`, `discord_list_servers`, `discord_read_messages` | `discord_add_reaction`, `discord_create_thread`, `discord_edit_message`, `discord_send_message` | — |
| Todoist | `todoist_get_task`, `todoist_list_labels`, `todoist_list_projects`, `todoist_list_sections`, `todoist_list_tasks` | `todoist_complete_task`, `todoist_create_project`, `todoist_create_task`, `todoist_reopen_task`, `todoist_update_task` | — |
| Google Drive | `docs_get_outline`, `drive_get_file`, `drive_list_files`, `drive_list_permissions`, `drive_read_text_file`, `sheets_get_tabs`, `sheets_read_range` | `drive_copy_file`, `drive_create_folder`, `drive_create_text_file`, `drive_move_file`, `drive_rename_file`, `drive_share_file`, `sheets_append_row`, `sheets_create_spreadsheet` | — |
| Vercel | `vercel_get_deployment`, `vercel_get_deployment_events`, `vercel_get_project`, `vercel_list_deployments`, `vercel_list_projects` | `vercel_redeploy_deployment` | — |
| Netlify | `netlify_get_deploy`, `netlify_get_site`, `netlify_list_deploys`, `netlify_list_sites` | `netlify_trigger_build` | — |
| Railway | `railway_get_project`, `railway_list_deployments`, `railway_list_projects` | `railway_redeploy_deployment` | — |
| Linear | `linear_get_issue`, `linear_list_issues`, `linear_list_teams` | `linear_create_issue`, `linear_update_issue` | — |
| Trello | `trello_list_board_lists`, `trello_list_boards`, `trello_list_cards` | `trello_create_card`, `trello_move_card` | — |
| Jira | `jira_get_issue`, `jira_list_projects`, `jira_search_issues` | `jira_add_comment`, `jira_create_issue` | — |
| Gmail | `gmail_get_message_metadata`, `gmail_get_profile`, `gmail_get_thread_metadata`, `gmail_list_labels`, `gmail_list_messages`, `gmail_list_threads` | `gmail_reply_to_thread`, `gmail_send_email` | — |
| Outlook | `outlook_get_message_headers`, `outlook_list_folder_messages`, `outlook_list_folders`, `outlook_list_messages`, `outlook_search_messages` | — | — |
| Telegram | `telegram_get_bot_info`, `telegram_get_chat`, `telegram_list_chats` | `telegram_edit_message`, `telegram_pin_message`, `telegram_send_message` | — |
| Supabase | `supabase_get_project`, `supabase_get_project_health`, `supabase_list_functions`, `supabase_list_projects` | `supabase_pause_project`, `supabase_restore_project` | — |
| Render | `render_get_deploy`, `render_get_service`, `render_list_deploys`, `render_list_services` | `render_restart_service`, `render_trigger_deploy` | — |
| Google Docs | `gdocs_get_document`, `gdocs_list_documents` | `gdocs_append_text`, `gdocs_create_document`, `gdocs_replace_text` | — |
| Spotify | `spotify_get_playback_state`, `spotify_list_playlists`, `spotify_search_tracks` | `spotify_add_tracks_to_playlist`, `spotify_create_playlist` | — |
| Microsoft Teams | `teams_list_channel_messages`, `teams_list_channels`, `teams_list_joined_teams` | `teams_send_channel_message` | — |
| GitLab | `gitlab_list_issues`, `gitlab_list_merge_requests`, `gitlab_list_pipelines`, `gitlab_list_projects` | `gitlab_create_issue`, `gitlab_trigger_pipeline` | — |
| Google Meet | `gmeet_get_space`, `gmeet_list_conference_records` | `gmeet_create_space` | — |
| Dropbox | `dropbox_list_folder`, `dropbox_search_files` | `dropbox_create_folder`, `dropbox_create_shared_link` | — |
| Asana | `asana_list_projects`, `asana_list_tasks`, `asana_list_workspaces` | `asana_complete_task`, `asana_create_task` | — |
| Figma | `figma_get_file`, `figma_list_comments`, `figma_list_project_files` | `figma_post_comment` | — |
| Google Forms | `gforms_get_form`, `gforms_list_responses` | `gforms_create_form` | — |
| Zoom | `zoom_get_meeting`, `zoom_list_meetings` | `zoom_create_meeting` | — |

## Selected scope and usage notes

Check [app setup](PROVIDERS_OAUTH_SETUP.md) and the Apps screen for connection requirements. The registry lists what the software supports. Live availability also depends on provider permissions and account restrictions.

### YouTube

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

### GitHub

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

### Notion

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `notion_search` | read | `notion:read_content` | Search shared pages & data sources |
| `notion_get_page` | read | `notion:read_content` | Read page properties and child blocks |
| `notion_query_data_source` | read | `notion:read_content` | Query `data_source_id` or resolve `databaseId` -> `data_sources[0]` |
| `notion_create_page` | write | `notion:write_content` | Create page under shared page or data source |
| `notion_append_blocks` | write | `notion:write_content` | Append formatted blocks to page |
| `notion_update_page_properties` | write | `notion:write_content` | Update page properties or trash state |

### Slack

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `slack_list_conversations` | read | `channels:read` (+ `groups:read` for private) | List accessible channels |
| `slack_get_conversation_info` | read | `channels:read` | Read channel topic and metadata |
| `slack_read_messages` | read | `channels:history` / `groups:history` | Read messages in channels the bot joined |
| `slack_search_messages` | read | `search:read` (user token required) | Search workspace messages |
| `slack_send_message` | write | `chat:write` | Send message or `threadTs` reply |

### Google Calendar

| Tool Name | Action | Required Scope / Auth | Description |
| :--- | :--- | :--- | :--- |
| `gcal_list_calendars` | read | `calendar.readonly` / `calendar.events` | List accessible calendars |
| `gcal_list_upcoming_events` | read | `calendar.readonly` / `calendar.events` | List upcoming events with timezone support |
| `gcal_get_event` | read | `calendar.readonly` / `calendar.events` | Read single event details |
| `gcal_check_availability` | read | `calendar.freebusy` / `calendar.readonly` | Query free/busy intervals |
| `gcal_create_event` | write | `calendar.events` | Create event with IANA timezone check & duplicate guard |
| `gcal_update_event` | write | `calendar.events` | Patch existing event |
| `gcal_delete_event` | destructive | `calendar.events` | Delete calendar event |

### Discord

Requires a verified bot token; only server text channels are supported. No user account tokens, direct messages, bulk messages, or mention notifications.

| Tool Name | Action | Description |
| :--- | :--- | :--- |
| `discord_list_servers` | read | List servers the bot belongs to |
| `discord_list_channels` | read | List text channels returned by Discord for a server |
| `discord_get_channel` | read | Inspect a server text channel |
| `discord_send_message` | write | Send one message with all mentions suppressed |

### Todoist

Requires the account owner's personal API token. Project and task listings use cursor pagination. OAuth is not supported.

| Tool Name | Action | Description |
| :--- | :--- | :--- |
| `todoist_list_projects` | read | List projects |
| `todoist_list_tasks` | read | List active tasks, optionally by project |
| `todoist_get_task` | read | Retrieve one task |
| `todoist_create_task` | write | Create a task with optional due date and priority |
| `todoist_complete_task` | write | Mark a task complete |

### Telegram

Requires a bot token from [@BotFather](https://t.me/BotFather). The bot can only message people who have started it, and groups or channels it has been added to.

| Tool Name | Action | Description |
| :--- | :--- | :--- |
| `telegram_list_chats` | read | Chats that reached the bot in updates Telegram still holds (up to 24 hours). Not available while the bot has a webhook |
| `telegram_send_message` | write | Send plain text up to 4,096 characters to one chat |

### Google Drive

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

### Additional tools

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
