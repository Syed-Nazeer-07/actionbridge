import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { defineTool, type ToolDefinition, type ToolExecutionContext } from '../core/types.js';
import { validatedResponse } from '../core/verified-health.js';

export type CatalogProviderId = 'vercel' | 'netlify' | 'railway' | 'linear' | 'trello' | 'jira';

export interface CatalogRequestArgs {
  pathOrQuery: string;
  method?: 'GET' | 'POST' | 'PUT';
  body?: Record<string, unknown>;
  variables?: Record<string, unknown>;
}

export type CatalogCaller = (
  id: CatalogProviderId,
  token: string,
  fetchImpl: typeof fetch,
  args: CatalogRequestArgs
) => Promise<unknown>;

const safeId = z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9_.:-]+$/);

function toAdfDoc(text: string) {
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text }],
      },
    ],
  };
}

export function extraCatalogTools(
  id: CatalogProviderId,
  call: CatalogCaller
): Array<ToolDefinition<any, any>> {
  const scope = `${id}:catalog`;
  const common = { provider: id, requiredScopes: [scope] };
  const exec = (ctx: ToolExecutionContext, args: CatalogRequestArgs) =>
    call(id, ctx.credentials.accessToken, ctx.fetchImpl, args);

  switch (id) {
    case 'vercel':
      return [
        defineTool({
          ...common,
          name: 'vercel_get_project',
          title: 'Get Vercel project',
          description: 'Inspect framework, production target and metadata for one Vercel project.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ projectId: safeId, teamId: safeId.optional() }).strict(),
          summarizeAction: (input) => `Inspect Vercel project ${input.projectId}`,
          execute: async (input, ctx) => {
            const q = input.teamId ? `?teamId=${encodeURIComponent(input.teamId)}` : '';
            const data = await exec(ctx, { pathOrQuery: `/v9/projects/${encodeURIComponent(input.projectId)}${q}` });
            return validatedResponse(
              z
                .object({
                  id: z.string(),
                  name: z.string(),
                  framework: z.string().nullish(),
                  updatedAt: z.number().optional(),
                })
                .safeParse(data),
              'vercel'
            );
          },
        }),
        defineTool({
          ...common,
          name: 'vercel_list_deployments',
          title: 'List Vercel deployments',
          description: 'List recent Vercel deployments, optionally filtered by project or state.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z
            .object({
              projectId: safeId.optional(),
              teamId: safeId.optional(),
              state: z.enum(['BUILDING', 'ERROR', 'INITIALIZING', 'QUEUED', 'READY', 'CANCELED']).optional(),
              limit: z.number().int().min(1).max(30).default(15),
            })
            .strict(),
          summarizeAction: (input) =>
            `List Vercel deployments${input.projectId ? ` for ${input.projectId}` : ''}`,
          execute: async (input, ctx) => {
            const q = new URLSearchParams({ limit: String(input.limit) });
            if (input.projectId) q.set('projectId', input.projectId);
            if (input.teamId) q.set('teamId', input.teamId);
            if (input.state) q.set('state', input.state);
            const data = await exec(ctx, { pathOrQuery: `/v6/deployments?${q.toString()}` });
            const parsed = validatedResponse(
              z
                .object({
                  deployments: z
                    .array(
                      z.object({
                        uid: z.string(),
                        name: z.string(),
                        url: z.string().optional(),
                        state: z.string().optional(),
                        target: z.string().nullish(),
                        created: z.number().optional(),
                      })
                    )
                    .default([]),
                })
                .safeParse(data),
              'vercel'
            );
            return { deployments: parsed.deployments };
          },
        }),
        defineTool({
          ...common,
          name: 'vercel_get_deployment',
          title: 'Get Vercel deployment',
          description: 'Retrieve build state, target and URL for one Vercel deployment.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ deploymentId: safeId, teamId: safeId.optional() }).strict(),
          summarizeAction: (input) => `Get Vercel deployment ${input.deploymentId}`,
          execute: async (input, ctx) => {
            const q = input.teamId ? `?teamId=${encodeURIComponent(input.teamId)}` : '';
            const data = await exec(ctx, {
              pathOrQuery: `/v13/deployments/${encodeURIComponent(input.deploymentId)}${q}`,
            });
            return validatedResponse(
              z
                .object({
                  id: z.string(),
                  name: z.string(),
                  url: z.string().optional(),
                  readyState: z.string().optional(),
                  target: z.string().nullish(),
                  createdAt: z.number().optional(),
                })
                .safeParse(data),
              'vercel'
            );
          },
        }),
        defineTool({
          ...common,
          name: 'vercel_get_deployment_events',
          title: 'Get Vercel deployment logs',
          description: 'Read structured build/log events for a Vercel deployment.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z
            .object({
              deploymentId: safeId,
              teamId: safeId.optional(),
              limit: z.number().int().min(1).max(100).default(40),
            })
            .strict(),
          summarizeAction: (input) => `Read logs for Vercel deployment ${input.deploymentId}`,
          execute: async (input, ctx) => {
            const q = new URLSearchParams({ limit: String(input.limit) });
            if (input.teamId) q.set('teamId', input.teamId);
            const data = await exec(ctx, {
              pathOrQuery: `/v3/deployments/${encodeURIComponent(input.deploymentId)}/events?${q.toString()}`,
            });
            const events = validatedResponse(
              z
                .array(
                  z.object({
                    type: z.string().optional(),
                    created: z.number().optional(),
                    text: z.string().optional(),
                    payload: z.object({ text: z.string().optional() }).optional(),
                  })
                )
                .safeParse(data),
              'vercel'
            );
            return {
              deploymentId: input.deploymentId,
              events: events.slice(0, input.limit).map((e) => ({
                type: e.type ?? 'log',
                created: e.created ?? null,
                text: (e.text ?? e.payload?.text ?? '').slice(0, 1000),
              })),
            };
          },
        }),
        defineTool({
          ...common,
          name: 'vercel_redeploy_deployment',
          title: 'Redeploy Vercel deployment',
          description: 'Trigger a new deployment from an existing Vercel deployment (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: false,
          inputSchema: z
            .object({
              deploymentId: safeId,
              name: z.string().trim().min(1).max(120),
              target: z.enum(['production', 'preview']).optional(),
              teamId: safeId.optional(),
            })
            .strict(),
          summarizeAction: (input) => `Redeploy Vercel ${input.name} from ${input.deploymentId}`,
          execute: async (input, ctx) => {
            const q = input.teamId ? `?teamId=${encodeURIComponent(input.teamId)}` : '';
            const data = await exec(ctx, {
              pathOrQuery: `/v13/deployments${q}`,
              method: 'POST',
              body: {
                name: input.name,
                deploymentId: input.deploymentId,
                ...(input.target ? { target: input.target } : {}),
              },
            });
            return validatedResponse(
              z.object({ id: z.string(), url: z.string().optional(), readyState: z.string().optional() }).safeParse(data),
              'vercel'
            );
          },
        }),
      ];

    case 'netlify':
      return [
        defineTool({
          ...common,
          name: 'netlify_get_site',
          title: 'Get Netlify site',
          description: 'Inspect domain, URL and published deploy status for one Netlify site.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ siteId: safeId }).strict(),
          summarizeAction: (input) => `Inspect Netlify site ${input.siteId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, { pathOrQuery: `/sites/${encodeURIComponent(input.siteId)}` });
            return validatedResponse(
              z
                .object({
                  id: z.string(),
                  name: z.string(),
                  ssl_url: z.string().optional(),
                  url: z.string().optional(),
                  state: z.string().optional(),
                })
                .safeParse(data),
              'netlify'
            );
          },
        }),
        defineTool({
          ...common,
          name: 'netlify_list_deploys',
          title: 'List Netlify deploys',
          description: 'List recent deploys and states for a Netlify site.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ siteId: safeId, limit: z.number().int().min(1).max(30).default(15) }).strict(),
          summarizeAction: (input) => `List Netlify deploys for site ${input.siteId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `/sites/${encodeURIComponent(input.siteId)}/deploys?per_page=${input.limit}`,
            });
            const parsed = validatedResponse(
              z
                .array(
                  z.object({
                    id: z.string(),
                    state: z.string(),
                    branch: z.string().nullish(),
                    deploy_ssl_url: z.string().optional(),
                    created_at: z.string().optional(),
                  })
                )
                .safeParse(data),
              'netlify'
            );
            return { deploys: parsed };
          },
        }),
        defineTool({
          ...common,
          name: 'netlify_get_deploy',
          title: 'Get Netlify deploy',
          description: 'Inspect status and summary of a single Netlify deploy.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ deployId: safeId }).strict(),
          summarizeAction: (input) => `Get Netlify deploy ${input.deployId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, { pathOrQuery: `/deploys/${encodeURIComponent(input.deployId)}` });
            return validatedResponse(
              z
                .object({
                  id: z.string(),
                  state: z.string(),
                  title: z.string().nullish(),
                  deploy_ssl_url: z.string().optional(),
                  error_message: z.string().nullish(),
                  created_at: z.string().optional(),
                })
                .safeParse(data),
              'netlify'
            );
          },
        }),
        defineTool({
          ...common,
          name: 'netlify_trigger_build',
          title: 'Trigger Netlify build',
          description: 'Start a fresh production build on a Netlify site (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: false,
          inputSchema: z.object({ siteId: safeId, clearCache: z.boolean().default(false) }).strict(),
          summarizeAction: (input) => `Trigger Netlify build for site ${input.siteId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `/sites/${encodeURIComponent(input.siteId)}/builds`,
              method: 'POST',
              body: { clear_cache: input.clearCache },
            });
            return validatedResponse(
              z.object({ id: z.string(), deploy_id: z.string().optional(), done: z.boolean().optional() }).safeParse(data),
              'netlify'
            );
          },
        }),
      ];

    case 'railway':
      return [
        defineTool({
          ...common,
          name: 'railway_get_project',
          title: 'Get Railway project',
          description: 'Inspect services and environments for a Railway project.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ projectId: safeId }).strict(),
          summarizeAction: (input) => `Inspect Railway project ${input.projectId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `query ($id: String!) { project(id: $id) { id name description services { edges { node { id name } } } environments { edges { node { id name } } } } }`,
              variables: { id: input.projectId },
            });
            const parsed = validatedResponse(
              z.object({
                data: z.object({
                  project: z.object({
                    id: z.string(),
                    name: z.string(),
                    description: z.string().nullish(),
                    services: z.object({ edges: z.array(z.object({ node: z.object({ id: z.string(), name: z.string() }) })) }).optional(),
                    environments: z.object({ edges: z.array(z.object({ node: z.object({ id: z.string(), name: z.string() }) })) }).optional(),
                  }),
                }),
              }).safeParse(data),
              'railway'
            ).data.project;
            return {
              id: parsed.id,
              name: parsed.name,
              description: parsed.description ?? null,
              services: parsed.services?.edges.map((e) => e.node) ?? [],
              environments: parsed.environments?.edges.map((e) => e.node) ?? [],
            };
          },
        }),
        defineTool({
          ...common,
          name: 'railway_list_deployments',
          title: 'List Railway deployments',
          description: 'List recent deployments for a Railway project or service.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z
            .object({
              projectId: safeId,
              serviceId: safeId.optional(),
              environmentId: safeId.optional(),
              limit: z.number().int().min(1).max(25).default(10),
            })
            .strict(),
          summarizeAction: (input) => `List Railway deployments for project ${input.projectId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `query ($input: DeploymentListInput!, $first: Int) { deployments(input: $input, first: $first) { edges { node { id status createdAt staticUrl url } } } }`,
              variables: {
                input: {
                  projectId: input.projectId,
                  ...(input.serviceId ? { serviceId: input.serviceId } : {}),
                  ...(input.environmentId ? { environmentId: input.environmentId } : {}),
                },
                first: input.limit,
              },
            });
            const edges = validatedResponse(
              z.object({
                data: z.object({
                  deployments: z.object({
                    edges: z.array(
                      z.object({
                        node: z.object({
                          id: z.string(),
                          status: z.string(),
                          createdAt: z.string().optional(),
                          staticUrl: z.string().nullish(),
                          url: z.string().nullish(),
                        }),
                      })
                    ),
                  }),
                }),
              }).safeParse(data),
              'railway'
            ).data.deployments.edges;
            return { deployments: edges.map((e) => e.node) };
          },
        }),
        defineTool({
          ...common,
          name: 'railway_redeploy_deployment',
          title: 'Redeploy Railway deployment',
          description: 'Redeploy an existing Railway service deployment (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: false,
          inputSchema: z.object({ deploymentId: safeId }).strict(),
          summarizeAction: (input) => `Redeploy Railway deployment ${input.deploymentId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              method: 'POST',
              pathOrQuery: `mutation ($id: String!) { deploymentRedeploy(id: $id) { id status } }`,
              variables: { id: input.deploymentId },
            });
            return validatedResponse(
              z.object({
                data: z.object({ deploymentRedeploy: z.object({ id: z.string(), status: z.string() }) }),
              }).safeParse(data),
              'railway'
            ).data.deploymentRedeploy;
          },
        }),
      ];

    case 'linear':
      return [
        defineTool({
          ...common,
          name: 'linear_list_issues',
          title: 'List Linear issues',
          description: 'List recent Linear issues, optionally scoped to one team.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ teamId: safeId.optional(), limit: z.number().int().min(1).max(50).default(20) }).strict(),
          summarizeAction: (input) => `List Linear issues${input.teamId ? ` in team ${input.teamId}` : ''}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: input.teamId
                ? `query ($first: Int, $teamId: ID!) { issues(first: $first, filter: { team: { id: { eq: $teamId } } }) { nodes { id identifier title priority state { name } url updatedAt } } }`
                : `query ($first: Int) { issues(first: $first) { nodes { id identifier title priority state { name } url updatedAt } } }`,
              variables: input.teamId ? { first: input.limit, teamId: input.teamId } : { first: input.limit },
            });
            const nodes = validatedResponse(
              z.object({
                data: z.object({
                  issues: z.object({
                    nodes: z.array(
                      z.object({
                        id: z.string(),
                        identifier: z.string(),
                        title: z.string(),
                        priority: z.number().optional(),
                        url: z.string().optional(),
                        updatedAt: z.string().optional(),
                        state: z.object({ name: z.string() }).nullish(),
                      })
                    ),
                  }),
                }),
              }).safeParse(data),
              'linear'
            ).data.issues.nodes;
            return { issues: nodes };
          },
        }),
        defineTool({
          ...common,
          name: 'linear_get_issue',
          title: 'Get Linear issue',
          description: 'Retrieve full details and status of one Linear issue.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ issueId: safeId }).strict(),
          summarizeAction: (input) => `Inspect Linear issue ${input.issueId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `query ($id: String!) { issue(id: $id) { id identifier title description priority url state { name } assignee { name } team { id name } } }`,
              variables: { id: input.issueId },
            });
            return {
              issue: validatedResponse(
                z.object({
                  data: z.object({
                    issue: z.object({
                      id: z.string(),
                      identifier: z.string(),
                      title: z.string(),
                      description: z.string().nullish(),
                      priority: z.number().optional(),
                      url: z.string().optional(),
                      state: z.object({ name: z.string() }).nullish(),
                      assignee: z.object({ name: z.string() }).nullish(),
                      team: z.object({ id: z.string(), name: z.string() }).nullish(),
                    }),
                  }),
                }).safeParse(data),
                'linear'
              ).data.issue,
            };
          },
        }),
        defineTool({
          ...common,
          name: 'linear_create_issue',
          title: 'Create Linear issue',
          description: 'Create an issue in a Linear team (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: false,
          inputSchema: z
            .object({
              teamId: safeId,
              title: z.string().trim().min(1).max(300),
              description: z.string().max(16_000).optional(),
              priority: z.number().int().min(0).max(4).optional(),
            })
            .strict(),
          summarizeAction: (input) => `Create Linear issue "${input.title}" in team ${input.teamId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              method: 'POST',
              pathOrQuery: `mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier title url } } }`,
              variables: { input },
            });
            return validatedResponse(
              z.object({
                data: z.object({
                  issueCreate: z.object({
                    success: z.boolean(),
                    issue: z.object({ id: z.string(), identifier: z.string(), title: z.string(), url: z.string().optional() }).nullish(),
                  }),
                }),
              }).safeParse(data),
              'linear'
            ).data.issueCreate;
          },
        }),
        defineTool({
          ...common,
          name: 'linear_update_issue',
          title: 'Update Linear issue',
          description: 'Update title, description, state, assignee or priority of a Linear issue (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: true,
          inputSchema: z
            .object({
              issueId: safeId,
              title: z.string().trim().min(1).max(300).optional(),
              description: z.string().max(16_000).optional(),
              stateId: safeId.optional(),
              assigneeId: safeId.optional(),
              priority: z.number().int().min(0).max(4).optional(),
            })
            .strict(),
          summarizeAction: (input) => `Update Linear issue ${input.issueId}`,
          execute: async (input, ctx) => {
            const { issueId, ...fields } = input;
            const data = await exec(ctx, {
              method: 'POST',
              pathOrQuery: `mutation ($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { id identifier title url } } }`,
              variables: { id: issueId, input: fields },
            });
            return validatedResponse(
              z.object({
                data: z.object({
                  issueUpdate: z.object({
                    success: z.boolean(),
                    issue: z.object({ id: z.string(), identifier: z.string(), title: z.string(), url: z.string().optional() }).nullish(),
                  }),
                }),
              }).safeParse(data),
              'linear'
            ).data.issueUpdate;
          },
        }),
      ];

    case 'jira':
      return [
        defineTool({
          ...common,
          name: 'jira_search_issues',
          title: 'Search Jira issues',
          description: 'Search Jira issues using a JQL query (returns keys, summaries, statuses and priorities).',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z
            .object({
              jql: z.string().trim().min(1).max(500).default('ORDER BY updated DESC'),
              maxResults: z.number().int().min(1).max(50).default(20),
            })
            .strict(),
          summarizeAction: (input) => `Search Jira issues: ${input.jql}`,
          execute: async (input, ctx) => {
            const q = new URLSearchParams({
              jql: input.jql,
              maxResults: String(input.maxResults),
              fields: 'summary,status,priority,assignee',
            });
            const data = await exec(ctx, { pathOrQuery: `/rest/api/3/search/jql?${q.toString()}` });
            const parsed = validatedResponse(
              z
                .object({
                  issues: z
                    .array(
                      z.object({
                        id: z.string(),
                        key: z.string(),
                        fields: z.object({
                          summary: z.string().optional(),
                          status: z.object({ name: z.string().optional() }).nullish(),
                          priority: z.object({ name: z.string().optional() }).nullish(),
                          assignee: z.object({ displayName: z.string().optional() }).nullish(),
                        }).optional(),
                      })
                    )
                    .default([]),
                })
                .safeParse(data),
              'jira'
            );
            return {
              issues: parsed.issues.map((item) => ({
                id: item.id,
                key: item.key,
                summary: item.fields?.summary ?? null,
                status: item.fields?.status?.name ?? null,
                priority: item.fields?.priority?.name ?? null,
                assignee: item.fields?.assignee?.displayName ?? null,
              })),
            };
          },
        }),
        defineTool({
          ...common,
          name: 'jira_get_issue',
          title: 'Get Jira issue',
          description: 'Inspect summary, status, type, project and assignee of one Jira issue.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ issueKey: z.string().trim().regex(/^[A-Za-z0-9]+-\d+$/) }).strict(),
          summarizeAction: (input) => `Get Jira issue ${input.issueKey}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `/rest/api/3/issue/${encodeURIComponent(input.issueKey)}?fields=summary,status,priority,assignee,project,issuetype`,
            });
            return validatedResponse(
              z.object({
                id: z.string(),
                key: z.string(),
                fields: z.record(z.string(), z.unknown()).optional(),
              }).safeParse(data),
              'jira'
            );
          },
        }),
        defineTool({
          ...common,
          name: 'jira_create_issue',
          title: 'Create Jira issue',
          description: 'Create a new issue in a Jira project (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: false,
          inputSchema: z
            .object({
              projectKey: z.string().trim().min(1).max(20).regex(/^[A-Z0-9_]+$/),
              summary: z.string().trim().min(1).max(255),
              issueType: z.string().trim().min(1).max(60).default('Task'),
              description: z.string().max(16_000).optional(),
            })
            .strict(),
          summarizeAction: (input) => `Create Jira ${input.issueType} "${input.summary}" in ${input.projectKey}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: '/rest/api/3/issue',
              method: 'POST',
              body: {
                fields: {
                  project: { key: input.projectKey },
                  summary: input.summary,
                  issuetype: { name: input.issueType },
                  ...(input.description ? { description: toAdfDoc(input.description) } : {}),
                },
              },
            });
            return validatedResponse(z.object({ id: z.string(), key: z.string(), self: z.string().optional() }).safeParse(data), 'jira');
          },
        }),
        defineTool({
          ...common,
          name: 'jira_add_comment',
          title: 'Comment on Jira issue',
          description: 'Post a plain-text comment onto a Jira issue (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: false,
          inputSchema: z
            .object({
              issueKey: z.string().trim().regex(/^[A-Za-z0-9]+-\d+$/),
              body: z.string().trim().min(1).max(16_000),
            })
            .strict(),
          summarizeAction: (input) => `Comment on Jira issue ${input.issueKey}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `/rest/api/3/issue/${encodeURIComponent(input.issueKey)}/comment`,
              method: 'POST',
              body: { body: toAdfDoc(input.body) },
            });
            return validatedResponse(z.object({ id: z.string(), self: z.string().optional() }).safeParse(data), 'jira');
          },
        }),
      ];

    case 'trello':
      return [
        defineTool({
          ...common,
          name: 'trello_list_board_lists',
          title: 'List Trello board lists',
          description: 'List open workflow columns (lists) inside a Trello board.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ boardId: safeId }).strict(),
          summarizeAction: (input) => `List columns in Trello board ${input.boardId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `/boards/${encodeURIComponent(input.boardId)}/lists?fields=id,name,closed,pos`,
            });
            const lists = validatedResponse(
              z.array(z.object({ id: z.string(), name: z.string(), closed: z.boolean().optional(), pos: z.number().optional() })).safeParse(data),
              'trello'
            );
            return { boardId: input.boardId, lists };
          },
        }),
        defineTool({
          ...common,
          name: 'trello_list_cards',
          title: 'List Trello cards',
          description: 'List cards within a Trello list.',
          actionType: 'read',
          requiresApprovalByDefault: false,
          idempotent: true,
          inputSchema: z.object({ listId: safeId }).strict(),
          summarizeAction: (input) => `List cards in Trello list ${input.listId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `/lists/${encodeURIComponent(input.listId)}/cards?fields=id,name,desc,due,closed,shortUrl`,
            });
            const cards = validatedResponse(
              z
                .array(
                  z.object({
                    id: z.string(),
                    name: z.string(),
                    desc: z.string().optional(),
                    due: z.string().nullish(),
                    closed: z.boolean().optional(),
                    shortUrl: z.string().optional(),
                  })
                )
                .safeParse(data),
              'trello'
            );
            return { listId: input.listId, cards };
          },
        }),
        defineTool({
          ...common,
          name: 'trello_create_card',
          title: 'Create Trello card',
          description: 'Create a card inside an authorized Trello list (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: false,
          inputSchema: z
            .object({
              listId: safeId,
              name: z.string().trim().min(1).max(300),
              desc: z.string().max(16_000).optional(),
              due: z.string().datetime({ offset: true }).optional(),
            })
            .strict(),
          summarizeAction: (input) => `Create Trello card "${input.name}" in list ${input.listId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: '/cards',
              method: 'POST',
              body: {
                idList: input.listId,
                name: input.name,
                ...(input.desc !== undefined ? { desc: input.desc } : {}),
                ...(input.due !== undefined ? { due: input.due } : {}),
              },
            });
            return validatedResponse(
              z.object({ id: z.string(), name: z.string(), idList: z.string().optional(), shortUrl: z.string().optional() }).safeParse(data),
              'trello'
            );
          },
        }),
        defineTool({
          ...common,
          name: 'trello_move_card',
          title: 'Move or update Trello card',
          description: 'Move a Trello card to another list or rename/archive it (requires approval).',
          actionType: 'write',
          requiresApprovalByDefault: true,
          idempotent: true,
          inputSchema: z
            .object({
              cardId: safeId,
              listId: safeId,
              name: z.string().trim().min(1).max(300).optional(),
              closed: z.boolean().optional(),
            })
            .strict(),
          summarizeAction: (input) => `Move Trello card ${input.cardId} to list ${input.listId}`,
          execute: async (input, ctx) => {
            const data = await exec(ctx, {
              pathOrQuery: `/cards/${encodeURIComponent(input.cardId)}`,
              method: 'PUT',
              body: {
                idList: input.listId,
                ...(input.name !== undefined ? { name: input.name } : {}),
                ...(input.closed !== undefined ? { closed: input.closed } : {}),
              },
            });
            return validatedResponse(
              z.object({ id: z.string(), name: z.string(), idList: z.string().optional(), shortUrl: z.string().optional() }).safeParse(data),
              'trello'
            );
          },
        }),
      ];

    default: {
      const _never: never = id;
      throw new ProviderError({ provider: String(_never), code: 'INTERNAL_ERROR', statusCode: 500, safeMessage: 'Unsupported catalog provider.' });
    }
  }
}
