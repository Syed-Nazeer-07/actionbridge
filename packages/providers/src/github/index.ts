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

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';

export const GITHUB_SCOPE_READ_USER = 'read:user';
export const GITHUB_SCOPE_PUBLIC_REPO = 'public_repo';
export const GITHUB_SCOPE_REPO = 'repo';
export const GITHUB_SCOPE_APP_INSTALLATION = 'github:app_installation';
export const GITHUB_SCOPE_FINE_GRAINED_PAT = 'github:fine_grained_pat';

function getGitHubOAuthCreds(env: NodeJS.ProcessEnv = process.env) {
  return {
    clientId: env.GITHUB_CLIENT_ID?.trim() || '',
    clientSecret: env.GITHUB_CLIENT_SECRET?.trim() || '',
    appSlug: env.GITHUB_APP_SLUG?.trim() || '',
    redirectUri:
      env.GITHUB_REDIRECT_URI?.trim() || 'http://127.0.0.1:4000/api/oauth/github/callback',
  };
}

function githubHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': 'ActionBridge-MCP/1.0',
  };
}

export class GitHubAdapter implements ProviderAdapter {
  readonly id = 'github' as const;
  readonly displayName = 'GitHub';
  readonly description =
    'Official GitHub REST API integration supporting GitHub Apps (fine-grained repo access), OAuth Apps, Fine-Grained PATs, and HMAC-SHA256 webhooks.';
  readonly docsUrl = 'https://docs.github.com/en/rest';
  readonly supportsWebhooks = true;

  getOAuthConfigStatus(env: NodeJS.ProcessEnv = process.env): ProviderOAuthConfigStatus {
    const { clientId, clientSecret } = getGitHubOAuthCreds(env);
    const missingEnvVars: string[] = [];
    if (!clientId) missingEnvVars.push('GITHUB_CLIENT_ID');
    if (!clientSecret) missingEnvVars.push('GITHUB_CLIENT_SECRET');

    return {
      oauthConfigured: missingEnvVars.length === 0,
      missingEnvVars,
      supportedAuthMethods: [
        {
          method: 'github_app',
          label: 'GitHub App (Fine-Grained Repo Access)',
          description:
            'Recommended: install your GitHub App on specific repositories with explicit least-privilege permissions and short-lived tokens.',
          recommended: true,
        },
        {
          method: 'pat',
          label: 'Fine-Grained Personal Access Token',
          description:
            'Use an official GitHub Fine-Grained PAT scoped strictly to selected repositories and read/write capabilities.',
        },
        {
          method: 'oauth2',
          label: 'GitHub OAuth App',
          description: 'Standard OAuth 2.0 flow with read-only defaults or optional repo write scope.',
        },
      ],
      defaultScopes: [GITHUB_SCOPE_READ_USER, GITHUB_SCOPE_PUBLIC_REPO],
      optionalWriteScopes: [GITHUB_SCOPE_REPO],
    };
  }

  buildAuthorizeUrl(input: OAuthAuthorizeInput, env: NodeJS.ProcessEnv = process.env): string {
    const { clientId } = getGitHubOAuthCreds(env);
    if (!clientId) {
      throw new ProviderError({
        provider: 'github',
        code: 'CONFIG_ERROR',
        statusCode: 400,
        safeMessage: 'GITHUB_CLIENT_ID is not configured on the server.',
      });
    }

    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('state', input.state);
    if (input.scopes.length > 0) {
      url.searchParams.set('scope', input.scopes.join(' '));
    }
    url.searchParams.set('code_challenge', input.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeCode(
    input: OAuthCallbackInput,
    fetchImpl: typeof fetch = globalThis.fetch,
    env: NodeJS.ProcessEnv = process.env
  ): Promise<ProviderTokenSet> {
    const { clientId, clientSecret, appSlug } = getGitHubOAuthCreds(env);
    const res = await requestProviderJson<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
      error?: string;
      error_description?: string;
    }>({
      provider: 'github',
      url: 'https://github.com/login/oauth/access_token',
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: {
        client_id: clientId,
        client_secret: clientSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      },
      fetchImpl,
    });

    if (res.data.error || !res.data.access_token) {
      throw new ProviderError({
        provider: 'github',
        code: 'UNAUTHORIZED',
        statusCode: 401,
        safeMessage: res.data.error_description ?? res.data.error ?? 'GitHub OAuth token exchange failed.',
      });
    }

    const parsedScopes = (res.data.scope ?? '')
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    // GitHub App user-to-server tokens use fine-grained installation permissions rather than classic OAuth scopes
    const scopes =
      parsedScopes.length > 0
        ? parsedScopes
        : appSlug
          ? [GITHUB_SCOPE_APP_INSTALLATION]
          : [GITHUB_SCOPE_READ_USER];

    return {
      accessToken: res.data.access_token,
      refreshToken: res.data.refresh_token,
      expiresAt: res.data.expires_in ? new Date(Date.now() + res.data.expires_in * 1000) : null,
      scopes,
      tokenType: res.data.token_type,
      metadata: appSlug ? { githubAppSlug: appSlug } : {},
    };
  }

  async refreshToken(
    refreshToken: string,
    fetchImpl: typeof fetch = globalThis.fetch,
    env: NodeJS.ProcessEnv = process.env
  ): Promise<ProviderTokenSet> {
    const { clientId, clientSecret } = getGitHubOAuthCreds(env);
    const res = await requestProviderJson<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    }>({
      provider: 'github',
      url: 'https://github.com/login/oauth/access_token',
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: {
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      },
      fetchImpl,
    });

    if (res.data.error || !res.data.access_token) {
      throw new ProviderError({
        provider: 'github',
        code: 'TOKEN_REFRESH_FAILED',
        statusCode: 401,
        safeMessage: res.data.error_description ?? 'GitHub token refresh failed.',
      });
    }

    const parsedScopes = (res.data.scope ?? '')
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      accessToken: res.data.access_token,
      refreshToken: res.data.refresh_token ?? refreshToken,
      expiresAt: res.data.expires_in ? new Date(Date.now() + res.data.expires_in * 1000) : null,
      scopes: parsedScopes.length > 0 ? parsedScopes : [GITHUB_SCOPE_APP_INSTALLATION],
    };
  }

  async validateCredentials(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<ConnectionProfile> {
    const res = await requestProviderJson<{
      id: number;
      login: string;
      name?: string | null;
      email?: string | null;
      html_url?: string;
    }>({
      provider: 'github',
      url: `${GITHUB_API_BASE}/user`,
      headers: githubHeaders(credentials.accessToken),
      fetchImpl,
    });

    const headerScopes = (res.headers.get('x-oauth-scopes') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const scopes =
      headerScopes.length > 0
        ? headerScopes
        : credentials.scopes.length > 0
          ? credentials.scopes
          : credentials.authMethod === 'pat'
            ? [GITHUB_SCOPE_FINE_GRAINED_PAT]
            : [GITHUB_SCOPE_APP_INSTALLATION];

    return {
      externalAccountId: String(res.data.id),
      externalAccountName: res.data.login,
      externalAccountEmail: res.data.email ?? null,
      scopes,
      metadata: {
        displayName: res.data.name ?? res.data.login,
        profileUrl: res.data.html_url ?? null,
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
        message: `Authenticated as @${profile.externalAccountName}.`,
        accountName: profile.externalAccountName,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date(),
        latencyMs: Date.now() - started,
        errorCode: err instanceof ProviderError ? err.code : 'UPSTREAM_ERROR',
        message: err instanceof ProviderError ? err.safeMessage : 'GitHub health check failed.',
      };
    }
  }

  verifyWebhookSignature(params: {
    headers: Record<string, string | string[] | undefined>;
    rawBody: Buffer;
    secret: string;
  }): boolean {
    const rawHeader = params.headers['x-hub-signature-256'];
    const signature = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!signature || !signature.startsWith('sha256=') || !params.secret) {
      return false;
    }

    const given = Buffer.from(signature.slice('sha256='.length), 'hex');
    const expected = createHmac('sha256', params.secret).update(params.rawBody).digest();
    if (given.length !== expected.length) return false;
    return timingSafeEqual(given, expected);
  }

  getTools(): Array<ToolDefinition<any, any>> {
    return [
      this.listRepositoriesTool(),
      this.getRepositoryTool(),
      this.searchIssuesTool(),
      this.getIssueTool(),
      this.listIssueCommentsTool(),
      this.listPullRequestsTool(),
      this.getPullRequestTool(),
      this.listPullRequestFilesTool(),
      this.listPullRequestReviewsTool(),
      this.listCommitsTool(),
      this.listBranchesTool(),
      this.readFileTool(),
      this.listReleasesTool(),
      this.listWorkflowRunsTool(),
      this.createIssueTool(),
      this.updateIssueTool(),
      this.addIssueCommentTool(),
      this.createPullRequestTool(),
      this.createPullRequestReviewTool(),
      this.createBranchTool(),
      this.createReleaseTool(),
      this.rerunWorkflowTool(),
    ];
  }

  private listRepositoriesTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      visibility: z.enum(['all', 'public', 'private']).default('all'),
      sort: z.enum(['updated', 'created', 'pushed', 'full_name']).default('updated'),
      perPage: z.number().int().min(1).max(50).default(20),
      page: z.number().int().min(1).default(1),
    });

    return defineTool({
      name: 'github_list_repositories',
      title: 'List GitHub Repositories',
      description: 'List repositories accessible to the connected GitHub account or installation.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List GitHub repositories (${input.visibility})`,
      execute: async (input, ctx) => {
        const url = new URL(`${GITHUB_API_BASE}/user/repos`);
        url.searchParams.set('visibility', input.visibility);
        url.searchParams.set('sort', input.sort);
        url.searchParams.set('per_page', String(input.perPage));
        url.searchParams.set('page', String(input.page));

        const res = await requestProviderJson<
          Array<{
            id: number;
            full_name: string;
            private: boolean;
            description: string | null;
            default_branch: string;
            stargazers_count: number;
            open_issues_count: number;
            html_url: string;
            updated_at: string;
          }>
        >({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        return {
          repositories: res.data.map((r) => ({
            id: r.id,
            fullName: r.full_name,
            private: r.private,
            description: r.description,
            defaultBranch: r.default_branch,
            stars: r.stargazers_count,
            openIssuesCount: r.open_issues_count,
            url: r.html_url,
            updatedAt: r.updated_at,
          })),
        };
      },
    });
  }

  private getRepositoryTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
    });

    return defineTool({
      name: 'github_get_repository',
      title: 'Get GitHub Repository',
      description: 'Retrieve detailed metadata for a specific GitHub repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Read GitHub repository ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          full_name: string;
          private: boolean;
          description: string | null;
          default_branch: string;
          language: string | null;
          stargazers_count: number;
          forks_count: number;
          open_issues_count: number;
          html_url: string;
          topics?: string[];
          updated_at: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`,
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        return {
          id: res.data.id,
          fullName: res.data.full_name,
          private: res.data.private,
          description: res.data.description,
          defaultBranch: res.data.default_branch,
          language: res.data.language,
          stars: res.data.stargazers_count,
          forks: res.data.forks_count,
          openIssuesCount: res.data.open_issues_count,
          topics: res.data.topics ?? [],
          url: res.data.html_url,
          updatedAt: res.data.updated_at,
        };
      },
    });
  }

  private searchIssuesTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      query: z.string().min(1).describe('GitHub search query (e.g. "is:issue is:open repo:owner/name")'),
      perPage: z.number().int().min(1).max(50).default(20),
      page: z.number().int().min(1).default(1),
    });

    return defineTool({
      name: 'github_search_issues',
      title: 'Search GitHub Issues & PRs',
      description: 'Search issues and pull requests across accessible repositories.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Search GitHub issues: ${input.query}`,
      execute: async (input, ctx) => {
        const url = new URL(`${GITHUB_API_BASE}/search/issues`);
        url.searchParams.set('q', input.query);
        url.searchParams.set('per_page', String(input.perPage));
        url.searchParams.set('page', String(input.page));

        const res = await requestProviderJson<{
          total_count: number;
          items: Array<{
            number: number;
            title: string;
            state: string;
            html_url: string;
            user?: { login?: string };
            labels?: Array<{ name?: string }>;
            pull_request?: unknown;
            created_at: string;
            updated_at: string;
          }>;
        }>({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        return {
          totalCount: res.data.total_count,
          items: res.data.items.map((item) => ({
            number: item.number,
            title: item.title,
            state: item.state,
            isPullRequest: Boolean(item.pull_request),
            author: item.user?.login ?? null,
            labels: (item.labels ?? []).map((l) => l.name).filter(Boolean),
            url: item.html_url,
            createdAt: item.created_at,
            updatedAt: item.updated_at,
          })),
        };
      },
    });
  }

  private listPullRequestsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      state: z.enum(['open', 'closed', 'all']).default('open'),
      perPage: z.number().int().min(1).max(50).default(20),
    });

    return defineTool({
      name: 'github_list_pull_requests',
      title: 'List GitHub Pull Requests',
      description: 'List pull requests for a repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List ${input.state} PRs for ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`
        );
        url.searchParams.set('state', input.state);
        url.searchParams.set('per_page', String(input.perPage));

        const res = await requestProviderJson<
          Array<{
            number: number;
            title: string;
            state: string;
            draft?: boolean;
            user?: { login?: string };
            head?: { ref?: string };
            base?: { ref?: string };
            html_url: string;
            updated_at: string;
          }>
        >({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        return {
          pullRequests: res.data.map((pr) => ({
            number: pr.number,
            title: pr.title,
            state: pr.state,
            draft: Boolean(pr.draft),
            author: pr.user?.login ?? null,
            headBranch: pr.head?.ref ?? null,
            baseBranch: pr.base?.ref ?? null,
            url: pr.html_url,
            updatedAt: pr.updated_at,
          })),
        };
      },
    });
  }

  private listCommitsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      branch: z.string().optional().describe('Branch or commit SHA'),
      perPage: z.number().int().min(1).max(50).default(15),
    });

    return defineTool({
      name: 'github_list_commits',
      title: 'List GitHub Commits',
      description: 'Read recent commits in a repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List commits for ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/commits`
        );
        if (input.branch) url.searchParams.set('sha', input.branch);
        url.searchParams.set('per_page', String(input.perPage));

        const res = await requestProviderJson<
          Array<{
            sha: string;
            html_url: string;
            commit: {
              message: string;
              author?: { name?: string; date?: string };
            };
            author?: { login?: string } | null;
          }>
        >({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        return {
          commits: res.data.map((c) => ({
            sha: c.sha,
            message: c.commit.message,
            author: c.author?.login ?? c.commit.author?.name ?? null,
            date: c.commit.author?.date ?? null,
            url: c.html_url,
          })),
        };
      },
    });
  }

  private readFileTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      path: z.string().min(1).refine((p) => !p.includes('..'), 'Path traversal is not allowed'),
      ref: z.string().optional().describe('Branch, tag, or commit SHA'),
    });

    return defineTool({
      name: 'github_read_file',
      title: 'Read GitHub Repository File',
      description: 'Read the UTF-8 contents of a file (up to 1 MB) from a GitHub repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Read file ${input.path} from ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const cleanPath = input.path.replace(/^\/+/, '');
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/contents/${cleanPath
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`
        );
        if (input.ref) url.searchParams.set('ref', input.ref);

        const res = await requestProviderJson<{
          type: string;
          name: string;
          path: string;
          size: number;
          sha: string;
          encoding?: string;
          content?: string;
          html_url?: string;
        }>({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        if (res.data.type !== 'file') {
          throw new ProviderError({
            provider: 'github',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: `Path "${input.path}" is a "${res.data.type}", not a file.`,
          });
        }

        if (res.data.size > 1_048_576) {
          throw new ProviderError({
            provider: 'github',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: 'File exceeds 1 MB safe read limit.',
          });
        }

        const decoded =
          res.data.encoding === 'base64' && res.data.content
            ? Buffer.from(res.data.content.replace(/\n/g, ''), 'base64').toString('utf8')
            : (res.data.content ?? '');

        return {
          path: res.data.path,
          sha: res.data.sha,
          size: res.data.size,
          url: res.data.html_url ?? null,
          content: decoded,
        };
      },
    });
  }

  private listWorkflowRunsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      branch: z.string().optional(),
      status: z
        .enum(['completed', 'in_progress', 'queued', 'failure', 'success'])
        .optional(),
      perPage: z.number().int().min(1).max(30).default(10),
    });

    return defineTool({
      name: 'github_list_workflow_runs',
      title: 'List GitHub Actions Workflow Runs',
      description: 'Read recent GitHub Actions workflow execution results for a repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List GitHub Actions runs for ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/actions/runs`
        );
        url.searchParams.set('per_page', String(input.perPage));
        if (input.branch) url.searchParams.set('branch', input.branch);
        if (input.status) url.searchParams.set('status', input.status);

        const res = await requestProviderJson<{
          total_count: number;
          workflow_runs: Array<{
            id: number;
            name?: string | null;
            head_branch?: string | null;
            status?: string | null;
            conclusion?: string | null;
            event?: string;
            html_url: string;
            created_at: string;
            updated_at: string;
          }>;
        }>({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        return {
          totalCount: res.data.total_count,
          runs: res.data.workflow_runs.map((run) => ({
            id: run.id,
            name: run.name ?? null,
            branch: run.head_branch ?? null,
            status: run.status ?? null,
            conclusion: run.conclusion ?? null,
            event: run.event ?? null,
            url: run.html_url,
            createdAt: run.created_at,
            updatedAt: run.updated_at,
          })),
        };
      },
    });
  }

  private createIssueTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      title: z.string().min(1).max(256),
      body: z.string().max(32_000).optional(),
      labels: z.array(z.string()).max(20).optional(),
      assignees: z.array(z.string()).max(10).optional(),
    });

    return defineTool({
      name: 'github_create_issue',
      title: 'Create GitHub Issue',
      description: 'Create a new issue in an authorized GitHub repository.',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Create GitHub issue "${input.title}" in ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          number: number;
          title: string;
          state: string;
          html_url: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/issues`,
          method: 'POST',
          headers: githubHeaders(ctx.credentials.accessToken),
          body: {
            title: input.title,
            body: input.body,
            labels: input.labels,
            assignees: input.assignees,
          },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          id: res.data.id,
          number: res.data.number,
          title: res.data.title,
          state: res.data.state,
          url: res.data.html_url,
        };
      },
    });
  }

  private addIssueCommentTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      issueNumber: z.number().int().min(1),
      body: z.string().min(1).max(32_000),
    });

    return defineTool({
      name: 'github_add_issue_comment',
      title: 'Comment on GitHub Issue / PR',
      description: 'Add a comment to an issue or pull request in an authorized repository.',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Comment on ${input.owner}/${input.repo}#${input.issueNumber}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          body: string;
          html_url: string;
          created_at: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/issues/${input.issueNumber}/comments`,
          method: 'POST',
          headers: githubHeaders(ctx.credentials.accessToken),
          body: { body: input.body },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          commentId: res.data.id,
          url: res.data.html_url,
          createdAt: res.data.created_at,
        };
      },
    });
  }

  private createBranchTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      branchName: z
        .string()
        .min(1)
        .max(120)
        .regex(/^[A-Za-z0-9._\-/]+$/, 'Invalid branch name characters'),
      fromBranch: z.string().default('main').describe('Source branch to branch off'),
    });

    return defineTool({
      name: 'github_create_branch',
      title: 'Create GitHub Branch',
      description: 'Create a new Git branch from an existing base branch.',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Create branch "${input.branchName}" from "${input.fromBranch}" in ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const refRes = await requestProviderJson<{ object: { sha: string } }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/ref/heads/${encodeURIComponent(input.fromBranch)}`,
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
        });

        const baseSha = refRes.data.object.sha;

        const createRes = await requestProviderJson<{
          ref: string;
          object: { sha: string };
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/refs`,
          method: 'POST',
          headers: githubHeaders(ctx.credentials.accessToken),
          body: {
            ref: `refs/heads/${input.branchName}`,
            sha: baseSha,
          },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          ref: createRes.data.ref,
          sha: createRes.data.object.sha,
          fromBranch: input.fromBranch,
        };
      },
    });
  }

  private getIssueTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_get_issue',
      title: 'Get GitHub Issue',
      description: 'Retrieve full metadata and state for a single GitHub issue.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        issueNumber: z.number().int().min(1),
      }),
      summarizeAction: (input) => `Inspect issue ${input.owner}/${input.repo}#${input.issueNumber}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          number: number;
          title: string;
          body?: string | null;
          state: string;
          html_url: string;
          user?: { login: string };
          labels?: Array<{ name?: string }>;
          assignees?: Array<{ login: string }>;
          comments?: number;
          created_at: string;
          updated_at: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/issues/${input.issueNumber}`,
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          id: res.data.id,
          number: res.data.number,
          title: res.data.title,
          body: (res.data.body ?? '').slice(0, 16_000),
          state: res.data.state,
          author: res.data.user?.login ?? null,
          labels: (res.data.labels ?? []).map((l) => l.name).filter(Boolean),
          assignees: (res.data.assignees ?? []).map((a) => a.login),
          comments: res.data.comments ?? 0,
          url: res.data.html_url,
          createdAt: res.data.created_at,
          updatedAt: res.data.updated_at,
        };
      },
    });
  }

  private listIssueCommentsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_list_issue_comments',
      title: 'List GitHub Issue Comments',
      description: 'List comments on an issue or pull request in an authorized repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        issueNumber: z.number().int().min(1),
        perPage: z.number().int().min(1).max(50).default(20),
      }),
      summarizeAction: (input) => `List comments on ${input.owner}/${input.repo}#${input.issueNumber}`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/issues/${input.issueNumber}/comments`
        );
        url.searchParams.set('per_page', String(input.perPage));
        const res = await requestProviderJson<
          Array<{
            id: number;
            body?: string | null;
            html_url: string;
            user?: { login: string };
            created_at: string;
          }>
        >({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          comments: res.data.map((c) => ({
            id: c.id,
            author: c.user?.login ?? null,
            body: (c.body ?? '').slice(0, 4000),
            url: c.html_url,
            createdAt: c.created_at,
          })),
        };
      },
    });
  }

  private getPullRequestTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_get_pull_request',
      title: 'Get GitHub Pull Request',
      description: 'Inspect pull request status, diff stats, head/base branches, and mergeability.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        pullNumber: z.number().int().min(1),
      }),
      summarizeAction: (input) => `Get PR ${input.owner}/${input.repo}#${input.pullNumber}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          number: number;
          title: string;
          body?: string | null;
          state: string;
          draft?: boolean;
          merged?: boolean;
          mergeable?: boolean | null;
          html_url: string;
          user?: { login: string };
          head?: { ref?: string; sha?: string };
          base?: { ref?: string };
          additions?: number;
          deletions?: number;
          changed_files?: number;
          created_at: string;
          updated_at: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.pullNumber}`,
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          id: res.data.id,
          number: res.data.number,
          title: res.data.title,
          body: (res.data.body ?? '').slice(0, 16_000),
          state: res.data.state,
          draft: Boolean(res.data.draft),
          merged: Boolean(res.data.merged),
          mergeable: res.data.mergeable ?? null,
          author: res.data.user?.login ?? null,
          headRef: res.data.head?.ref ?? null,
          headSha: res.data.head?.sha ?? null,
          baseRef: res.data.base?.ref ?? null,
          additions: res.data.additions ?? 0,
          deletions: res.data.deletions ?? 0,
          changedFiles: res.data.changed_files ?? 0,
          url: res.data.html_url,
          createdAt: res.data.created_at,
          updatedAt: res.data.updated_at,
        };
      },
    });
  }

  private listPullRequestFilesTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_list_pull_request_files',
      title: 'List GitHub PR Changed Files',
      description: 'List files modified in a pull request along with line counts.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        pullNumber: z.number().int().min(1),
        perPage: z.number().int().min(1).max(100).default(30),
      }),
      summarizeAction: (input) => `List changed files in ${input.owner}/${input.repo}#${input.pullNumber}`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.pullNumber}/files`
        );
        url.searchParams.set('per_page', String(input.perPage));
        const res = await requestProviderJson<
          Array<{
            filename: string;
            status: string;
            additions: number;
            deletions: number;
            changes: number;
          }>
        >({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          files: res.data.map((f) => ({
            filename: f.filename,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            changes: f.changes,
          })),
        };
      },
    });
  }

  private listPullRequestReviewsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_list_pull_request_reviews',
      title: 'List GitHub PR Reviews',
      description: 'List submitted code reviews for a pull request.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        pullNumber: z.number().int().min(1),
      }),
      summarizeAction: (input) => `List reviews for ${input.owner}/${input.repo}#${input.pullNumber}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<
          Array<{
            id: number;
            state: string;
            body?: string | null;
            html_url?: string;
            user?: { login: string };
            submitted_at?: string;
          }>
        >({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.pullNumber}/reviews`,
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          reviews: res.data.map((r) => ({
            id: r.id,
            author: r.user?.login ?? null,
            state: r.state,
            body: (r.body ?? '').slice(0, 2000),
            url: r.html_url ?? null,
            submittedAt: r.submitted_at ?? null,
          })),
        };
      },
    });
  }

  private listBranchesTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_list_branches',
      title: 'List GitHub Branches',
      description: 'List branches and head commit SHAs in an authorized repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        perPage: z.number().int().min(1).max(100).default(30),
      }),
      summarizeAction: (input) => `List branches in ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/branches`
        );
        url.searchParams.set('per_page', String(input.perPage));
        const res = await requestProviderJson<
          Array<{ name: string; protected?: boolean; commit?: { sha: string } }>
        >({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          branches: res.data.map((b) => ({
            name: b.name,
            protected: Boolean(b.protected),
            sha: b.commit?.sha ?? null,
          })),
        };
      },
    });
  }

  private listReleasesTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_list_releases',
      title: 'List GitHub Releases',
      description: 'List published releases and tags in an authorized repository.',
      provider: 'github',
      actionType: 'read',
      requiredScopes: [GITHUB_SCOPE_PUBLIC_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_PUBLIC_REPO],
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        perPage: z.number().int().min(1).max(50).default(20),
      }),
      summarizeAction: (input) => `List releases in ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/releases`
        );
        url.searchParams.set('per_page', String(input.perPage));
        const res = await requestProviderJson<
          Array<{
            id: number;
            tag_name: string;
            name?: string | null;
            draft?: boolean;
            prerelease?: boolean;
            html_url: string;
            published_at?: string | null;
          }>
        >({
          provider: 'github',
          url: url.toString(),
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          releases: res.data.map((rel) => ({
            id: rel.id,
            tagName: rel.tag_name,
            name: rel.name ?? rel.tag_name,
            draft: Boolean(rel.draft),
            prerelease: Boolean(rel.prerelease),
            url: rel.html_url,
            publishedAt: rel.published_at ?? null,
          })),
        };
      },
    });
  }

  private updateIssueTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_update_issue',
      title: 'Update GitHub Issue',
      description: 'Update issue title, body, state (open/closed), labels or assignees (requires approval).',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        issueNumber: z.number().int().min(1),
        title: z.string().min(1).max(256).optional(),
        body: z.string().max(32_000).optional(),
        state: z.enum(['open', 'closed']).optional(),
        labels: z.array(z.string()).max(20).optional(),
        assignees: z.array(z.string()).max(10).optional(),
      }),
      summarizeAction: (input) => `Update issue ${input.owner}/${input.repo}#${input.issueNumber}`,
      execute: async (input, ctx) => {
        const body: Record<string, unknown> = {};
        if (input.title !== undefined) body.title = input.title;
        if (input.body !== undefined) body.body = input.body;
        if (input.state !== undefined) body.state = input.state;
        if (input.labels !== undefined) body.labels = input.labels;
        if (input.assignees !== undefined) body.assignees = input.assignees;
        const res = await requestProviderJson<{
          id: number;
          number: number;
          title: string;
          state: string;
          html_url: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/issues/${input.issueNumber}`,
          method: 'PATCH',
          headers: githubHeaders(ctx.credentials.accessToken),
          body,
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          id: res.data.id,
          number: res.data.number,
          title: res.data.title,
          state: res.data.state,
          url: res.data.html_url,
        };
      },
    });
  }

  private createPullRequestTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_create_pull_request',
      title: 'Create GitHub Pull Request',
      description: 'Open a new pull request from a head branch to a base branch (requires approval).',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        title: z.string().min(1).max(256),
        head: z.string().min(1).max(160),
        base: z.string().min(1).max(160).default('main'),
        body: z.string().max(32_000).optional(),
        draft: z.boolean().default(false),
      }),
      summarizeAction: (input) => `Create PR "${input.title}" (${input.head} -> ${input.base}) in ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          number: number;
          title: string;
          state: string;
          draft?: boolean;
          html_url: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`,
          method: 'POST',
          headers: githubHeaders(ctx.credentials.accessToken),
          body: {
            title: input.title,
            head: input.head,
            base: input.base,
            body: input.body,
            draft: input.draft,
          },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          id: res.data.id,
          number: res.data.number,
          title: res.data.title,
          state: res.data.state,
          draft: Boolean(res.data.draft),
          url: res.data.html_url,
        };
      },
    });
  }

  private createPullRequestReviewTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_create_pull_request_review',
      title: 'Submit GitHub PR Review',
      description: 'Submit a pull request review (COMMENT, APPROVE, or REQUEST_CHANGES; requires approval).',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        pullNumber: z.number().int().min(1),
        event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']),
        body: z.string().max(16_000).optional(),
      }),
      summarizeAction: (input) => `Submit ${input.event} review on ${input.owner}/${input.repo}#${input.pullNumber}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          state: string;
          html_url: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.pullNumber}/reviews`,
          method: 'POST',
          headers: githubHeaders(ctx.credentials.accessToken),
          body: {
            event: input.event,
            ...(input.body !== undefined ? { body: input.body } : {}),
          },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          reviewId: res.data.id,
          state: res.data.state,
          url: res.data.html_url,
        };
      },
    });
  }

  private createReleaseTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_create_release',
      title: 'Create GitHub Release',
      description: 'Create a GitHub release (or draft release) for a tag in an authorized repository.',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        tagName: z.string().min(1).max(120),
        name: z.string().max(256).optional(),
        body: z.string().max(32_000).optional(),
        targetCommitish: z.string().max(120).optional(),
        draft: z.boolean().default(true),
        prerelease: z.boolean().default(false),
      }),
      summarizeAction: (input) => `Create GitHub release ${input.tagName} in ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: number;
          tag_name: string;
          name?: string | null;
          draft: boolean;
          prerelease: boolean;
          html_url: string;
        }>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/releases`,
          method: 'POST',
          headers: githubHeaders(ctx.credentials.accessToken),
          body: {
            tag_name: input.tagName,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.body !== undefined ? { body: input.body } : {}),
            ...(input.targetCommitish !== undefined ? { target_commitish: input.targetCommitish } : {}),
            draft: input.draft,
            prerelease: input.prerelease,
          },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          id: res.data.id,
          tagName: res.data.tag_name,
          name: res.data.name ?? res.data.tag_name,
          draft: res.data.draft,
          prerelease: res.data.prerelease,
          url: res.data.html_url,
        };
      },
    });
  }

  private rerunWorkflowTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'github_rerun_workflow',
      title: 'Re-run GitHub Actions Workflow',
      description: 'Re-run a GitHub Actions workflow run or only its failed jobs (requires approval).',
      provider: 'github',
      actionType: 'write',
      requiredScopes: [GITHUB_SCOPE_REPO],
      acceptedScopeGroups: [
        [GITHUB_SCOPE_REPO],
        [GITHUB_SCOPE_APP_INSTALLATION],
        [GITHUB_SCOPE_FINE_GRAINED_PAT],
      ],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z.object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        runId: z.number().int().min(1),
        failedOnly: z.boolean().default(false),
      }),
      summarizeAction: (input) =>
        `Re-run ${input.failedOnly ? 'failed jobs in ' : ''}workflow run #${input.runId} in ${input.owner}/${input.repo}`,
      execute: async (input, ctx) => {
        const suffix = input.failedOnly ? 'rerun-failed-jobs' : 'rerun';
        await requestProviderJson<unknown>({
          provider: 'github',
          url: `${GITHUB_API_BASE}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/actions/runs/${input.runId}/${suffix}`,
          method: 'POST',
          headers: githubHeaders(ctx.credentials.accessToken),
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          queued: true,
          runId: input.runId,
          failedOnly: input.failedOnly,
        };
      },
    });
  }
}
