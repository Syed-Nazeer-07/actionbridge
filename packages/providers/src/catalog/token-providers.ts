import { z } from 'zod';
import { requestProviderJson } from '../core/http-client.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';
import { defineTool, type DecryptedCredentials, type ProviderAdapter } from '../core/types.js';

export type TokenProviderId = 'supabase' | 'render' | 'gitlab' | 'asana' | 'figma';

const safeId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/, 'Must be a valid identifier.');
const numericOrPathId = z
  .string()
  .regex(/^[A-Za-z0-9._/%-]{1,200}$/, 'Must be a valid numeric ID or URL-safe project path.');
const bearer = (token: string) => `Bearer ${token}`;

function createSupabaseAdapter(): ProviderAdapter {
  const id = 'supabase' as const;
  const base = 'https://api.supabase.com/v1';
  const scope = 'supabase:catalog';

  const call = (
    token: string,
    path: string,
    fetchImpl: typeof fetch,
    opts?: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; write?: boolean }
  ) =>
    requestProviderJson({
      provider: id,
      url: base + path,
      method: opts?.method ?? 'GET',
      headers: { Authorization: bearer(token) },
      ...(opts?.body ? { body: opts.body } : {}),
      fetchImpl,
      redirect: 'error',
      ...(opts?.write ? { maxRetries: 0 } : {}),
    }).then((res) => res.data);

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const raw = await call(creds.accessToken, '/organizations', fetchImpl);
    const orgs = validatedResponse(
      z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })).safeParse(raw),
      id
    );
    const first = orgs[0];
    return {
      externalAccountId: first?.id ?? 'supabase-account',
      externalAccountName: first?.name ?? 'Supabase',
      scopes: [scope],
    };
  };

  const projectSummary = z.object({
    id: z.string().min(1),
    name: z.string(),
    region: z.string().optional(),
    status: z.string().optional(),
    organization_id: z.string().optional(),
  });

  return {
    id,
    displayName: 'Supabase',
    docsUrl: 'https://supabase.com/docs/reference/api/introduction',
    supportsWebhooks: false,
    description:
      'Monitor Supabase projects, database service health, and edge functions, or pause/restore projects with approval.',
    getOAuthConfigStatus: () => ({
      oauthConfigured: false,
      missingEnvVars: [],
      supportedAuthMethods: [
        {
          method: 'pat',
          label: 'Personal access token',
          description: 'Use a Supabase Management API personal access token (sbp_...).',
          recommended: true,
        },
      ],
      defaultScopes: [],
      optionalWriteScopes: [],
    }),
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Supabase'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'supabase_list_projects',
        title: 'List Supabase projects',
        description: 'List accessible Supabase projects with region and database status (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List Supabase projects',
        execute: async (_, ctx) => {
          const raw = await call(ctx.credentials.accessToken, '/projects', ctx.fetchImpl);
          const projects = validatedResponse(z.array(projectSummary).safeParse(raw), id);
          return {
            items: projects.slice(0, 25).map((p) => ({
              id: p.id,
              name: p.name,
              region: p.region ?? null,
              status: p.status ?? null,
              organizationId: p.organization_id ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'supabase_get_project',
        title: 'Get Supabase project',
        description: 'Inspect metadata and database host for one Supabase project.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ projectRef: safeId }).strict(),
        summarizeAction: (input) => `Inspect Supabase project ${input.projectRef}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/projects/${input.projectRef}`, ctx.fetchImpl);
          const p = validatedResponse(
            projectSummary.extend({ database: z.object({ host: z.string().optional() }).optional() }).safeParse(raw),
            id
          );
          return {
            id: p.id,
            name: p.name,
            region: p.region ?? null,
            status: p.status ?? null,
            databaseHost: p.database?.host ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'supabase_list_functions',
        title: 'List Supabase edge functions',
        description: 'List deployed Edge Functions for a Supabase project.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ projectRef: safeId }).strict(),
        summarizeAction: (input) => `List edge functions for Supabase project ${input.projectRef}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/projects/${input.projectRef}/functions`, ctx.fetchImpl);
          const list = validatedResponse(
            z
              .array(
                z.object({
                  id: z.string(),
                  slug: z.string(),
                  name: z.string(),
                  status: z.string().optional(),
                  version: z.number().optional(),
                })
              )
              .safeParse(raw),
            id
          );
          return {
            items: list.slice(0, 25).map((fn) => ({
              id: fn.id,
              slug: fn.slug,
              name: fn.name,
              status: fn.status ?? null,
              version: fn.version ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'supabase_get_project_health',
        title: 'Check Supabase project health',
        description: 'Inspect auth, realtime, rest, and database service health for a Supabase project.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ projectRef: safeId }).strict(),
        summarizeAction: (input) => `Check service health for Supabase project ${input.projectRef}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects/${input.projectRef}/health?services=auth,realtime,rest,db`,
            ctx.fetchImpl
          );
          const services = validatedResponse(
            z
              .array(
                z.object({
                  name: z.string(),
                  healthy: z.boolean().optional(),
                  status: z.string().optional(),
                })
              )
              .safeParse(raw),
            id
          );
          return { projectRef: input.projectRef, services };
        },
      }),
      defineTool({
        provider: id,
        name: 'supabase_pause_project',
        title: 'Pause Supabase project',
        description: 'Pause a running Supabase project (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z.object({ projectRef: safeId }).strict(),
        summarizeAction: (input) => `Pause Supabase project ${input.projectRef}`,
        execute: async (input, ctx) => {
          await call(ctx.credentials.accessToken, `/projects/${input.projectRef}/pause`, ctx.fetchImpl, {
            method: 'POST',
            write: true,
          });
          return { projectRef: input.projectRef, action: 'paused' };
        },
      }),
      defineTool({
        provider: id,
        name: 'supabase_restore_project',
        title: 'Restore Supabase project',
        description: 'Restore a paused Supabase project (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z.object({ projectRef: safeId }).strict(),
        summarizeAction: (input) => `Restore Supabase project ${input.projectRef}`,
        execute: async (input, ctx) => {
          await call(ctx.credentials.accessToken, `/projects/${input.projectRef}/restore`, ctx.fetchImpl, {
            method: 'POST',
            write: true,
          });
          return { projectRef: input.projectRef, action: 'restoring' };
        },
      }),
    ],
  };
}

function createRenderAdapter(): ProviderAdapter {
  const id = 'render' as const;
  const base = 'https://api.render.com/v1';
  const scope = 'render:catalog';

  const call = (
    token: string,
    path: string,
    fetchImpl: typeof fetch,
    opts?: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; write?: boolean }
  ) =>
    requestProviderJson({
      provider: id,
      url: base + path,
      method: opts?.method ?? 'GET',
      headers: { Authorization: bearer(token) },
      ...(opts?.body ? { body: opts.body } : {}),
      fetchImpl,
      redirect: 'error',
      ...(opts?.write ? { maxRetries: 0 } : {}),
    }).then((res) => res.data);

  const ownerSchema = z.object({
    id: z.string().min(1),
    name: z.string(),
    email: z.string().nullish(),
  });

  const serviceSchema = z.object({
    id: z.string().min(1),
    name: z.string(),
    type: z.string().optional(),
    suspended: z.string().optional(),
    serviceDetails: z.object({ url: z.string().optional() }).optional(),
  });

  const deploySchema = z.object({
    id: z.string().min(1),
    status: z.string().optional(),
    trigger: z.string().optional(),
    createdAt: z.string().optional(),
    finishedAt: z.string().nullish(),
    commit: z.object({ id: z.string().optional(), message: z.string().optional() }).optional(),
  });

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const raw = await call(creds.accessToken, '/owners?limit=5', fetchImpl);
    const wrapped = z.array(z.object({ owner: ownerSchema })).safeParse(raw);
    const plain = z.array(ownerSchema).safeParse(raw);
    const owner = wrapped.success
      ? wrapped.data[0]?.owner
      : plain.success
        ? plain.data[0]
        : undefined;
    if (!wrapped.success && !plain.success) {
      validatedResponse(wrapped, id);
    }
    return {
      externalAccountId: owner?.id ?? 'render-account',
      externalAccountName: owner?.name ?? 'Render',
      externalAccountEmail: owner?.email ?? null,
      scopes: [scope],
    };
  };

  return {
    id,
    displayName: 'Render',
    docsUrl: 'https://api-docs.render.com/reference/introduction',
    supportsWebhooks: false,
    description:
      'Monitor Render web services and deploys, inspect deployment status, and trigger deploys or restarts with approval.',
    getOAuthConfigStatus: () => ({
      oauthConfigured: false,
      missingEnvVars: [],
      supportedAuthMethods: [
        {
          method: 'api_key',
          label: 'Render API key',
          description: 'Create an API key in Render Account Settings (rnd_...).',
          recommended: true,
        },
      ],
      defaultScopes: [],
      optionalWriteScopes: [],
    }),
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Render'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'render_list_services',
        title: 'List Render services',
        description: 'List Render services with type, suspension state, and public URL (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List Render services',
        execute: async (_, ctx) => {
          const raw = await call(ctx.credentials.accessToken, '/services?limit=25', ctx.fetchImpl);
          const wrapped = z.array(z.object({ service: serviceSchema })).safeParse(raw);
          const items = wrapped.success
            ? wrapped.data.map((entry) => entry.service)
            : validatedResponse(z.array(serviceSchema).safeParse(raw), id);
          return {
            items: items.slice(0, 25).map((s) => ({
              id: s.id,
              name: s.name,
              type: s.type ?? null,
              suspended: s.suspended ?? null,
              url: s.serviceDetails?.url ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'render_get_service',
        title: 'Get Render service',
        description: 'Inspect one Render service by service ID.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ serviceId: safeId }).strict(),
        summarizeAction: (input) => `Inspect Render service ${input.serviceId}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/services/${input.serviceId}`, ctx.fetchImpl);
          const s = validatedResponse(serviceSchema.safeParse(raw), id);
          return {
            id: s.id,
            name: s.name,
            type: s.type ?? null,
            suspended: s.suspended ?? null,
            url: s.serviceDetails?.url ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'render_list_deploys',
        title: 'List Render deploys',
        description: 'List recent deployments for a Render service.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ serviceId: safeId }).strict(),
        summarizeAction: (input) => `List deploys for Render service ${input.serviceId}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/services/${input.serviceId}/deploys?limit=20`, ctx.fetchImpl);
          const wrapped = z.array(z.object({ deploy: deploySchema })).safeParse(raw);
          const items = wrapped.success
            ? wrapped.data.map((entry) => entry.deploy)
            : validatedResponse(z.array(deploySchema).safeParse(raw), id);
          return {
            items: items.slice(0, 20).map((d) => ({
              id: d.id,
              status: d.status ?? null,
              trigger: d.trigger ?? null,
              createdAt: d.createdAt ?? null,
              finishedAt: d.finishedAt ?? null,
              commitId: d.commit?.id ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'render_get_deploy',
        title: 'Get Render deploy',
        description: 'Inspect status and commit details for a single Render deploy.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ serviceId: safeId, deployId: safeId }).strict(),
        summarizeAction: (input) => `Inspect Render deploy ${input.deployId} on ${input.serviceId}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/services/${input.serviceId}/deploys/${input.deployId}`,
            ctx.fetchImpl
          );
          const d = validatedResponse(deploySchema.safeParse(raw), id);
          return {
            id: d.id,
            serviceId: input.serviceId,
            status: d.status ?? null,
            trigger: d.trigger ?? null,
            createdAt: d.createdAt ?? null,
            finishedAt: d.finishedAt ?? null,
            commitId: d.commit?.id ?? null,
            commitMessage: d.commit?.message ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'render_trigger_deploy',
        title: 'Trigger Render deploy',
        description: 'Trigger a new deployment for a Render service (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z
          .object({
            serviceId: safeId,
            clearCache: z.enum(['clear', 'do_not_clear']).optional(),
          })
          .strict(),
        summarizeAction: (input) => `Trigger Render deploy for service ${input.serviceId}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/services/${input.serviceId}/deploys`,
            ctx.fetchImpl,
            {
              method: 'POST',
              body: input.clearCache ? { clearCache: input.clearCache } : {},
              write: true,
            }
          );
          const d = validatedResponse(deploySchema.safeParse(raw), id);
          return {
            id: d.id,
            serviceId: input.serviceId,
            status: d.status ?? 'created',
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'render_restart_service',
        title: 'Restart Render service',
        description: 'Restart a running Render service (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z.object({ serviceId: safeId }).strict(),
        summarizeAction: (input) => `Restart Render service ${input.serviceId}`,
        execute: async (input, ctx) => {
          await call(ctx.credentials.accessToken, `/services/${input.serviceId}/restart`, ctx.fetchImpl, {
            method: 'POST',
            write: true,
          });
          return { serviceId: input.serviceId, action: 'restarted' };
        },
      }),
    ],
  };
}

function createGitLabAdapter(): ProviderAdapter {
  const id = 'gitlab' as const;
  const base = 'https://gitlab.com/api/v4';
  const scope = 'gitlab:catalog';

  const encodeProject = (projectId: string) =>
    /^\d+$/.test(projectId) ? projectId : encodeURIComponent(projectId);

  const call = (
    token: string,
    path: string,
    fetchImpl: typeof fetch,
    opts?: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; write?: boolean }
  ) =>
    requestProviderJson({
      provider: id,
      url: base + path,
      method: opts?.method ?? 'GET',
      headers: { Authorization: bearer(token) },
      ...(opts?.body ? { body: opts.body } : {}),
      fetchImpl,
      redirect: 'error',
      ...(opts?.write ? { maxRetries: 0 } : {}),
    }).then((res) => res.data);

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const raw = await call(creds.accessToken, '/user', fetchImpl);
    const user = validatedResponse(
      z
        .object({
          id: z.union([z.number(), z.string()]),
          username: z.string().optional(),
          name: z.string().optional(),
          email: z.string().nullish(),
        })
        .safeParse(raw),
      id
    );
    return {
      externalAccountId: String(user.id),
      externalAccountName: user.name || user.username || 'GitLab',
      externalAccountEmail: user.email ?? null,
      scopes: [scope],
    };
  };

  return {
    id,
    displayName: 'GitLab',
    docsUrl: 'https://docs.gitlab.com/ee/api/rest/',
    supportsWebhooks: false,
    description:
      'Inspect GitLab projects, issues, merge requests, and CI/CD pipelines, or create issues and trigger pipelines with approval.',
    getOAuthConfigStatus: () => ({
      oauthConfigured: false,
      missingEnvVars: [],
      supportedAuthMethods: [
        {
          method: 'pat',
          label: 'Personal access token',
          description: 'Use a GitLab personal access token with api or read_api scope.',
          recommended: true,
        },
      ],
      defaultScopes: [],
      optionalWriteScopes: [],
    }),
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'GitLab'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'gitlab_list_projects',
        title: 'List GitLab projects',
        description: 'List GitLab projects you are a member of (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List GitLab projects',
        execute: async (_, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            '/projects?membership=true&per_page=25&order_by=updated_at',
            ctx.fetchImpl
          );
          const list = validatedResponse(
            z
              .array(
                z.object({
                  id: z.union([z.number(), z.string()]),
                  name: z.string(),
                  path_with_namespace: z.string().optional(),
                  web_url: z.string().optional(),
                  default_branch: z.string().optional(),
                })
              )
              .safeParse(raw),
            id
          );
          return {
            items: list.slice(0, 25).map((p) => ({
              id: String(p.id),
              name: p.name,
              path: p.path_with_namespace ?? p.name,
              defaultBranch: p.default_branch ?? null,
              webUrl: p.web_url ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gitlab_list_issues',
        title: 'List GitLab issues',
        description: 'List issues for a GitLab project filtered by state.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z
          .object({
            projectId: numericOrPathId,
            state: z.enum(['opened', 'closed', 'all']).default('opened'),
          })
          .strict(),
        summarizeAction: (input) => `List ${input.state} GitLab issues in ${input.projectId}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects/${encodeProject(input.projectId)}/issues?per_page=25&state=${input.state}`,
            ctx.fetchImpl
          );
          const list = validatedResponse(
            z
              .array(
                z.object({
                  id: z.union([z.number(), z.string()]),
                  iid: z.number().optional(),
                  title: z.string(),
                  state: z.string(),
                  web_url: z.string().optional(),
                })
              )
              .safeParse(raw),
            id
          );
          return {
            items: list.slice(0, 25).map((issue) => ({
              id: String(issue.id),
              iid: issue.iid ?? null,
              title: issue.title,
              state: issue.state,
              webUrl: issue.web_url ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gitlab_list_merge_requests',
        title: 'List GitLab merge requests',
        description: 'List merge requests for a GitLab project.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z
          .object({
            projectId: numericOrPathId,
            state: z.enum(['opened', 'closed', 'merged', 'all']).default('opened'),
          })
          .strict(),
        summarizeAction: (input) => `List ${input.state} merge requests in GitLab project ${input.projectId}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects/${encodeProject(input.projectId)}/merge_requests?per_page=25&state=${input.state}`,
            ctx.fetchImpl
          );
          const list = validatedResponse(
            z
              .array(
                z.object({
                  id: z.union([z.number(), z.string()]),
                  iid: z.number().optional(),
                  title: z.string(),
                  state: z.string(),
                  web_url: z.string().optional(),
                })
              )
              .safeParse(raw),
            id
          );
          return {
            items: list.slice(0, 25).map((mr) => ({
              id: String(mr.id),
              iid: mr.iid ?? null,
              title: mr.title,
              state: mr.state,
              webUrl: mr.web_url ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gitlab_list_pipelines',
        title: 'List GitLab CI/CD pipelines',
        description: 'List recent CI/CD pipeline runs for a GitLab project.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ projectId: numericOrPathId }).strict(),
        summarizeAction: (input) => `List CI/CD pipelines for GitLab project ${input.projectId}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects/${encodeProject(input.projectId)}/pipelines?per_page=20`,
            ctx.fetchImpl
          );
          const list = validatedResponse(
            z
              .array(
                z.object({
                  id: z.union([z.number(), z.string()]),
                  status: z.string(),
                  ref: z.string(),
                  sha: z.string().optional(),
                  web_url: z.string().optional(),
                })
              )
              .safeParse(raw),
            id
          );
          return {
            items: list.slice(0, 20).map((pl) => ({
              id: String(pl.id),
              status: pl.status,
              ref: pl.ref,
              sha: pl.sha ?? null,
              webUrl: pl.web_url ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gitlab_create_issue',
        title: 'Create GitLab issue',
        description: 'Open a new issue in a GitLab project (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z
          .object({
            projectId: numericOrPathId,
            title: z.string().trim().min(1).max(255),
            description: z.string().max(10_000).optional(),
            labels: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
          })
          .strict(),
        summarizeAction: (input) => `Create GitLab issue "${input.title}" in ${input.projectId}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects/${encodeProject(input.projectId)}/issues`,
            ctx.fetchImpl,
            {
              method: 'POST',
              body: {
                title: input.title,
                ...(input.description ? { description: input.description } : {}),
                ...(input.labels?.length ? { labels: input.labels.join(',') } : {}),
              },
              write: true,
            }
          );
          const created = validatedResponse(
            z
              .object({
                id: z.union([z.number(), z.string()]),
                iid: z.number().optional(),
                title: z.string(),
                web_url: z.string().optional(),
              })
              .safeParse(raw),
            id
          );
          return {
            id: String(created.id),
            iid: created.iid ?? null,
            title: created.title,
            webUrl: created.web_url ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gitlab_trigger_pipeline',
        title: 'Trigger GitLab CI/CD pipeline',
        description: 'Start a new CI/CD pipeline for a branch or tag (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z
          .object({
            projectId: numericOrPathId,
            ref: z.string().trim().min(1).max(200),
          })
          .strict(),
        summarizeAction: (input) => `Trigger GitLab pipeline on ${input.projectId} (${input.ref})`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects/${encodeProject(input.projectId)}/pipeline`,
            ctx.fetchImpl,
            {
              method: 'POST',
              body: { ref: input.ref },
              write: true,
            }
          );
          const created = validatedResponse(
            z
              .object({
                id: z.union([z.number(), z.string()]),
                status: z.string(),
                ref: z.string(),
                web_url: z.string().optional(),
              })
              .safeParse(raw),
            id
          );
          return {
            id: String(created.id),
            status: created.status,
            ref: created.ref,
            webUrl: created.web_url ?? null,
          };
        },
      }),
    ],
  };
}

function createAsanaAdapter(): ProviderAdapter {
  const id = 'asana' as const;
  const base = 'https://app.asana.com/api/1.0';
  const scope = 'asana:catalog';

  const call = (
    token: string,
    path: string,
    fetchImpl: typeof fetch,
    opts?: { method?: 'GET' | 'POST' | 'PUT'; body?: Record<string, unknown>; write?: boolean }
  ) =>
    requestProviderJson({
      provider: id,
      url: base + path,
      method: opts?.method ?? 'GET',
      headers: { Authorization: bearer(token) },
      ...(opts?.body ? { body: opts.body } : {}),
      fetchImpl,
      redirect: 'error',
      ...(opts?.write ? { maxRetries: 0 } : {}),
    }).then((res) => res.data);

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const raw = await call(creds.accessToken, '/users/me', fetchImpl);
    const parsed = validatedResponse(
      z
        .object({
          data: z.object({
            gid: z.string().min(1),
            name: z.string(),
            email: z.string().nullish(),
          }),
        })
        .safeParse(raw),
      id
    );
    return {
      externalAccountId: parsed.data.gid,
      externalAccountName: parsed.data.name,
      externalAccountEmail: parsed.data.email ?? null,
      scopes: [scope],
    };
  };

  return {
    id,
    displayName: 'Asana',
    docsUrl: 'https://developers.asana.com/reference/rest-api-reference',
    supportsWebhooks: false,
    description:
      'Browse Asana workspaces, projects, and tasks, and create or complete tasks with approval.',
    getOAuthConfigStatus: () => ({
      oauthConfigured: false,
      missingEnvVars: [],
      supportedAuthMethods: [
        {
          method: 'pat',
          label: 'Personal access token',
          description: 'Create a personal access token in the Asana Developer Console.',
          recommended: true,
        },
      ],
      defaultScopes: [],
      optionalWriteScopes: [],
    }),
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Asana'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'asana_list_workspaces',
        title: 'List Asana workspaces',
        description: 'List accessible Asana workspaces (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List Asana workspaces',
        execute: async (_, ctx) => {
          const raw = await call(ctx.credentials.accessToken, '/workspaces?limit=25', ctx.fetchImpl);
          const parsed = validatedResponse(
            z.object({ data: z.array(z.object({ gid: z.string(), name: z.string() })) }).safeParse(raw),
            id
          );
          return { items: parsed.data.slice(0, 25) };
        },
      }),
      defineTool({
        provider: id,
        name: 'asana_list_projects',
        title: 'List Asana projects',
        description: 'List projects inside an Asana workspace (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ workspaceGid: safeId }).strict(),
        summarizeAction: (input) => `List Asana projects in workspace ${input.workspaceGid}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects?workspace=${encodeURIComponent(input.workspaceGid)}&limit=25`,
            ctx.fetchImpl
          );
          const parsed = validatedResponse(
            z.object({ data: z.array(z.object({ gid: z.string(), name: z.string() })) }).safeParse(raw),
            id
          );
          return { items: parsed.data.slice(0, 25) };
        },
      }),
      defineTool({
        provider: id,
        name: 'asana_list_tasks',
        title: 'List Asana tasks',
        description: 'List tasks in an Asana project with completion and due date.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ projectGid: safeId }).strict(),
        summarizeAction: (input) => `List Asana tasks in project ${input.projectGid}`,
        execute: async (input, ctx) => {
          const raw = await call(
            ctx.credentials.accessToken,
            `/projects/${input.projectGid}/tasks?limit=25&opt_fields=name,completed,due_on,assignee.name`,
            ctx.fetchImpl
          );
          const parsed = validatedResponse(
            z
              .object({
                data: z.array(
                  z.object({
                    gid: z.string(),
                    name: z.string(),
                    completed: z.boolean().optional(),
                    due_on: z.string().nullish(),
                    assignee: z.object({ name: z.string().optional() }).nullish(),
                  })
                ),
              })
              .safeParse(raw),
            id
          );
          return {
            items: parsed.data.slice(0, 25).map((task) => ({
              gid: task.gid,
              name: task.name,
              completed: Boolean(task.completed),
              dueOn: task.due_on ?? null,
              assigneeName: task.assignee?.name ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'asana_create_task',
        title: 'Create Asana task',
        description: 'Create a new task in an Asana workspace or project (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z
          .object({
            name: z.string().trim().min(1).max(300),
            notes: z.string().max(5000).optional(),
            workspaceGid: safeId.optional(),
            projectGid: safeId.optional(),
            dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          })
          .strict(),
        summarizeAction: (input) => `Create Asana task "${input.name}"`,
        execute: async (input, ctx) => {
          const data: Record<string, unknown> = { name: input.name };
          if (input.notes) data.notes = input.notes;
          if (input.workspaceGid) data.workspace = input.workspaceGid;
          if (input.projectGid) data.projects = [input.projectGid];
          if (input.dueOn) data.due_on = input.dueOn;
          const raw = await call(ctx.credentials.accessToken, '/tasks', ctx.fetchImpl, {
            method: 'POST',
            body: { data },
            write: true,
          });
          const parsed = validatedResponse(
            z
              .object({
                data: z.object({
                  gid: z.string(),
                  name: z.string(),
                  permalink_url: z.string().optional(),
                }),
              })
              .safeParse(raw),
            id
          );
          return {
            gid: parsed.data.gid,
            name: parsed.data.name,
            permalinkUrl: parsed.data.permalink_url ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'asana_complete_task',
        title: 'Complete Asana task',
        description: 'Mark an existing Asana task as completed (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ taskGid: safeId }).strict(),
        summarizeAction: (input) => `Complete Asana task ${input.taskGid}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/tasks/${input.taskGid}`, ctx.fetchImpl, {
            method: 'PUT',
            body: { data: { completed: true } },
            write: true,
          });
          const parsed = validatedResponse(
            z.object({ data: z.object({ gid: z.string(), completed: z.boolean().optional() }) }).safeParse(raw),
            id
          );
          return { gid: parsed.data.gid, completed: parsed.data.completed ?? true };
        },
      }),
    ],
  };
}

function createFigmaAdapter(): ProviderAdapter {
  const id = 'figma' as const;
  const base = 'https://api.figma.com/v1';
  const scope = 'figma:catalog';

  const call = (
    token: string,
    path: string,
    fetchImpl: typeof fetch,
    opts?: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; write?: boolean }
  ) =>
    requestProviderJson({
      provider: id,
      url: base + path,
      method: opts?.method ?? 'GET',
      headers: { 'X-Figma-Token': token },
      ...(opts?.body ? { body: opts.body } : {}),
      fetchImpl,
      redirect: 'error',
      ...(opts?.write ? { maxRetries: 0 } : {}),
    }).then((res) => res.data);

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const raw = await call(creds.accessToken, '/me', fetchImpl);
    const user = validatedResponse(
      z
        .object({
          id: z.string().min(1),
          handle: z.string().optional(),
          email: z.string().nullish(),
        })
        .safeParse(raw),
      id
    );
    return {
      externalAccountId: user.id,
      externalAccountName: user.handle || user.email || 'Figma',
      externalAccountEmail: user.email ?? null,
      scopes: [scope],
    };
  };

  return {
    id,
    displayName: 'Figma',
    docsUrl: 'https://www.figma.com/developers/api',
    supportsWebhooks: false,
    description:
      'Inspect Figma design files, project file lists, and review comments, or post comments with approval.',
    getOAuthConfigStatus: () => ({
      oauthConfigured: false,
      missingEnvVars: [],
      supportedAuthMethods: [
        {
          method: 'pat',
          label: 'Personal access token',
          description: 'Create a Figma personal access token with file read/comment scopes.',
          recommended: true,
        },
      ],
      defaultScopes: [],
      optionalWriteScopes: [],
    }),
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Figma'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'figma_get_file',
        title: 'Get Figma file summary',
        description: 'Inspect a Figma design file name, version, lastModified, and top-level pages.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ fileKey: safeId }).strict(),
        summarizeAction: (input) => `Inspect Figma file ${input.fileKey}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/files/${input.fileKey}?depth=2`, ctx.fetchImpl);
          const file = validatedResponse(
            z
              .object({
                name: z.string(),
                lastModified: z.string().optional(),
                version: z.string().optional(),
                document: z
                  .object({
                    children: z.array(z.object({ id: z.string(), name: z.string(), type: z.string().optional() })).optional(),
                  })
                  .optional(),
              })
              .safeParse(raw),
            id
          );
          return {
            fileKey: input.fileKey,
            name: file.name,
            lastModified: file.lastModified ?? null,
            version: file.version ?? null,
            pages: (file.document?.children ?? []).slice(0, 25),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'figma_list_comments',
        title: 'List Figma comments',
        description: 'Read review comments left on a Figma file.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ fileKey: safeId }).strict(),
        summarizeAction: (input) => `List comments on Figma file ${input.fileKey}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/files/${input.fileKey}/comments`, ctx.fetchImpl);
          const parsed = validatedResponse(
            z
              .object({
                comments: z.array(
                  z.object({
                    id: z.string(),
                    message: z.string(),
                    created_at: z.string().optional(),
                    user: z.object({ handle: z.string().optional() }).optional(),
                  })
                ),
              })
              .safeParse(raw),
            id
          );
          return {
            items: parsed.comments.slice(0, 25).map((c) => ({
              id: c.id,
              message: c.message,
              createdAt: c.created_at ?? null,
              author: c.user?.handle ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'figma_list_project_files',
        title: 'List Figma project files',
        description: 'List design files belonging to a Figma project.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({ projectId: safeId }).strict(),
        summarizeAction: (input) => `List files in Figma project ${input.projectId}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/projects/${input.projectId}/files`, ctx.fetchImpl);
          const parsed = validatedResponse(
            z
              .object({
                name: z.string().optional(),
                files: z.array(
                  z.object({
                    key: z.string(),
                    name: z.string(),
                    last_modified: z.string().optional(),
                  })
                ),
              })
              .safeParse(raw),
            id
          );
          return {
            projectName: parsed.name ?? null,
            items: parsed.files.slice(0, 25).map((f) => ({
              key: f.key,
              name: f.name,
              lastModified: f.last_modified ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'figma_post_comment',
        title: 'Post Figma comment',
        description: 'Post a comment or reply on a Figma file (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [scope],
        inputSchema: z
          .object({
            fileKey: safeId,
            message: z.string().trim().min(1).max(2000),
            commentId: safeId.optional(),
          })
          .strict(),
        summarizeAction: (input) => `Post comment on Figma file ${input.fileKey}`,
        execute: async (input, ctx) => {
          const raw = await call(ctx.credentials.accessToken, `/files/${input.fileKey}/comments`, ctx.fetchImpl, {
            method: 'POST',
            body: {
              message: input.message,
              ...(input.commentId ? { comment_id: input.commentId } : {}),
            },
            write: true,
          });
          const created = validatedResponse(
            z.object({ id: z.string(), message: z.string() }).safeParse(raw),
            id
          );
          return { id: created.id, fileKey: input.fileKey, message: created.message };
        },
      }),
    ],
  };
}

export function tokenProviderAdapter(id: TokenProviderId): ProviderAdapter {
  switch (id) {
    case 'supabase':
      return createSupabaseAdapter();
    case 'render':
      return createRenderAdapter();
    case 'gitlab':
      return createGitLabAdapter();
    case 'asana':
      return createAsanaAdapter();
    case 'figma':
      return createFigmaAdapter();
  }
}

export const TOKEN_PROVIDER_IDS: readonly TokenProviderId[] = [
  'supabase',
  'render',
  'gitlab',
  'asana',
  'figma',
];
