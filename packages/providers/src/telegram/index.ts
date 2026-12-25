import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';
import { defineTool, type DecryptedCredentials, type ProviderAdapter, type ToolExecutionContext } from '../core/types.js';

const SCOPE = 'telegram:bot';
/** The shape BotFather gives out. It is checked because the token becomes part of the request address. */
const BOT_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,100}$/;

const chat = z.object({
  id: z.number().int(), type: z.string(), title: z.string().optional(),
  username: z.string().optional(), first_name: z.string().optional(), last_name: z.string().optional(),
});
const holder = z.object({ chat }).optional();
const updates = z.object({ result: z.array(z.object({ message: holder, channel_post: holder, my_chat_member: holder })) });

async function call(method: string, token: string, fetchImpl: typeof fetch = globalThis.fetch, body?: Record<string, unknown>) {
  if (!BOT_TOKEN.test(token)) {
    throw new ProviderError({ provider: 'telegram', code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Paste the bot token exactly as BotFather shows it.' });
  }
  try {
    return (await requestProviderJson({
      provider: 'telegram', url: `https://api.telegram.org/bot${token}/${method}`,
      method: body ? 'POST' : 'GET', body, fetchImpl, redirect: 'error', ...(body ? { maxRetries: 0 } : {}),
    })).data;
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    // Telegram explains failures in `description`. Nothing else is kept, since the address holds the token.
    const description = (error.internalDetails as { description?: unknown } | null | undefined)?.description;
    throw new ProviderError({
      provider: 'telegram', code: error.code, statusCode: error.statusCode, upstreamStatus: error.upstreamStatus,
      retryable: error.retryable, retryAfterSeconds: error.retryAfterSeconds,
      safeMessage: typeof description === 'string' && error.upstreamStatus !== 401 ? `Telegram: ${description.slice(0, 200)}` : error.safeMessage,
    });
  }
}

export class TelegramAdapter implements ProviderAdapter {
  readonly id = 'telegram' as const;
  readonly displayName = 'Telegram';
  readonly description = 'Send messages from your own Telegram bot to people, groups and channels that have added it.';
  readonly docsUrl = 'https://core.telegram.org/bots/features#botfather';
  readonly supportsWebhooks = false;

  getOAuthConfigStatus() {
    return {
      oauthConfigured: false, missingEnvVars: [], defaultScopes: [], optionalWriteScopes: [],
      supportedAuthMethods: [{
        method: 'bot_token' as const, label: 'Bot token', recommended: true,
        description: 'Create a bot with @BotFather, send it a message or add it to a group, then paste its token.',
      }],
    };
  }

  async validateCredentials(creds: DecryptedCredentials, fetchImpl?: typeof fetch) {
    const me = validatedResponse(
      z.object({ result: z.object({ id: z.number().int(), username: z.string().optional(), first_name: z.string() }) })
        .safeParse(await call('getMe', creds.accessToken, fetchImpl)), this.id).result;
    return { externalAccountId: String(me.id), externalAccountName: me.username ? '@' + me.username : me.first_name, scopes: [SCOPE] };
  }

  checkHealth(creds: DecryptedCredentials, fetchImpl?: typeof fetch) {
    return verifiedHealth(() => this.validateCredentials(creds, fetchImpl), this.displayName);
  }

  getTools() {
    const common = { provider: this.id, requiredScopes: [SCOPE] };
    const token = (ctx: ToolExecutionContext) => ctx.credentials.accessToken;
    return [
      defineTool({
        ...common, name: 'telegram_list_chats', title: 'List Telegram chats', actionType: 'read', requiresApprovalByDefault: false, idempotent: true,
        description: 'Find chat IDs: lists chats that messaged the bot or added it, among the updates Telegram still holds (up to 24 hours).',
        inputSchema: z.object({}).strict(), summarizeAction: () => 'List Telegram chats',
        execute: async (_, ctx) => {
          // No offset is sent, so reading this list does not mark any update as handled.
          const items = validatedResponse(updates.safeParse(await call('getUpdates', token(ctx), ctx.fetchImpl)), this.id).result;
          const chats = new Map<number, { chatId: string; type: string; name: string }>();
          for (const update of items) {
            const found = (update.message ?? update.channel_post ?? update.my_chat_member)?.chat;
            if (!found) continue;
            const name = found.title ?? ([found.first_name, found.last_name].filter(Boolean).join(' ') || found.username || 'Unnamed chat');
            chats.set(found.id, { chatId: String(found.id), type: found.type, name });
          }
          return { chats: [...chats.values()].slice(0, 50) };
        },
      }),
      defineTool({
        ...common, name: 'telegram_send_message', title: 'Send Telegram message', actionType: 'write', requiresApprovalByDefault: true, idempotent: false,
        description: 'Send a plain text message from your bot to one chat.',
        inputSchema: z.object({
          chatId: z.string().regex(/^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/).describe('Chat ID number, or @name of a public channel'),
          text: z.string().min(1).max(4096),
        }).strict(),
        summarizeAction: input => 'Send Telegram message to ' + input.chatId,
        execute: async (input, ctx) => {
          const sent = validatedResponse(z.object({ result: z.object({ message_id: z.number().int() }) })
            .safeParse(await call('sendMessage', token(ctx), ctx.fetchImpl, { chat_id: input.chatId, text: input.text })), this.id).result;
          return { chatId: input.chatId, messageId: sent.message_id };
        },
      }),
    ];
  }
}
