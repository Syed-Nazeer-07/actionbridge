import type { WorkflowRetryPolicy, WorkflowStep, WorkflowTriggerType } from '@actionbridge/shared';

export type WorkflowTemplateCategory =
  | 'Development'
  | 'Operations'
  | 'Productivity'
  | 'Communication'
  | 'Media';

export interface WorkflowTemplateDefinition {
  key: string;
  name: string;
  description: string;
  category: WorkflowTemplateCategory;
  featured: boolean;
  workflowSummary: string;
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  supportedTriggers: WorkflowTriggerType[];
  externalSetup: string[];
  sampleTriggerPayload: Record<string, unknown>;
  sampleFixtures: Record<string, unknown>;
  steps: WorkflowStep[];
  retryPolicy: WorkflowRetryPolicy;
}

const DEFAULT_RETRY: WorkflowRetryPolicy = {
  maxAttempts: 3,
  backoffMs: 1000,
  backoffType: 'exponential',
};

const SAMPLE_GITHUB_ISSUE_PAYLOAD = {
  repository: { full_name: 'acme/actionbridge' },
  issue: {
    number: 42,
    title: 'Add webhook retry alert',
    html_url: 'https://github.com/acme/actionbridge/issues/42',
  },
};

export const WORKFLOW_TEMPLATES: WorkflowTemplateDefinition[] = [
  {
    key: 'developer-assistant',
    name: 'Developer assistant',
    description:
      'Turns newly opened GitHub issues into prioritized Todoist tasks and posts a summary alert to Slack.',
    category: 'Development',
    featured: true,
    workflowSummary: 'GitHub issue → Todoist → Slack',
    triggerType: 'webhook_github',
    triggerConfig: { event: 'issues', action: 'opened' },
    supportedTriggers: ['webhook_github', 'manual'],
    externalSetup: [
      'Register a GitHub Issues webhook pointing to this workflow after saving.',
      'Replace C_GENERAL_REPLACE_ME with your target Slack channel ID.',
      'Review write approval settings for Todoist and Slack before enabling automated writes.',
    ],
    sampleTriggerPayload: SAMPLE_GITHUB_ISSUE_PAYLOAD,
    sampleFixtures: {},
    steps: [
      {
        id: 'format_issue',
        name: 'Format Issue Summary',
        type: 'transform',
        outputTemplate: {
          title: '[{{trigger.repository.full_name}}] #{{trigger.issue.number}} {{trigger.issue.title}}',
          details: 'Issue link: {{trigger.issue.html_url}}',
          slackText:
            'New GitHub issue #{{trigger.issue.number}} in {{trigger.repository.full_name}}: {{trigger.issue.title}} ({{trigger.issue.html_url}})',
        },
      },
      {
        id: 'create_todoist_task',
        name: 'Create Todoist Task',
        type: 'action',
        provider: 'todoist',
        toolName: 'todoist_create_task',
        inputMapping: {
          content: '{{steps.format_issue.data.title}}',
          description: '{{steps.format_issue.data.details}}',
          priority: 3,
        },
      },
      {
        id: 'notify_slack',
        name: 'Notify Slack Channel',
        type: 'action',
        provider: 'slack',
        toolName: 'slack_send_message',
        inputMapping: {
          channelId: 'C_GENERAL_REPLACE_ME',
          text: '{{steps.format_issue.data.slackText}}',
        },
      },
    ],
    retryPolicy: DEFAULT_RETRY,
  },
  {
    key: 'deployment-monitor',
    name: 'Deployment monitor',
    description:
      'Polls Render service deployments on a schedule and alerts a Telegram chat when the latest deploy fails.',
    category: 'Operations',
    featured: true,
    workflowSummary: 'Failed deployment → Telegram notification',
    triggerType: 'schedule',
    triggerConfig: { cron: '*/15 * * * *' },
    supportedTriggers: ['schedule', 'webhook_incoming', 'manual'],
    externalSetup: [
      'Replace srv-REPLACE_ME with your Render service ID.',
      'Replace @replace_chat_id with your Telegram chat ID or @channel (use telegram_list_chats to find it).',
      'Ensure your Telegram bot has permission to send messages to the target chat.',
    ],
    sampleTriggerPayload: { note: 'Scheduled deployment check' },
    sampleFixtures: {
      check_deploys: {
        items: [
          {
            id: 'dep-demo-99',
            status: 'build_failed',
            trigger: 'new_commit',
            createdAt: '2026-12-29T08:00:00Z',
            commitId: 'a1b2c3d',
          },
        ],
      },
    },
    steps: [
      {
        id: 'check_deploys',
        name: 'Check Latest Render Deploys',
        type: 'action',
        provider: 'render',
        toolName: 'render_list_deploys',
        inputMapping: {
          serviceId: 'srv-REPLACE_ME',
        },
      },
      {
        id: 'is_failed',
        name: 'Latest Deploy Failed?',
        type: 'condition',
        matchMode: 'all',
        onFalse: 'halt',
        rules: [
          {
            path: 'steps.check_deploys.data.items[0].status',
            operator: 'contains',
            value: 'failed',
          },
        ],
      },
      {
        id: 'format_alert',
        name: 'Format Failure Alert',
        type: 'transform',
        outputTemplate: {
          message:
            'Render deploy {{steps.check_deploys.data.items[0].id}} failed (status: {{steps.check_deploys.data.items[0].status}}, commit: {{steps.check_deploys.data.items[0].commitId}}).',
        },
      },
      {
        id: 'notify_telegram',
        deduplicateBy: 'steps.check_deploys.data.items[0].id',
        name: 'Send Telegram Alert',
        type: 'action',
        provider: 'telegram',
        toolName: 'telegram_send_message',
        inputMapping: {
          chatId: '@replace_chat_id',
          text: '{{steps.format_alert.data.message}}',
        },
      },
    ],
    retryPolicy: {
      maxAttempts: 3,
      backoffMs: 1500,
      backoffType: 'exponential',
    },
  },
  {
    key: 'assignment-tracker',
    name: 'Assignment tracker',
    description:
      'Checks upcoming Google Calendar deadlines each morning and adds a high-priority Todoist reminder.',
    category: 'Productivity',
    featured: true,
    workflowSummary: 'Calendar deadline → Todoist reminder',
    triggerType: 'schedule',
    triggerConfig: { cron: '0 7 * * *' },
    supportedTriggers: ['schedule', 'manual'],
    externalSetup: [
      'Connect Google Calendar with at least read-only access to your primary calendar.',
      'Confirm your Todoist workspace token has permission to create tasks.',
    ],
    sampleTriggerPayload: { note: 'Daily assignment scan' },
    sampleFixtures: {
      fetch_deadlines: {
        events: [
          {
            id: 'demo-deadline',
            summary: 'Distributed Systems Lab 4',
            start: { dateTime: '2026-12-30T17:00:00Z' },
            htmlLink: 'https://calendar.google.com/event?eid=demo',
          },
        ],
      },
    },
    steps: [
      {
        id: 'fetch_deadlines',
        name: 'Fetch Upcoming Calendar Deadlines',
        type: 'action',
        provider: 'google-calendar',
        toolName: 'gcal_list_upcoming_events',
        inputMapping: {
          calendarId: 'primary',
          maxResults: 10,
        },
      },
      {
        id: 'has_deadline',
        name: 'Upcoming Event Found?',
        type: 'condition',
        matchMode: 'all',
        onFalse: 'halt',
        rules: [
          {
            path: 'steps.fetch_deadlines.data.events[0].summary',
            operator: 'exists',
          },
        ],
      },
      {
        id: 'format_reminder',
        name: 'Format Todoist Reminder',
        type: 'transform',
        outputTemplate: {
          title: 'Deadline: {{steps.fetch_deadlines.data.events[0].summary}}',
          notes:
            'Starts: {{steps.fetch_deadlines.data.events[0].start.dateTime}}\nLink: {{steps.fetch_deadlines.data.events[0].htmlLink}}',
        },
      },
      {
        id: 'create_reminder',
        deduplicateBy: 'steps.fetch_deadlines.data.events[0].id',
        name: 'Create Todoist Reminder',
        type: 'action',
        provider: 'todoist',
        toolName: 'todoist_create_task',
        inputMapping: {
          content: '{{steps.format_reminder.data.title}}',
          description: '{{steps.format_reminder.data.notes}}',
          priority: 4,
        },
      },
    ],
    retryPolicy: DEFAULT_RETRY,
  },
  {
    key: 'meeting-assistant',
    name: 'Meeting assistant',
    description:
      'Reads your next Google Calendar meeting on weekdays and creates a prepared notes page in Notion.',
    category: 'Productivity',
    featured: true,
    workflowSummary: 'Calendar event → Notion page',
    triggerType: 'schedule',
    triggerConfig: { cron: '30 8 * * 1-5' },
    supportedTriggers: ['schedule', 'manual'],
    externalSetup: [
      'Share the parent Notion page with your ActionBridge integration.',
      'Replace REPLACE_WITH_NOTION_PAGE_ID with your Notion parent page ID.',
    ],
    sampleTriggerPayload: { note: 'Weekday meeting prep' },
    sampleFixtures: {
      fetch_events: {
        events: [
          {
            id: 'demo-meeting',
            summary: 'Weekly Architecture Sync',
            start: { dateTime: '2026-12-29T10:00:00Z' },
            htmlLink: 'https://calendar.google.com/event?eid=arch-sync',
          },
        ],
      },
    },
    steps: [
      {
        id: 'fetch_events',
        name: 'Fetch Upcoming Meetings',
        type: 'action',
        provider: 'google-calendar',
        toolName: 'gcal_list_upcoming_events',
        inputMapping: {
          calendarId: 'primary',
          maxResults: 5,
        },
      },
      {
        id: 'has_meeting',
        name: 'Meeting Scheduled?',
        type: 'condition',
        matchMode: 'all',
        onFalse: 'halt',
        rules: [
          {
            path: 'steps.fetch_events.data.events[0].summary',
            operator: 'exists',
          },
        ],
      },
      {
        id: 'build_notes',
        name: 'Build Meeting Notes Template',
        type: 'transform',
        outputTemplate: {
          title: 'Meeting notes: {{steps.fetch_events.data.events[0].summary}}',
          markdown:
            '# {{steps.fetch_events.data.events[0].summary}}\nStart: {{steps.fetch_events.data.events[0].start.dateTime}}\nCalendar link: {{steps.fetch_events.data.events[0].htmlLink}}\n\n## Agenda\n- \n\n## Action items\n- ',
        },
      },
      {
        id: 'create_meeting_page',
        deduplicateBy: 'steps.fetch_events.data.events[0].id',
        name: 'Create Notion Meeting Page',
        type: 'action',
        provider: 'notion',
        toolName: 'notion_create_page',
        inputMapping: {
          parentPageId: 'REPLACE_WITH_NOTION_PAGE_ID',
          title: '{{steps.build_notes.data.title}}',
          contentMarkdown: '{{steps.build_notes.data.markdown}}',
        },
      },
    ],
    retryPolicy: DEFAULT_RETRY,
  },
  {
    key: 'content-creator',
    name: 'Content creator',
    description:
      'Pulls top YouTube channel video analytics weekly and appends a raw snapshot row to Google Sheets.',
    category: 'Media',
    featured: true,
    workflowSummary: 'YouTube analytics → Google Sheets',
    triggerType: 'schedule',
    triggerConfig: { cron: '0 9 * * 1' },
    supportedTriggers: ['schedule', 'manual'],
    externalSetup: [
      'Create a target Google Sheet via ActionBridge or grant drive.file access to the spreadsheet.',
      'Replace REPLACE_SPREADSHEET_ID with the target Google Sheets file ID.',
    ],
    sampleTriggerPayload: { note: 'Weekly creator analytics sync' },
    sampleFixtures: {
      fetch_top_videos: {
        channelTitle: 'ActionBridge Channel',
        videos: [
          {
            title: 'MCP Approvals Deep Dive',
            viewCount: 12450,
            likeCount: 680,
            url: 'https://youtube.com/watch?v=demo123',
          },
        ],
      },
    },
    steps: [
      {
        id: 'fetch_top_videos',
        name: 'Fetch Top YouTube Videos',
        type: 'action',
        provider: 'youtube',
        toolName: 'youtube_list_my_videos',
        inputMapping: {
          maxResults: 5,
          sortBy: 'views',
        },
      },
      {
        id: 'format_row',
        name: 'Format Spreadsheet Row',
        type: 'transform',
        outputTemplate: {
          channel: '{{steps.fetch_top_videos.data.channelTitle}}',
          title: '{{steps.fetch_top_videos.data.videos[0].title}}',
          views: '{{steps.fetch_top_videos.data.videos[0].viewCount}}',
          likes: '{{steps.fetch_top_videos.data.videos[0].likeCount}}',
        },
      },
      {
        id: 'append_sheet',
        name: 'Append Row to Google Sheets',
        type: 'action',
        provider: 'google-drive',
        toolName: 'sheets_append_row',
        inputMapping: {
          fileId: 'REPLACE_SPREADSHEET_ID',
          values: [
            '{{steps.fetch_top_videos.data.channelTitle}}',
            '{{steps.fetch_top_videos.data.videos[0].title}}',
            '{{steps.fetch_top_videos.data.videos[0].viewCount}}',
            '{{steps.fetch_top_videos.data.videos[0].likeCount}}',
          ],
        },
      },
    ],
    retryPolicy: {
      maxAttempts: 3,
      backoffMs: 1500,
      backoffType: 'exponential',
    },
  },
  {
    key: 'daily-productivity',
    name: 'Daily productivity',
    description:
      'Combines upcoming Google Calendar events and active Todoist tasks into a morning Telegram summary.',
    category: 'Productivity',
    featured: true,
    workflowSummary: 'Calendar + Todoist → Telegram summary',
    triggerType: 'schedule',
    triggerConfig: { cron: '0 8 * * 1-5' },
    supportedTriggers: ['schedule', 'manual'],
    externalSetup: [
      'Replace @replace_chat_id with your Telegram chat ID or @channel.',
      'Connect Google Calendar and Todoist before activating the weekday schedule.',
    ],
    sampleTriggerPayload: { note: 'Morning briefing' },
    sampleFixtures: {
      fetch_calendar: {
        events: [
          {
            summary: 'Sprint Standup',
            start: { dateTime: '2026-12-29T09:30:00Z' },
          },
        ],
      },
      fetch_tasks: {
        results: [
          { content: 'Review pull request #128' },
        ],
      },
    },
    steps: [
      {
        id: 'fetch_calendar',
        name: 'Fetch Today Calendar Events',
        type: 'action',
        provider: 'google-calendar',
        toolName: 'gcal_list_upcoming_events',
        inputMapping: {
          calendarId: 'primary',
          maxResults: 5,
        },
      },
      {
        id: 'fetch_tasks',
        name: 'Fetch Active Todoist Tasks',
        type: 'action',
        provider: 'todoist',
        toolName: 'todoist_list_tasks',
        inputMapping: {},
      },
      {
        id: 'compose_digest',
        name: 'Compose Morning Digest',
        type: 'transform',
        outputTemplate: {
          summary:
            'Good morning! First event: {{steps.fetch_calendar.data.events[0].summary}} ({{steps.fetch_calendar.data.events[0].start.dateTime}}). Top task: {{steps.fetch_tasks.data.results[0].content}}.',
        },
      },
      {
        id: 'send_summary',
        name: 'Send Telegram Summary',
        type: 'action',
        provider: 'telegram',
        toolName: 'telegram_send_message',
        inputMapping: {
          chatId: '@replace_chat_id',
          text: '{{steps.compose_digest.data.summary}}',
        },
      },
    ],
    retryPolicy: DEFAULT_RETRY,
  },
  {
    key: 'project-tracker',
    name: 'Project tracker',
    description:
      'Captures newly opened GitHub issues as structured tracking pages in your Notion workspace.',
    category: 'Development',
    featured: true,
    workflowSummary: 'GitHub issue → Notion database',
    triggerType: 'webhook_github',
    triggerConfig: { event: 'issues', action: 'opened' },
    supportedTriggers: ['webhook_github', 'manual'],
    externalSetup: [
      'Register a GitHub Issues webhook for your repository after creating the workflow.',
      'Share your target Notion database/parent page with ActionBridge.',
      'Replace REPLACE_WITH_NOTION_PAGE_ID with the Notion parent page ID.',
    ],
    sampleTriggerPayload: SAMPLE_GITHUB_ISSUE_PAYLOAD,
    sampleFixtures: {},
    steps: [
      {
        id: 'format_record',
        name: 'Format Tracking Record',
        type: 'transform',
        outputTemplate: {
          title: 'Issue #{{trigger.issue.number}}: {{trigger.issue.title}}',
          markdown:
            'Repository: {{trigger.repository.full_name}}\nIssue: #{{trigger.issue.number}}\nLink: {{trigger.issue.html_url}}',
        },
      },
      {
        id: 'save_to_notion',
        name: 'Create Notion Tracking Page',
        type: 'action',
        provider: 'notion',
        toolName: 'notion_create_page',
        inputMapping: {
          parentPageId: 'REPLACE_WITH_NOTION_PAGE_ID',
          title: '{{steps.format_record.data.title}}',
          contentMarkdown: '{{steps.format_record.data.markdown}}',
        },
      },
    ],
    retryPolicy: DEFAULT_RETRY,
  },
  {
    key: 'email-organizer',
    name: 'Email organizer',
    description:
      'Checks recent Gmail inbox headers on a schedule and converts the latest email into a Todoist task (metadata only).',
    category: 'Communication',
    featured: true,
    workflowSummary: 'Matching email → Task creation',
    triggerType: 'schedule',
    triggerConfig: { cron: '*/30 * * * *' },
    supportedTriggers: ['schedule', 'manual'],
    externalSetup: [
      'Connect Gmail with metadata read scope (bodies are never downloaded).',
      'Connect Todoist so tasks can be created after review or authorization.',
    ],
    sampleTriggerPayload: { note: 'Scheduled inbox check' },
    sampleFixtures: {
      list_inbox: {
        messages: [{ id: 'msg_demo_001', threadId: 'thr_demo_001' }],
      },
      inspect_headers: {
        id: 'msg_demo_001',
        headers: {
          subject: 'Action needed: Approve vendor invoice',
          from: 'billing@example.org',
          date: 'Tue, 29 Dec 2026 07:45:00 +0000',
        },
      },
    },
    steps: [
      {
        id: 'list_inbox',
        name: 'List Recent Inbox Messages',
        type: 'action',
        provider: 'gmail',
        toolName: 'gmail_list_messages',
        inputMapping: {
          labelIds: ['INBOX'],
          maxResults: 10,
        },
      },
      {
        id: 'has_message',
        name: 'Message Available?',
        type: 'condition',
        matchMode: 'all',
        onFalse: 'halt',
        rules: [
          {
            path: 'steps.list_inbox.data.messages[0].id',
            operator: 'exists',
          },
        ],
      },
      {
        id: 'inspect_headers',
        name: 'Inspect Email Headers',
        type: 'action',
        provider: 'gmail',
        toolName: 'gmail_get_message_metadata',
        inputMapping: {
          messageId: '{{steps.list_inbox.data.messages[0].id}}',
        },
      },
      {
        id: 'format_task',
        name: 'Format Task From Email',
        type: 'transform',
        outputTemplate: {
          title: 'Follow up: {{steps.inspect_headers.data.headers.subject}}',
          description:
            'From: {{steps.inspect_headers.data.headers.from}}\nDate: {{steps.inspect_headers.data.headers.date}}',
        },
      },
      {
        id: 'create_task',
        deduplicateBy: 'steps.list_inbox.data.messages[0].id',
        name: 'Create Todoist Task',
        type: 'action',
        provider: 'todoist',
        toolName: 'todoist_create_task',
        inputMapping: {
          content: '{{steps.format_task.data.title}}',
          description: '{{steps.format_task.data.description}}',
          priority: 2,
        },
      },
    ],
    retryPolicy: DEFAULT_RETRY,
  },
  {
    key: 'github-issue-to-slack',
    name: 'GitHub Issue Opened -> Slack Alert',
    description:
      'Formats incoming GitHub issue opened webhooks and posts a notification to a Slack channel.',
    category: 'Development',
    featured: false,
    workflowSummary: 'GitHub issue → Slack alert',
    triggerType: 'webhook_github',
    triggerConfig: {
      event: 'issues',
      action: 'opened',
    },
    supportedTriggers: ['webhook_github', 'manual'],
    externalSetup: [
      'Register a GitHub Issues webhook for your repository.',
      'Replace C_GENERAL_REPLACE_ME with your target Slack channel ID.',
    ],
    sampleTriggerPayload: SAMPLE_GITHUB_ISSUE_PAYLOAD,
    sampleFixtures: {},
    steps: [
      {
        id: 'format_notification',
        name: 'Format Slack Notification',
        type: 'transform',
        outputTemplate: {
          message:
            'New GitHub Issue #{{trigger.issue.number}} in {{trigger.repository.full_name}}: {{trigger.issue.title}} ({{trigger.issue.html_url}})',
        },
      },
      {
        id: 'notify_slack',
        name: 'Post to Slack Channel',
        type: 'action',
        provider: 'slack',
        toolName: 'slack_send_message',
        inputMapping: {
          channelId: 'C_GENERAL_REPLACE_ME',
          text: '{{steps.format_notification.data.message}}',
        },
      },
    ],
    retryPolicy: DEFAULT_RETRY,
  },
  {
    key: 'youtube-stats-to-notion',
    name: 'Daily YouTube Channel Report -> Notion Page',
    description:
      'Fetches latest YouTube channel videos every morning and saves a summary report page in Notion.',
    category: 'Media',
    featured: false,
    workflowSummary: 'YouTube stats → Notion report',
    triggerType: 'schedule',
    triggerConfig: {
      cron: '0 8 * * *',
    },
    supportedTriggers: ['schedule', 'manual'],
    externalSetup: [
      'Share the parent Notion page with your ActionBridge integration.',
      'Replace REPLACE_WITH_SHARED_NOTION_PAGE_ID with your Notion parent page ID.',
    ],
    sampleTriggerPayload: { note: 'Daily YouTube snapshot' },
    sampleFixtures: {
      fetch_videos: {
        channelTitle: 'Sample channel',
        videos: [
          {
            title: 'Demo video',
            viewCount: 120,
            likeCount: 8,
            url: 'https://example.org/video',
          },
        ],
      },
    },
    steps: [
      {
        id: 'fetch_videos',
        name: 'Fetch Top YouTube Videos',
        type: 'action',
        provider: 'youtube',
        toolName: 'youtube_list_my_videos',
        inputMapping: {
          maxResults: 5,
          sortBy: 'views',
        },
      },
      {
        id: 'build_report',
        name: 'Build Notion Summary Report',
        type: 'transform',
        outputTemplate: {
          title: 'YouTube Daily Snapshot - {{steps.fetch_videos.data.channelTitle}}',
          markdown:
            '# Top Video: {{steps.fetch_videos.data.videos[0].title}}\nViews: {{steps.fetch_videos.data.videos[0].viewCount}} | Likes: {{steps.fetch_videos.data.videos[0].likeCount}}\nLink: {{steps.fetch_videos.data.videos[0].url}}',
        },
      },
      {
        id: 'save_notion',
        name: 'Create Notion Report Page',
        type: 'action',
        provider: 'notion',
        toolName: 'notion_create_page',
        inputMapping: {
          parentPageId: 'REPLACE_WITH_SHARED_NOTION_PAGE_ID',
          title: '{{steps.build_report.data.title}}',
          contentMarkdown: '{{steps.build_report.data.markdown}}',
        },
      },
    ],
    retryPolicy: {
      maxAttempts: 3,
      backoffMs: 1500,
      backoffType: 'exponential',
    },
  },
];

// Reuse one issue trigger and one manual payload convention across destinations.
// Consent remains unset until the owner selects an authorization mode.
const destinations = [
  ['todoist', 'todoist_create_task', 'Todoist task', 'content', {}, 'Productivity', []],
  [
    'google-drive',
    'drive_create_text_file',
    'Drive text file',
    'content',
    { name: 'ActionBridge note.txt' },
    'Productivity',
    ['Ensure Google Drive file permission is granted when connecting.'],
  ],
  [
    'discord',
    'discord_send_message',
    'Discord message',
    'content',
    { channelId: 'REPLACE_CHANNEL_ID' },
    'Communication',
    ['Replace REPLACE_CHANNEL_ID with your target Discord channel ID.'],
  ],
  [
    'notion',
    'notion_create_page',
    'Notion page',
    'contentMarkdown',
    { parentPageId: 'REPLACE_PAGE_ID', title: 'ActionBridge note' },
    'Productivity',
    ['Replace REPLACE_PAGE_ID with your shared Notion parent page ID.'],
  ],
] as const;

for (const [provider, toolName, label, field, destination, category, setupNotes] of destinations) {
  for (const issue of [true, false]) {
    WORKFLOW_TEMPLATES.push({
      key: (issue ? 'issue-' : 'note-') + provider,
      name: (issue ? 'GitHub issue' : 'Manual note') + ' → ' + label,
      description:
        'Create a ' + label + ' from ' + (issue ? 'a newly opened issue.' : 'the note in a manual run.'),
      category: issue ? 'Development' : category,
      featured: false,
      workflowSummary: (issue ? 'GitHub issue' : 'Manual note') + ' → ' + label,
      triggerType: issue ? 'webhook_github' : 'manual',
      triggerConfig: issue ? { event: 'issues', action: 'opened' } : {},
      supportedTriggers: issue ? ['webhook_github', 'manual'] : ['manual', 'webhook_incoming'],
      externalSetup: [
        ...(issue ? ['Register a GitHub Issues webhook pointing to this workflow.'] : []),
        ...setupNotes,
      ],
      sampleTriggerPayload: issue ? SAMPLE_GITHUB_ISSUE_PAYLOAD : { note: 'Sample note from ActionBridge' },
      sampleFixtures: {},
      steps: [
        {
          id: 'deliver',
          name: 'Create ' + label,
          type: 'action',
          provider,
          toolName,
          inputMapping: {
            ...destination,
            [field]: issue
              ? '{{trigger.repository.full_name}} #{{trigger.issue.number}}: {{trigger.issue.title}} {{trigger.issue.html_url}}'
              : '{{trigger.note}}',
          },
        },
      ],
      retryPolicy: DEFAULT_RETRY,
    });
  }
}
