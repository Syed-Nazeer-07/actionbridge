import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { defineTool } from '../core/types.js';
import type {
  ConnectionProfile,
  DecryptedCredentials,
  HealthCheckResult,
  OAuthAuthorizeInput,
  OAuthCallbackInput,
  ProviderAdapter,
  ProviderOAuthConfigStatus,
  ProviderTokenSet,
  ToolDefinition,
} from '../core/types.js';

const SLACK_API_BASE = 'https://slack.com/api';

export const SLACK_SCOPE_CHANNELS_READ = 'channels:read';
export const SLACK_SCOPE_CHANNELS_HISTORY = 'channels:history';
export const SLACK_SCOPE_GROUPS_READ = 'groups:read';
export const SLACK_SCOPE_GROUPS_HISTORY = 'groups:history';
export const SLACK_SCOPE_CHAT_WRITE = 'chat:write';
export const SLACK_SCOPE_SEARCH_READ = 'search:read';

function getSlackOAuthCreds(env: NodeJS.ProcessEnv = process.env) {
  return {
    clientId: env.SLACK_CLIENT_ID?.trim() || '',
    clientSecret: env.SLACK_CLIENT_SECRET?.trim() || '',
    redirectUri:
      env.SLACK_REDIRECT_URI?.trim() || 'http://127.0.0.1:4000/api/oauth/slack/callback',
  };
}

interface SlackApiPayload {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

async function callSlackApi<T extends SlackApiPayload>(
  endpoint: string,
  token: string,
  options: {
    method?: 'GET' | 'POST';
    params?: Record<string, string>;
    body?: Record<string, unknown>;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<T> {
  const url = new URL(`${SLACK_API_BASE}/${endpoint}`);
  if (options.params) {
    for (const [k, v] of Object.entries(options.params)) {
      url.searchParams.set(k, v);
    }
  }

  const method = options.method ?? 'GET';
  const res = await requestProviderJson<T>({
    provider: 'slack',
    url: url.toString(),
    method,
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: options.body,
    idempotentRequest: method === 'GET',
    fetchImpl: options.fetchImpl,
    ...(method !== 'GET' ? { maxRetries: 0 } : {}),
  });

  if (!res.data.ok) {
    const errCode = res.data.error ?? 'slack_api_error';
    const mapped = mapSlackError(errCode);
    throw new ProviderError({
      provider: 'slack',
      upstreamCode: errCode,
      ...mapped,
      internalDetails: res.data,
    });
  }

  return res.data;
}

function mapSlackError(code: string): {
  code: ProviderError['code'];
  statusCode: number;
  safeMessage: string;
} {
  switch (code) {
    case 'invalid_auth':
    case 'token_revoked':
    case 'token_expired':
    case 'not_authed':
      return {
        code: 'UNAUTHORIZED',
        statusCode: 401,
        safeMessage: `Slack authentication error (${code}). Please reconnect Slack.`,
      };
    case 'missing_scope':
    case 'not_allowed_token_type':
      return {
        code: 'FORBIDDEN_SCOPE',
        statusCode: 403,
        safeMessage: `Slack rejected this action (${code}). Note: search.messages requires a user token with search:read scope.`,
      };
    case 'not_in_channel':
      return {
        code: 'FORBIDDEN_SCOPE',
        statusCode: 403,
        safeMessage: 'The Slack bot is not a member of this channel. Invite the bot (/invite @ActionBridge) first.',
      };
    case 'channel_not_found':
      return {
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Slack conversation not found or not accessible to the bot.',
      };
    case 'ratelimited':
      return {
        code: 'RATE_LIMITED',
        statusCode: 429,
        safeMessage: 'Slack API rate limit exceeded. Retry shortly.',
      };
    default:
      return {
        code: 'UPSTREAM_ERROR',
        statusCode: 400,
        safeMessage: `Slack API error: ${code}`,
      };
  }
}

export class SlackAdapter implements ProviderAdapter {
  readonly id = 'slack' as const;
  readonly displayName = 'Slack';
  readonly description =
    'Official Slack Web API v2 integration using bot permissions, explicit channel access boundaries, and X-Slack-Signature webhook verification.';
  readonly docsUrl = 'https://api.slack.com/web';
  readonly supportsWebhooks = true;

  getOAuthConfigStatus(env: NodeJS.ProcessEnv = process.env): ProviderOAuthConfigStatus {
    const { clientId, clientSecret } = getSlackOAuthCreds(env);
    const missingEnvVars: string[] = [];
    if (!clientId) missingEnvVars.push('SLACK_CLIENT_ID');
    if (!clientSecret) missingEnvVars.push('SLACK_CLIENT_SECRET');

    return {
      oauthConfigured: missingEnvVars.length === 0,
      missingEnvVars,
      supportedAuthMethods: [
        {
          method: 'oauth2',
          label: 'Slack OAuth v2',
          description: 'Install the ActionBridge Slack App into a workspace with explicit bot scopes.',
          recommended: true,
        },
        {
          method: 'bot_token',
          label: 'Slack Bot User OAuth Token (xoxb-...)',
          description:
            'Connect directly using an official Slack app Bot Token for workspaces where your Slack app is already installed.',
        },
      ],
      defaultScopes: [SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHANNELS_HISTORY],
      optionalWriteScopes: [
        SLACK_SCOPE_CHAT_WRITE,
        SLACK_SCOPE_GROUPS_READ,
        SLACK_SCOPE_GROUPS_HISTORY,
      ],
    };
  }

  buildAuthorizeUrl(input: OAuthAuthorizeInput, env: NodeJS.ProcessEnv = process.env): string {
    const { clientId } = getSlackOAuthCreds(env);
    if (!clientId) {
      throw new ProviderError({
        provider: 'slack',
        code: 'CONFIG_ERROR',
        statusCode: 400,
        safeMessage: 'SLACK_CLIENT_ID is not configured on the server.',
      });
    }

    const scopes =
      input.scopes.length > 0
        ? input.scopes
        : [SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHANNELS_HISTORY, SLACK_SCOPE_CHAT_WRITE];

    const url = new URL('https://slack.com/oauth/v2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('scope', scopes.join(','));
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  async exchangeCode(
    input: OAuthCallbackInput,
    fetchImpl: typeof fetch = globalThis.fetch,
    env: NodeJS.ProcessEnv = process.env
  ): Promise<ProviderTokenSet> {
    const { clientId, clientSecret } = getSlackOAuthCreds(env);
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    });

    const res = await requestProviderJson<{
      ok: boolean;
      error?: string;
      access_token?: string;
      scope?: string;
      team?: { id?: string; name?: string };
      bot_user_id?: string;
      authed_user?: { id?: string; access_token?: string; scope?: string };
    }>({
      provider: 'slack',
      url: `${SLACK_API_BASE}/oauth.v2.access`,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      fetchImpl,
    });

    if (!res.data.ok || !res.data.access_token) {
      throw new ProviderError({
        provider: 'slack',
        code: 'UNAUTHORIZED',
        statusCode: 401,
        safeMessage: `Slack OAuth exchange failed: ${res.data.error ?? 'unknown_error'}`,
      });
    }

    const scopes = (res.data.scope ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      accessToken: res.data.access_token,
      scopes,
      metadata: {
        teamId: res.data.team?.id ?? null,
        teamName: res.data.team?.name ?? null,
        botUserId: res.data.bot_user_id ?? null,
      },
    };
  }

  async validateCredentials(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<ConnectionProfile> {
    const res = await callSlackApi<
      SlackApiPayload & {
        team_id?: string;
        team?: string;
        user_id?: string;
        user?: string;
        bot_id?: string;
      }
    >('auth.test', credentials.accessToken, { method: 'POST', fetchImpl });

    // Extract granted scopes if returned via x-oauth-scopes header or stored scopes
    const scopes =
      credentials.scopes.length > 0
        ? credentials.scopes
        : [
            SLACK_SCOPE_CHANNELS_READ,
            SLACK_SCOPE_CHANNELS_HISTORY,
            SLACK_SCOPE_CHAT_WRITE,
          ];

    return {
      externalAccountId: res.team_id ?? res.user_id ?? 'slack-workspace',
      externalAccountName: res.team ? `${res.team} (@${res.user ?? 'bot'})` : (res.user ?? 'Slack Bot'),
      scopes,
      metadata: {
        teamId: res.team_id ?? null,
        teamName: res.team ?? null,
        botUserId: res.user_id ?? null,
      },
    };
  }

  async checkHealth(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<HealthCheckResult> {
    const started = Date.now();
    try {
      const profile = await this.validateCredentials(credentials, fetchImpl);
      return {
        healthy: true,
        checkedAt: new Date(),
        latencyMs: Date.now() - started,
        statusCode: 200,
        message: `Connected to Slack workspace ${profile.externalAccountName}.`,
        accountName: profile.externalAccountName,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date(),
        latencyMs: Date.now() - started,
        errorCode: err instanceof ProviderError ? err.code : 'UPSTREAM_ERROR',
        message: err instanceof ProviderError ? err.safeMessage : 'Slack health check failed.',
      };
    }
  }

  verifyWebhookSignature(params: {
    headers: Record<string, string | string[] | undefined>;
    rawBody: Buffer;
    secret: string;
  }): boolean {
    const sigRaw = params.headers['x-slack-signature'];
    const tsRaw = params.headers['x-slack-request-timestamp'];
    const signature = Array.isArray(sigRaw) ? sigRaw[0] : sigRaw;
    const timestamp = Array.isArray(tsRaw) ? tsRaw[0] : tsRaw;

    if (!signature || !timestamp || !params.secret || !signature.startsWith('v0=')) {
      return false;
    }

    const tsSeconds = Number(timestamp);
    if (!Number.isFinite(tsSeconds) || Math.abs(Math.floor(Date.now() / 1000) - tsSeconds) > 300) {
      return false;
    }

    const basestring = `v0:${timestamp}:${params.rawBody.toString('utf8')}`;
    const expected = `v0=${createHmac('sha256', params.secret).update(basestring).digest('hex')}`;
    const aBuf = Buffer.from(signature, 'utf8');
    const bBuf = Buffer.from(expected, 'utf8');
    if (aBuf.length !== bBuf.length) return false;
    return timingSafeEqual(aBuf, bBuf);
  }

  getTools(): Array<ToolDefinition<any, any>> {
    return [
      this.listConversationsTool(),
      this.getConversationInfoTool(),
      this.readMessagesTool(),
      this.readThreadTool(),
      this.searchMessagesTool(),
      this.listUsersTool(),
      this.getPermalinkTool(),
      this.sendMessageTool(),
      this.addReactionTool(),
      this.updateMessageTool(),
      this.setChannelTopicTool(),
    ];
  }

  private listConversationsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      types: z
        .string()
        .default('public_channel')
        .describe('Comma-separated types (e.g. "public_channel" or "public_channel,private_channel")'),
      limit: z.number().int().min(1).max(100).default(30),
      cursor: z.string().optional(),
    });

    return defineTool({
      name: 'slack_list_conversations',
      title: 'List Accessible Slack Conversations',
      description:
        'List public (and private if groups:read granted) channels accessible to the Slack bot.',
      provider: 'slack',
      actionType: 'read',
      requiredScopes: [SLACK_SCOPE_CHANNELS_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List Slack conversations (${input.types})`,
      execute: async (input, ctx) => {
        const requestedTypes = input.types.split(',').map((s: string) => s.trim());
        if (
          requestedTypes.includes('private_channel') &&
          !ctx.credentials.scopes.includes(SLACK_SCOPE_GROUPS_READ)
        ) {
          throw new ProviderError({
            provider: 'slack',
            code: 'FORBIDDEN_SCOPE',
            statusCode: 403,
            safeMessage:
              'Private channel listing requires the groups:read Slack bot scope, which has not been granted.',
          });
        }

        const params: Record<string, string> = {
          types: input.types,
          limit: String(input.limit),
          exclude_archived: 'true',
        };
        if (input.cursor) params.cursor = input.cursor;

        const data = await callSlackApi<
          SlackApiPayload & {
            channels?: Array<{
              id: string;
              name?: string;
              is_private?: boolean;
              is_member?: boolean;
              num_members?: number;
              topic?: { value?: string };
              purpose?: { value?: string };
            }>;
            response_metadata?: { next_cursor?: string };
          }
        >('conversations.list', ctx.credentials.accessToken, {
          method: 'GET',
          params,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          nextCursor: data.response_metadata?.next_cursor || null,
          channels: (data.channels ?? []).map((c) => ({
            id: c.id,
            name: c.name ?? '',
            isPrivate: Boolean(c.is_private),
            isMember: Boolean(c.is_member),
            memberCount: c.num_members ?? null,
            topic: c.topic?.value ?? '',
            purpose: c.purpose?.value ?? '',
          })),
        };
      },
    });
  }

  private getConversationInfoTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      channelId: z.string().min(2).describe('Slack channel ID (e.g. C01234567)'),
    });

    return defineTool({
      name: 'slack_get_conversation_info',
      title: 'Get Slack Conversation Details',
      description: 'Retrieve metadata, topic, and purpose of a Slack conversation.',
      provider: 'slack',
      actionType: 'read',
      requiredScopes: [SLACK_SCOPE_CHANNELS_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Get Slack conversation info for ${input.channelId}`,
      execute: async (input, ctx) => {
        const data = await callSlackApi<
          SlackApiPayload & {
            channel?: {
              id: string;
              name?: string;
              is_private?: boolean;
              is_archived?: boolean;
              is_member?: boolean;
              topic?: { value?: string };
              purpose?: { value?: string };
            };
          }
        >('conversations.info', ctx.credentials.accessToken, {
          method: 'GET',
          params: { channel: input.channelId },
          fetchImpl: ctx.fetchImpl,
        });

        const c = data.channel;
        return {
          id: c?.id ?? input.channelId,
          name: c?.name ?? '',
          isPrivate: Boolean(c?.is_private),
          isArchived: Boolean(c?.is_archived),
          isMember: Boolean(c?.is_member),
          topic: c?.topic?.value ?? '',
          purpose: c?.purpose?.value ?? '',
        };
      },
    });
  }

  private readMessagesTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      channelId: z.string().min(2).describe('Slack channel ID'),
      limit: z.number().int().min(1).max(100).default(25),
      cursor: z.string().optional(),
    });

    return defineTool({
      name: 'slack_read_messages',
      title: 'Read Slack Channel Messages',
      description:
        'Read recent messages in a Slack channel the bot is authorized to read (bot must be in the channel).',
      provider: 'slack',
      actionType: 'read',
      requiredScopes: [SLACK_SCOPE_CHANNELS_HISTORY],
      acceptedScopeGroups: [[SLACK_SCOPE_CHANNELS_HISTORY], [SLACK_SCOPE_GROUPS_HISTORY]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Read Slack messages from ${input.channelId}`,
      execute: async (input, ctx) => {
        const params: Record<string, string> = {
          channel: input.channelId,
          limit: String(input.limit),
        };
        if (input.cursor) params.cursor = input.cursor;

        const data = await callSlackApi<
          SlackApiPayload & {
            messages?: Array<{
              ts: string;
              user?: string;
              bot_id?: string;
              text?: string;
              thread_ts?: string;
              reply_count?: number;
            }>;
            has_more?: boolean;
            response_metadata?: { next_cursor?: string };
          }
        >('conversations.history', ctx.credentials.accessToken, {
          method: 'GET',
          params,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          channelId: input.channelId,
          hasMore: Boolean(data.has_more),
          nextCursor: data.response_metadata?.next_cursor || null,
          messages: (data.messages ?? []).map((m) => ({
            ts: m.ts,
            user: m.user ?? m.bot_id ?? null,
            text: m.text ?? '',
            threadTs: m.thread_ts ?? null,
            replyCount: m.reply_count ?? 0,
          })),
        };
      },
    });
  }

  private searchMessagesTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      query: z.string().min(1).max(200),
      count: z.number().int().min(1).max(50).default(20),
    });

    return defineTool({
      name: 'slack_search_messages',
      title: 'Search Slack Messages',
      description:
        'Search workspace messages via search.messages. Requires user-level search:read permission (Slack does not permit bot tokens for workspace-wide search).',
      provider: 'slack',
      actionType: 'read',
      requiredScopes: [SLACK_SCOPE_SEARCH_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Search Slack messages for "${input.query}"`,
      execute: async (input, ctx) => {
        const data = await callSlackApi<
          SlackApiPayload & {
            messages?: {
              total?: number;
              matches?: Array<{
                ts?: string;
                text?: string;
                username?: string;
                permalink?: string;
                channel?: { id?: string; name?: string };
              }>;
            };
          }
        >('search.messages', ctx.credentials.accessToken, {
          method: 'GET',
          params: {
            query: input.query,
            count: String(input.count),
          },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          total: data.messages?.total ?? 0,
          matches: (data.messages?.matches ?? []).map((m) => ({
            ts: m.ts ?? null,
            text: m.text ?? '',
            username: m.username ?? null,
            channelId: m.channel?.id ?? null,
            channelName: m.channel?.name ?? null,
            permalink: m.permalink ?? null,
          })),
        };
      },
    });
  }

  private sendMessageTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      channelId: z.string().min(2).describe('Destination Slack channel or DM ID'),
      text: z.string().min(1).max(4000).describe('Message text'),
      threadTs: z.string().optional().describe('Optional parent message timestamp to reply in thread'),
    });

    return defineTool({
      name: 'slack_send_message',
      title: 'Send Slack Message or Thread Reply',
      description: 'Post a message or thread reply to an authorized Slack channel (requires approval).',
      provider: 'slack',
      actionType: 'write',
      requiredScopes: [SLACK_SCOPE_CHAT_WRITE],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        input.threadTs
          ? `Reply in Slack thread ${input.threadTs} in ${input.channelId}`
          : `Send Slack message to ${input.channelId}`,
      execute: async (input, ctx) => {
        const body: Record<string, unknown> = {
          channel: input.channelId,
          text: input.text,
        };
        if (input.threadTs) body.thread_ts = input.threadTs;

        const data = await callSlackApi<
          SlackApiPayload & {
            channel?: string;
            ts?: string;
            message?: { text?: string };
          }
        >('chat.postMessage', ctx.credentials.accessToken, {
          method: 'POST',
          body,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          channelId: data.channel ?? input.channelId,
          ts: data.ts ?? null,
          text: data.message?.text ?? input.text,
        };
      },
    });
  }

  private readThreadTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'slack_read_thread',
      title: 'Read Slack Thread Replies',
      description: 'Read replies in a Slack thread identified by channelId and parent message ts.',
      provider: 'slack',
      actionType: 'read',
      requiredScopes: [SLACK_SCOPE_CHANNELS_HISTORY],
      acceptedScopeGroups: [[SLACK_SCOPE_CHANNELS_HISTORY], [SLACK_SCOPE_GROUPS_HISTORY]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        channelId: z.string().min(2),
        threadTs: z.string().min(6),
        limit: z.number().int().min(1).max(100).default(30),
      }),
      summarizeAction: (input) => `Read Slack thread ${input.threadTs} in ${input.channelId}`,
      execute: async (input, ctx) => {
        const data = await callSlackApi<
          SlackApiPayload & {
            has_more?: boolean;
            messages?: Array<{ ts?: string; user?: string; bot_id?: string; text?: string; thread_ts?: string }>;
          }
        >('conversations.replies', ctx.credentials.accessToken, {
          method: 'GET',
          params: {
            channel: input.channelId,
            ts: input.threadTs,
            limit: String(input.limit),
          },
          fetchImpl: ctx.fetchImpl,
        });
        return {
          channelId: input.channelId,
          threadTs: input.threadTs,
          hasMore: Boolean(data.has_more),
          messages: (data.messages ?? []).map((m) => ({
            ts: m.ts ?? null,
            user: m.user ?? m.bot_id ?? null,
            text: m.text ?? '',
          })),
        };
      },
    });
  }

  private listUsersTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'slack_list_users',
      title: 'List Slack Workspace Members',
      description: 'List Slack workspace members (ID, handle and display name; never includes private tokens).',
      provider: 'slack',
      actionType: 'read',
      requiredScopes: [SLACK_SCOPE_CHANNELS_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(50) }),
      summarizeAction: () => 'List Slack workspace members',
      execute: async (input, ctx) => {
        const data = await callSlackApi<
          SlackApiPayload & {
            members?: Array<{ id?: string; name?: string; real_name?: string; deleted?: boolean; is_bot?: boolean }>;
          }
        >('users.list', ctx.credentials.accessToken, {
          method: 'GET',
          params: { limit: String(input.limit) },
          fetchImpl: ctx.fetchImpl,
        });
        return {
          members: (data.members ?? []).map((m) => ({
            id: m.id ?? null,
            name: m.name ?? null,
            realName: m.real_name ?? null,
            deleted: Boolean(m.deleted),
            isBot: Boolean(m.is_bot),
          })),
        };
      },
    });
  }

  private getPermalinkTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'slack_get_permalink',
      title: 'Get Slack Message Permalink',
      description: 'Retrieve the official Slack permalink URL for a specific channel message.',
      provider: 'slack',
      actionType: 'read',
      requiredScopes: [SLACK_SCOPE_CHANNELS_HISTORY],
      acceptedScopeGroups: [[SLACK_SCOPE_CHANNELS_HISTORY], [SLACK_SCOPE_GROUPS_HISTORY], [SLACK_SCOPE_CHANNELS_READ]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        channelId: z.string().min(2),
        messageTs: z.string().min(6),
      }),
      summarizeAction: (input) => `Get Slack permalink for ${input.messageTs} in ${input.channelId}`,
      execute: async (input, ctx) => {
        const data = await callSlackApi<SlackApiPayload & { channel?: string; permalink?: string }>(
          'chat.getPermalink',
          ctx.credentials.accessToken,
          {
            method: 'GET',
            params: { channel: input.channelId, message_ts: input.messageTs },
            fetchImpl: ctx.fetchImpl,
          }
        );
        return {
          channelId: data.channel ?? input.channelId,
          messageTs: input.messageTs,
          permalink: data.permalink ?? null,
        };
      },
    });
  }

  private addReactionTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'slack_add_reaction',
      title: 'Add Slack Reaction',
      description: 'Add an emoji reaction to a Slack message (requires approval).',
      provider: 'slack',
      actionType: 'write',
      requiredScopes: [SLACK_SCOPE_CHAT_WRITE],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema: z.object({
        channelId: z.string().min(2),
        messageTs: z.string().min(6),
        emoji: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_+-]+$/),
      }),
      summarizeAction: (input) => `React :${input.emoji}: on Slack message ${input.messageTs} in ${input.channelId}`,
      execute: async (input, ctx) => {
        await callSlackApi('reactions.add', ctx.credentials.accessToken, {
          method: 'POST',
          body: {
            channel: input.channelId,
            timestamp: input.messageTs,
            name: input.emoji,
          },
          fetchImpl: ctx.fetchImpl,
        });
        return { ok: true, channelId: input.channelId, messageTs: input.messageTs, emoji: input.emoji };
      },
    });
  }

  private updateMessageTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'slack_update_message',
      title: 'Update Slack Message',
      description: 'Edit text of an existing Slack message posted by the connected app/user (requires approval).',
      provider: 'slack',
      actionType: 'write',
      requiredScopes: [SLACK_SCOPE_CHAT_WRITE],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema: z.object({
        channelId: z.string().min(2),
        messageTs: z.string().min(6),
        text: z.string().min(1).max(4000),
      }),
      summarizeAction: (input) => `Update Slack message ${input.messageTs} in ${input.channelId}`,
      execute: async (input, ctx) => {
        const data = await callSlackApi<SlackApiPayload & { channel?: string; ts?: string; text?: string }>(
          'chat.update',
          ctx.credentials.accessToken,
          {
            method: 'POST',
            body: { channel: input.channelId, ts: input.messageTs, text: input.text },
            fetchImpl: ctx.fetchImpl,
          }
        );
        return {
          channelId: data.channel ?? input.channelId,
          ts: data.ts ?? input.messageTs,
          text: data.text ?? input.text,
        };
      },
    });
  }

  private setChannelTopicTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'slack_set_channel_topic',
      title: 'Set Slack Channel Topic',
      description: 'Update the topic of an authorized Slack channel (requires approval).',
      provider: 'slack',
      actionType: 'write',
      requiredScopes: [SLACK_SCOPE_CHAT_WRITE],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema: z.object({
        channelId: z.string().min(2),
        topic: z.string().max(250),
      }),
      summarizeAction: (input) => `Set topic on Slack channel ${input.channelId}`,
      execute: async (input, ctx) => {
        const data = await callSlackApi<SlackApiPayload & { topic?: string }>(
          'conversations.setTopic',
          ctx.credentials.accessToken,
          {
            method: 'POST',
            body: { channel: input.channelId, topic: input.topic },
            fetchImpl: ctx.fetchImpl,
          }
        );
        return {
          channelId: input.channelId,
          topic: data.topic ?? input.topic,
        };
      },
    });
  }
}
