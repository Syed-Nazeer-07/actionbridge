import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { defineTool, type ProviderAdapter, type DecryptedCredentials, type ConnectionProfile, type ProviderOAuthConfigStatus, type OAuthAuthorizeInput, type OAuthCallbackInput, type ProviderTokenSet, type ToolExecutionContext } from '../core/types.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';

const BASE = 'https://www.googleapis.com/drive/v3';
const TOKEN = 'https://oauth2.googleapis.com/token';
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const id = z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/);
const filename = z.string().trim().min(1).max(200);
const fields = 'id,name,mimeType,modifiedTime,webViewLink,parents,size';
const file = z.object({ id, name: z.string(), mimeType: z.string().optional(), modifiedTime: z.string().optional(), webViewLink: z.string().optional(), parents: z.array(id).optional(), size: z.string().optional() });
const permission = z.object({ id: z.string(), type: z.string(), role: z.string(), emailAddress: z.string().optional(), displayName: z.string().optional() });
const tokenSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), expires_in: z.number().int().positive().optional(), scope: z.string().optional(), token_type: z.string().optional() });

function credentials(env: NodeJS.ProcessEnv) {
  return { clientId: env.GOOGLE_DRIVE_CLIENT_ID?.trim() || '', clientSecret: env.GOOGLE_DRIVE_CLIENT_SECRET?.trim() || '' };
}
function scopeError() {
  return new ProviderError({ provider: 'google-drive', code: 'FORBIDDEN_SCOPE', statusCode: 403, safeMessage: 'Google Drive requires the limited drive.file permission. Reconnect with the supported scope.' });
}
function configError() {
  return new ProviderError({ provider: 'google-drive', code: 'CONFIG_ERROR', statusCode: 400, safeMessage: 'Google Drive OAuth must be configured by the operator.' });
}

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const cell = z.union([z.string().max(5000), z.number(), z.boolean()]);
async function sheets(path: string, ctx: ToolExecutionContext, body: Record<string, unknown>) {
  return (await requestProviderJson({ provider: 'google-drive', url: SHEETS + path, method: 'POST', body, headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken }, fetchImpl: ctx.fetchImpl, redirect: 'error', maxRetries: 0 })).data;
}
function quoteQuery(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}
async function request(path: string, ctx: ToolExecutionContext, method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: Record<string, unknown>) {
  return requestProviderJson({ provider: 'google-drive', url: BASE + path, method, body, headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken }, fetchImpl: ctx.fetchImpl, redirect: 'error', ...(method !== 'GET' ? { maxRetries: 0 } : {}) });
}

export class GoogleDriveAdapter implements ProviderAdapter {
  readonly id = 'google-drive' as const;
  readonly displayName = 'Google Drive';
  readonly description = 'Organize files created or explicitly opened with ActionBridge. Uses limited per-file access, not access to your entire Drive.';
  readonly docsUrl = 'https://developers.google.com/workspace/drive/api/guides/about-sdk';
  readonly supportsWebhooks = false;

  getOAuthConfigStatus(env: NodeJS.ProcessEnv = process.env): ProviderOAuthConfigStatus {
    const c = credentials(env);
    const missingEnvVars = [...(!c.clientId ? ['GOOGLE_DRIVE_CLIENT_ID'] : []), ...(!c.clientSecret ? ['GOOGLE_DRIVE_CLIENT_SECRET'] : [])];
    return {
      oauthConfigured: missingEnvVars.length === 0,
      missingEnvVars,
      supportedAuthMethods: [{ method: 'oauth2', label: 'Google OAuth — limited file access', description: 'Only files created or explicitly opened with this app. Google grants file write access; ActionBridge requires write approval by default.', recommended: true }],
      defaultScopes: [DRIVE_FILE_SCOPE],
      optionalWriteScopes: [],
    };
  }

  buildAuthorizeUrl(input: OAuthAuthorizeInput, env: NodeJS.ProcessEnv = process.env) {
    const c = credentials(env);
    if (!c.clientId || !c.clientSecret) throw configError();
    if (input.scopes.some((s) => s !== DRIVE_FILE_SCOPE)) throw scopeError();
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: c.clientId, redirect_uri: input.redirectUri, response_type: 'code', scope: DRIVE_FILE_SCOPE, state: input.state, code_challenge: input.codeChallenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' }).toString();
    return url.toString();
  }

  private async exchange(body: Record<string, string>, fetchImpl: typeof fetch, env: NodeJS.ProcessEnv, refreshToken?: string): Promise<ProviderTokenSet> {
    const c = credentials(env);
    if (!c.clientId || !c.clientSecret) throw configError();
    const result = await requestProviderJson({ provider: this.id, url: TOKEN, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...body, client_id: c.clientId, client_secret: c.clientSecret }), fetchImpl, redirect: 'error', maxRetries: 0 });
    const token = validatedResponse(tokenSchema.safeParse(result.data), this.id);
    // If the server provides an explicit scope list, do not infer or accept broader access.
    const scopes = token.scope === undefined ? [DRIVE_FILE_SCOPE] : token.scope.split(/\s+/).filter(Boolean);
    if (!scopes.includes(DRIVE_FILE_SCOPE) || scopes.some((s) => s !== DRIVE_FILE_SCOPE)) throw scopeError();
    return { accessToken: token.access_token, refreshToken: token.refresh_token ?? refreshToken, expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null, scopes: [DRIVE_FILE_SCOPE], tokenType: token.token_type };
  }

  exchangeCode(input: OAuthCallbackInput, fetchImpl: typeof fetch = globalThis.fetch, env: NodeJS.ProcessEnv = process.env) {
    return this.exchange({ grant_type: 'authorization_code', code: input.code, code_verifier: input.codeVerifier, redirect_uri: input.redirectUri }, fetchImpl, env);
  }

  refreshToken(refreshToken: string, fetchImpl: typeof fetch = globalThis.fetch, env: NodeJS.ProcessEnv = process.env) {
    return this.exchange({ grant_type: 'refresh_token', refresh_token: refreshToken }, fetchImpl, env, refreshToken);
  }

  async revokeToken(creds: DecryptedCredentials, fetchImpl: typeof fetch = globalThis.fetch) {
    await fetchImpl('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: creds.refreshToken ?? creds.accessToken }), redirect: 'error', signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  }

  async validateCredentials(creds: DecryptedCredentials, fetchImpl: typeof fetch = globalThis.fetch): Promise<ConnectionProfile> {
    if (creds.authMethod !== 'oauth2' || !creds.scopes.includes(DRIVE_FILE_SCOPE) || creds.scopes.some((s) => s !== DRIVE_FILE_SCOPE)) throw scopeError();
    const res = await requestProviderJson({ provider: this.id, url: BASE + '/about?' + new URLSearchParams({ fields: 'user(permissionId,displayName)' }), headers: { Authorization: 'Bearer ' + creds.accessToken }, fetchImpl, redirect: 'error' });
    const user = validatedResponse(z.object({ user: z.object({ permissionId: z.string().min(1), displayName: z.string().optional() }) }).safeParse(res.data), this.id).user;
    return { externalAccountId: user.permissionId, externalAccountName: user.displayName || 'Google Drive', scopes: [DRIVE_FILE_SCOPE] };
  }

  checkHealth(creds: DecryptedCredentials, fetchImpl: typeof fetch = globalThis.fetch) {
    return verifiedHealth(() => this.validateCredentials(creds, fetchImpl), this.displayName);
  }

  getTools() {
    const common = { provider: this.id, requiredScopes: [DRIVE_FILE_SCOPE] };
    return [
      defineTool({
        ...common,
        name: 'docs_get_outline',
        title: 'Inspect Google Doc',
        description: 'Read the title and top-level tab names of an app-authorized document.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ fileId: id }).strict(),
        summarizeAction: () => 'Inspect Google Doc',
        execute: async (input, ctx) => {
          const response = await requestProviderJson({ provider: this.id, url: 'https://docs.googleapis.com/v1/documents/' + input.fileId + '?includeTabsContent=true&fields=documentId,title,tabs(tabId,title)', headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken }, fetchImpl: ctx.fetchImpl, redirect: 'error' });
          return validatedResponse(z.object({ documentId: id, title: z.string(), tabs: z.array(z.object({ tabId: z.string(), title: z.string() })).optional() }).safeParse(response.data), this.id);
        },
      }),
      defineTool({
        ...common,
        name: 'sheets_get_tabs',
        title: 'Inspect Google spreadsheet',
        description: 'List sheets in an app-authorized spreadsheet.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ fileId: id }).strict(),
        summarizeAction: () => 'Inspect Google Sheets tabs',
        execute: async (input, ctx) => {
          const response = await requestProviderJson({ provider: this.id, url: 'https://sheets.googleapis.com/v4/spreadsheets/' + input.fileId + '?fields=spreadsheetId,properties(title),sheets(properties(sheetId,title))', headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken }, fetchImpl: ctx.fetchImpl, redirect: 'error' });
          return validatedResponse(z.object({ spreadsheetId: id, properties: z.object({ title: z.string() }), sheets: z.array(z.object({ properties: z.object({ sheetId: z.number(), title: z.string() }) })) }).safeParse(response.data), this.id);
        },
      }),
      defineTool({
        ...common,
        name: 'sheets_read_range',
        title: 'Read Google Sheets range',
        description: 'Read values from an authorized Google Sheets range (A1 notation, e.g. Sheet1!A1:D20).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ fileId: id, range: z.string().trim().min(1).max(160).default('A1:Z50') }).strict(),
        summarizeAction: (input) => `Read range ${input.range} from spreadsheet ${input.fileId}`,
        execute: async (input, ctx) => {
          const response = await requestProviderJson({
            provider: this.id,
            url: `${SHEETS}/${input.fileId}/values/${encodeURIComponent(input.range)}`,
            headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z.object({ range: z.string().optional(), values: z.array(z.array(z.union([z.string(), z.number(), z.boolean()]))).default([]) }).safeParse(response.data),
            this.id
          );
          return { fileId: input.fileId, range: parsed.range ?? input.range, values: parsed.values };
        },
      }),
      defineTool({
        ...common,
        name: 'sheets_create_spreadsheet',
        title: 'Create Google spreadsheet',
        description: 'Create an empty spreadsheet in My Drive. Rows can be added to spreadsheets created this way.',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ title: filename }).strict(),
        summarizeAction: (input) => 'Create spreadsheet: ' + input.title,
        execute: async (input, ctx) => {
          const made = validatedResponse(z.object({ spreadsheetId: id, spreadsheetUrl: z.string().optional() }).safeParse(await sheets('', ctx, { properties: { title: input.title } })), this.id);
          return { fileId: made.spreadsheetId, url: made.spreadsheetUrl };
        },
      }),
      defineTool({
        ...common,
        name: 'sheets_append_row',
        title: 'Add a row to Google Sheets',
        description: 'Add one row below the existing data in a spreadsheet ActionBridge created. Values are stored exactly as sent and are never read as formulas.',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ fileId: id.describe('Spreadsheet ID'), sheetName: z.string().min(1).max(100).optional().describe('Tab name. Leave empty for the first tab.'), values: z.array(cell).min(1).max(50).describe('One value for each column') }).strict(),
        summarizeAction: (input) => 'Add a row of ' + input.values.length + ' value' + (input.values.length === 1 ? '' : 's') + ' to spreadsheet ' + input.fileId,
        execute: async (input, ctx) => {
          const range = input.sheetName ? "'" + input.sheetName.replace(/'/g, "''") + "'!A1" : 'A1';
          // RAW: text such as "=IMPORTXML(...)" stays text instead of running as a formula.
          const data = await sheets('/' + input.fileId + '/values/' + encodeURIComponent(range) + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', ctx, { values: [input.values] });
          const done = validatedResponse(z.object({ updates: z.object({ updatedRange: z.string(), updatedCells: z.number().optional() }) }).safeParse(data), this.id).updates;
          return { fileId: input.fileId, updatedRange: done.updatedRange, updatedCells: done.updatedCells ?? 0 };
        },
      }),
      defineTool({
        ...common,
        name: 'drive_list_files',
        title: 'List accessible Drive files',
        description: 'List only files authorized to ActionBridge, optionally by name or folder. This is not a full Drive search.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ nameContains: z.string().trim().min(1).max(160).optional(), folderId: id.optional(), pageSize: z.number().int().min(1).max(100).default(30), pageToken: z.string().min(1).max(4096).optional() }).strict(),
        summarizeAction: () => 'List accessible Drive files',
        execute: async (input, ctx) => {
          const conditions = ['trashed = false'];
          if (input.nameContains) conditions.push("name contains '" + quoteQuery(input.nameContains) + "'");
          if (input.folderId) conditions.push("'" + input.folderId + "' in parents");
          const q = new URLSearchParams({ q: conditions.join(' and '), pageSize: String(input.pageSize), fields: 'nextPageToken,files(' + fields + ')', orderBy: 'modifiedTime desc' });
          if (input.pageToken) q.set('pageToken', input.pageToken);
          const res = await request('/files?' + q, ctx);
          return validatedResponse(z.object({ files: z.array(file).default([]), nextPageToken: z.string().optional() }).safeParse(res.data), 'google-drive');
        },
      }),
      defineTool({
        ...common,
        name: 'drive_get_file',
        title: 'Get Drive file metadata',
        description: 'Retrieve metadata for one file authorized to this app.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ fileId: id }).strict(),
        summarizeAction: (input) => 'Inspect Drive file ' + input.fileId,
        execute: async (input, ctx) => ({ file: validatedResponse(file.safeParse((await request('/files/' + input.fileId + '?' + new URLSearchParams({ fields }), ctx)).data), 'google-drive') }),
      }),
      defineTool({
        ...common,
        name: 'drive_read_text_file',
        title: 'Read Drive text file content',
        description: 'Read UTF-8 text contents (up to 50,000 characters) of an authorized plain-text Drive file.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ fileId: id }).strict(),
        summarizeAction: (input) => 'Read Drive file ' + input.fileId,
        execute: async (input, ctx) => {
          const res = await ctx.fetchImpl(`${BASE}/files/${encodeURIComponent(input.fileId)}?alt=media`, {
            method: 'GET',
            headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken },
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
          });
          if (!res.ok) {
            throw new ProviderError({
              provider: this.id,
              code: res.status === 401 ? 'UNAUTHORIZED' : res.status === 403 ? 'FORBIDDEN' : res.status === 404 ? 'NOT_FOUND' : 'UPSTREAM_ERROR',
              statusCode: res.status >= 400 && res.status < 500 ? res.status : 502,
              upstreamStatus: res.status,
              safeMessage: `Google Drive refused reading file (${res.status}).`,
            });
          }
          const text = await res.text();
          return {
            fileId: input.fileId,
            content: text.slice(0, 50_000),
            truncated: text.length > 50_000,
          };
        },
      }),
      defineTool({
        ...common,
        name: 'drive_list_permissions',
        title: 'List Drive file permissions',
        description: 'Inspect sharing permissions on one authorized Drive file or folder.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ fileId: id }).strict(),
        summarizeAction: (input) => 'List permissions on Drive file ' + input.fileId,
        execute: async (input, ctx) => {
          const res = await request('/files/' + input.fileId + '/permissions?' + new URLSearchParams({ fields: 'permissions(id,type,role,emailAddress,displayName)' }), ctx);
          return validatedResponse(z.object({ permissions: z.array(permission).default([]) }).safeParse(res.data), this.id);
        },
      }),
      defineTool({
        ...common,
        name: 'drive_create_folder',
        title: 'Create Drive folder',
        description: 'Create a folder in My Drive or in an authorized parent folder.',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ name: filename, parentId: id.optional() }).strict(),
        summarizeAction: (input) => 'Create Drive folder: ' + input.name,
        execute: async (input, ctx) => ({ file: validatedResponse(file.safeParse((await request('/files?' + new URLSearchParams({ fields }), ctx, 'POST', { name: input.name, mimeType: 'application/vnd.google-apps.folder', ...(input.parentId ? { parents: [input.parentId] } : {}) })).data), 'google-drive') }),
      }),
      defineTool({
        ...common,
        name: 'drive_create_text_file',
        title: 'Create Drive text file',
        description: 'Save plain text as a new file in My Drive or an authorized folder. Maximum 50,000 characters.',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ name: filename, content: z.string().max(50000), parentId: id.optional() }).strict(),
        summarizeAction: (input) => 'Create Drive text file ' + input.name + ' (' + input.content.length + ' characters)',
        execute: async (input, ctx) => {
          const boundary = 'ab_' + randomBytes(24).toString('hex');
          const metadata = JSON.stringify({ name: input.name, mimeType: 'text/plain', ...(input.parentId ? { parents: [input.parentId] } : {}) });
          const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + metadata + '\r\n--' + boundary + '\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n' + input.content + '\r\n--' + boundary + '--\r\n';
          const res = await requestProviderJson({ provider: 'google-drive', url: 'https://www.googleapis.com/upload/drive/v3/files?' + new URLSearchParams({ uploadType: 'multipart', fields }), method: 'POST', headers: { Authorization: 'Bearer ' + ctx.credentials.accessToken, 'Content-Type': 'multipart/related; boundary=' + boundary }, body, fetchImpl: ctx.fetchImpl, redirect: 'error', maxRetries: 0 });
          return { file: validatedResponse(file.safeParse(res.data), 'google-drive') };
        },
      }),
      defineTool({
        ...common,
        name: 'drive_rename_file',
        title: 'Rename Drive file',
        description: 'Rename one authorized file or folder without changing its contents or permissions.',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ fileId: id, name: filename }).strict(),
        summarizeAction: (input) => 'Rename Drive file ' + input.fileId + ' to ' + input.name,
        execute: async (input, ctx) => ({ file: validatedResponse(file.safeParse((await request('/files/' + input.fileId + '?' + new URLSearchParams({ fields }), ctx, 'PATCH', { name: input.name })).data), 'google-drive') }),
      }),
      defineTool({
        ...common,
        name: 'drive_move_file',
        title: 'Move Drive file to folder',
        description: 'Move an authorized Drive file into another authorized folder (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: true,
        inputSchema: z.object({ fileId: id, addParentId: id, removeParentId: id.optional() }).strict(),
        summarizeAction: (input) => `Move Drive file ${input.fileId} to folder ${input.addParentId}`,
        execute: async (input, ctx) => {
          const q = new URLSearchParams({ fields, addParents: input.addParentId });
          if (input.removeParentId) q.set('removeParents', input.removeParentId);
          return { file: validatedResponse(file.safeParse((await request('/files/' + input.fileId + '?' + q.toString(), ctx, 'PATCH', {})).data), 'google-drive') };
        },
      }),
      defineTool({
        ...common,
        name: 'drive_copy_file',
        title: 'Copy Drive file',
        description: 'Duplicate an authorized Drive file with an optional new name and destination folder (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ fileId: id, name: filename.optional(), parentId: id.optional() }).strict(),
        summarizeAction: (input) => `Copy Drive file ${input.fileId}${input.name ? ` as "${input.name}"` : ''}`,
        execute: async (input, ctx) => {
          const body: Record<string, unknown> = {};
          if (input.name) body.name = input.name;
          if (input.parentId) body.parents = [input.parentId];
          return { file: validatedResponse(file.safeParse((await request('/files/' + input.fileId + '/copy?' + new URLSearchParams({ fields }), ctx, 'POST', body)).data), 'google-drive') };
        },
      }),
      defineTool({
        ...common,
        name: 'drive_share_file',
        title: 'Share Drive file with user',
        description: 'Share an authorized Drive file with a specific email address as reader or commenter (requires approval; never creates public links).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({
          fileId: id,
          emailAddress: z.email().max(254),
          role: z.enum(['reader', 'commenter']).default('reader'),
          sendNotificationEmail: z.boolean().default(false),
        }).strict(),
        summarizeAction: (input) => `Share Drive file ${input.fileId} with ${input.emailAddress} (${input.role})`,
        execute: async (input, ctx) => {
          const q = new URLSearchParams({
            sendNotificationEmail: String(input.sendNotificationEmail),
            fields: 'id,type,role,emailAddress,displayName',
          });
          const res = await request(
            `/files/${input.fileId}/permissions?${q.toString()}`,
            ctx,
            'POST',
            { type: 'user', role: input.role, emailAddress: input.emailAddress }
          );
          return { permission: validatedResponse(permission.safeParse(res.data), this.id) };
        },
      }),
    ];
  }
}
