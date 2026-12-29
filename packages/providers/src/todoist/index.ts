import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { defineTool, type ProviderAdapter, type DecryptedCredentials, type ConnectionProfile, type ProviderOAuthConfigStatus, type ToolExecutionContext } from '../core/types.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';

const BASE = 'https://api.todoist.com/api/v1';
export const TODOIST_TOKEN_SCOPE = 'todoist:personal_token';
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const project = z.object({ id, name: z.string(), is_archived: z.boolean().optional() });
const section = z.object({ id, project_id: id, name: z.string(), order: z.number().optional() });
const label = z.object({ id, name: z.string(), color: z.string().optional(), is_favorite: z.boolean().optional() });
const task = z.object({
  id,
  content: z.string(),
  description: z.string().optional(),
  project_id: id.optional(),
  section_id: id.nullish(),
  labels: z.array(z.string()).optional(),
  priority: z.number().optional(),
  due: z.object({ date: z.string(), string: z.string().optional(), is_recurring: z.boolean().optional() }).nullish(),
  checked: z.boolean().optional(),
});
const page = (item: z.ZodType) => z.object({ results: z.array(item), next_cursor: z.string().nullish() });
const pageSchema = z.object({ limit: z.number().int().min(1).max(100).default(30), cursor: z.string().min(1).max(2048).optional() });
const authHeader = (token: string) => ({ Authorization: 'Bearer ' + token });

async function req(path: string, ctx: ToolExecutionContext, method: 'GET' | 'POST' = 'GET', body?: Record<string, unknown>) {
  return requestProviderJson({ provider: 'todoist', url: BASE + path, headers: authHeader(ctx.credentials.accessToken), method, body, fetchImpl: ctx.fetchImpl, redirect: 'error', ...(method === 'POST' ? { maxRetries: 0 } : {}) });
}
function query(input: { limit: number; cursor?: string; projectId?: string }) {
  const q = new URLSearchParams({ limit: String(input.limit) });
  if (input.cursor) q.set('cursor', input.cursor);
  if (input.projectId) q.set('project_id', input.projectId);
  return q.toString();
}

export class TodoistAdapter implements ProviderAdapter {
  readonly id = 'todoist' as const;
  readonly displayName = 'Todoist';
  readonly description = 'Organize tasks, sections, labels and projects, including recurring due strings and updates with explicit approval.';
  readonly docsUrl = 'https://developer.todoist.com/api/v1/';
  readonly supportsWebhooks = false;

  getOAuthConfigStatus(): ProviderOAuthConfigStatus {
    return {
      oauthConfigured: false,
      missingEnvVars: [],
      supportedAuthMethods: [{ method: 'pat', label: 'Personal API token', description: 'Find your own API token in Todoist Settings → Integrations → Developer. The token can access your account; ActionBridge gates writes separately.', recommended: true }],
      defaultScopes: [],
      optionalWriteScopes: [],
    };
  }

  async validateCredentials(credentials: DecryptedCredentials, fetchImpl: typeof fetch = globalThis.fetch): Promise<ConnectionProfile> {
    if (credentials.authMethod !== 'pat') throw new ProviderError({ provider: this.id, code: 'FORBIDDEN', statusCode: 403, safeMessage: 'Todoist requires a personal API token.' });
    const result = await requestProviderJson({ provider: this.id, url: BASE + '/sync', method: 'POST', headers: { ...authHeader(credentials.accessToken), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ sync_token: '*', resource_types: '["user"]' }), fetchImpl, redirect: 'error', maxRetries: 0 });
    const profile = validatedResponse(z.object({ user: z.object({ id: z.union([z.string(), z.number()]), full_name: z.string().optional() }) }).safeParse(result.data), this.id).user;
    return { externalAccountId: String(profile.id), externalAccountName: profile.full_name || 'Todoist account', scopes: [TODOIST_TOKEN_SCOPE] };
  }

  checkHealth(credentials: DecryptedCredentials, fetchImpl: typeof fetch = globalThis.fetch) {
    return verifiedHealth(() => this.validateCredentials(credentials, fetchImpl), this.displayName);
  }

  getTools() {
    const common = { provider: this.id, requiredScopes: [TODOIST_TOKEN_SCOPE] };
    return [
      defineTool({
        ...common,
        name: 'todoist_list_projects',
        title: 'List Todoist projects',
        description: 'List active projects using cursor pagination.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: pageSchema.strict(),
        summarizeAction: () => 'List Todoist projects',
        execute: async (input, ctx) => {
          const res = await req('/projects?' + query(input), ctx);
          return validatedResponse(page(project).safeParse(res.data), 'todoist');
        },
      }),
      defineTool({
        ...common,
        name: 'todoist_list_tasks',
        title: 'List active tasks',
        description: 'List active tasks, optionally limited to a project, using cursor pagination.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: pageSchema.extend({ projectId: id.optional() }).strict(),
        summarizeAction: (input) => 'List Todoist tasks' + (input.projectId ? ' in project ' + input.projectId : ''),
        execute: async (input, ctx) => {
          const res = await req('/tasks?' + query(input), ctx);
          return validatedResponse(page(task).safeParse(res.data), 'todoist');
        },
      }),
      defineTool({
        ...common,
        name: 'todoist_get_task',
        title: 'Get Todoist task',
        description: 'Retrieve one accessible task by ID.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: z.object({ taskId: id }).strict(),
        summarizeAction: (input) => 'Get task ' + input.taskId,
        execute: async (input, ctx) => ({ task: validatedResponse(task.safeParse((await req('/tasks/' + input.taskId, ctx)).data), 'todoist') }),
      }),
      defineTool({
        ...common,
        name: 'todoist_list_sections',
        title: 'List Todoist sections',
        description: 'List sections inside projects using cursor pagination.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: pageSchema.extend({ projectId: id.optional() }).strict(),
        summarizeAction: (input) => 'List Todoist sections' + (input.projectId ? ' in project ' + input.projectId : ''),
        execute: async (input, ctx) => {
          const res = await req('/sections?' + query(input), ctx);
          return validatedResponse(page(section).safeParse(res.data), 'todoist');
        },
      }),
      defineTool({
        ...common,
        name: 'todoist_list_labels',
        title: 'List Todoist labels',
        description: 'List personal Todoist labels.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        inputSchema: pageSchema.strict(),
        summarizeAction: () => 'List Todoist labels',
        execute: async (input, ctx) => {
          const res = await req('/labels?' + query(input), ctx);
          return validatedResponse(page(label).safeParse(res.data), 'todoist');
        },
      }),
      defineTool({
        ...common,
        name: 'todoist_create_task',
        title: 'Create Todoist task',
        description: 'Create a single task with optional project, section, labels, due/recurring string and priority.',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({
          content: z.string().trim().min(1).max(500),
          description: z.string().max(4000).optional(),
          projectId: id.optional(),
          sectionId: id.optional(),
          labels: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
          dueString: z.string().trim().min(1).max(120).optional(),
          priority: z.number().int().min(1).max(4).optional(),
        }).strict(),
        summarizeAction: (input) => 'Create task: ' + input.content.slice(0, 140),
        execute: async (input, ctx) => ({
          task: validatedResponse(
            task.safeParse(
              (
                await req('/tasks', ctx, 'POST', {
                  content: input.content,
                  description: input.description,
                  project_id: input.projectId,
                  section_id: input.sectionId,
                  labels: input.labels,
                  due_string: input.dueString,
                  priority: input.priority,
                })
              ).data
            ),
            'todoist'
          ),
        }),
      }),
      defineTool({
        ...common,
        name: 'todoist_update_task',
        title: 'Update Todoist task',
        description: 'Update content, description, labels, due date or priority on an existing Todoist task (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: true,
        inputSchema: z.object({
          taskId: id,
          content: z.string().trim().min(1).max(500).optional(),
          description: z.string().max(4000).optional(),
          labels: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
          dueString: z.string().trim().min(1).max(120).optional(),
          priority: z.number().int().min(1).max(4).optional(),
        }).strict(),
        summarizeAction: (input) => 'Update Todoist task ' + input.taskId,
        execute: async (input, ctx) => ({
          task: validatedResponse(
            task.safeParse(
              (
                await req('/tasks/' + input.taskId, ctx, 'POST', {
                  ...(input.content !== undefined ? { content: input.content } : {}),
                  ...(input.description !== undefined ? { description: input.description } : {}),
                  ...(input.labels !== undefined ? { labels: input.labels } : {}),
                  ...(input.dueString !== undefined ? { due_string: input.dueString } : {}),
                  ...(input.priority !== undefined ? { priority: input.priority } : {}),
                })
              ).data
            ),
            'todoist'
          ),
        }),
      }),
      defineTool({
        ...common,
        name: 'todoist_complete_task',
        title: 'Complete Todoist task',
        description: 'Mark one task complete. No destructive delete action.',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ taskId: id }).strict(),
        summarizeAction: (input) => 'Complete task ' + input.taskId,
        execute: async (input, ctx) => {
          await req('/tasks/' + input.taskId + '/close', ctx, 'POST');
          return { completed: true, taskId: input.taskId };
        },
      }),
      defineTool({
        ...common,
        name: 'todoist_reopen_task',
        title: 'Reopen Todoist task',
        description: 'Reopen a completed Todoist task (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: true,
        inputSchema: z.object({ taskId: id }).strict(),
        summarizeAction: (input) => 'Reopen task ' + input.taskId,
        execute: async (input, ctx) => {
          await req('/tasks/' + input.taskId + '/reopen', ctx, 'POST');
          return { reopened: true, taskId: input.taskId };
        },
      }),
      defineTool({
        ...common,
        name: 'todoist_create_project',
        title: 'Create Todoist project',
        description: 'Create a new Todoist project (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        inputSchema: z.object({ name: z.string().trim().min(1).max(120), parentId: id.optional() }).strict(),
        summarizeAction: (input) => 'Create Todoist project "' + input.name + '"',
        execute: async (input, ctx) => ({
          project: validatedResponse(
            project.safeParse(
              (await req('/projects', ctx, 'POST', { name: input.name, ...(input.parentId ? { parent_id: input.parentId } : {}) })).data
            ),
            'todoist'
          ),
        }),
      }),
    ];
  }
}
