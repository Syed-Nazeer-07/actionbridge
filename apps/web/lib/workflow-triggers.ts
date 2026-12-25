// What each trigger hands to the steps, and how to say a workflow in words.
// Paths match what the API stores as the run's trigger payload.
import { actionLabel } from '@/components/app/ui';
import { providerName } from '@/lib/provider-directory';

export type TriggerType = 'manual' | 'schedule' | 'webhook_github' | 'webhook_slack' | 'webhook_incoming';

export interface TriggerVariable { path: string; label: string; sample: string | number }

export const TRIGGER_OPTIONS: Array<{ value: TriggerType; label: string; short: string }> = [
  { value: 'manual', label: 'I press Run', short: 'You press Run' },
  { value: 'schedule', label: 'On a schedule', short: 'On a schedule' },
  { value: 'webhook_github', label: 'GitHub sends an event', short: 'GitHub event' },
  { value: 'webhook_slack', label: 'Slack sends an event', short: 'Slack event' },
  { value: 'webhook_incoming', label: 'Another app calls a web address', short: 'Web address called' },
];

export const TRIGGER_VARIABLES: Record<TriggerType, TriggerVariable[]> = {
  manual: [{ path: 'note', label: 'Note', sample: 'Review onboarding' }],
  schedule: [
    { path: 'scheduledAt', label: 'Scheduled time', sample: '2026-01-05T08:00:00.000Z' },
    { path: 'cron', label: 'Schedule', sample: '0 8 * * *' },
  ],
  webhook_github: [
    { path: 'repository.full_name', label: 'Repository', sample: 'demo/project' },
    { path: 'issue.number', label: 'Issue number', sample: 12 },
    { path: 'issue.title', label: 'Issue title', sample: 'Review onboarding' },
    { path: 'issue.html_url', label: 'Issue link', sample: 'https://example.org/issues/12' },
  ],
  webhook_slack: [
    { path: 'event.text', label: 'Message text', sample: 'Review onboarding' },
    { path: 'event.channel', label: 'Channel ID', sample: 'C12345678' },
    { path: 'event.user', label: 'Sender ID', sample: 'U12345678' },
  ],
  webhook_incoming: [{ path: 'message', label: 'Message', sample: 'Review onboarding' }],
};

export function variablesFor(trigger: string): TriggerVariable[] {
  return TRIGGER_VARIABLES[trigger as TriggerType] ?? TRIGGER_VARIABLES.manual;
}

export function sampleFor(trigger: string): Record<string, unknown> {
  const sample: Record<string, unknown> = {};
  for (const { path, sample: value } of variablesFor(trigger)) {
    const keys = path.split('.');
    let node = sample;
    for (const key of keys.slice(0, -1)) node = (node[key] ??= {}) as Record<string, unknown>;
    node[keys.at(-1)!] = value;
  }
  return sample;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export type Schedule =
  | { kind: 'hourly' }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; day: number }
  | { kind: 'custom' };

export function readSchedule(cron: string): Schedule {
  if (cron.trim() === '0 * * * *') return { kind: 'hourly' };
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6])$/.exec(cron.trim());
  if (!match || Number(match[1]) > 59 || Number(match[2]) > 23) return { kind: 'custom' };
  const time = `${match[2]!.padStart(2, '0')}:${match[1]!.padStart(2, '0')}`;
  return match[3] === '*' ? { kind: 'daily', time } : { kind: 'weekly', time, day: Number(match[3]) };
}

export function writeSchedule(kind: 'hourly' | 'daily' | 'weekly', time = '09:00', day = 1): string {
  if (kind === 'hourly') return '0 * * * *';
  const [hour, minute] = time.split(':').map(Number);
  return `${minute ?? 0} ${hour ?? 9} * * ${kind === 'weekly' ? day : '*'}`;
}

export function describeTrigger(type: string, config: Record<string, unknown>): string {
  if (type === 'manual') return 'When you press Run';
  if (type === 'webhook_slack') return 'When Slack sends an event';
  if (type === 'webhook_incoming') return 'When another app calls its web address';
  if (type === 'webhook_github') {
    return config.event === 'issues' && config.action === 'opened' ? 'When a GitHub issue opens' : 'When GitHub sends an event';
  }
  if (type !== 'schedule') return type;
  const cron = typeof config.cron === 'string' ? config.cron : '';
  const schedule = readSchedule(cron);
  if (schedule.kind === 'hourly') return 'Every hour';
  if (schedule.kind === 'daily') return `Every day at ${schedule.time} UTC`;
  if (schedule.kind === 'weekly') return `Every ${DAYS[schedule.day]} at ${schedule.time} UTC`;
  return cron ? `On the schedule ${cron} (UTC)` : 'On a schedule';
}

export function describeSteps(steps: unknown[]): string {
  const list = steps.filter((step): step is Record<string, unknown> => !!step && typeof step === 'object');
  const actions = list.flatMap((step) => {
    if (step.type === 'http') {
      const host = /^https:\/\/([^/?#]+)/.exec(String(step.url ?? ''))?.[1];
      return [`${String(step.method ?? 'GET')} request to ${host ?? 'a web API'}`];
    }
    if (step.type !== 'action' || typeof step.toolName !== 'string' || !step.toolName) return [];
    return [`${actionLabel(step.toolName)} in ${providerName(String(step.provider ?? step.toolName.split('_')[0]))}`];
  });
  if (actions.length) return actions.join(', then ');
  return list.some((step) => step.type === 'condition') ? 'Check a condition' : 'Reshape the data';
}

export const WEEKDAYS = DAYS;
