import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';
import {
  defineTool,
  type DecryptedCredentials,
  type OAuthAuthorizeInput,
  type OAuthCallbackInput,
  type ProviderAdapter,
  type ProviderTokenSet,
} from '../core/types.js';

export type OAuthCatalogProviderId =
  | 'google-docs'
  | 'google-meet'
  | 'google-forms'
  | 'spotify'
  | 'microsoft-teams'
  | 'dropbox'
  | 'zoom';

const safeId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/, 'Must be a valid identifier.');
const dropboxPath = z.string().max(1024).refine((p) => p === '' || p.startsWith('/'), {
  message: 'Dropbox path must be empty for root or start with "/".',
});
const bearer = (token: string) => `Bearer ${token}`;

function validateGrantedScopes(
  provider: string,
  granted: string[],
  defaultScopes: string[],
  optionalWriteScopes: string[]
) {
  const allowed = new Set([
    ...defaultScopes,
    ...optionalWriteScopes,
    'offline_access',
    'openid',
    'profile',
    'email',
  ]);
  if (!defaultScopes.every((s) => granted.includes(s)) || granted.some((s) => !allowed.has(s))) {
    throw new ProviderError({
      provider,
      code: 'FORBIDDEN_SCOPE',
      statusCode: 403,
      safeMessage: `${provider} returned unexpected or missing OAuth scopes.`,
    });
  }
}

function googleOAuthCreds(prefix: string, env: NodeJS.ProcessEnv = process.env) {
  return {
    clientId: env[`${prefix}_CLIENT_ID`]?.trim() || env.GOOGLE_CLIENT_ID?.trim() || '',
    clientSecret: env[`${prefix}_CLIENT_SECRET`]?.trim() || env.GOOGLE_CLIENT_SECRET?.trim() || '',
  };
}

function buildGoogleUserInfoValidator(provider: string, defaultScopes: string[], optionalWriteScopes: string[]) {
  return async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const res = await requestProviderJson({
      provider,
      url: 'https://www.googleapis.com/oauth2/v2/userinfo',
      headers: { Authorization: bearer(creds.accessToken) },
      fetchImpl,
      redirect: 'error',
    });
    const profile = validatedResponse(
      z
        .object({
          id: z.string().min(1),
          name: z.string().optional(),
          email: z.string().nullish(),
        })
        .safeParse(res.data),
      provider
    );
    const activeScopes = creds.scopes.length
      ? creds.scopes.filter((s) => defaultScopes.includes(s) || optionalWriteScopes.includes(s))
      : defaultScopes;
    return {
      externalAccountId: profile.id,
      externalAccountName: profile.name || profile.email || provider,
      externalAccountEmail: profile.email ?? null,
      scopes: activeScopes.length ? activeScopes : defaultScopes,
    };
  };
}

function makeStandardOAuthHelpers(cfg: {
  id: OAuthCatalogProviderId;
  displayName: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  defaultScopes: string[];
  optionalWriteScopes: string[];
  readEnv: (env: NodeJS.ProcessEnv) => { clientId: string; clientSecret: string };
  missingKeys: [string, string];
  basicTokenAuth?: boolean;
  extraAuthParams?: Record<string, string>;
  normalizeScope?: (raw: string) => string;
}) {
  const requireCreds = (env: NodeJS.ProcessEnv) => {
    const { clientId, clientSecret } = cfg.readEnv(env);
    if (!clientId || !clientSecret) {
      throw new ProviderError({
        provider: cfg.id,
        code: 'CONFIG_ERROR',
        statusCode: 400,
        safeMessage: `Configure ${cfg.displayName} OAuth environment variables (${cfg.missingKeys.join(', ')}).`,
      });
    }
    return { clientId, clientSecret };
  };

  const tokenRequest = async (
    body: Record<string, string>,
    fetchImpl: typeof fetch,
    env: NodeJS.ProcessEnv,
    strictScopeCheck: boolean
  ): Promise<ProviderTokenSet> => {
    const { clientId, clientSecret } = requireCreds(env);
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    const params = new URLSearchParams(body);
    if (cfg.basicTokenAuth) {
      headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
    } else {
      params.set('client_id', clientId);
      params.set('client_secret', clientSecret);
    }

    const res = await requestProviderJson({
      provider: cfg.id,
      url: cfg.tokenUrl,
      method: 'POST',
      headers,
      body: params,
      fetchImpl,
      redirect: 'error',
      maxRetries: 0,
    });

    const parsed = validatedResponse(
      z
        .object({
          access_token: z.string().min(1),
          refresh_token: z.string().optional(),
          scope: z.string().optional(),
          expires_in: z.number().positive().optional(),
          token_type: z.string().optional(),
        })
        .safeParse(res.data),
      cfg.id
    );

    const granted = parsed.scope
      ? parsed.scope
          .split(/\s+/)
          .filter(Boolean)
          .map((s) => (cfg.normalizeScope ? cfg.normalizeScope(s) : s))
      : cfg.defaultScopes;
    if (strictScopeCheck) {
      validateGrantedScopes(cfg.id, granted, cfg.defaultScopes, cfg.optionalWriteScopes);
    }

    return {
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token,
      expiresAt: parsed.expires_in ? new Date(Date.now() + parsed.expires_in * 1000) : null,
      scopes: granted,
      tokenType: parsed.token_type,
    };
  };

  return {
    getMissingEnvVars: (env: NodeJS.ProcessEnv = process.env) => {
      const { clientId, clientSecret } = cfg.readEnv(env);
      const missing: string[] = [];
      if (!clientId) missing.push(cfg.missingKeys[0]);
      if (!clientSecret) missing.push(cfg.missingKeys[1]);
      return missing;
    },
    buildAuthorizeUrl: (input: OAuthAuthorizeInput, env: NodeJS.ProcessEnv = process.env) => {
      const { clientId } = requireCreds(env);
      const url = new URL(cfg.authUrl);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', clientId);
      url.searchParams.set('redirect_uri', input.redirectUri);
      url.searchParams.set('scope', input.scopes.join(' '));
      url.searchParams.set('state', input.state);
      url.searchParams.set('code_challenge', input.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      for (const [k, v] of Object.entries(cfg.extraAuthParams ?? {})) {
        url.searchParams.set(k, v);
      }
      return url.toString();
    },
    exchangeCode: (input: OAuthCallbackInput, fetchImpl = globalThis.fetch, env: NodeJS.ProcessEnv = process.env) =>
      tokenRequest(
        {
          grant_type: 'authorization_code',
          code: input.code,
          redirect_uri: input.redirectUri,
          code_verifier: input.codeVerifier,
        },
        fetchImpl,
        env,
        true
      ),
    refreshToken: (refreshToken: string, fetchImpl = globalThis.fetch, env: NodeJS.ProcessEnv = process.env) =>
      tokenRequest(
        {
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        },
        fetchImpl,
        env,
        false
      ),
    revokeToken: cfg.revokeUrl
      ? async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
          await requestProviderJson({
            provider: cfg.id,
            url: cfg.revokeUrl!,
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: creds.accessToken }),
            fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
        }
      : undefined,
  };
}

function createGoogleDocsAdapter(): ProviderAdapter {
  const id = 'google-docs' as const;
  const GDOCS_READ = 'https://www.googleapis.com/auth/documents.readonly';
  const DRIVE_META = 'https://www.googleapis.com/auth/drive.metadata.readonly';
  const GDOCS_WRITE = 'https://www.googleapis.com/auth/documents';
  const defaultScopes = [GDOCS_READ, DRIVE_META];
  const optionalWriteScopes = [GDOCS_WRITE];

  const oauth = makeStandardOAuthHelpers({
    id,
    displayName: 'Google Docs',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    defaultScopes,
    optionalWriteScopes,
    readEnv: (env) => googleOAuthCreds('GOOGLE_DOCS', env),
    missingKeys: ['GOOGLE_DOCS_CLIENT_ID', 'GOOGLE_DOCS_CLIENT_SECRET'],
    extraAuthParams: { access_type: 'offline', prompt: 'consent' },
  });
  const validateCredentials = buildGoogleUserInfoValidator(id, defaultScopes, optionalWriteScopes);

  const extractDocText = (body: unknown): string => {
    const content = (body as { content?: Array<{ paragraph?: { elements?: Array<{ textRun?: { content?: string } }> } }> })?.content;
    if (!Array.isArray(content)) return '';
    const pieces: string[] = [];
    for (const block of content) {
      for (const el of block.paragraph?.elements ?? []) {
        if (typeof el.textRun?.content === 'string') pieces.push(el.textRun.content);
      }
    }
    return pieces.join('').slice(0, 4000);
  };

  return {
    id,
    displayName: 'Google Docs',
    docsUrl: 'https://developers.google.com/docs/api/reference/rest',
    supportsWebhooks: false,
    description:
      'List and read Google Docs content, create new documents, and append or replace text with approval.',
    getOAuthConfigStatus: (env) => {
      const missingEnvVars = oauth.getMissingEnvVars(env);
      return {
        oauthConfigured: missingEnvVars.length === 0,
        missingEnvVars,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: 'Google OAuth 2.0 (PKCE)',
            description: 'Connect Google Docs with read-only defaults and optional document write scope.',
            recommended: true,
          },
        ],
        defaultScopes,
        optionalWriteScopes,
      };
    },
    buildAuthorizeUrl: oauth.buildAuthorizeUrl,
    exchangeCode: oauth.exchangeCode,
    refreshToken: oauth.refreshToken,
    revokeToken: oauth.revokeToken,
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Google Docs'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'gdocs_list_documents',
        title: 'List Google Docs',
        description: 'List recent Google Docs documents from Drive metadata (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [DRIVE_META],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List Google Docs documents',
        execute: async (_, ctx) => {
          const q = encodeURIComponent("mimeType='application/vnd.google-apps.document' and trashed=false");
          const res = await requestProviderJson({
            provider: id,
            url: `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=25&fields=files(id,name,modifiedTime,webViewLink)`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                files: z.array(
                  z.object({
                    id: z.string(),
                    name: z.string(),
                    modifiedTime: z.string().optional(),
                    webViewLink: z.string().optional(),
                  })
                ),
              })
              .safeParse(res.data),
            id
          );
          return { items: parsed.files.slice(0, 25) };
        },
      }),
      defineTool({
        provider: id,
        name: 'gdocs_get_document',
        title: 'Read Google Doc',
        description: 'Read title, revision ID, and extracted text excerpt (up to 4,000 chars) from a Google Doc.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [GDOCS_READ],
        acceptedScopeGroups: [[GDOCS_READ], [GDOCS_WRITE]],
        inputSchema: z.object({ documentId: safeId }).strict(),
        summarizeAction: (input) => `Read Google Doc ${input.documentId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://docs.googleapis.com/v1/documents/${input.documentId}`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const doc = validatedResponse(
            z
              .object({
                documentId: z.string(),
                title: z.string(),
                revisionId: z.string().optional(),
                body: z.unknown().optional(),
              })
              .safeParse(res.data),
            id
          );
          return {
            documentId: doc.documentId,
            title: doc.title,
            revisionId: doc.revisionId ?? null,
            textExcerpt: extractDocText(doc.body),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gdocs_create_document',
        title: 'Create Google Doc',
        description: 'Create a new Google Doc with the given title (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [GDOCS_WRITE],
        inputSchema: z.object({ title: z.string().trim().min(1).max(200) }).strict(),
        summarizeAction: (input) => `Create Google Doc "${input.title}"`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://docs.googleapis.com/v1/documents',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: { title: input.title },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const doc = validatedResponse(
            z.object({ documentId: z.string(), title: z.string() }).safeParse(res.data),
            id
          );
          return {
            documentId: doc.documentId,
            title: doc.title,
            url: `https://docs.google.com/document/d/${doc.documentId}/edit`,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gdocs_append_text',
        title: 'Append text to Google Doc',
        description: 'Append plain text to the end of a Google Doc (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [GDOCS_WRITE],
        inputSchema: z
          .object({
            documentId: safeId,
            text: z.string().min(1).max(10_000),
          })
          .strict(),
        summarizeAction: (input) => `Append text to Google Doc ${input.documentId}`,
        execute: async (input, ctx) => {
          await requestProviderJson({
            provider: id,
            url: `https://docs.googleapis.com/v1/documents/${input.documentId}:batchUpdate`,
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: {
              requests: [
                {
                  insertText: {
                    endOfSegmentLocation: {},
                    text: input.text,
                  },
                },
              ],
            },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          return { documentId: input.documentId, appendedChars: input.text.length };
        },
      }),
      defineTool({
        provider: id,
        name: 'gdocs_replace_text',
        title: 'Replace text in Google Doc',
        description: 'Replace matching text occurrences inside a Google Doc (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [GDOCS_WRITE],
        inputSchema: z
          .object({
            documentId: safeId,
            findText: z.string().min(1).max(500),
            replaceText: z.string().max(2000),
            matchCase: z.boolean().default(true),
          })
          .strict(),
        summarizeAction: (input) => `Replace text in Google Doc ${input.documentId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://docs.googleapis.com/v1/documents/${input.documentId}:batchUpdate`,
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: {
              requests: [
                {
                  replaceAllText: {
                    containsText: { text: input.findText, matchCase: input.matchCase },
                    replaceText: input.replaceText,
                  },
                },
              ],
            },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const occurrences =
            (res.data as { replies?: Array<{ replaceAllText?: { occurrencesChanged?: number } }> })
              ?.replies?.[0]?.replaceAllText?.occurrencesChanged ?? 0;
          return { documentId: input.documentId, occurrencesChanged: occurrences };
        },
      }),
    ],
  };
}

function createGoogleMeetAdapter(): ProviderAdapter {
  const id = 'google-meet' as const;
  const READ = 'https://www.googleapis.com/auth/meetings.space.readonly';
  const WRITE = 'https://www.googleapis.com/auth/meetings.space.created';
  const defaultScopes = [READ];
  const optionalWriteScopes = [WRITE];
  const oauth = makeStandardOAuthHelpers({
    id,
    displayName: 'Google Meet',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    defaultScopes,
    optionalWriteScopes,
    readEnv: (env) => googleOAuthCreds('GOOGLE_MEET', env),
    missingKeys: ['GOOGLE_MEET_CLIENT_ID', 'GOOGLE_MEET_CLIENT_SECRET'],
    extraAuthParams: { access_type: 'offline', prompt: 'consent' },
  });
  const validateCredentials = buildGoogleUserInfoValidator(id, defaultScopes, optionalWriteScopes);

  return {
    id,
    displayName: 'Google Meet',
    docsUrl: 'https://developers.google.com/meet/api/reference/rest',
    supportsWebhooks: false,
    description: 'Inspect Google Meet spaces and conference records, or create new meeting spaces with approval.',
    getOAuthConfigStatus: (env) => {
      const missingEnvVars = oauth.getMissingEnvVars(env);
      return {
        oauthConfigured: missingEnvVars.length === 0,
        missingEnvVars,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: 'Google OAuth 2.0 (PKCE)',
            description: 'Connect Google Meet with read-only defaults and optional space creation scope.',
            recommended: true,
          },
        ],
        defaultScopes,
        optionalWriteScopes,
      };
    },
    buildAuthorizeUrl: oauth.buildAuthorizeUrl,
    exchangeCode: oauth.exchangeCode,
    refreshToken: oauth.refreshToken,
    revokeToken: oauth.revokeToken,
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Google Meet'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'gmeet_get_space',
        title: 'Get Google Meet space',
        description: 'Retrieve meeting code and URI for a Google Meet space.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [READ],
        inputSchema: z.object({ spaceId: safeId }).strict(),
        summarizeAction: (input) => `Inspect Google Meet space ${input.spaceId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://meet.googleapis.com/v2/spaces/${input.spaceId}`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const space = validatedResponse(
            z
              .object({
                name: z.string(),
                meetingUri: z.string().optional(),
                meetingCode: z.string().optional(),
              })
              .safeParse(res.data),
            id
          );
          return space;
        },
      }),
      defineTool({
        provider: id,
        name: 'gmeet_list_conference_records',
        title: 'List Google Meet conference records',
        description: 'List recent Google Meet conference records (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [READ],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List Google Meet conference records',
        execute: async (_, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://meet.googleapis.com/v2/conferenceRecords?pageSize=25',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                conferenceRecords: z
                  .array(
                    z.object({
                      name: z.string(),
                      startTime: z.string().optional(),
                      endTime: z.string().optional(),
                      space: z.string().optional(),
                    })
                  )
                  .optional(),
              })
              .safeParse(res.data),
            id
          );
          return { items: (parsed.conferenceRecords ?? []).slice(0, 25) };
        },
      }),
      defineTool({
        provider: id,
        name: 'gmeet_create_space',
        title: 'Create Google Meet space',
        description: 'Create a new Google Meet meeting space (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [WRITE],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'Create a Google Meet space',
        execute: async (_, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://meet.googleapis.com/v2/spaces',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: {},
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const space = validatedResponse(
            z
              .object({
                name: z.string(),
                meetingUri: z.string().optional(),
                meetingCode: z.string().optional(),
              })
              .safeParse(res.data),
            id
          );
          return space;
        },
      }),
    ],
  };
}

function createGoogleFormsAdapter(): ProviderAdapter {
  const id = 'google-forms' as const;
  const BODY_READ = 'https://www.googleapis.com/auth/forms.body.readonly';
  const RESP_READ = 'https://www.googleapis.com/auth/forms.responses.readonly';
  const BODY_WRITE = 'https://www.googleapis.com/auth/forms.body';
  const defaultScopes = [BODY_READ, RESP_READ];
  const optionalWriteScopes = [BODY_WRITE];
  const oauth = makeStandardOAuthHelpers({
    id,
    displayName: 'Google Forms',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    defaultScopes,
    optionalWriteScopes,
    readEnv: (env) => googleOAuthCreds('GOOGLE_FORMS', env),
    missingKeys: ['GOOGLE_FORMS_CLIENT_ID', 'GOOGLE_FORMS_CLIENT_SECRET'],
    extraAuthParams: { access_type: 'offline', prompt: 'consent' },
  });
  const validateCredentials = buildGoogleUserInfoValidator(id, defaultScopes, optionalWriteScopes);

  return {
    id,
    displayName: 'Google Forms',
    docsUrl: 'https://developers.google.com/forms/api/reference/rest',
    supportsWebhooks: false,
    description: 'Read Google Forms definitions and responses, or create new forms with approval.',
    getOAuthConfigStatus: (env) => {
      const missingEnvVars = oauth.getMissingEnvVars(env);
      return {
        oauthConfigured: missingEnvVars.length === 0,
        missingEnvVars,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: 'Google OAuth 2.0 (PKCE)',
            description: 'Connect Google Forms with separate read-only and form creation scopes.',
            recommended: true,
          },
        ],
        defaultScopes,
        optionalWriteScopes,
      };
    },
    buildAuthorizeUrl: oauth.buildAuthorizeUrl,
    exchangeCode: oauth.exchangeCode,
    refreshToken: oauth.refreshToken,
    revokeToken: oauth.revokeToken,
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Google Forms'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'gforms_get_form',
        title: 'Get Google Form',
        description: 'Inspect title, description, and responder URI for a Google Form.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [BODY_READ],
        inputSchema: z.object({ formId: safeId }).strict(),
        summarizeAction: (input) => `Inspect Google Form ${input.formId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://forms.googleapis.com/v1/forms/${input.formId}`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const form = validatedResponse(
            z
              .object({
                formId: z.string(),
                responderUri: z.string().optional(),
                info: z.object({ title: z.string().optional(), description: z.string().optional() }).optional(),
                items: z.array(z.unknown()).optional(),
              })
              .safeParse(res.data),
            id
          );
          return {
            formId: form.formId,
            title: form.info?.title ?? null,
            description: form.info?.description ?? null,
            responderUri: form.responderUri ?? null,
            questionCount: form.items?.length ?? 0,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'gforms_list_responses',
        title: 'List Google Form responses',
        description: 'List submitted responses for a Google Form (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: [RESP_READ],
        inputSchema: z.object({ formId: safeId }).strict(),
        summarizeAction: (input) => `List responses for Google Form ${input.formId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://forms.googleapis.com/v1/forms/${input.formId}/responses?pageSize=25`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                responses: z
                  .array(
                    z.object({
                      responseId: z.string(),
                      createTime: z.string().optional(),
                      respondentEmail: z.string().optional(),
                    })
                  )
                  .optional(),
              })
              .safeParse(res.data),
            id
          );
          return { items: (parsed.responses ?? []).slice(0, 25) };
        },
      }),
      defineTool({
        provider: id,
        name: 'gforms_create_form',
        title: 'Create Google Form',
        description: 'Create a new Google Form (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: [BODY_WRITE],
        inputSchema: z
          .object({
            title: z.string().trim().min(1).max(200),
            documentTitle: z.string().trim().min(1).max(200).optional(),
          })
          .strict(),
        summarizeAction: (input) => `Create Google Form "${input.title}"`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://forms.googleapis.com/v1/forms',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: {
              info: {
                title: input.title,
                ...(input.documentTitle ? { documentTitle: input.documentTitle } : {}),
              },
            },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const form = validatedResponse(
            z
              .object({
                formId: z.string(),
                responderUri: z.string().optional(),
                info: z.object({ title: z.string().optional() }).optional(),
              })
              .safeParse(res.data),
            id
          );
          return {
            formId: form.formId,
            title: form.info?.title ?? input.title,
            responderUri: form.responderUri ?? null,
          };
        },
      }),
    ],
  };
}

function createSpotifyAdapter(): ProviderAdapter {
  const id = 'spotify' as const;
  const defaultScopes = ['user-read-private', 'playlist-read-private', 'user-read-playback-state'];
  const optionalWriteScopes = ['playlist-modify-private', 'playlist-modify-public', 'user-modify-playback-state'];
  const oauth = makeStandardOAuthHelpers({
    id,
    displayName: 'Spotify',
    authUrl: 'https://accounts.spotify.com/authorize',
    tokenUrl: 'https://accounts.spotify.com/api/token',
    defaultScopes,
    optionalWriteScopes,
    readEnv: (env) => ({
      clientId: env.SPOTIFY_CLIENT_ID?.trim() || '',
      clientSecret: env.SPOTIFY_CLIENT_SECRET?.trim() || '',
    }),
    missingKeys: ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'],
    basicTokenAuth: true,
  });

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const res = await requestProviderJson({
      provider: id,
      url: 'https://api.spotify.com/v1/me',
      headers: { Authorization: bearer(creds.accessToken) },
      fetchImpl,
      redirect: 'error',
    });
    const user = validatedResponse(
      z
        .object({
          id: z.string().min(1),
          display_name: z.string().nullish(),
          email: z.string().nullish(),
        })
        .safeParse(res.data),
      id
    );
    return {
      externalAccountId: user.id,
      externalAccountName: user.display_name || user.id,
      externalAccountEmail: user.email ?? null,
      scopes: creds.scopes.length ? creds.scopes : defaultScopes,
    };
  };

  return {
    id,
    displayName: 'Spotify',
    docsUrl: 'https://developer.spotify.com/documentation/web-api',
    supportsWebhooks: false,
    description: 'Inspect Spotify playback and playlists, search tracks, and create or update playlists with approval.',
    getOAuthConfigStatus: (env) => {
      const missingEnvVars = oauth.getMissingEnvVars(env);
      return {
        oauthConfigured: missingEnvVars.length === 0,
        missingEnvVars,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: 'Spotify OAuth 2.0 (PKCE)',
            description: 'Connect Spotify with read-only defaults and optional playlist write permissions.',
            recommended: true,
          },
        ],
        defaultScopes,
        optionalWriteScopes,
      };
    },
    buildAuthorizeUrl: oauth.buildAuthorizeUrl,
    exchangeCode: oauth.exchangeCode,
    refreshToken: oauth.refreshToken,
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Spotify'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'spotify_get_playback_state',
        title: 'Get Spotify playback state',
        description: 'Inspect currently playing track and active device status.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['user-read-playback-state'],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'Get Spotify playback state',
        execute: async (_, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.spotify.com/v1/me/player',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          if (res.status === 204 || !res.data) {
            return { isPlaying: false, track: null, device: null };
          }
          const parsed = validatedResponse(
            z
              .object({
                is_playing: z.boolean().optional(),
                item: z
                  .object({
                    name: z.string().optional(),
                    uri: z.string().optional(),
                  })
                  .nullish(),
                device: z.object({ name: z.string().optional(), type: z.string().optional() }).nullish(),
              })
              .safeParse(res.data),
            id
          );
          return {
            isPlaying: Boolean(parsed.is_playing),
            track: parsed.item?.name ?? null,
            trackUri: parsed.item?.uri ?? null,
            device: parsed.device?.name ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'spotify_list_playlists',
        title: 'List Spotify playlists',
        description: 'List current user Spotify playlists (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['playlist-read-private'],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List Spotify playlists',
        execute: async (_, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.spotify.com/v1/me/playlists?limit=25',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                items: z.array(
                  z.object({
                    id: z.string(),
                    name: z.string(),
                    public: z.boolean().nullish(),
                    tracks: z.object({ total: z.number().optional() }).optional(),
                  })
                ),
              })
              .safeParse(res.data),
            id
          );
          return {
            items: parsed.items.slice(0, 25).map((pl) => ({
              id: pl.id,
              name: pl.name,
              isPublic: Boolean(pl.public),
              trackCount: pl.tracks?.total ?? 0,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'spotify_search_tracks',
        title: 'Search Spotify tracks',
        description: 'Search Spotify catalog for tracks matching a query.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['user-read-private'],
        inputSchema: z
          .object({
            query: z.string().trim().min(1).max(200),
            limit: z.number().int().min(1).max(20).default(10),
          })
          .strict(),
        summarizeAction: (input) => `Search Spotify tracks for "${input.query}"`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://api.spotify.com/v1/search?type=track&limit=${input.limit}&q=${encodeURIComponent(input.query)}`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                tracks: z.object({
                  items: z.array(
                    z.object({
                      id: z.string(),
                      name: z.string(),
                      uri: z.string(),
                      artists: z.array(z.object({ name: z.string() })).optional(),
                    })
                  ),
                }),
              })
              .safeParse(res.data),
            id
          );
          return {
            items: parsed.tracks.items.slice(0, input.limit).map((t) => ({
              id: t.id,
              name: t.name,
              uri: t.uri,
              artists: (t.artists ?? []).map((a) => a.name),
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'spotify_create_playlist',
        title: 'Create Spotify playlist',
        description: 'Create a new Spotify playlist on the connected account (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: ['playlist-modify-private'],
        inputSchema: z
          .object({
            name: z.string().trim().min(1).max(120),
            description: z.string().max(300).optional(),
            isPublic: z.boolean().default(false),
          })
          .strict(),
        summarizeAction: (input) => `Create Spotify playlist "${input.name}"`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.spotify.com/v1/me/playlists',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: {
              name: input.name,
              public: input.isPublic,
              ...(input.description ? { description: input.description } : {}),
            },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const created = validatedResponse(
            z
              .object({
                id: z.string(),
                name: z.string(),
                external_urls: z.object({ spotify: z.string().optional() }).optional(),
              })
              .safeParse(res.data),
            id
          );
          return {
            id: created.id,
            name: created.name,
            url: created.external_urls?.spotify ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'spotify_add_tracks_to_playlist',
        title: 'Add tracks to Spotify playlist',
        description: 'Append Spotify track URIs to an existing playlist (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: ['playlist-modify-private'],
        inputSchema: z
          .object({
            playlistId: safeId,
            uris: z.array(z.string().regex(/^spotify:track:[A-Za-z0-9]+$/)).min(1).max(50),
          })
          .strict(),
        summarizeAction: (input) => `Add ${input.uris.length} track(s) to Spotify playlist ${input.playlistId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://api.spotify.com/v1/playlists/${input.playlistId}/tracks`,
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: { uris: input.uris },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const parsed = validatedResponse(
            z.object({ snapshot_id: z.string().optional() }).safeParse(res.data),
            id
          );
          return { playlistId: input.playlistId, addedCount: input.uris.length, snapshotId: parsed.snapshot_id ?? null };
        },
      }),
    ],
  };
}

function createMicrosoftTeamsAdapter(): ProviderAdapter {
  const id = 'microsoft-teams' as const;
  const defaultScopes = ['User.Read', 'Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'];
  const optionalWriteScopes = ['ChannelMessage.Send'];
  const oauth = makeStandardOAuthHelpers({
    id,
    displayName: 'Microsoft Teams',
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    defaultScopes,
    optionalWriteScopes,
    readEnv: (env) => ({
      clientId: env.MICROSOFT_TEAMS_CLIENT_ID?.trim() || '',
      clientSecret: env.MICROSOFT_TEAMS_CLIENT_SECRET?.trim() || '',
    }),
    missingKeys: ['MICROSOFT_TEAMS_CLIENT_ID', 'MICROSOFT_TEAMS_CLIENT_SECRET'],
    normalizeScope: (s) => s.replace('https://graph.microsoft.com/', ''),
  });

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const res = await requestProviderJson({
      provider: id,
      url: 'https://graph.microsoft.com/v1.0/me',
      headers: { Authorization: bearer(creds.accessToken) },
      fetchImpl,
      redirect: 'error',
    });
    const user = validatedResponse(
      z
        .object({
          id: z.string().min(1),
          displayName: z.string().optional(),
          mail: z.string().nullish(),
          userPrincipalName: z.string().nullish(),
        })
        .safeParse(res.data),
      id
    );
    return {
      externalAccountId: user.id,
      externalAccountName: user.displayName || user.mail || user.userPrincipalName || 'Microsoft Teams',
      externalAccountEmail: user.mail ?? user.userPrincipalName ?? null,
      scopes: creds.scopes.length ? creds.scopes : defaultScopes,
    };
  };

  return {
    id,
    displayName: 'Microsoft Teams',
    docsUrl: 'https://learn.microsoft.com/en-us/graph/api/resources/teams-api-overview',
    supportsWebhooks: false,
    description: 'Browse joined Teams, channels, and channel messages, or send messages with approval.',
    getOAuthConfigStatus: (env) => {
      const missingEnvVars = oauth.getMissingEnvVars(env);
      return {
        oauthConfigured: missingEnvVars.length === 0,
        missingEnvVars,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: 'Microsoft OAuth 2.0 (PKCE)',
            description: 'Connect Microsoft Teams via Microsoft Graph with separate read and send scopes.',
            recommended: true,
          },
        ],
        defaultScopes,
        optionalWriteScopes,
      };
    },
    buildAuthorizeUrl: oauth.buildAuthorizeUrl,
    exchangeCode: oauth.exchangeCode,
    refreshToken: oauth.refreshToken,
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Microsoft Teams'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'teams_list_joined_teams',
        title: 'List joined Teams',
        description: 'List Microsoft Teams the connected user has joined.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['Team.ReadBasic.All'],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List joined Microsoft Teams',
        execute: async (_, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://graph.microsoft.com/v1.0/me/joinedTeams',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z.object({ value: z.array(z.object({ id: z.string(), displayName: z.string() })) }).safeParse(res.data),
            id
          );
          return { items: parsed.value.slice(0, 25) };
        },
      }),
      defineTool({
        provider: id,
        name: 'teams_list_channels',
        title: 'List Teams channels',
        description: 'List channels inside a Microsoft Team.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['Channel.ReadBasic.All'],
        inputSchema: z.object({ teamId: safeId }).strict(),
        summarizeAction: (input) => `List channels in Team ${input.teamId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://graph.microsoft.com/v1.0/teams/${input.teamId}/channels`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                value: z.array(
                  z.object({
                    id: z.string(),
                    displayName: z.string(),
                    description: z.string().nullish(),
                  })
                ),
              })
              .safeParse(res.data),
            id
          );
          return { items: parsed.value.slice(0, 25) };
        },
      }),
      defineTool({
        provider: id,
        name: 'teams_list_channel_messages',
        title: 'List Teams channel messages',
        description: 'Read recent messages from a Microsoft Teams channel (first 20).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['ChannelMessage.Read.All'],
        inputSchema: z.object({ teamId: safeId, channelId: z.string().min(1).max(256) }).strict(),
        summarizeAction: (input) => `List messages in Teams channel ${input.channelId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://graph.microsoft.com/v1.0/teams/${input.teamId}/channels/${encodeURIComponent(input.channelId)}/messages?$top=20`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                value: z.array(
                  z.object({
                    id: z.string(),
                    createdDateTime: z.string().optional(),
                    body: z.object({ content: z.string().optional() }).optional(),
                    from: z.object({ user: z.object({ displayName: z.string().optional() }).optional() }).nullish(),
                  })
                ),
              })
              .safeParse(res.data),
            id
          );
          return {
            items: parsed.value.slice(0, 20).map((m) => ({
              id: m.id,
              createdDateTime: m.createdDateTime ?? null,
              author: m.from?.user?.displayName ?? null,
              content: (m.body?.content ?? '').slice(0, 1000),
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'teams_send_channel_message',
        title: 'Send Teams channel message',
        description: 'Post a plain-text message to a Microsoft Teams channel (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: ['ChannelMessage.Send'],
        inputSchema: z
          .object({
            teamId: safeId,
            channelId: z.string().min(1).max(256),
            content: z.string().trim().min(1).max(4000),
          })
          .strict(),
        summarizeAction: (input) => `Send message to Teams channel ${input.channelId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://graph.microsoft.com/v1.0/teams/${input.teamId}/channels/${encodeURIComponent(input.channelId)}/messages`,
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: { body: { contentType: 'text', content: input.content } },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const created = validatedResponse(
            z.object({ id: z.string(), webUrl: z.string().optional() }).safeParse(res.data),
            id
          );
          return { id: created.id, webUrl: created.webUrl ?? null };
        },
      }),
    ],
  };
}

function createDropboxAdapter(): ProviderAdapter {
  const id = 'dropbox' as const;
  const defaultScopes = ['account_info.read', 'files.metadata.read'];
  const optionalWriteScopes = ['files.content.write', 'sharing.write'];
  const allDropboxScopes = [...defaultScopes, ...optionalWriteScopes];
  const oauth = makeStandardOAuthHelpers({
    id,
    displayName: 'Dropbox',
    authUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    defaultScopes,
    optionalWriteScopes,
    readEnv: (env) => ({
      clientId: env.DROPBOX_CLIENT_ID?.trim() || '',
      clientSecret: env.DROPBOX_CLIENT_SECRET?.trim() || '',
    }),
    missingKeys: ['DROPBOX_CLIENT_ID', 'DROPBOX_CLIENT_SECRET'],
    extraAuthParams: { token_access_type: 'offline' },
  });

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const res = await requestProviderJson({
      provider: id,
      url: 'https://api.dropboxapi.com/2/users/get_current_account',
      method: 'POST',
      headers: { Authorization: bearer(creds.accessToken) },
      fetchImpl,
      redirect: 'error',
      idempotentRequest: true,
    });
    const user = validatedResponse(
      z
        .object({
          account_id: z.string().min(1),
          email: z.string().nullish(),
          name: z.object({ display_name: z.string() }).optional(),
        })
        .safeParse(res.data),
      id
    );
    return {
      externalAccountId: user.account_id,
      externalAccountName: user.name?.display_name || user.email || 'Dropbox',
      externalAccountEmail: user.email ?? null,
      scopes: creds.authMethod === 'pat' ? allDropboxScopes : creds.scopes.length ? creds.scopes : defaultScopes,
    };
  };

  return {
    id,
    displayName: 'Dropbox',
    docsUrl: 'https://www.dropbox.com/developers/documentation/http/documentation',
    supportsWebhooks: false,
    description: 'Browse and search Dropbox folders, create folders, and generate shared links with approval.',
    getOAuthConfigStatus: (env) => {
      const missingEnvVars = oauth.getMissingEnvVars(env);
      return {
        oauthConfigured: missingEnvVars.length === 0,
        missingEnvVars,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: 'Dropbox OAuth 2.0 (PKCE)',
            description: 'Connect Dropbox with scoped read-only defaults and optional write scopes.',
            recommended: true,
          },
          {
            method: 'pat',
            label: 'Generated access token',
            description: 'Paste a Dropbox app access token generated from the Dropbox App Console.',
          },
        ],
        defaultScopes,
        optionalWriteScopes,
      };
    },
    buildAuthorizeUrl: oauth.buildAuthorizeUrl,
    exchangeCode: oauth.exchangeCode,
    refreshToken: oauth.refreshToken,
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Dropbox'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'dropbox_list_folder',
        title: 'List Dropbox folder',
        description: 'List files and subfolders inside a Dropbox path (use empty string for root).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['files.metadata.read'],
        inputSchema: z
          .object({
            path: dropboxPath.default(''),
            limit: z.number().int().min(1).max(50).default(25),
          })
          .strict(),
        summarizeAction: (input) => `List Dropbox folder ${input.path || '/'}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.dropboxapi.com/2/files/list_folder',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: { path: input.path, limit: input.limit },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            idempotentRequest: true,
          });
          const parsed = validatedResponse(
            z
              .object({
                entries: z.array(
                  z.object({
                    '.tag': z.string().optional(),
                    id: z.string().optional(),
                    name: z.string(),
                    path_display: z.string().optional(),
                  })
                ),
                has_more: z.boolean().optional(),
              })
              .safeParse(res.data),
            id
          );
          return {
            items: parsed.entries.slice(0, input.limit).map((e) => ({
              type: e['.tag'] ?? 'file',
              id: e.id ?? null,
              name: e.name,
              path: e.path_display ?? null,
            })),
            hasMore: Boolean(parsed.has_more),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'dropbox_search_files',
        title: 'Search Dropbox files',
        description: 'Search files and folders across Dropbox.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['files.metadata.read'],
        inputSchema: z
          .object({
            query: z.string().trim().min(1).max(200),
            maxResults: z.number().int().min(1).max(25).default(15),
          })
          .strict(),
        summarizeAction: (input) => `Search Dropbox for "${input.query}"`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.dropboxapi.com/2/files/search_v2',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: { query: input.query, options: { max_results: input.maxResults } },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            idempotentRequest: true,
          });
          const parsed = validatedResponse(
            z
              .object({
                matches: z.array(
                  z.object({
                    metadata: z
                      .object({
                        metadata: z
                          .object({
                            id: z.string().optional(),
                            name: z.string(),
                            path_display: z.string().optional(),
                          })
                          .optional(),
                      })
                      .optional(),
                  })
                ),
              })
              .safeParse(res.data),
            id
          );
          return {
            items: parsed.matches
              .slice(0, input.maxResults)
              .map((m) => m.metadata?.metadata)
              .filter(Boolean)
              .map((m) => ({ id: m!.id ?? null, name: m!.name, path: m!.path_display ?? null })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'dropbox_create_folder',
        title: 'Create Dropbox folder',
        description: 'Create a new folder at the specified Dropbox path (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: ['files.content.write'],
        inputSchema: z.object({ path: dropboxPath.refine((p) => p.length > 1, 'Folder path is required.') }).strict(),
        summarizeAction: (input) => `Create Dropbox folder ${input.path}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.dropboxapi.com/2/files/create_folder_v2',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: { path: input.path, autorename: false },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const parsed = validatedResponse(
            z
              .object({
                metadata: z.object({ id: z.string().optional(), name: z.string(), path_display: z.string().optional() }),
              })
              .safeParse(res.data),
            id
          );
          return {
            id: parsed.metadata.id ?? null,
            name: parsed.metadata.name,
            path: parsed.metadata.path_display ?? input.path,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'dropbox_create_shared_link',
        title: 'Create Dropbox shared link',
        description: 'Generate a shared link for a Dropbox file or folder (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: ['sharing.write'],
        inputSchema: z.object({ path: dropboxPath.refine((p) => p.length > 1, 'Path is required.') }).strict(),
        summarizeAction: (input) => `Create shared link for Dropbox path ${input.path}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.dropboxapi.com/2/sharing/create_shared_link_with_settings',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: { path: input.path },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const parsed = validatedResponse(
            z.object({ url: z.string(), path_lower: z.string().optional() }).safeParse(res.data),
            id
          );
          return { url: parsed.url, path: parsed.path_lower ?? input.path };
        },
      }),
    ],
  };
}

function createZoomAdapter(): ProviderAdapter {
  const id = 'zoom' as const;
  const defaultScopes = ['user:read:user', 'meeting:read:list_meetings', 'meeting:read:meeting'];
  const optionalWriteScopes = ['meeting:write:meeting'];
  const oauth = makeStandardOAuthHelpers({
    id,
    displayName: 'Zoom',
    authUrl: 'https://zoom.us/oauth/authorize',
    tokenUrl: 'https://zoom.us/oauth/token',
    defaultScopes,
    optionalWriteScopes,
    readEnv: (env) => ({
      clientId: env.ZOOM_CLIENT_ID?.trim() || '',
      clientSecret: env.ZOOM_CLIENT_SECRET?.trim() || '',
    }),
    missingKeys: ['ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET'],
    basicTokenAuth: true,
  });

  const validateCredentials = async (creds: DecryptedCredentials, fetchImpl = globalThis.fetch) => {
    const res = await requestProviderJson({
      provider: id,
      url: 'https://api.zoom.us/v2/users/me',
      headers: { Authorization: bearer(creds.accessToken) },
      fetchImpl,
      redirect: 'error',
    });
    const user = validatedResponse(
      z
        .object({
          id: z.string().min(1),
          first_name: z.string().optional(),
          last_name: z.string().optional(),
          email: z.string().nullish(),
        })
        .safeParse(res.data),
      id
    );
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
    return {
      externalAccountId: user.id,
      externalAccountName: fullName || user.email || 'Zoom',
      externalAccountEmail: user.email ?? null,
      scopes: creds.scopes.length ? creds.scopes : defaultScopes,
    };
  };

  return {
    id,
    displayName: 'Zoom',
    docsUrl: 'https://developers.zoom.us/docs/api/',
    supportsWebhooks: false,
    description: 'List and inspect Zoom meetings, or schedule new meetings with approval.',
    getOAuthConfigStatus: (env) => {
      const missingEnvVars = oauth.getMissingEnvVars(env);
      return {
        oauthConfigured: missingEnvVars.length === 0,
        missingEnvVars,
        supportedAuthMethods: [
          {
            method: 'oauth2',
            label: 'Zoom OAuth 2.0 (PKCE)',
            description: 'Connect Zoom with read-only defaults and optional meeting creation scope.',
            recommended: true,
          },
        ],
        defaultScopes,
        optionalWriteScopes,
      };
    },
    buildAuthorizeUrl: oauth.buildAuthorizeUrl,
    exchangeCode: oauth.exchangeCode,
    refreshToken: oauth.refreshToken,
    validateCredentials,
    checkHealth: (creds, fetchImpl) => verifiedHealth(() => validateCredentials(creds, fetchImpl), 'Zoom'),
    getTools: () => [
      defineTool({
        provider: id,
        name: 'zoom_list_meetings',
        title: 'List Zoom meetings',
        description: 'List scheduled Zoom meetings for the connected user (first 25).',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['meeting:read:list_meetings'],
        inputSchema: z.object({}).strict(),
        summarizeAction: () => 'List Zoom meetings',
        execute: async (_, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.zoom.us/v2/users/me/meetings?page_size=25',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const parsed = validatedResponse(
            z
              .object({
                meetings: z.array(
                  z.object({
                    id: z.union([z.number(), z.string()]),
                    topic: z.string(),
                    start_time: z.string().optional(),
                    join_url: z.string().optional(),
                  })
                ),
              })
              .safeParse(res.data),
            id
          );
          return {
            items: parsed.meetings.slice(0, 25).map((m) => ({
              id: String(m.id),
              topic: m.topic,
              startTime: m.start_time ?? null,
              joinUrl: m.join_url ?? null,
            })),
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'zoom_get_meeting',
        title: 'Get Zoom meeting',
        description: 'Inspect topic, schedule, duration, and join URL of a Zoom meeting.',
        actionType: 'read',
        requiresApprovalByDefault: false,
        idempotent: true,
        requiredScopes: ['meeting:read:meeting'],
        inputSchema: z.object({ meetingId: safeId }).strict(),
        summarizeAction: (input) => `Inspect Zoom meeting ${input.meetingId}`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: `https://api.zoom.us/v2/meetings/${input.meetingId}`,
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
          });
          const m = validatedResponse(
            z
              .object({
                id: z.union([z.number(), z.string()]),
                topic: z.string(),
                start_time: z.string().optional(),
                duration: z.number().optional(),
                join_url: z.string().optional(),
              })
              .safeParse(res.data),
            id
          );
          return {
            id: String(m.id),
            topic: m.topic,
            startTime: m.start_time ?? null,
            durationMinutes: m.duration ?? null,
            joinUrl: m.join_url ?? null,
          };
        },
      }),
      defineTool({
        provider: id,
        name: 'zoom_create_meeting',
        title: 'Create Zoom meeting',
        description: 'Schedule a new Zoom meeting (requires approval).',
        actionType: 'write',
        requiresApprovalByDefault: true,
        idempotent: false,
        requiredScopes: ['meeting:write:meeting'],
        inputSchema: z
          .object({
            topic: z.string().trim().min(1).max(200),
            startTime: z.string().max(64).optional(),
            duration: z.number().int().min(5).max(720).optional(),
            agenda: z.string().max(2000).optional(),
          })
          .strict(),
        summarizeAction: (input) => `Schedule Zoom meeting "${input.topic}"`,
        execute: async (input, ctx) => {
          const res = await requestProviderJson({
            provider: id,
            url: 'https://api.zoom.us/v2/users/me/meetings',
            method: 'POST',
            headers: { Authorization: bearer(ctx.credentials.accessToken) },
            body: {
              topic: input.topic,
              type: input.startTime ? 2 : 1,
              ...(input.startTime ? { start_time: input.startTime } : {}),
              ...(input.duration ? { duration: input.duration } : {}),
              ...(input.agenda ? { agenda: input.agenda } : {}),
            },
            fetchImpl: ctx.fetchImpl,
            redirect: 'error',
            maxRetries: 0,
          });
          const m = validatedResponse(
            z
              .object({
                id: z.union([z.number(), z.string()]),
                topic: z.string(),
                join_url: z.string().optional(),
              })
              .safeParse(res.data),
            id
          );
          return {
            id: String(m.id),
            topic: m.topic,
            joinUrl: m.join_url ?? null,
          };
        },
      }),
    ],
  };
}

export function oauthProviderAdapter(id: OAuthCatalogProviderId): ProviderAdapter {
  switch (id) {
    case 'google-docs':
      return createGoogleDocsAdapter();
    case 'google-meet':
      return createGoogleMeetAdapter();
    case 'google-forms':
      return createGoogleFormsAdapter();
    case 'spotify':
      return createSpotifyAdapter();
    case 'microsoft-teams':
      return createMicrosoftTeamsAdapter();
    case 'dropbox':
      return createDropboxAdapter();
    case 'zoom':
      return createZoomAdapter();
  }
}

export const OAUTH_CATALOG_PROVIDER_IDS: readonly OAuthCatalogProviderId[] = [
  'google-docs',
  'google-meet',
  'google-forms',
  'spotify',
  'microsoft-teams',
  'dropbox',
  'zoom',
];
