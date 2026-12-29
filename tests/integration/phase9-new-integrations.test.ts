import { describe, expect, it } from 'vitest';
import { buildConnectionAad, executionLogs, providerConnections } from '@actionbridge/db';
import { createDefaultProviderRegistry, type ToolExecutionContext } from '@actionbridge/providers';
import { encryptSecret } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

function mockCtx(fetchImpl: typeof fetch, accessToken = 'secret-test-token', scopes: string[] = []): ToolExecutionContext {
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    connectionId: '22222222-2222-4222-8222-222222222222',
    correlationId: '33333333-3333-4333-8333-333333333333',
    env: {},
    credentials: {
      accessToken,
      authMethod: 'pat',
      scopes,
      metadata: {},
    },
    fetchImpl,
  };
}

describe('Phase 9: 12 New Integrations & Marketplace API', () => {
  const registry = createDefaultProviderRegistry();

  it('registers 29 built-in providers and 211 total tools (134 read, 77 write/destructive)', () => {
    const providers = registry.listProviders();
    const tools = registry.listTools();
    expect(providers).toHaveLength(29);
    expect(tools).toHaveLength(211);
    expect(tools.filter((t) => t.actionType === 'read')).toHaveLength(134);
    expect(tools.filter((t) => t.actionType !== 'read')).toHaveLength(77);
    for (const tool of tools) {
      if (tool.actionType !== 'read') {
        expect(tool.requiresApprovalByDefault).toBe(true);
      }
    }
  });

  const tokenScenarios = [
    {
      provider: 'supabase',
      host: 'api.supabase.com',
      identity: [{ id: 'org-1', name: 'Acme Org' }],
      readTool: 'supabase_list_projects',
      readInput: {},
      readResp: [{ id: 'proj-1', name: 'Prod', region: 'us-east-1', status: 'ACTIVE_HEALTHY' }],
      writeTool: 'supabase_pause_project',
      writeInput: { projectRef: 'proj-1' },
      writeResp: { ok: true },
    },
    {
      provider: 'render',
      host: 'api.render.com',
      identity: [{ owner: { id: 'own-1', name: 'Acme Team', email: 'ops@acme.test' } }],
      readTool: 'render_list_services',
      readInput: {},
      readResp: [{ service: { id: 'srv-1', name: 'api', type: 'web_service', suspended: 'not_suspended' } }],
      writeTool: 'render_trigger_deploy',
      writeInput: { serviceId: 'srv-1', clearCache: 'do_not_clear' },
      writeResp: { id: 'dep-1', status: 'created' },
    },
    {
      provider: 'gitlab',
      host: 'gitlab.com',
      identity: { id: 42, username: 'octo', name: 'Octo Dev', email: 'octo@gitlab.test' },
      readTool: 'gitlab_list_pipelines',
      readInput: { projectId: '123' },
      readResp: [{ id: 9, status: 'success', ref: 'main', sha: 'abc' }],
      writeTool: 'gitlab_create_issue',
      writeInput: { projectId: '123', title: 'Track release' },
      writeResp: { id: 77, iid: 3, title: 'Track release' },
    },
    {
      provider: 'asana',
      host: 'app.asana.com',
      identity: { data: { gid: 'user-1', name: 'Alex', email: 'alex@asana.test' } },
      readTool: 'asana_list_workspaces',
      readInput: {},
      readResp: { data: [{ gid: 'ws-1', name: 'Engineering' }] },
      writeTool: 'asana_create_task',
      writeInput: { name: 'Ship Phase 9', workspaceGid: 'ws-1' },
      writeResp: { data: { gid: 'task-1', name: 'Ship Phase 9' } },
    },
    {
      provider: 'figma',
      host: 'api.figma.com',
      identity: { id: 'fig-1', handle: 'designer', email: 'design@figma.test' },
      readTool: 'figma_get_file',
      readInput: { fileKey: 'abc123' },
      readResp: { name: 'Design System', version: '1', document: { children: [{ id: '0:1', name: 'Page 1' }] } },
      writeTool: 'figma_post_comment',
      writeInput: { fileKey: 'abc123', message: 'Looks sharp' },
      writeResp: { id: 'cmt-1', message: 'Looks sharp' },
    },
  ] as const;

  for (const s of tokenScenarios) {
    it(`validates ${s.provider} credentials and executes read + write safely`, async () => {
      const adapter = registry.getProvider(s.provider)!;
      const seenUrls: string[] = [];

      const validateFetch: typeof fetch = async (url, init) => {
        const parsed = new URL(String(url));
        expect(parsed.hostname).toBe(s.host);
        expect(parsed.protocol).toBe('https:');
        expect(init?.redirect).toBe('error');
        expect(String(url)).not.toContain('secret-test-token');
        seenUrls.push(String(url));
        return Response.json(s.identity);
      };

      const creds = { accessToken: 'secret-test-token', authMethod: 'pat' as const, scopes: [], metadata: {} };
      const profile = await adapter.validateCredentials(creds, validateFetch);
      expect(profile.scopes?.length).toBeGreaterThan(0);

      const health = await adapter.checkHealth(creds, validateFetch);
      expect(health.healthy).toBe(true);

      const readTool = registry.getTool(s.readTool)!;
      const readData = await readTool.execute(
        readTool.inputSchema.parse(s.readInput),
        mockCtx(async (url, init) => {
          expect(new URL(String(url)).hostname).toBe(s.host);
          expect(init?.redirect).toBe('error');
          return Response.json(s.readResp);
        }, 'secret-test-token', profile.scopes!)
      );
      expect(readData).toBeTruthy();

      const writeTool = registry.getTool(s.writeTool)!;
      let writeAttempts = 0;
      const writeData = await writeTool.execute(
        writeTool.inputSchema.parse(s.writeInput),
        mockCtx(async (url, init) => {
          writeAttempts += 1;
          expect(new URL(String(url)).hostname).toBe(s.host);
          expect(init?.redirect).toBe('error');
          return Response.json(s.writeResp);
        }, 'secret-test-token', profile.scopes!)
      );
      expect(writeData).toBeTruthy();
      expect(writeAttempts).toBe(1);
      expect(seenUrls.length).toBeGreaterThanOrEqual(2);
    });
  }

  const oauthScenarios = [
    {
      provider: 'google-docs',
      env: { GOOGLE_DOCS_CLIENT_ID: 'cid', GOOGLE_DOCS_CLIENT_SECRET: 'csec' },
      readHost: 'docs.googleapis.com',
      readTool: 'gdocs_get_document',
      readInput: { documentId: 'doc-1' },
      readResp: { documentId: 'doc-1', title: 'Spec', body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Hello' } }] } }] } },
      writeTool: 'gdocs_create_document',
      writeInput: { title: 'Notes' },
      writeResp: { documentId: 'doc-2', title: 'Notes' },
      badScope: 'https://www.googleapis.com/auth/drive',
    },
    {
      provider: 'google-meet',
      env: { GOOGLE_MEET_CLIENT_ID: 'cid', GOOGLE_MEET_CLIENT_SECRET: 'csec' },
      readHost: 'meet.googleapis.com',
      readTool: 'gmeet_list_conference_records',
      readInput: {},
      readResp: { conferenceRecords: [{ name: 'conferenceRecords/1' }] },
      writeTool: 'gmeet_create_space',
      writeInput: {},
      writeResp: { name: 'spaces/abc', meetingCode: 'abc-defg-hij', meetingUri: 'https://meet.google.com/abc-defg-hij' },
      badScope: 'https://www.googleapis.com/auth/drive',
    },
    {
      provider: 'google-forms',
      env: { GOOGLE_FORMS_CLIENT_ID: 'cid', GOOGLE_FORMS_CLIENT_SECRET: 'csec' },
      readHost: 'forms.googleapis.com',
      readTool: 'gforms_get_form',
      readInput: { formId: 'form-1' },
      readResp: { formId: 'form-1', info: { title: 'Survey' }, items: [] },
      writeTool: 'gforms_create_form',
      writeInput: { title: 'Feedback' },
      writeResp: { formId: 'form-2', info: { title: 'Feedback' } },
      badScope: 'https://www.googleapis.com/auth/drive',
    },
    {
      provider: 'spotify',
      env: { SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' },
      readHost: 'api.spotify.com',
      readTool: 'spotify_list_playlists',
      readInput: {},
      readResp: { items: [{ id: 'pl-1', name: 'Focus', public: false, tracks: { total: 10 } }] },
      writeTool: 'spotify_create_playlist',
      writeInput: { name: 'Coding' },
      writeResp: { id: 'pl-2', name: 'Coding' },
      badScope: 'user-library-modify',
    },
    {
      provider: 'microsoft-teams',
      env: { MICROSOFT_TEAMS_CLIENT_ID: 'cid', MICROSOFT_TEAMS_CLIENT_SECRET: 'csec' },
      readHost: 'graph.microsoft.com',
      readTool: 'teams_list_joined_teams',
      readInput: {},
      readResp: { value: [{ id: 'team-1', displayName: 'Core' }] },
      writeTool: 'teams_send_channel_message',
      writeInput: { teamId: 'team-1', channelId: 'chan-1', content: 'Deploy ready' },
      writeResp: { id: 'msg-1' },
      badScope: 'Mail.Send',
    },
    {
      provider: 'dropbox',
      env: { DROPBOX_CLIENT_ID: 'cid', DROPBOX_CLIENT_SECRET: 'csec' },
      readHost: 'api.dropboxapi.com',
      readTool: 'dropbox_list_folder',
      readInput: { path: '' },
      readResp: { entries: [{ '.tag': 'file', id: 'id:1', name: 'spec.md', path_display: '/spec.md' }], has_more: false },
      writeTool: 'dropbox_create_folder',
      writeInput: { path: '/archive' },
      writeResp: { metadata: { id: 'id:2', name: 'archive', path_display: '/archive' } },
      badScope: 'files.permanent_delete',
    },
    {
      provider: 'zoom',
      env: { ZOOM_CLIENT_ID: 'cid', ZOOM_CLIENT_SECRET: 'csec' },
      readHost: 'api.zoom.us',
      readTool: 'zoom_list_meetings',
      readInput: {},
      readResp: { meetings: [{ id: 101, topic: 'Weekly Sync', join_url: 'https://zoom.us/j/101' }] },
      writeTool: 'zoom_create_meeting',
      writeInput: { topic: 'Planning' },
      writeResp: { id: 102, topic: 'Planning', join_url: 'https://zoom.us/j/102' },
      badScope: 'user:write:admin',
    },
  ] as const;

  for (const s of oauthScenarios) {
    it(`enforces PKCE S256, rejects overbroad scopes, and runs tools for ${s.provider}`, async () => {
      const adapter = registry.getProvider(s.provider)!;
      const cfg = adapter.getOAuthConfigStatus(s.env);
      expect(cfg.oauthConfigured).toBe(true);

      const authUrl = new URL(
        adapter.buildAuthorizeUrl!(
          {
            state: 'st-1',
            codeChallenge: 'challenge-1',
            redirectUri: 'https://example.org/callback',
            scopes: cfg.defaultScopes,
          },
          s.env
        )
      );
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authUrl.searchParams.get('code_challenge')).toBe('challenge-1');
      expect(authUrl.href).not.toContain('csec');

      const exchange = (scope: string) =>
        adapter.exchangeCode!(
          { code: 'code-1', codeVerifier: 'verifier-1', redirectUri: 'https://example.org/callback' },
          async (_, init) => {
            expect(init?.redirect).toBe('error');
            expect(String(init?.body)).toContain('code_verifier=verifier-1');
            return Response.json({ access_token: 'tok', scope, expires_in: 3600 });
          },
          s.env
        );

      await expect(exchange(cfg.defaultScopes.join(' '))).resolves.toMatchObject({
        scopes: cfg.defaultScopes,
      });
      await expect(exchange(`${cfg.defaultScopes.join(' ')} ${s.badScope}`)).rejects.toMatchObject({
        code: 'FORBIDDEN_SCOPE',
      });

      const readTool = registry.getTool(s.readTool)!;
      const readData = await readTool.execute(
        readTool.inputSchema.parse(s.readInput),
        mockCtx(async (url, init) => {
          expect(new URL(String(url)).hostname).toBe(s.readHost);
          expect(init?.redirect).toBe('error');
          return Response.json(s.readResp);
        }, 'tok', cfg.defaultScopes)
      );
      expect(readData).toBeTruthy();

      const writeTool = registry.getTool(s.writeTool)!;
      let calls = 0;
      const writeData = await writeTool.execute(
        writeTool.inputSchema.parse(s.writeInput),
        mockCtx(async (url, init) => {
          calls += 1;
          expect(new URL(String(url)).hostname).toBe(s.readHost);
          expect(init?.redirect).toBe('error');
          return Response.json(s.writeResp);
        }, 'tok', [...cfg.defaultScopes, ...cfg.optionalWriteScopes])
      );
      expect(writeData).toBeTruthy();
      expect(calls).toBe(1);
    });
  }

  it('grants full Dropbox scopes only for PAT credentials while keeping OAuth scoped', async () => {
    const adapter = registry.getProvider('dropbox')!;
    const mockIdentity: typeof fetch = async () =>
      Response.json({ account_id: 'dbid:1', name: { display_name: 'Alice' }, email: 'a@dropbox.test' });
    const patProfile = await adapter.validateCredentials(
      { accessToken: 'sl.token', authMethod: 'pat', scopes: [], metadata: {} },
      mockIdentity
    );
    expect(patProfile.scopes).toEqual([
      'account_info.read',
      'files.metadata.read',
      'files.content.write',
      'sharing.write',
    ]);
    const oauthProfile = await adapter.validateCredentials(
      { accessToken: 'sl.token', authMethod: 'oauth2', scopes: ['account_info.read', 'files.metadata.read'], metadata: {} },
      mockIdentity
    );
    expect(oauthProfile.scopes).toEqual(['account_info.read', 'files.metadata.read']);
  });

  it('gates render_trigger_deploy behind approval with serviceId destination and replay protection', async () => {
    let writeCalls = 0;
    const bundle = await createTestServer({
      fetchImpl: async (url) => {
        if (String(url).includes('/deploys')) {
          writeCalls += 1;
          return Response.json({ id: 'dep-99', status: 'created' });
        }
        return Response.json({ error: 'unexpected' }, { status: 500 });
      },
    });
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'phase9-render@actionbridge.dev',
        name: 'Phase9 Render',
        password: 'StrongPassword123!',
      });
      const enc = encryptSecret(
        'rnd_test_key',
        buildConnectionAad(user.userId, 'render'),
        bundle.server.ctx.keyring
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: user.userId,
        provider: 'render',
        authMethod: 'api_key',
        status: 'connected',
        externalAccountId: 'own-1',
        externalAccountName: 'Render Ops',
        scopes: ['render:catalog'],
        encryptedAccessToken: enc.ciphertext,
        encryptionKeyVersion: enc.keyVersion,
      });

      const rawArguments = { serviceId: 'srv-prod-123', clearCache: 'do_not_clear' };
      let approvalId = '';
      try {
        await bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'render_trigger_deploy',
          rawArguments,
          source: 'explorer',
        });
        throw new Error('Expected APPROVAL_REQUIRED');
      } catch (err: unknown) {
        const e = err as { code?: string; metadata?: { approvalId?: string } };
        expect(e.code).toBe('APPROVAL_REQUIRED');
        approvalId = e.metadata?.approvalId ?? '';
      }
      expect(approvalId).toBeTruthy();
      expect(writeCalls).toBe(0);

      const listRes = await fetch(`${bundle.baseUrl}/api/approvals`, {
        headers: { Cookie: user.cookie },
      });
      const listJson = (await listRes.json()) as { approvals: Array<{ id: string; destination?: string | null }> };
      expect(listJson.approvals.find((a) => a.id === approvalId)?.destination).toBe('srv-prod-123');

      const approveRes = await fetch(`${bundle.baseUrl}/api/approvals/${approvalId}/approve`, {
        method: 'POST',
        headers: { Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(approveRes.ok).toBe(true);

      const out = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'render_trigger_deploy',
        rawArguments: { ...rawArguments, _approvalId: approvalId },
        source: 'explorer',
      });
      expect(out).toBeTruthy();
      expect(writeCalls).toBe(1);

      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'render_trigger_deploy',
          rawArguments: { ...rawArguments, _approvalId: approvalId },
          source: 'explorer',
        })
      ).rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
      expect(writeCalls).toBe(1);
    } finally {
      await bundle.close();
    }
  });

  it('serves marketplace availability, requiredPermissions, and tenant-isolated lastSuccessfulExecution on GET /api/integrations', async () => {
    const bundle = await createTestServer({
      envOverrides: {
        SPOTIFY_CLIENT_ID: '',
        SPOTIFY_CLIENT_SECRET: '',
        ZOOM_CLIENT_ID: '',
        ZOOM_CLIENT_SECRET: '',
      },
    });
    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'phase9-owner@actionbridge.dev',
        name: 'Phase9 Owner',
        password: 'StrongPassword123!',
      });
      const outsider = await registerTestUser(bundle.baseUrl, {
        email: 'phase9-other@actionbridge.dev',
        name: 'Phase9 Outsider',
        password: 'StrongPassword123!',
      });

      await bundle.dbHandle.db.insert(executionLogs).values({
        userId: owner.userId,
        endpointId: owner.endpointId,
        provider: 'supabase',
        toolName: 'supabase_list_projects',
        actionType: 'read',
        source: 'explorer',
        status: 'success',
        durationMs: 142,
        correlationId: 'corr-p9-1',
      });

      const ownerRes = await fetch(`${bundle.baseUrl}/api/integrations`, {
        headers: { Cookie: owner.cookie },
      });
      expect(ownerRes.status).toBe(200);
      const { integrations: ownerList } = (await ownerRes.json()) as {
        integrations: Array<{
          provider: string;
          availability: { status: string; usable: boolean; missingEnvVars: string[] };
          requiredPermissions: string[];
          lastSuccessfulExecution: { toolName: string; durationMs: number } | null;
          successfulExecutionsCount: number;
          tools: Array<{ name: string; description?: string }>;
        }>;
      };
      expect(ownerList).toHaveLength(29);

      for (const tokenProvider of ['supabase', 'render', 'gitlab', 'asana', 'figma', 'dropbox']) {
        const entry = ownerList.find((i) => i.provider === tokenProvider)!;
        expect(entry.availability.usable, tokenProvider).toBe(true);
        expect(entry.availability.status, tokenProvider).toBe('ready');
        expect(entry.requiredPermissions.length, tokenProvider).toBeGreaterThan(0);
      }

      for (const oauthOnly of ['spotify', 'zoom']) {
        const entry = ownerList.find((i) => i.provider === oauthOnly)!;
        expect(entry.availability.usable, oauthOnly).toBe(false);
        expect(entry.availability.status, oauthOnly).toBe('setup_required');
        expect(entry.availability.missingEnvVars.length, oauthOnly).toBeGreaterThan(0);
      }

      const supaOwner = ownerList.find((i) => i.provider === 'supabase')!;
      expect(supaOwner.lastSuccessfulExecution?.toolName).toBe('supabase_list_projects');
      expect(supaOwner.lastSuccessfulExecution?.durationMs).toBe(142);
      expect(supaOwner.successfulExecutionsCount).toBe(1);
      expect(supaOwner.tools.find((t) => t.name === 'supabase_list_projects')?.description).toBeTruthy();

      const outsiderRes = await fetch(`${bundle.baseUrl}/api/integrations`, {
        headers: { Cookie: outsider.cookie },
      });
      const { integrations: outsiderList } = (await outsiderRes.json()) as {
        integrations: Array<{ provider: string; lastSuccessfulExecution: unknown; successfulExecutionsCount: number }>;
      };
      const supaOutsider = outsiderList.find((i) => i.provider === 'supabase')!;
      expect(supaOutsider.lastSuccessfulExecution).toBeNull();
      expect(supaOutsider.successfulExecutionsCount).toBe(0);
    } finally {
      await bundle.close();
    }
  });
});
