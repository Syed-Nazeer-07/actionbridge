import type { WorkflowRetryPolicy, WorkflowStep, WorkflowTriggerType } from '@actionbridge/shared';

export interface WorkflowTemplateDefinition {
  key: string;
  name: string;
  description: string;
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  steps: WorkflowStep[];
  retryPolicy: WorkflowRetryPolicy;
}

export const WORKFLOW_TEMPLATES: WorkflowTemplateDefinition[] = [
  {
    key: 'github-issue-to-slack',
    name: 'GitHub Issue Opened -> Slack Alert',
    description:
      'Formats incoming GitHub issue opened webhooks and posts a notification to a Slack channel.',
    triggerType: 'webhook_github',
    triggerConfig: {
      event: 'issues',
      action: 'opened',
    },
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
    retryPolicy: {
      maxAttempts: 3,
      backoffMs: 1000,
      backoffType: 'exponential',
    },
  },
  {
    key: 'youtube-stats-to-notion',
    name: 'Daily YouTube Channel Report -> Notion Page',
    description:
      'Fetches latest YouTube channel videos every morning and saves a summary report page in Notion.',
    triggerType: 'schedule',
    triggerConfig: {
      cron: '0 8 * * *',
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
  ['todoist','todoist_create_task','Todoist task','content',{}],
  ['google-drive','drive_create_text_file','Drive text file','content',{name:'ActionBridge note.txt'}],
  ['discord','discord_send_message','Discord message','content',{channelId:'REPLACE_CHANNEL_ID'}],
  ['notion','notion_create_page','Notion page','contentMarkdown',{parentPageId:'REPLACE_PAGE_ID',title:'ActionBridge note'}],
] as const;
for (const [provider, toolName, label, field, destination] of destinations) {
  for (const issue of [true, false]) {
    WORKFLOW_TEMPLATES.push({
      key: (issue ? 'issue-' : 'note-') + provider,
      name: (issue ? 'GitHub issue' : 'Manual note') + ' → ' + label,
      description: 'Create a ' + label + ' from ' + (issue ? 'a newly opened issue.' : 'the note in a manual run.'),
      triggerType: issue ? 'webhook_github' : 'manual',
      triggerConfig: issue ? {event:'issues',action:'opened'} : {},
      steps: [{
        id:'deliver',name:'Create ' + label,type:'action',provider,toolName,
        inputMapping:{...destination,[field]:issue ? '{{trigger.repository.full_name}} #{{trigger.issue.number}}: {{trigger.issue.title}} {{trigger.issue.html_url}}' : '{{trigger.note}}'},
      }],
      retryPolicy:{maxAttempts:3,backoffMs:1000,backoffType:'exponential'},
    });
  }
}
