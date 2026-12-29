import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';
import { defineTool, type DecryptedCredentials, type ProviderAdapter } from '../core/types.js';
import { extraCatalogTools, type CatalogProviderId, type CatalogRequestArgs } from './extra-tools.js';

const named = z.object({ id: z.string().min(1), name: z.string() });
const list = z.array(named);
const profile = z.object({ id: z.string().min(1), name: z.string().nullish() });
const bearer = (token: string) => 'Bearer ' + token;
const sites = 'https://api.netlify.com/api/v1';
const cards = 'https://api.trello.com/1';
const fixed = {
  vercel: {
    label: 'Vercel',
    resource: 'projects',
    base: 'https://api.vercel.com',
    identity: '/v2/user',
    path: '/v10/projects?limit=25',
    docs: 'https://vercel.com/docs/rest-api',
    hint: 'Use a team-scoped token for the intended projects.',
    account: z.object({ user: profile }).transform((x) => x.user),
    result: z.object({ projects: list }).transform((x) => x.projects),
  },
  netlify: {
    label: 'Netlify',
    resource: 'sites',
    base: sites,
    identity: '/user',
    path: '/sites?per_page=25',
    docs: 'https://docs.netlify.com/api-and-cli-guides/api-guides/get-started-with-api/',
    hint: 'Use a personal access token for the intended account.',
    account: profile.transform((x) => x),
    result: list,
  },
  linear: {
    label: 'Linear',
    resource: 'teams',
    base: 'https://api.linear.app/graphql',
    identity: 'query { viewer { id name } }',
    path: 'query { teams(first:25) { nodes { id name } } }',
    docs: 'https://linear.app/developers/graphql',
    hint: 'Use a Linear personal API key with read/write access as needed.',
    account: z.object({ data: z.object({ viewer: profile }) }).transform((x) => x.data.viewer),
    result: z.object({ data: z.object({ teams: z.object({ nodes: list }) }) }).transform((x) => x.data.teams.nodes),
  },
  railway: {
    label: 'Railway',
    resource: 'projects',
    base: 'https://backboard.railway.com/graphql/v2',
    identity: 'query { me { id name } }',
    path: 'query { projects(first:25) { edges { node { id name } } } }',
    docs: 'https://docs.railway.com/integrations/api/api-cookbook',
    hint: 'Use an account token. Project tokens cannot list account projects.',
    account: z.object({ data: z.object({ me: profile }) }).transform((x) => x.data.me),
    result: z
      .object({ data: z.object({ projects: z.object({ edges: z.array(z.object({ node: named })) }) }) })
      .transform((x) => x.data.projects.edges.map((e) => e.node)),
  },
  trello: {
    label: 'Trello',
    resource: 'boards',
    base: cards,
    identity: '/members/me?fields=fullName',
    path: '/members/me/boards?fields=name&filter=open',
    docs: 'https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/',
    hint: 'Enter API key and token as key:token.',
    account: z.object({ id: z.string(), fullName: z.string() }).transform((x) => ({ id: x.id, name: x.fullName })),
    result: list,
  },
  jira: {
    label: 'Jira',
    resource: 'projects',
    base: 'https://api.atlassian.com/ex/jira/',
    identity: '/rest/api/3/myself',
    path: '/rest/api/3/project/search?maxResults=25',
    docs: 'https://developer.atlassian.com/cloud/jira/platform/rest/v3/',
    hint: 'Enter cloudId:email:scopedApiToken with profile, project and issue permissions.',
    account: z.object({ accountId: z.string(), displayName: z.string() }).transform((x) => ({ id: x.accountId, name: x.displayName })),
    result: z.object({ values: list }).transform((x) => x.values),
  },
} as const;

async function callCatalogApi(
  id: CatalogProviderId,
  token: string,
  fetchImpl: typeof fetch,
  args: CatalogRequestArgs
) {
  const spec = fixed[id];
  const graphql = id === 'linear' || id === 'railway';
  let url: string = spec.base + (graphql ? '' : args.pathOrQuery);
  let authorization = id === 'linear' ? token : bearer(token);
  const invalid = () => new ProviderError({ provider: id, code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: spec.hint });

  if (id === 'trello') {
    const pair = /^([a-zA-Z0-9_-]+):([a-zA-Z0-9_.-]+)$/.exec(token);
    if (!pair) throw invalid();
    authorization = 'OAuth oauth_consumer_key="' + pair[1] + '", oauth_token="' + pair[2] + '"';
  }
  if (id === 'jira') {
    const parts = /^([a-fA-F0-9-]{36}):([^:\s]+@[^:\s]+):([^\s]+)$/.exec(token);
    if (!parts) throw invalid();
    url = spec.base + parts[1] + args.pathOrQuery;
    authorization = 'Basic ' + Buffer.from(parts[2] + ':' + parts[3]).toString('base64');
  }

  const method = graphql ? 'POST' : (args.method ?? 'GET');
  const write = args.method !== undefined && args.method !== 'GET';
  const result = await requestProviderJson({
    provider: id,
    url,
    headers: { Authorization: authorization },
    method,
    ...(graphql
      ? { body: { query: args.pathOrQuery, ...(args.variables ? { variables: args.variables } : {}) } }
      : args.body
        ? { body: args.body }
        : {}),
    fetchImpl,
    redirect: 'error',
    ...(write ? { maxRetries: 0 } : {}),
  });
  if (graphql && result.data && typeof result.data === 'object' && 'errors' in result.data) {
    throw new ProviderError({ provider: id, code: 'UPSTREAM_ERROR', statusCode: 502, safeMessage: 'Provider query failed. Verify access.' });
  }
  return result.data;
}

export function catalogAdapter(id: keyof typeof fixed): ProviderAdapter {
  const spec = fixed[id];
  const scope = id + ':catalog';
  const get = (token: string, identity: boolean, fetchImpl: typeof fetch) =>
    callCatalogApi(id, token, fetchImpl, { pathOrQuery: identity ? spec.identity : spec.path });

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const user = validatedResponse<{ id: string; name?: string | null }>(
      spec.account.safeParse(await get(creds.accessToken, true, fetchImpl)),
      id
    );
    return { externalAccountId: user.id, externalAccountName: user.name || spec.label, scopes: [scope] };
  };

  const title = 'List ' + spec.label + ' ' + spec.resource;
  return {
    id,
    displayName: spec.label,
    docsUrl: spec.docs,
    supportsWebhooks: false,
    description: title + ' plus resource inspection, deployments or issue management. ' + spec.hint,
    getOAuthConfigStatus: () => ({
      oauthConfigured: false,
      missingEnvVars: [],
      supportedAuthMethods: [{ method: 'pat', label: 'API credentials', description: spec.hint, recommended: true }],
      defaultScopes: [],
      optionalWriteScopes: [],
    }),
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), spec.label),
    getTools: () => [
      defineTool({
        provider: id,
        name: id + '_list_' + spec.resource,
        title,
        description: title + ' (first 25 names and IDs only).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [scope],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => title,
        execute: async (_, ctx) => ({
          items: validatedResponse<Array<{ id: string; name: string }>>(
            spec.result.safeParse(await get(ctx.credentials.accessToken, false, ctx.fetchImpl)),
            id
          ).slice(0, 25),
        }),
      }),
      ...extraCatalogTools(id, callCatalogApi),
    ],
  };
}
