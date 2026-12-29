import { and, eq, inArray } from 'drizzle-orm';
import { providerConnections, type AppDatabase } from '@actionbridge/db';
import { hasRequiredScopes, type ProviderRegistry, type TokenManager } from '@actionbridge/providers';
import { AppError, redactString } from '@actionbridge/shared';

/** Where an account can be told that something waits for it. Both are free. */
export const NOTICE_CHANNELS = ['telegram', 'slack'] as const;
export type NoticeChannel = (typeof NOTICE_CHANNELS)[number];

const SEND = {
  telegram: { tool: 'telegram_send_message', input: (target: string, text: string) => ({ chatId: target, text }) },
  // Escaped so words from a request can never ping a whole Slack channel.
  slack: { tool: 'slack_send_message', input: (target: string, text: string) => ({ channelId: target, text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }) },
} as const;

const WINDOW_MS = 10 * 60_000;
const PER_WINDOW = 10;

/**
 * Sends the account's own approval notices. They go straight through the app's
 * send action, outside tool rules, because the owner set this destination up.
 */
export class ApprovalNotices {
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly options: {
    db: AppDatabase; registry: ProviderRegistry; tokenManager: TokenManager;
    fetchImpl: typeof fetch; env: NodeJS.ProcessEnv;
  }) {}

  private connections(userId: string) {
    return this.options.db.select().from(providerConnections)
      .where(and(eq(providerConnections.userId, userId), inArray(providerConnections.provider, [...NOTICE_CHANNELS])));
  }

  async settings(userId: string) {
    const rows = await this.connections(userId);
    const chosen = rows.find((row) => typeof row.metadata?.noticeTarget === 'string');
    return {
      channel: (chosen?.provider as NoticeChannel | undefined) ?? null,
      target: (chosen?.metadata?.noticeTarget as string | undefined) ?? '',
      connected: NOTICE_CHANNELS.filter((channel) => rows.some((row) => row.provider === channel && row.status === 'connected')),
    };
  }

  /** Runs one of the app's own actions for its owner, outside tool rules. */
  private async run(userId: string, channel: NoticeChannel, toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const { db, registry, tokenManager, fetchImpl, env } = this.options;
    const [connection] = (await this.connections(userId)).filter((row) => row.provider === channel && row.status === 'connected');
    const adapter = registry.getProvider(channel);
    const tool = registry.getTool(toolName);
    if (!connection || !adapter || !tool) {
      throw new AppError({ code: 'CONNECTION_NOT_READY', statusCode: 400, safeMessage: 'Connect that app before sending notices to it.' });
    }
    if (!hasRequiredScopes(tool, connection.scopes ?? []).ok) {
      throw new AppError({ code: 'FORBIDDEN_SCOPE', statusCode: 403, safeMessage: 'This connection cannot send messages. Reconnect it and allow sending.' });
    }
    const input = tool.inputSchema.safeParse(args);
    if (!input.success) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: channel === 'telegram' ? 'Enter a Telegram chat ID, such as 123456789.' : 'Enter a Slack channel ID, such as C0123456789.' });
    }
    const credentials = await tokenManager.getValidCredentials(db, adapter, connection);
    return tool.execute(input.data, { userId, connectionId: connection.id, correlationId: 'approval-notice', env, credentials, fetchImpl });
  }

  async send(userId: string, channel: NoticeChannel, target: string, text: string): Promise<void> {
    await this.run(userId, channel, SEND[channel].tool, SEND[channel].input(target, text));
  }

  /** Chats that reached the owner's bot, so they need not hunt for an ID. */
  async telegramChats(userId: string) {
    return this.run(userId, 'telegram', 'telegram_list_chats', {}) as Promise<{ chats: { chatId: string; type: string; name: string }[] }>;
  }

  /** Stores the one destination, or clears it when channel is null. */
  async save(userId: string, channel: NoticeChannel | null, target: string): Promise<void> {
    for (const row of await this.connections(userId)) {
      const { noticeTarget: _, ...metadata } = row.metadata ?? {};
      await this.options.db.update(providerConnections)
        .set({ metadata: row.provider === channel ? { ...metadata, noticeTarget: target } : metadata })
        .where(eq(providerConnections.id, row.id));
    }
  }

  /** Never throws and never delays the request: a lost notice only means checking the dashboard. */
  notify(userId: string, waiting: { summary: string; page: 'approvals' | 'workflows'; automation?: string; requestId?: string }): void {
    void (async () => {
      const { channel, target } = await this.settings(userId);
      if (!channel) return;
      const now = Date.now();
      const times = (this.recent.get(userId) ?? []).filter((time) => now - time < WINDOW_MS);
      if (times.length >= PER_WINDOW) return;
      this.recent.set(userId, [...times, now]);
      const base = (this.options.env.APP_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
      const reviewPath =
        waiting.page === 'approvals' && waiting.requestId
          ? `approvals?request=${encodeURIComponent(waiting.requestId)}`
          : waiting.page;
      await this.send(userId, channel, target, [
        waiting.automation ? `ActionBridge: the automation "${waiting.automation}" is waiting for you` : 'ActionBridge: a request is waiting for you',
        redactString(waiting.summary).slice(0, 300),
        `Review it within 10 minutes: ${base}/${reviewPath}`,
      ].join('\n'));
    })().catch(() => { console.warn('Approval notice could not be sent.'); });
  }

  /** Operational automation alert (interrupted, delayed, missed, or failed). Fire-and-forget. */
  notifyAlert(
    userId: string,
    alert: {
      kind: 'interrupted' | 'delayed' | 'missed' | 'failed';
      title: string;
      detail: string;
      page: 'workflows' | 'overview';
    }
  ): void {
    void (async () => {
      const { channel, target } = await this.settings(userId);
      if (!channel) return;
      const now = Date.now();
      const times = (this.recent.get(userId) ?? []).filter((time) => now - time < WINDOW_MS);
      if (times.length >= PER_WINDOW) return;
      this.recent.set(userId, [...times, now]);
      const base = (this.options.env.APP_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
      const safeTitle = redactString(alert.title).slice(0, 120);
      const heading =
        alert.kind === 'interrupted'
          ? `ActionBridge: interrupted automation "${safeTitle}" needs review`
          : alert.kind === 'delayed'
            ? `ActionBridge: automation "${safeTitle}" was delayed`
            : alert.kind === 'missed'
              ? `ActionBridge: automation "${safeTitle}" missed a scheduled run`
              : `ActionBridge: automation "${safeTitle}" failed`;
      await this.send(userId, channel, target, [
        heading,
        redactString(alert.detail).slice(0, 300),
        `Inspect in dashboard: ${base}/${alert.page}`,
      ].join('\n'));
    })().catch(() => { console.warn('Operational automation alert could not be sent.'); });
  }
}
