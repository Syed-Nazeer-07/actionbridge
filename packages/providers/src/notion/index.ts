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

const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_API_VERSION = '2025-09-03';

export const NOTION_SCOPE_READ = 'notion:read_content';
export const NOTION_SCOPE_WRITE = 'notion:write_content';

function getNotionOAuthCreds(env: NodeJS.ProcessEnv = process.env) {
  return {
    clientId: env.NOTION_CLIENT_ID?.trim() || '',
    clientSecret: env.NOTION_CLIENT_SECRET?.trim() || '',
    redirectUri:
      env.NOTION_REDIRECT_URI?.trim() || 'http://127.0.0.1:4000/api/oauth/notion/callback',
  };
}

function notionHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Notion-Version': NOTION_API_VERSION,
    Accept: 'application/json',
  };
}

function extractPlainTextFromRichText(richText: unknown): string {
  if (!Array.isArray(richText)) return '';
  return richText
    .map((item) => {
      if (item && typeof item === 'object' && typeof (item as { plain_text?: unknown }).plain_text === 'string') {
        return (item as { plain_text: string }).plain_text;
      }
      return '';
    })
    .join('');
}

function extractNotionTitle(obj: Record<string, unknown>): string {
  if (Array.isArray(obj.title)) {
    const t = extractPlainTextFromRichText(obj.title);
    if (t) return t;
  }
  const properties = obj.properties;
  if (properties && typeof properties === 'object') {
    for (const prop of Object.values(properties as Record<string, unknown>)) {
      if (prop && typeof prop === 'object' && (prop as { type?: string }).type === 'title') {
        return extractPlainTextFromRichText((prop as { title?: unknown }).title);
      }
    }
  }
  return 'Untitled';
}

function textToNotionBlocks(text: string): Array<Record<string, unknown>> {
  const lines = text.split(/\r?\n/);
  const blocks: Array<Record<string, unknown>> = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('### ')) {
      blocks.push({
        object: 'block',
        type: 'heading_3',
        heading_3: { rich_text: [{ type: 'text', text: { content: line.slice(4).slice(0, 1900) } }] },
      });
    } else if (line.startsWith('## ')) {
      blocks.push({
        object: 'block',
        type: 'heading_2',
        heading_2: { rich_text: [{ type: 'text', text: { content: line.slice(3).slice(0, 1900) } }] },
      });
    } else if (line.startsWith('# ')) {
      blocks.push({
        object: 'block',
        type: 'heading_1',
        heading_1: { rich_text: [{ type: 'text', text: { content: line.slice(2).slice(0, 1900) } }] },
      });
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      blocks.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: {
          rich_text: [{ type: 'text', text: { content: line.slice(2).slice(0, 1900) } }],
        },
      });
    } else {
      blocks.push({
        object: 'block',
        type: 'paragraph',
        paragraph: {
          rich_text: [{ type: 'text', text: { content: line.slice(0, 1900) } }],
        },
      });
    }
  }

  return blocks.slice(0, 95);
}

export class NotionAdapter implements ProviderAdapter {
  readonly id = 'notion' as const;
  readonly displayName = 'Notion';
  readonly description =
    'Official Notion API (2025-09-03) integration respecting workspace-shared pages, blocks, databases, and data sources.';
  readonly docsUrl = 'https://developers.notion.com/reference/intro';
  readonly supportsWebhooks = false;

  getOAuthConfigStatus(env: NodeJS.ProcessEnv = process.env): ProviderOAuthConfigStatus {
    const { clientId, clientSecret } = getNotionOAuthCreds(env);
    const missingEnvVars: string[] = [];
    if (!clientId) missingEnvVars.push('NOTION_CLIENT_ID');
    if (!clientSecret) missingEnvVars.push('NOTION_CLIENT_SECRET');

    return {
      oauthConfigured: missingEnvVars.length === 0,
      missingEnvVars,
      supportedAuthMethods: [
        {
          method: 'oauth2',
          label: 'Notion Public Integration OAuth',
          description:
            'Connect via Notion OAuth and explicitly choose which workspace pages/databases to share.',
          recommended: true,
        },
        {
          method: 'pat',
          label: 'Notion Internal Integration Secret',
          description:
            'Use an official Notion internal integration token (ntn_... / secret_...) for pages explicitly shared with your integration.',
        },
      ],
      defaultScopes: [NOTION_SCOPE_READ, NOTION_SCOPE_WRITE],
      optionalWriteScopes: [],
    };
  }

  buildAuthorizeUrl(input: OAuthAuthorizeInput, env: NodeJS.ProcessEnv = process.env): string {
    const { clientId } = getNotionOAuthCreds(env);
    if (!clientId) {
      throw new ProviderError({
        provider: 'notion',
        code: 'CONFIG_ERROR',
        statusCode: 400,
        safeMessage: 'NOTION_CLIENT_ID is not configured on the server.',
      });
    }

    const url = new URL('https://api.notion.com/v1/oauth/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('owner', 'user');
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  async exchangeCode(
    input: OAuthCallbackInput,
    fetchImpl: typeof fetch = globalThis.fetch,
    env: NodeJS.ProcessEnv = process.env
  ): Promise<ProviderTokenSet> {
    const { clientId, clientSecret } = getNotionOAuthCreds(env);
    const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');

    const res = await requestProviderJson<{
      access_token: string;
      workspace_id?: string;
      workspace_name?: string;
      bot_id?: string;
      owner?: { user?: { id?: string; name?: string; person?: { email?: string } } };
    }>({
      provider: 'notion',
      url: `${NOTION_API_BASE}/oauth/token`,
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Notion-Version': NOTION_API_VERSION,
      },
      body: {
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: input.redirectUri,
      },
      fetchImpl,
    });

    return {
      accessToken: res.data.access_token,
      scopes: [NOTION_SCOPE_READ, NOTION_SCOPE_WRITE],
      metadata: {
        workspaceId: res.data.workspace_id ?? null,
        workspaceName: res.data.workspace_name ?? null,
        botId: res.data.bot_id ?? null,
      },
    };
  }

  async validateCredentials(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<ConnectionProfile> {
    const res = await requestProviderJson<{
      id: string;
      name?: string;
      type: string;
      bot?: {
        workspace_name?: string;
        owner?: { type?: string; user?: { id?: string; name?: string; person?: { email?: string } } };
      };
    }>({
      provider: 'notion',
      url: `${NOTION_API_BASE}/users/me`,
      headers: notionHeaders(credentials.accessToken),
      fetchImpl,
    });

    const workspaceName =
      res.data.bot?.workspace_name ??
      (typeof credentials.metadata?.workspaceName === 'string'
        ? credentials.metadata.workspaceName
        : undefined);

    return {
      externalAccountId: res.data.id,
      externalAccountName: workspaceName ? `${res.data.name ?? 'Notion'} (${workspaceName})` : (res.data.name ?? res.data.id),
      externalAccountEmail: res.data.bot?.owner?.user?.person?.email ?? null,
      scopes: credentials.scopes.length > 0 ? credentials.scopes : [NOTION_SCOPE_READ, NOTION_SCOPE_WRITE],
      metadata: {
        botType: res.data.type,
        workspaceName: workspaceName ?? null,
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
        message: `Connected to Notion (${profile.externalAccountName}).`,
        accountName: profile.externalAccountName,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date(),
        latencyMs: Date.now() - started,
        errorCode: err instanceof ProviderError ? err.code : 'UPSTREAM_ERROR',
        message: err instanceof ProviderError ? err.safeMessage : 'Notion health check failed.',
      };
    }
  }

  getTools(): Array<ToolDefinition<any, any>> {
    return [
      this.searchTool(),
      this.getPageTool(),
      this.queryDataSourceTool(),
      this.getDatabaseTool(),
      this.listBlockChildrenTool(),
      this.listCommentsTool(),
      this.listUsersTool(),
      this.createPageTool(),
      this.appendBlocksTool(),
      this.updatePagePropertiesTool(),
      this.createCommentTool(),
      this.archivePageTool(),
    ];
  }

  private searchTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      query: z.string().default('').describe('Search text across shared pages and data sources'),
      filterObject: z.enum(['page', 'data_source']).optional(),
      pageSize: z.number().int().min(1).max(50).default(15),
      startCursor: z.string().optional(),
    });

    return defineTool({
      name: 'notion_search',
      title: 'Search Shared Notion Pages & Data Sources',
      description: 'Search pages and data sources explicitly shared with the Notion integration.',
      provider: 'notion',
      actionType: 'read',
      requiredScopes: [NOTION_SCOPE_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Search Notion for "${input.query || '*'}"`,
      execute: async (input, ctx) => {
        const body: Record<string, unknown> = {
          page_size: input.pageSize,
        };
        if (input.query) body.query = input.query;
        if (input.filterObject) {
          body.filter = { property: 'object', value: input.filterObject };
        }
        if (input.startCursor) body.start_cursor = input.startCursor;

        const res = await requestProviderJson<{
          results: Array<Record<string, unknown>>;
          has_more: boolean;
          next_cursor: string | null;
        }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/search`,
          method: 'POST',
          headers: notionHeaders(ctx.credentials.accessToken),
          body,
          idempotentRequest: true,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          hasMore: res.data.has_more,
          nextCursor: res.data.next_cursor,
          results: res.data.results.map((item) => ({
            id: item.id,
            object: item.object,
            title: extractNotionTitle(item),
            url: item.url ?? null,
            lastEditedTime: item.last_edited_time ?? null,
          })),
        };
      },
    });
  }

  private getPageTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      pageId: z.string().min(8).describe('Notion page UUID'),
      includeBlocks: z.boolean().default(true),
      maxBlocks: z.number().int().min(1).max(100).default(50),
    });

    return defineTool({
      name: 'notion_get_page',
      title: 'Read Notion Page & Blocks',
      description: 'Read properties and block content of an accessible Notion page.',
      provider: 'notion',
      actionType: 'read',
      requiredScopes: [NOTION_SCOPE_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Read Notion page ${input.pageId}`,
      execute: async (input, ctx) => {
        const pageRes = await requestProviderJson<Record<string, unknown>>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/pages/${encodeURIComponent(input.pageId)}`,
          headers: notionHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        let blocks: Array<Record<string, unknown>> = [];
        if (input.includeBlocks) {
          const blocksRes = await requestProviderJson<{
            results: Array<Record<string, unknown>>;
          }>({
            provider: 'notion',
            url: `${NOTION_API_BASE}/blocks/${encodeURIComponent(input.pageId)}/children?page_size=${input.maxBlocks}`,
            headers: notionHeaders(ctx.credentials.accessToken),
            fetchImpl: ctx.fetchImpl,
          });
          blocks = blocksRes.data.results.map((b) => {
            const bType = String(b.type ?? 'unknown');
            const payload = b[bType] as Record<string, unknown> | undefined;
            return {
              id: b.id,
              type: bType,
              text: payload?.rich_text ? extractPlainTextFromRichText(payload.rich_text) : '',
              hasChildren: Boolean(b.has_children),
            };
          });
        }

        return {
          id: pageRes.data.id,
          title: extractNotionTitle(pageRes.data),
          url: pageRes.data.url ?? null,
          properties: pageRes.data.properties ?? {},
          blocks,
        };
      },
    });
  }

  private queryDataSourceTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      dataSourceId: z.string().optional().describe('Notion Data Source UUID (API 2025-09-03)'),
      databaseId: z
        .string()
        .optional()
        .describe('Notion Database UUID (resolved automatically to its primary data source)'),
      pageSize: z.number().int().min(1).max(50).default(20),
      filter: z.record(z.string(), z.unknown()).optional(),
      sorts: z.array(z.record(z.string(), z.unknown())).optional(),
    });

    return defineTool({
      name: 'notion_query_data_source',
      title: 'Query Notion Data Source / Database',
      description:
        'Query rows from a Notion data source (or resolve a databaseId to its child data_source_id per Notion API 2025-09-03).',
      provider: 'notion',
      actionType: 'read',
      requiredScopes: [NOTION_SCOPE_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Query Notion ${input.dataSourceId ? `data source ${input.dataSourceId}` : `database ${input.databaseId ?? ''}`}`,
      execute: async (input, ctx) => {
        let targetDataSourceId = input.dataSourceId;

        if (!targetDataSourceId && input.databaseId) {
          const dbRes = await requestProviderJson<{
            id: string;
            data_sources?: Array<{ id: string; name?: string }>;
          }>({
            provider: 'notion',
            url: `${NOTION_API_BASE}/databases/${encodeURIComponent(input.databaseId)}`,
            headers: notionHeaders(ctx.credentials.accessToken),
            fetchImpl: ctx.fetchImpl,
          });
          targetDataSourceId = dbRes.data.data_sources?.[0]?.id;
          if (!targetDataSourceId) {
            throw new ProviderError({
              provider: 'notion',
              code: 'NOT_FOUND',
              statusCode: 404,
              safeMessage: `Database "${input.databaseId}" has no accessible data sources.`,
            });
          }
        }

        if (!targetDataSourceId) {
          throw new ProviderError({
            provider: 'notion',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: 'Provide either dataSourceId or databaseId.',
          });
        }

        const body: Record<string, unknown> = { page_size: input.pageSize };
        if (input.filter) body.filter = input.filter;
        if (input.sorts) body.sorts = input.sorts;

        const res = await requestProviderJson<{
          results: Array<Record<string, unknown>>;
          has_more: boolean;
          next_cursor: string | null;
        }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/data_sources/${encodeURIComponent(targetDataSourceId)}/query`,
          method: 'POST',
          headers: notionHeaders(ctx.credentials.accessToken),
          body,
          idempotentRequest: true,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          dataSourceId: targetDataSourceId,
          hasMore: res.data.has_more,
          nextCursor: res.data.next_cursor,
          rows: res.data.results.map((row) => ({
            id: row.id,
            title: extractNotionTitle(row),
            url: row.url ?? null,
            properties: row.properties ?? {},
          })),
        };
      },
    });
  }

  private createPageTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      parentPageId: z.string().optional().describe('Parent Notion Page UUID'),
      parentDataSourceId: z
        .string()
        .optional()
        .describe('Parent Notion Data Source UUID (API 2025-09-03)'),
      title: z.string().min(1).max(300),
      titlePropertyName: z.string().default('Name').describe('Title property name when creating in a data source'),
      contentMarkdown: z.string().max(15000).default('').describe('Markdown-like body text converted to blocks'),
      properties: z.record(z.string(), z.unknown()).optional(),
    });

    return defineTool({
      name: 'notion_create_page',
      title: 'Create Notion Page',
      description:
        'Create a new Notion page inside a shared parent page or data source (requires explicit approval).',
      provider: 'notion',
      actionType: 'write',
      requiredScopes: [NOTION_SCOPE_WRITE],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema,
      summarizeAction: (input) => `Create Notion page "${input.title}"`,
      execute: async (input, ctx) => {
        if (!input.parentPageId && !input.parentDataSourceId) {
          throw new ProviderError({
            provider: 'notion',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: 'Either parentPageId or parentDataSourceId is required.',
          });
        }

        const parent = input.parentDataSourceId
          ? { type: 'data_source_id', data_source_id: input.parentDataSourceId }
          : { type: 'page_id', page_id: input.parentPageId };

        const titlePropKey = input.parentDataSourceId ? input.titlePropertyName : 'title';
        const properties: Record<string, unknown> = {
          ...(input.properties ?? {}),
          [titlePropKey]: {
            title: [{ type: 'text', text: { content: input.title } }],
          },
        };

        const children = input.contentMarkdown ? textToNotionBlocks(input.contentMarkdown) : [];

        const res = await requestProviderJson<{ id: string; url?: string }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/pages`,
          method: 'POST',
          headers: notionHeaders(ctx.credentials.accessToken),
          body: {
            parent,
            properties,
            ...(children.length > 0 ? { children } : {}),
          },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          pageId: res.data.id,
          title: input.title,
          url: res.data.url ?? null,
        };
      },
    });
  }

  private appendBlocksTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      pageOrBlockId: z.string().min(8),
      contentMarkdown: z.string().min(1).max(15000),
    });

    return defineTool({
      name: 'notion_append_blocks',
      title: 'Append Blocks to Notion Page',
      description: 'Append formatted text/heading/list blocks to an accessible Notion page or block.',
      provider: 'notion',
      actionType: 'write',
      requiredScopes: [NOTION_SCOPE_WRITE],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema,
      summarizeAction: (input) => `Append content blocks to Notion page ${input.pageOrBlockId}`,
      execute: async (input, ctx) => {
        const children = textToNotionBlocks(input.contentMarkdown);
        const res = await requestProviderJson<{ results?: Array<{ id: string; type: string }> }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/blocks/${encodeURIComponent(input.pageOrBlockId)}/children`,
          method: 'PATCH',
          headers: notionHeaders(ctx.credentials.accessToken),
          body: { children },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          targetId: input.pageOrBlockId,
          appendedCount: res.data.results?.length ?? children.length,
        };
      },
    });
  }

  private updatePagePropertiesTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      pageId: z.string().min(8),
      properties: z.record(z.string(), z.unknown()),
      inTrash: z.boolean().optional(),
    });

    return defineTool({
      name: 'notion_update_page_properties',
      title: 'Update Notion Page Properties',
      description: 'Update supported properties on an accessible Notion page.',
      provider: 'notion',
      actionType: 'write',
      requiredScopes: [NOTION_SCOPE_WRITE],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Update properties on Notion page ${input.pageId}`,
      execute: async (input, ctx) => {
        const body: Record<string, unknown> = {
          properties: input.properties,
        };
        if (input.inTrash !== undefined) {
          body.in_trash = input.inTrash;
        }

        const res = await requestProviderJson<{ id: string; url?: string; last_edited_time?: string }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/pages/${encodeURIComponent(input.pageId)}`,
          method: 'PATCH',
          headers: notionHeaders(ctx.credentials.accessToken),
          body,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          pageId: res.data.id,
          url: res.data.url ?? null,
          lastEditedTime: res.data.last_edited_time ?? null,
        };
      },
    });
  }

  private getDatabaseTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'notion_get_database',
      title: 'Inspect Notion Database',
      description: 'Retrieve schema properties, title and linked data sources of a shared Notion database.',
      provider: 'notion',
      actionType: 'read',
      requiredScopes: [NOTION_SCOPE_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ databaseId: z.string().min(8).max(80) }),
      summarizeAction: (input) => `Inspect Notion database ${input.databaseId}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: string;
          url?: string;
          title?: unknown;
          is_inline?: boolean;
          properties?: Record<string, { id?: string; type?: string; name?: string }>;
          data_sources?: Array<{ id: string; name?: string }>;
        }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/databases/${encodeURIComponent(input.databaseId)}`,
          headers: notionHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          databaseId: res.data.id,
          title: extractNotionTitle(res.data as unknown as Record<string, unknown>),
          url: res.data.url ?? null,
          isInline: Boolean(res.data.is_inline),
          dataSources: res.data.data_sources ?? [],
          properties: Object.entries(res.data.properties ?? {}).map(([name, meta]) => ({
            name,
            type: meta.type ?? 'unknown',
          })),
        };
      },
    });
  }

  private listBlockChildrenTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'notion_list_block_children',
      title: 'List Notion Page Blocks',
      description: 'Read child blocks and plain text lines from an accessible Notion page or container block.',
      provider: 'notion',
      actionType: 'read',
      requiredScopes: [NOTION_SCOPE_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        blockId: z.string().min(8).max(80),
        pageSize: z.number().int().min(1).max(100).default(50),
        startCursor: z.string().optional(),
      }),
      summarizeAction: (input) => `List blocks in Notion ${input.blockId}`,
      execute: async (input, ctx) => {
        const url = new URL(`${NOTION_API_BASE}/blocks/${encodeURIComponent(input.blockId)}/children`);
        url.searchParams.set('page_size', String(input.pageSize));
        if (input.startCursor) url.searchParams.set('start_cursor', input.startCursor);
        const res = await requestProviderJson<{
          has_more?: boolean;
          next_cursor?: string | null;
          results?: Array<Record<string, unknown> & { id: string; type?: string; has_children?: boolean }>;
        }>({
          provider: 'notion',
          url: url.toString(),
          headers: notionHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          blockId: input.blockId,
          hasMore: Boolean(res.data.has_more),
          nextCursor: res.data.next_cursor ?? null,
          blocks: (res.data.results ?? []).map((b) => {
            const typeKey = b.type ?? 'unsupported';
            const inner = b[typeKey] as { rich_text?: unknown } | undefined;
            return {
              id: b.id,
              type: typeKey,
              hasChildren: Boolean(b.has_children),
              text: inner ? extractPlainTextFromRichText(inner.rich_text) : '',
            };
          }),
        };
      },
    });
  }

  private listCommentsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'notion_list_comments',
      title: 'List Notion Comments',
      description: 'List unresolved discussion comments attached to a shared Notion page or block.',
      provider: 'notion',
      actionType: 'read',
      requiredScopes: [NOTION_SCOPE_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        blockId: z.string().min(8).max(80),
        pageSize: z.number().int().min(1).max(100).default(25),
      }),
      summarizeAction: (input) => `List Notion comments on ${input.blockId}`,
      execute: async (input, ctx) => {
        const url = new URL(`${NOTION_API_BASE}/comments`);
        url.searchParams.set('block_id', input.blockId);
        url.searchParams.set('page_size', String(input.pageSize));
        const res = await requestProviderJson<{
          results?: Array<{
            id: string;
            discussion_id?: string;
            created_time?: string;
            rich_text?: unknown;
          }>;
        }>({
          provider: 'notion',
          url: url.toString(),
          headers: notionHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          comments: (res.data.results ?? []).map((c) => ({
            id: c.id,
            discussionId: c.discussion_id ?? null,
            text: extractPlainTextFromRichText(c.rich_text),
            createdTime: c.created_time ?? null,
          })),
        };
      },
    });
  }

  private listUsersTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'notion_list_users',
      title: 'List Notion Workspace Users',
      description: 'List people and bot members visible to the Notion integration.',
      provider: 'notion',
      actionType: 'read',
      requiredScopes: [NOTION_SCOPE_READ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        pageSize: z.number().int().min(1).max(100).default(50),
      }),
      summarizeAction: () => 'List Notion workspace users',
      execute: async (input, ctx) => {
        const url = new URL(`${NOTION_API_BASE}/users`);
        url.searchParams.set('page_size', String(input.pageSize));
        const res = await requestProviderJson<{
          results?: Array<{ id: string; type?: string; name?: string | null }>;
        }>({
          provider: 'notion',
          url: url.toString(),
          headers: notionHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          users: (res.data.results ?? []).map((u) => ({
            id: u.id,
            type: u.type ?? 'person',
            name: u.name ?? null,
          })),
        };
      },
    });
  }

  private createCommentTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'notion_create_comment',
      title: 'Add Comment in Notion',
      description: 'Post a comment on an accessible Notion page or reply to an existing discussion thread (requires approval).',
      provider: 'notion',
      actionType: 'write',
      requiredScopes: [NOTION_SCOPE_WRITE],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z.object({
        pageId: z.string().min(8).max(80).optional(),
        discussionId: z.string().min(8).max(80).optional(),
        text: z.string().trim().min(1).max(2000),
      }),
      summarizeAction: (input) =>
        `Comment in Notion${input.pageId ? ` page ${input.pageId}` : input.discussionId ? ` thread ${input.discussionId}` : ''}`,
      execute: async (input, ctx) => {
        if (!input.pageId && !input.discussionId) {
          throw new ProviderError({
            provider: 'notion',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: 'Either pageId or discussionId is required.',
          });
        }
        const res = await requestProviderJson<{ id: string; discussion_id?: string }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/comments`,
          method: 'POST',
          headers: notionHeaders(ctx.credentials.accessToken),
          body: {
            ...(input.discussionId ? { discussion_id: input.discussionId } : { parent: { page_id: input.pageId } }),
            rich_text: [{ type: 'text', text: { content: input.text } }],
          },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return { commentId: res.data.id, discussionId: res.data.discussion_id ?? null };
      },
    });
  }

  private archivePageTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'notion_archive_page',
      title: 'Archive or Restore Notion Page',
      description: 'Move a Notion page to trash or restore it from trash (requires approval).',
      provider: 'notion',
      actionType: 'write',
      requiredScopes: [NOTION_SCOPE_WRITE],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema: z.object({
        pageId: z.string().min(8).max(80),
        archived: z.boolean().default(true),
      }),
      summarizeAction: (input) => `${input.archived ? 'Archive' : 'Restore'} Notion page ${input.pageId}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{ id: string; archived?: boolean; in_trash?: boolean; url?: string }>({
          provider: 'notion',
          url: `${NOTION_API_BASE}/pages/${encodeURIComponent(input.pageId)}`,
          method: 'PATCH',
          headers: notionHeaders(ctx.credentials.accessToken),
          body: { archived: input.archived, in_trash: input.archived },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          pageId: res.data.id,
          archived: Boolean(res.data.archived ?? res.data.in_trash ?? input.archived),
          url: res.data.url ?? null,
        };
      },
    });
  }
}
