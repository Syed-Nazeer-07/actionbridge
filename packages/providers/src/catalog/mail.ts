import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';
import { defineTool, type DecryptedCredentials, type ProviderAdapter, type ToolExecutionContext } from '../core/types.js';

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

const gmailId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const outlookId = z.string().regex(/^[A-Za-z0-9_=-]{1,256}$/);

/** RFC 2047 encoded words, so a subject cannot read differently from what was approved. */
function headerText(value: string) {
  if (/^[\x20-\x7e]*$/.test(value) && !value.includes('=?')) return value;
  const words: string[] = [];
  let part = '';
  for (const char of value) {
    if (Buffer.byteLength(part + char) > 45) {
      words.push(part);
      part = '';
    }
    part += char;
  }
  words.push(part);
  return words.map((word) => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=').join('\r\n ');
}

function plainTextMail(
  to: string,
  subject: string,
  body: string,
  replyHeaders?: { inReplyTo?: string }
) {
  const content = Buffer.from(body.replace(/\r?\n/g, '\r\n')).toString('base64').replace(/.{1,76}/g, '$&\r\n');
  const headers = ['To: ' + to, 'Subject: ' + headerText(subject)];
  if (replyHeaders?.inReplyTo) {
    const cleanRef = replyHeaders.inReplyTo.replace(/[\r\n\u0000-\u001f\u007f<>]/g, '').trim();
    if (cleanRef) {
      headers.push(`In-Reply-To: <${cleanRef}>`, `References: <${cleanRef}>`);
    }
  }
  headers.push('MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', content);
  return headers.join('\r\n');
}

function pickMailHeaders(headers: Array<{ name: string; value: string }> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of headers ?? []) {
    const k = h.name.toLowerCase();
    if (k === 'subject' || k === 'from' || k === 'to' || k === 'date' || k === 'message-id') {
      out[k] = h.value;
    }
  }
  return out;
}

const outlookMessageSchema = z.object({
  id: z.string(),
  subject: z.string().nullish(),
  receivedDateTime: z.string().nullish(),
  isRead: z.boolean().optional(),
  hasAttachments: z.boolean().optional(),
  importance: z.string().optional(),
  webLink: z.string().nullish(),
  from: z.object({ emailAddress: z.object({ address: z.string().optional(), name: z.string().optional() }).optional() }).nullish(),
  toRecipients: z
    .array(z.object({ emailAddress: z.object({ address: z.string().optional(), name: z.string().optional() }).optional() }))
    .optional(),
  ccRecipients: z
    .array(z.object({ emailAddress: z.object({ address: z.string().optional(), name: z.string().optional() }).optional() }))
    .optional(),
});

export function mailAdapter(id: 'gmail' | 'outlook'): ProviderAdapter {
  const google = id === 'gmail';
  const displayName = google ? 'Gmail' : 'Outlook';
  const scope = google ? 'https://www.googleapis.com/auth/gmail.metadata' : 'Mail.ReadBasic';
  const scopes = google ? [scope] : ['User.Read', scope];
  const optional = google ? [GMAIL_SEND_SCOPE] : [];
  const withOptional = (granted: string[]) => [...scopes, ...optional.filter((s) => granted.includes(s))];
  const ms = 'https://login.microsoftonline.com/common/oauth2/v2.0';
  const base = google ? 'https://gmail.googleapis.com/gmail/v1/users/me' : 'https://graph.microsoft.com/v1.0/me';
  const prefix = id.toUpperCase();
  const keys = [prefix + '_CLIENT_ID', prefix + '_CLIENT_SECRET'];
  const config = (env: NodeJS.ProcessEnv) => {
    const client_id = env[prefix + '_CLIENT_ID'],
      client_secret = env[prefix + '_CLIENT_SECRET'];
    if (!client_id || !client_secret) {
      throw new ProviderError({ provider: id, code: 'CONFIG_ERROR', statusCode: 400, safeMessage: 'Configure ' + displayName + ' OAuth.' });
    }
    return { client_id, client_secret };
  };
  const exchange = async (body: Record<string, string>, fetchImpl = globalThis.fetch, env = process.env) => {
    const response = await requestProviderJson({
      provider: id,
      method: 'POST',
      url: google ? 'https://oauth2.googleapis.com/token' : ms + '/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...config(env), ...body }),
      redirect: 'error',
      fetchImpl,
      maxRetries: 0,
    });
    const t = validatedResponse(
      z
        .object({
          access_token: z.string().min(1),
          refresh_token: z.string().optional(),
          scope: z.string().optional(),
          expires_in: z.number().positive(),
        })
        .safeParse(response.data),
      id
    );
    const granted = t.scope?.split(/\s+/).map((s) => s.replace('https://graph.microsoft.com/', '')) ?? scopes;
    if (
      !scopes.every((s) => granted.includes(s)) ||
      granted.some((s) => ![...scopes, ...optional, 'offline_access', 'openid', 'profile', 'email'].includes(s))
    ) {
      throw new ProviderError({
        provider: id,
        code: 'FORBIDDEN_SCOPE',
        statusCode: 403,
        safeMessage: 'Unexpected mailbox permissions. Reconnect with the requested scopes.',
      });
    }
    // A refresh that names no scopes leaves the saved ones as they were.
    const kept = t.scope === undefined && body.grant_type === 'refresh_token' ? [] : withOptional(granted);
    return { accessToken: t.access_token, refreshToken: t.refresh_token, scopes: kept, expiresAt: new Date(Date.now() + t.expires_in * 1000) };
  };
  const read = async (path: string, creds: DecryptedCredentials, fetchImpl = globalThis.fetch) =>
    (await requestProviderJson({ provider: id, url: base + path, headers: { Authorization: 'Bearer ' + creds.accessToken }, fetchImpl, redirect: 'error' })).data;
  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const data = await read(google ? '/profile' : '?$select=id,displayName', creds, fetchImpl);
    const account = google
      ? validatedResponse(z.object({ emailAddress: z.string().min(1) }).safeParse(data), id).emailAddress
      : validatedResponse(z.object({ id: z.string().min(1) }).safeParse(data), id).id;
    return { externalAccountId: account, externalAccountName: google ? account : displayName, scopes: withOptional(creds.scopes) };
  };
  const title = google ? 'List Gmail labels' : 'List Outlook folders';

  const sendGmailRaw = async (
    rawMime: string,
    ctx: ToolExecutionContext,
    threadId?: string
  ) => {
    const response = await requestProviderJson({
      provider: id,
      method: 'POST',
      url: base + '/messages/send',
      headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken },
      body: {
        raw: Buffer.from(rawMime).toString('base64url'),
        ...(threadId ? { threadId } : {}),
      },
      fetchImpl: ctx.fetchImpl,
      redirect: 'error',
      maxRetries: 0,
    });
    return validatedResponse(
      z.object({ id: z.string().min(1), threadId: z.string().optional() }).safeParse(response.data),
      id
    );
  };

  const gmailTools = [
    defineTool({
      provider: id,
      name: 'gmail_list_messages',
      title: 'List Gmail messages',
      description: 'List Gmail message and thread IDs by optional label IDs (metadata scope; never reads bodies).',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z
        .object({
          labelIds: z.array(gmailId).max(10).optional(),
          maxResults: z.number().int().min(1).max(50).default(20),
          pageToken: z.string().min(1).max(512).optional(),
        })
        .strict(),
      summarizeAction: (input) => `List Gmail messages${input.labelIds?.length ? ` (${input.labelIds.join(', ')})` : ''}`,
      execute: async (input, ctx) => {
        const params = new URLSearchParams({ maxResults: String(input.maxResults) });
        for (const label of input.labelIds ?? []) params.append('labelIds', label);
        if (input.pageToken) params.set('pageToken', input.pageToken);
        const data = await read('/messages?' + params.toString(), ctx.credentials, ctx.fetchImpl);
        const parsed = validatedResponse(
          z
            .object({
              messages: z.array(z.object({ id: z.string(), threadId: z.string() })).default([]),
              nextPageToken: z.string().optional(),
              resultSizeEstimate: z.number().optional(),
            })
            .safeParse(data),
          id
        );
        return {
          messages: parsed.messages,
          nextPageToken: parsed.nextPageToken ?? null,
          resultSizeEstimate: parsed.resultSizeEstimate ?? parsed.messages.length,
        };
      },
    }),
    defineTool({
      provider: id,
      name: 'gmail_get_message_metadata',
      title: 'Get Gmail message headers',
      description: 'Retrieve Subject, From, To, Date and Message-ID headers for one Gmail message without downloading the body.',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ messageId: gmailId }).strict(),
      summarizeAction: (input) => `Get metadata for Gmail message ${input.messageId}`,
      execute: async (input, ctx) => {
        const params = new URLSearchParams({ format: 'metadata' });
        for (const header of ['Subject', 'From', 'To', 'Date', 'Message-ID']) {
          params.append('metadataHeaders', header);
        }
        const data = await read(`/messages/${encodeURIComponent(input.messageId)}?${params.toString()}`, ctx.credentials, ctx.fetchImpl);
        const parsed = validatedResponse(
          z
            .object({
              id: z.string(),
              threadId: z.string(),
              labelIds: z.array(z.string()).default([]),
              internalDate: z.string().optional(),
              payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).optional(),
            })
            .safeParse(data),
          id
        );
        return {
          id: parsed.id,
          threadId: parsed.threadId,
          labelIds: parsed.labelIds,
          internalDate: parsed.internalDate ?? null,
          headers: pickMailHeaders(parsed.payload?.headers),
        };
      },
    }),
    defineTool({
      provider: id,
      name: 'gmail_list_threads',
      title: 'List Gmail threads',
      description: 'List conversation thread IDs by optional label IDs (metadata scope).',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z
        .object({
          labelIds: z.array(gmailId).max(10).optional(),
          maxResults: z.number().int().min(1).max(50).default(20),
          pageToken: z.string().min(1).max(512).optional(),
        })
        .strict(),
      summarizeAction: () => 'List Gmail threads',
      execute: async (input, ctx) => {
        const params = new URLSearchParams({ maxResults: String(input.maxResults) });
        for (const label of input.labelIds ?? []) params.append('labelIds', label);
        if (input.pageToken) params.set('pageToken', input.pageToken);
        const data = await read('/threads?' + params.toString(), ctx.credentials, ctx.fetchImpl);
        const parsed = validatedResponse(
          z
            .object({
              threads: z.array(z.object({ id: z.string(), historyId: z.string().optional() })).default([]),
              nextPageToken: z.string().optional(),
              resultSizeEstimate: z.number().optional(),
            })
            .safeParse(data),
          id
        );
        return {
          threads: parsed.threads,
          nextPageToken: parsed.nextPageToken ?? null,
          resultSizeEstimate: parsed.resultSizeEstimate ?? parsed.threads.length,
        };
      },
    }),
    defineTool({
      provider: id,
      name: 'gmail_get_thread_metadata',
      title: 'Get Gmail thread headers',
      description: 'Retrieve message header timeline (Subject, From, To, Date) for a Gmail thread.',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ threadId: gmailId }).strict(),
      summarizeAction: (input) => `Get metadata for Gmail thread ${input.threadId}`,
      execute: async (input, ctx) => {
        const params = new URLSearchParams({ format: 'metadata' });
        for (const header of ['Subject', 'From', 'To', 'Date', 'Message-ID']) {
          params.append('metadataHeaders', header);
        }
        const data = await read(`/threads/${encodeURIComponent(input.threadId)}?${params.toString()}`, ctx.credentials, ctx.fetchImpl);
        const parsed = validatedResponse(
          z
            .object({
              id: z.string(),
              messages: z
                .array(
                  z.object({
                    id: z.string(),
                    internalDate: z.string().optional(),
                    labelIds: z.array(z.string()).default([]),
                    payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).optional(),
                  })
                )
                .default([]),
            })
            .safeParse(data),
          id
        );
        return {
          id: parsed.id,
          messageCount: parsed.messages.length,
          messages: parsed.messages.map((m) => ({
            id: m.id,
            labelIds: m.labelIds,
            internalDate: m.internalDate ?? null,
            headers: pickMailHeaders(m.payload?.headers),
          })),
        };
      },
    }),
    defineTool({
      provider: id,
      name: 'gmail_get_profile',
      title: 'Get Gmail mailbox profile',
      description: 'Get connected Gmail address along with total message and thread counts.',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({}).strict(),
      summarizeAction: () => 'Get Gmail mailbox profile',
      execute: async (_, ctx) => {
        const data = await read('/profile', ctx.credentials, ctx.fetchImpl);
        const parsed = validatedResponse(
          z
            .object({
              emailAddress: z.string(),
              messagesTotal: z.number().optional(),
              threadsTotal: z.number().optional(),
              historyId: z.string().optional(),
            })
            .safeParse(data),
          id
        );
        return {
          emailAddress: parsed.emailAddress,
          messagesTotal: parsed.messagesTotal ?? 0,
          threadsTotal: parsed.threadsTotal ?? 0,
          historyId: parsed.historyId ?? null,
        };
      },
    }),
    defineTool({
      provider: id,
      name: 'gmail_send_email',
      title: 'Send email with Gmail',
      description: 'Send a plain text email from the connected address to one recipient.',
      actionType: 'write',
      requiredScopes: [GMAIL_SEND_SCOPE],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z
        .object({
          to: z.email().max(254).describe('One email address'),
          subject: z
            .string()
            .min(1)
            .max(200)
            .regex(/^[^\u0000-\u001f\u007f]+$/, 'Subject must be a single line.'),
          body: z.string().min(1).max(20000),
        })
        .strict(),
      summarizeAction: (input) => 'Email ' + input.to + ': ' + input.subject,
      execute: async (input, ctx) => {
        const sent = await sendGmailRaw(plainTextMail(input.to, input.subject, input.body), ctx);
        return { messageId: sent.id };
      },
    }),
    defineTool({
      provider: id,
      name: 'gmail_reply_to_thread',
      title: 'Reply to Gmail thread',
      description: 'Send a plain text reply attached to an existing Gmail thread (requires approval).',
      actionType: 'write',
      requiredScopes: [GMAIL_SEND_SCOPE],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z
        .object({
          threadId: gmailId,
          to: z.email().max(254).describe('One email address'),
          subject: z
            .string()
            .min(1)
            .max(200)
            .regex(/^[^\u0000-\u001f\u007f]+$/, 'Subject must be a single line.'),
          body: z.string().min(1).max(20000),
          inReplyToMessageId: z
            .string()
            .min(3)
            .max(200)
            .regex(/^[^\u0000-\u001f\u007f]+$/)
            .optional()
            .describe('Optional RFC Message-ID header value for threading'),
        })
        .strict(),
      summarizeAction: (input) => `Reply on Gmail thread ${input.threadId} to ${input.to}`,
      execute: async (input, ctx) => {
        const sent = await sendGmailRaw(
          plainTextMail(input.to, input.subject, input.body, { inReplyTo: input.inReplyToMessageId }),
          ctx,
          input.threadId
        );
        return { messageId: sent.id, threadId: sent.threadId ?? input.threadId };
      },
    }),
  ];

  const outlookTools = [
    defineTool({
      provider: id,
      name: 'outlook_list_messages',
      title: 'List Outlook messages',
      description: 'List recent Outlook message headers without downloading message bodies.',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(20) }).strict(),
      summarizeAction: () => 'List recent Outlook messages',
      execute: async (input, ctx) => {
        const params = new URLSearchParams({
          $select: 'id,subject,from,receivedDateTime,isRead,hasAttachments,webLink',
          $top: String(input.limit),
        });
        const data = await read('/messages?' + params.toString(), ctx.credentials, ctx.fetchImpl);
        const parsed = validatedResponse(z.object({ value: z.array(outlookMessageSchema).default([]) }).safeParse(data), id);
        return { messages: parsed.value };
      },
    }),
    defineTool({
      provider: id,
      name: 'outlook_get_message_headers',
      title: 'Get Outlook message headers',
      description: 'Retrieve sender, recipients, subject and timestamps for one Outlook message.',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ messageId: outlookId }).strict(),
      summarizeAction: (input) => `Get headers for Outlook message ${input.messageId}`,
      execute: async (input, ctx) => {
        const params = new URLSearchParams({
          $select: 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,hasAttachments,importance,webLink',
        });
        const data = await read(`/messages/${encodeURIComponent(input.messageId)}?${params.toString()}`, ctx.credentials, ctx.fetchImpl);
        return { message: validatedResponse(outlookMessageSchema.safeParse(data), id) };
      },
    }),
    defineTool({
      provider: id,
      name: 'outlook_list_folder_messages',
      title: 'List Outlook folder messages',
      description: 'List message headers within a specific Outlook mail folder.',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ folderId: outlookId, limit: z.number().int().min(1).max(50).default(20) }).strict(),
      summarizeAction: (input) => `List Outlook messages in folder ${input.folderId}`,
      execute: async (input, ctx) => {
        const params = new URLSearchParams({
          $select: 'id,subject,from,receivedDateTime,isRead,hasAttachments,webLink',
          $top: String(input.limit),
        });
        const data = await read(
          `/mailFolders/${encodeURIComponent(input.folderId)}/messages?${params.toString()}`,
          ctx.credentials,
          ctx.fetchImpl
        );
        const parsed = validatedResponse(z.object({ value: z.array(outlookMessageSchema).default([]) }).safeParse(data), id);
        return { folderId: input.folderId, messages: parsed.value };
      },
    }),
    defineTool({
      provider: id,
      name: 'outlook_search_messages',
      title: 'Search Outlook messages',
      description: 'Search Outlook message headers matching a query string (never downloads bodies).',
      actionType: 'read',
      requiredScopes: scopes,
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z
        .object({
          query: z.string().trim().min(1).max(160),
          limit: z.number().int().min(1).max(50).default(20),
        })
        .strict(),
      summarizeAction: (input) => `Search Outlook messages for "${input.query}"`,
      execute: async (input, ctx) => {
        const sanitized = input.query.replace(/["\u0000-\u001f\u007f]/g, ' ').trim();
        const params = new URLSearchParams({
          $search: `"${sanitized}"`,
          $select: 'id,subject,from,receivedDateTime,isRead,hasAttachments,webLink',
          $top: String(input.limit),
        });
        const data = await read('/messages?' + params.toString(), ctx.credentials, ctx.fetchImpl);
        const parsed = validatedResponse(z.object({ value: z.array(outlookMessageSchema).default([]) }).safeParse(data), id);
        return { messages: parsed.value };
      },
    }),
  ];

  return {
    id,
    displayName,
    supportsWebhooks: false,
    description: google
      ? 'Inspect mailbox labels, message headers, threads and profile, or send/reply when you allow sending.'
      : 'Inspect Outlook folders and message metadata without downloading message bodies.',
    docsUrl: google ? 'https://developers.google.com/workspace/gmail/api' : 'https://learn.microsoft.com/graph/api/user-list-mailfolders',
    getOAuthConfigStatus(env = process.env) {
      const missingEnvVars = keys.filter((k) => !env[k]);
      return {
        oauthConfigured: !missingEnvVars.length,
        missingEnvVars,
        defaultScopes: scopes,
        optionalWriteScopes: optional,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: displayName + ' OAuth',
            description: google ? 'Reads mailbox metadata. Sending is a separate permission you can add.' : 'Read mailbox metadata only.',
            recommended: true,
          },
        ],
      };
    },
    buildAuthorizeUrl(input, env = process.env) {
      const url = new URL(google ? 'https://accounts.google.com/o/oauth2/v2/auth' : ms + '/authorize');
      const params = new URLSearchParams({
        client_id: config(env).client_id,
        redirect_uri: input.redirectUri,
        response_type: 'code',
        state: input.state,
        code_challenge: input.codeChallenge,
        code_challenge_method: 'S256',
        scope: google ? withOptional(input.scopes).join(' ') : scopes.join(' ') + ' offline_access',
      });
      if (google) {
        params.set('access_type', 'offline');
        params.set('prompt', 'consent');
        params.set('include_granted_scopes', 'false');
      }
      url.search = params.toString();
      return url.toString();
    },
    exchangeCode: (input, f, e) =>
      exchange({ grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.codeVerifier }, f, e),
    refreshToken: (token, f, e) => exchange({ grant_type: 'refresh_token', refresh_token: token }, f, e),
    validateCredentials,
    checkHealth: (c, f) => verifiedHealth(() => validateCredentials(c, f), displayName),
    getTools: () => [
      defineTool({
        provider: id,
        name: google ? 'gmail_list_labels' : 'outlook_list_folders',
        title,
        description: title + ' (first 50).',
        actionType: 'read',
        requiredScopes: scopes,
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({}).strict(),
        summarizeAction: () => title,
        execute: async (_, ctx) => {
          const data = await read(google ? '/labels' : '/mailFolders?$select=id,displayName&$top=50', ctx.credentials, ctx.fetchImpl);
          const items = google
            ? validatedResponse(z.object({ labels: z.array(z.object({ id: z.string(), name: z.string() })) }).safeParse(data), id).labels
            : validatedResponse(z.object({ value: z.array(z.object({ id: z.string(), displayName: z.string() })) }).safeParse(data), id).value;
          return { items: items.slice(0, 50) };
        },
      }),
      ...(google ? gmailTools : outlookTools),
    ],
  };
}
