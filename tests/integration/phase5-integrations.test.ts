import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildConnectionAad, providerConnections } from '@actionbridge/db';
import { createDefaultProviderRegistry, type ToolExecutionContext } from '@actionbridge/providers';
import { encryptSecret, type ProviderId } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

const EXPECTED_COUNTS: Record<
  ProviderId,
  { total: number; read: number; write: number; destructive: number }
> = {
  youtube: { total: 17, read: 12, write: 5, destructive: 0 },
  github: { total: 22, read: 14, write: 8, destructive: 0 },
  notion: { total: 12, read: 7, write: 5, destructive: 0 },
  slack: { total: 11, read: 7, write: 4, destructive: 0 },
  'google-calendar': { total: 12, read: 8, write: 3, destructive: 1 },
  discord: { total: 9, read: 5, write: 4, destructive: 0 },
  todoist: { total: 10, read: 5, write: 5, destructive: 0 },
  'google-drive': { total: 15, read: 7, write: 8, destructive: 0 },
  vercel: { total: 6, read: 5, write: 1, destructive: 0 },
  netlify: { total: 5, read: 4, write: 1, destructive: 0 },
  railway: { total: 4, read: 3, write: 1, destructive: 0 },
  linear: { total: 5, read: 3, write: 2, destructive: 0 },
  trello: { total: 5, read: 3, write: 2, destructive: 0 },
  jira: { total: 5, read: 3, write: 2, destructive: 0 },
  gmail: { total: 8, read: 6, write: 2, destructive: 0 },
  outlook: { total: 5, read: 5, write: 0, destructive: 0 },
  telegram: { total: 6, read: 3, write: 3, destructive: 0 },
  supabase: { total: 6, read: 4, write: 2, destructive: 0 },
  render: { total: 6, read: 4, write: 2, destructive: 0 },
  'google-docs': { total: 5, read: 2, write: 3, destructive: 0 },
  spotify: { total: 5, read: 3, write: 2, destructive: 0 },
  'microsoft-teams': { total: 4, read: 3, write: 1, destructive: 0 },
  gitlab: { total: 6, read: 4, write: 2, destructive: 0 },
  'google-meet': { total: 3, read: 2, write: 1, destructive: 0 },
  dropbox: { total: 4, read: 2, write: 2, destructive: 0 },
  asana: { total: 5, read: 3, write: 2, destructive: 0 },
  figma: { total: 4, read: 3, write: 1, destructive: 0 },
  'google-forms': { total: 3, read: 2, write: 1, destructive: 0 },
  zoom: { total: 3, read: 2, write: 1, destructive: 0 },
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeNoContentResponse(): Response {
  return new Response(null, { status: 204 });
}

function makeTextResponse(body: string, status = 200, contentType = 'text/plain'): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': contentType },
  });
}

function createMockContext(
  fetchImpl: typeof fetch,
  overrides?: Partial<ToolExecutionContext['credentials']> & { token?: string }
): ToolExecutionContext {
  const { token, ...credOverrides } = overrides ?? {};
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    connectionId: '22222222-2222-4222-8222-222222222222',
    correlationId: '33333333-3333-4333-8333-333333333333',
    env: {},
    credentials: {
      accessToken: token ?? 'test-access-token',
      scopes: [],
      authMethod: 'oauth2',
      ...credOverrides,
    },
    fetchImpl,
  };
}

describe('Phase 5: Expanded 17-provider integration catalog & tools', () => {
  const registry = createDefaultProviderRegistry();

  async function execTool(
    name: string,
    input: Record<string, unknown>,
    ctx: ToolExecutionContext
  ) {
    const tool = registry.getTool(name);
    if (!tool) throw new Error(`Missing tool: ${name}`);
    const parsed = tool.inputSchema.parse(input);
    return tool.execute(parsed, ctx);
  }

  it('registers all 29 providers and 211 tools with exact action counts and approval invariants', () => {
    const providers = registry.listProviders();
    expect(providers).toHaveLength(29);

    const allTools = registry.listTools();
    expect(allTools).toHaveLength(211);
    const catalog = registry.listCatalog();
    expect(catalog).toHaveLength(211);
    for (const item of catalog) {
      expect(item.inputJsonSchema).toBeTruthy();
      expect((item.inputJsonSchema as { type?: string }).type).toBe('object');
    }

    const uniqueNames = new Set(allTools.map((tool) => tool.name));
    expect(uniqueNames.size).toBe(211);

    let totalRead = 0;
    let totalWrite = 0;
    let totalDestructive = 0;

    for (const provider of providers) {
      const expected = EXPECTED_COUNTS[provider.id];
      expect(expected).toBeDefined();
      const tools = registry.listTools(provider.id);
      const read = tools.filter((t) => t.actionType === 'read').length;
      const write = tools.filter((t) => t.actionType === 'write').length;
      const destructive = tools.filter((t) => t.actionType === 'destructive').length;

      expect(tools).toHaveLength(expected.total);
      expect({ read, write, destructive }).toEqual({
        read: expected.read,
        write: expected.write,
        destructive: expected.destructive,
      });

      totalRead += read;
      totalWrite += write;
      totalDestructive += destructive;

      for (const tool of tools) {
        if (tool.actionType === 'write' || tool.actionType === 'destructive') {
          expect(tool.requiresApprovalByDefault).toBe(true);
        }
        expect(tool.inputSchema).toBeTruthy();
        expect(typeof tool.summarizeAction).toBe('function');
        const emptyParsed = tool.inputSchema.safeParse({});
        if (emptyParsed.success) {
          const summary = tool.summarizeAction(emptyParsed.data);
          expect(typeof summary).toBe('string');
          expect(summary.trim().length).toBeGreaterThan(0);
        }
      }
    }

    expect(totalRead).toBe(134);
    expect(totalWrite + totalDestructive).toBe(77);
    expect(EXPECTED_COUNTS.discord.destructive).toBe(0);
    expect(EXPECTED_COUNTS.todoist.destructive).toBe(0);
    expect(EXPECTED_COUNTS['google-drive'].destructive).toBe(0);
  });

  describe('Gmail & Outlook expansions', () => {
    it('executes new Gmail read and reply tools and rejects CRLF header injection', async () => {
      const requests: Array<{ url: string; method: string; body?: string }> = [];
      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';
        requests.push({
          url,
          method,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });

        if (url.includes('/gmail/v1/users/me/threads/thr-1')) {
          return makeJsonResponse({
            id: 'thr-1',
            historyId: '100',
            messages: [
              {
                id: 'msg-1',
                threadId: 'thr-1',
                snippet: 'Hello thread',
                payload: {
                  headers: [
                    { name: 'From', value: 'sender@example.com' },
                    { name: 'Subject', value: 'Quarterly sync' },
                    { name: 'Message-ID', value: '<msg-1@example.com>' },
                  ],
                },
              },
            ],
          });
        }
        if (url.includes('/gmail/v1/users/me/threads')) {
          return makeJsonResponse({
            threads: [{ id: 'thr-1', snippet: 'Hello thread', historyId: '100' }],
            resultSizeEstimate: 1,
          });
        }
        if (url.includes('/gmail/v1/users/me/messages/msg-1')) {
          return makeJsonResponse({
            id: 'msg-1',
            threadId: 'thr-1',
            labelIds: ['INBOX'],
            snippet: 'Hello message',
            payload: {
              headers: [
                { name: 'From', value: 'sender@example.com' },
                { name: 'To', value: 'me@example.com' },
                { name: 'Subject', value: 'Quarterly sync' },
              ],
            },
          });
        }
        if (url.includes('/gmail/v1/users/me/messages/send')) {
          return makeJsonResponse({ id: 'msg-sent-2', threadId: 'thr-1', labelIds: ['SENT'] });
        }
        if (url.includes('/gmail/v1/users/me/messages')) {
          return makeJsonResponse({ messages: [{ id: 'msg-1', threadId: 'thr-1' }] });
        }
        if (url.includes('/gmail/v1/users/me/profile')) {
          return makeJsonResponse({
            emailAddress: 'me@example.com',
            messagesTotal: 120,
            threadsTotal: 45,
            historyId: '999',
          });
        }
        return makeJsonResponse({ labels: [{ id: 'INBOX', name: 'INBOX' }] });
      }) as unknown as typeof fetch;

      const ctx = createMockContext(mockFetch, {
        scopes: [
          'https://www.googleapis.com/auth/gmail.readonly',
          'https://www.googleapis.com/auth/gmail.send',
        ],
      });

      await expect(execTool('gmail_list_messages', { maxResults: 5 }, ctx)).resolves.toMatchObject({
        messages: expect.any(Array),
      });

      await expect(execTool('gmail_get_message_metadata', { messageId: 'msg-1' }, ctx)).resolves.toMatchObject({
        id: 'msg-1',
      });

      await expect(execTool('gmail_list_threads', { maxResults: 5 }, ctx)).resolves.toBeTruthy();

      await expect(execTool('gmail_get_thread_metadata', { threadId: 'thr-1' }, ctx)).resolves.toBeTruthy();

      await expect(execTool('gmail_get_profile', {}, ctx)).resolves.toMatchObject({
        emailAddress: 'me@example.com',
      });

      await expect(
        execTool(
          'gmail_reply_to_thread',
          {
            threadId: 'thr-1',
            to: 'sender@example.com',
            subject: 'Re: Quarterly sync',
            body: 'Confirmed for Tuesday.',
            inReplyToMessageId: '<msg-1@example.com>',
          },
          ctx
        )
      ).resolves.toMatchObject({ messageId: 'msg-sent-2', threadId: 'thr-1' });

      await expect(
        execTool(
          'gmail_reply_to_thread',
          {
            threadId: 'thr-1',
            to: 'sender@example.com',
            subject: 'Re: Quarterly sync',
            body: 'Bad header',
            inReplyToMessageId: '<msg-1@example.com>\r\nBcc: evil@example.com',
          },
          ctx
        )
      ).rejects.toThrow();

      const sendRequest = requests.find((r) => r.url.includes('/messages/send'));
      expect(sendRequest?.method).toBe('POST');
    });

    it('executes new Outlook read and search tools', async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/me/messages/msg-1')) {
          return makeJsonResponse({
            id: 'msg-1',
            subject: 'Roadmap review',
            from: { emailAddress: { address: 'lead@example.com', name: 'Lead' } },
            receivedDateTime: '2026-06-01T10:00:00Z',
            internetMessageHeaders: [{ name: 'Message-ID', value: '<o1@example.com>' }],
          });
        }
        if (url.includes('/me/mailFolders/inbox/messages') || url.includes('/me/messages')) {
          return makeJsonResponse({
            value: [
              {
                id: 'msg-1',
                subject: 'Roadmap review',
                receivedDateTime: '2026-06-01T10:00:00Z',
              },
            ],
          });
        }
        return makeJsonResponse({ value: [{ id: 'inbox', displayName: 'Inbox' }] });
      }) as unknown as typeof fetch;

      const ctx = createMockContext(mockFetch, {
        scopes: ['Mail.Read', 'offline_access', 'User.Read'],
      });

      await expect(execTool('outlook_list_folders', {}, ctx)).resolves.toMatchObject({
        items: expect.any(Array),
      });
      await expect(execTool('outlook_list_messages', {}, ctx)).resolves.toBeTruthy();
      await expect(
        execTool('outlook_get_message_headers', { messageId: 'msg-1' }, ctx)
      ).resolves.toMatchObject({ message: { id: 'msg-1' } });
      await expect(
        execTool('outlook_list_folder_messages', { folderId: 'inbox' }, ctx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('outlook_search_messages', { query: 'Roadmap' }, ctx)
      ).resolves.toBeTruthy();
    });
  });

  describe('GitHub, Google Drive/Sheets & Google Calendar expansions', () => {
    it('executes all 12 new GitHub read and write tools', async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';

        if (url.includes('/issues/12/comments')) {
          return makeJsonResponse([
            { id: 101, body: 'Triage note', user: { login: 'octocat' } },
          ]);
        }
        if (url.includes('/issues/12')) {
          return makeJsonResponse({
            number: 12,
            title: method === 'PATCH' ? 'Updated title' : 'Initial title',
            state: method === 'PATCH' ? 'closed' : 'open',
            html_url: 'https://github.com/octo/repo/issues/12',
          });
        }
        if (url.includes('/pulls/7/files')) {
          return makeJsonResponse([
            { filename: 'src/index.ts', status: 'modified', additions: 10, deletions: 2 },
          ]);
        }
        if (url.includes('/pulls/7/reviews')) {
          if (method === 'POST') {
            return makeJsonResponse({
              id: 501,
              state: 'COMMENTED',
              body: 'Ship it',
              html_url: 'https://github.com/octo/repo/pull/7#pullrequestreview-501',
            });
          }
          return makeJsonResponse([
            { id: 500, state: 'APPROVED', user: { login: 'reviewer' } },
          ]);
        }
        if (url.includes('/pulls/7')) {
          return makeJsonResponse({
            number: 7,
            title: 'Add feature',
            state: 'open',
            html_url: 'https://github.com/octo/repo/pull/7',
          });
        }
        if (url.endsWith('/pulls') && method === 'POST') {
          return makeJsonResponse({
            id: 700,
            number: 8,
            title: 'Feat: workflow',
            html_url: 'https://github.com/octo/repo/pull/8',
          });
        }
        if (url.includes('/branches')) {
          return makeJsonResponse([{ name: 'main', protected: true }]);
        }
        if (url.includes('/releases')) {
          if (method === 'POST') {
            return makeJsonResponse({
              id: 901,
              tag_name: 'v1.2.0',
              name: 'Release 1.2.0',
              html_url: 'https://github.com/octo/repo/releases/tag/v1.2.0',
            });
          }
          return makeJsonResponse([{ id: 900, tag_name: 'v1.1.0', name: 'Release 1.1.0' }]);
        }
        if (url.includes('/actions/runs/555/rerun')) {
          return makeJsonResponse({}, 201);
        }
        return makeJsonResponse({});
      }) as unknown as typeof fetch;

      const ctx = createMockContext(mockFetch, {
        scopes: ['repo', 'read:user', 'workflow'],
      });

      await expect(
        execTool('github_get_issue', { owner: 'octo', repo: 'repo', issueNumber: 12 }, ctx)
      ).resolves.toMatchObject({ number: 12 });
      await expect(
        execTool('github_list_issue_comments', { owner: 'octo', repo: 'repo', issueNumber: 12 }, ctx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('github_get_pull_request', { owner: 'octo', repo: 'repo', pullNumber: 7 }, ctx)
      ).resolves.toMatchObject({ number: 7 });
      await expect(
        execTool('github_list_pull_request_files', { owner: 'octo', repo: 'repo', pullNumber: 7 }, ctx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('github_list_pull_request_reviews', { owner: 'octo', repo: 'repo', pullNumber: 7 }, ctx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('github_list_branches', { owner: 'octo', repo: 'repo' }, ctx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('github_list_releases', { owner: 'octo', repo: 'repo' }, ctx)
      ).resolves.toBeTruthy();

      await expect(
        execTool(
          'github_update_issue',
          { owner: 'octo', repo: 'repo', issueNumber: 12, state: 'closed', title: 'Updated title' },
          ctx
        )
      ).resolves.toMatchObject({ state: 'closed' });
      await expect(
        execTool(
          'github_create_pull_request',
          { owner: 'octo', repo: 'repo', title: 'Feat: workflow', head: 'feat', base: 'main' },
          ctx
        )
      ).resolves.toMatchObject({ number: 8 });
      await expect(
        execTool(
          'github_create_pull_request_review',
          { owner: 'octo', repo: 'repo', pullNumber: 7, event: 'COMMENT', body: 'Ship it' },
          ctx
        )
      ).resolves.toMatchObject({ reviewId: 501 });
      await expect(
        execTool(
          'github_create_release',
          { owner: 'octo', repo: 'repo', tagName: 'v1.2.0', name: 'Release 1.2.0' },
          ctx
        )
      ).resolves.toMatchObject({ tagName: 'v1.2.0' });
      await expect(
        execTool(
          'github_rerun_workflow',
          { owner: 'octo', repo: 'repo', runId: 555, failedJobsOnly: true },
          ctx
        )
      ).resolves.toBeTruthy();
    });

    it('executes new Google Drive & Sheets tools without exposing destructive actions', async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';

        if (url.includes('sheets.googleapis.com/v4/spreadsheets/sheet-1/values/')) {
          return makeJsonResponse({
            range: 'Sheet1!A1:B2',
            majorDimension: 'ROWS',
            values: [
              ['Name', 'Score'],
              ['Alpha', '95'],
            ],
          });
        }
        if (url.includes('/drive/v3/files/file-1/permissions') && method === 'POST') {
          return makeJsonResponse({
            id: 'perm-2',
            type: 'user',
            role: 'reader',
            emailAddress: 'bob@example.com',
          });
        }
        if (url.includes('/drive/v3/files/file-1/permissions')) {
          return makeJsonResponse({
            permissions: [{ id: 'perm-1', type: 'user', role: 'owner' }],
          });
        }
        if (url.includes('/drive/v3/files/file-1/copy') && method === 'POST') {
          return makeJsonResponse({
            id: 'file-copy-1',
            name: 'Copy of Plan',
            mimeType: 'text/plain',
          });
        }
        if (url.includes('alt=media')) {
          return makeTextResponse('# Project Plan\nAll systems go.');
        }
        if (url.includes('/drive/v3/files/file-1') && method === 'PATCH') {
          return makeJsonResponse({
            id: 'file-1',
            name: 'Plan.md',
            parents: ['folder-2'],
          });
        }
        if (url.includes('/drive/v3/files/file-1')) {
          return makeJsonResponse({
            id: 'file-1',
            name: 'Plan.md',
            mimeType: 'text/markdown',
            parents: ['folder-1'],
            size: '31',
          });
        }
        return makeJsonResponse({});
      }) as unknown as typeof fetch;

      const ctx = createMockContext(mockFetch, {
        scopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/drive.file',
          'https://www.googleapis.com/auth/spreadsheets.readonly',
        ],
      });

      await expect(
        execTool('sheets_read_range', { fileId: 'sheet-1', range: 'Sheet1!A1:B2' }, ctx)
      ).resolves.toMatchObject({ range: 'Sheet1!A1:B2' });
      await expect(execTool('drive_read_text_file', { fileId: 'file-1' }, ctx)).resolves.toMatchObject({
        content: expect.stringContaining('Project Plan'),
      });
      await expect(execTool('drive_list_permissions', { fileId: 'file-1' }, ctx)).resolves.toBeTruthy();
      await expect(
        execTool('drive_move_file', { fileId: 'file-1', addParentId: 'folder-2' }, ctx)
      ).resolves.toMatchObject({ file: { id: 'file-1' } });
      await expect(
        execTool('drive_copy_file', { fileId: 'file-1', name: 'Copy of Plan' }, ctx)
      ).resolves.toMatchObject({ file: { id: 'file-copy-1' } });
      await expect(
        execTool('drive_share_file', { fileId: 'file-1', emailAddress: 'bob@example.com', role: 'reader' }, ctx)
      ).resolves.toBeTruthy();
    });

    it('executes new Google Calendar conflict detection, free slots, search and quick add', async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';

        if (url.includes('/calendar/v3/calendars/primary/events/quickAdd') && method === 'POST') {
          return makeJsonResponse({
            id: 'evt-quick-1',
            summary: 'Coffee with Sam',
            htmlLink: 'https://calendar.google.com/event?eid=evt-quick-1',
          });
        }
        if (url.includes('/calendar/v3/freeBusy') && method === 'POST') {
          return makeJsonResponse({
            kind: 'calendar#freeBusy',
            calendars: {
              primary: {
                busy: [
                  {
                    start: '2026-06-01T09:00:00Z',
                    end: '2026-06-01T10:00:00Z',
                  },
                ],
              },
            },
          });
        }
        if (url.includes('/calendar/v3/calendars/primary/events')) {
          return makeJsonResponse({
            items: [
              {
                id: 'evt-1',
                summary: 'Standup',
                start: { dateTime: '2026-06-01T09:00:00Z' },
                end: { dateTime: '2026-06-01T09:30:00Z' },
              },
            ],
          });
        }
        if (url.includes('/calendar/v3/calendars/primary')) {
          return makeJsonResponse({
            id: 'primary',
            summary: 'Personal Calendar',
            timeZone: 'UTC',
          });
        }
        return makeJsonResponse({});
      }) as unknown as typeof fetch;

      const ctx = createMockContext(mockFetch, {
        scopes: [
          'https://www.googleapis.com/auth/calendar.readonly',
          'https://www.googleapis.com/auth/calendar.events',
        ],
      });

      await expect(
        execTool('gcal_get_calendar', { calendarId: 'primary' }, ctx)
      ).resolves.toMatchObject({ id: 'primary' });
      await expect(execTool('gcal_search_events', { query: 'Standup' }, ctx)).resolves.toBeTruthy();
      await expect(
        execTool(
          'gcal_detect_conflicts',
          {
            calendarId: 'primary',
            startDateTime: '2026-06-01T09:15:00Z',
            endDateTime: '2026-06-01T09:45:00Z',
          },
          ctx
        )
      ).resolves.toMatchObject({ hasConflicts: true });
      await expect(
        execTool(
          'gcal_find_free_slots',
          {
            timeMin: '2026-06-01T08:00:00Z',
            timeMax: '2026-06-01T12:00:00Z',
            durationMinutes: 30,
          },
          ctx
        )
      ).resolves.toMatchObject({ freeSlots: expect.any(Array) });
      await expect(
        execTool('gcal_quick_add_event', { text: 'Coffee with Sam tomorrow 3pm' }, ctx)
      ).resolves.toMatchObject({ created: true, event: { id: 'evt-quick-1' } });
    });
  });

  describe('Catalog devops, ticketing, Notion, Slack, YouTube, Todoist, Discord & Telegram expansions', () => {
    it('executes Vercel, Netlify, Railway, Linear, Jira & Trello new tools', async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';

        if (url.includes('api.vercel.com')) {
          if (url.includes('/v9/projects/prj_1')) return makeJsonResponse({ id: 'prj_1', name: 'web' });
          if (url.includes('/v6/deployments')) {
            return makeJsonResponse({ deployments: [{ uid: 'dpl_1', name: 'web', state: 'READY' }] });
          }
          if (url.includes('/v13/deployments/dpl_1')) {
            return makeJsonResponse({
              id: 'dpl_1',
              uid: 'dpl_1',
              name: 'web',
              url: 'web.vercel.app',
              state: 'READY',
              readyState: 'READY',
              target: 'production',
              createdAt: 1700000000000,
            });
          }
          if (url.includes('/v3/deployments/dpl_1/events')) {
            return makeJsonResponse([{ type: 'stdout', payload: { text: 'Built' } }]);
          }
          if (url.includes('/v13/deployments') && method === 'POST') {
            return makeJsonResponse({
              id: 'dpl_2',
              uid: 'dpl_2',
              name: 'web',
              url: 'web-2.vercel.app',
              readyState: 'QUEUED',
              createdAt: 1700000001000,
            });
          }
        }

        if (url.includes('api.netlify.com')) {
          if (url.includes('/sites/site_1/deploys')) {
            return makeJsonResponse([{ id: 'nd_1', state: 'ready' }]);
          }
          if (url.includes('/sites/site_1/builds') && method === 'POST') {
            return makeJsonResponse({ id: 'bld_1', deploy_id: 'nd_2', done: false });
          }
          if (url.includes('/sites/site_1')) return makeJsonResponse({ id: 'site_1', name: 'docs' });
          if (url.includes('/deploys/nd_1')) return makeJsonResponse({ id: 'nd_1', state: 'ready' });
        }

        if (url.includes('backboard.railway.com')) {
          const bodyStr = typeof init?.body === 'string' ? init.body : '';
          if (bodyStr.includes('deploymentRedeploy')) {
            return makeJsonResponse({ data: { deploymentRedeploy: { id: 'rd_2', status: 'DEPLOYING' } } });
          }
          if (bodyStr.includes('deployments')) {
            return makeJsonResponse({
              data: { deployments: { edges: [{ node: { id: 'rd_1', status: 'SUCCESS' } }] } },
            });
          }
          return makeJsonResponse({ data: { project: { id: 'rp_1', name: 'api' } } });
        }

        if (url.includes('api.linear.app/graphql')) {
          const authHeader =
            (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
          expect(authHeader).not.toMatch(/^Bearer /);
          const bodyStr = typeof init?.body === 'string' ? init.body : '';
          if (bodyStr.includes('issueCreate')) {
            return makeJsonResponse({
              data: {
                issueCreate: {
                  success: true,
                  issue: {
                    id: 'lin_2',
                    identifier: 'ENG-2',
                    title: 'New',
                    url: 'https://linear.app/issue/ENG-2',
                  },
                },
              },
            });
          }
          if (bodyStr.includes('issueUpdate')) {
            return makeJsonResponse({
              data: {
                issueUpdate: {
                  success: true,
                  issue: {
                    id: 'lin_1',
                    identifier: 'ENG-1',
                    title: 'Updated',
                    url: 'https://linear.app/issue/ENG-1',
                  },
                },
              },
            });
          }
          if (bodyStr.includes('issues(')) {
            return makeJsonResponse({
              data: {
                issues: {
                  nodes: [
                    {
                      id: 'lin_1',
                      identifier: 'ENG-1',
                      title: 'Bug',
                      url: 'https://linear.app/issue/ENG-1',
                      state: { name: 'Todo' },
                    },
                  ],
                },
              },
            });
          }
          return makeJsonResponse({
            data: {
              issue: {
                id: 'lin_1',
                identifier: 'ENG-1',
                title: 'Bug',
                url: 'https://linear.app/issue/ENG-1',
                state: { name: 'Todo' },
              },
            },
          });
        }

        if (url.includes('api.atlassian.com/ex/jira/')) {
          if (url.includes('/search/jql')) {
            return makeJsonResponse({
              issues: [{ id: '1001', key: 'ENG-1', fields: { summary: 'Bug' } }],
            });
          }
          if (url.includes('/issue/ENG-1/comment') && method === 'POST') {
            return makeJsonResponse({ id: 'jc_1', created: '2026-06-01T10:00:00Z' });
          }
          if (url.includes('/issue/ENG-1')) {
            return makeJsonResponse({ id: '1001', key: 'ENG-1', fields: { summary: 'Bug' } });
          }
          if (url.endsWith('/issue') && method === 'POST') {
            return makeJsonResponse({ id: '1002', key: 'ENG-2', self: 'https://jira/1002' });
          }
        }

        if (url.includes('api.trello.com/1')) {
          if (url.includes('/boards/brd_1/lists')) {
            return makeJsonResponse([{ id: 'lst_1', name: 'To Do' }]);
          }
          if (url.includes('/lists/lst_1/cards')) {
            return makeJsonResponse([{ id: 'crd_1', name: 'Card 1' }]);
          }
          if (url.endsWith('/cards') || url.includes('/1/cards?')) {
            return makeJsonResponse({ id: 'crd_2', name: 'Created Card' });
          }
          if (url.includes('/cards/crd_1')) {
            return makeJsonResponse({ id: 'crd_1', idList: 'lst_2', name: 'Card 1' });
          }
        }

        return makeJsonResponse({});
      }) as unknown as typeof fetch;

      const stdCtx = createMockContext(mockFetch);
      await expect(
        execTool('vercel_get_project', { projectId: 'prj_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(execTool('vercel_list_deployments', {}, stdCtx)).resolves.toBeTruthy();
      await expect(
        execTool('vercel_get_deployment', { deploymentId: 'dpl_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('vercel_get_deployment_events', { deploymentId: 'dpl_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('vercel_redeploy_deployment', { deploymentId: 'dpl_1', name: 'web' }, stdCtx)
      ).resolves.toBeTruthy();

      await expect(
        execTool('netlify_get_site', { siteId: 'site_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('netlify_list_deploys', { siteId: 'site_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('netlify_get_deploy', { deployId: 'nd_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('netlify_trigger_build', { siteId: 'site_1' }, stdCtx)
      ).resolves.toBeTruthy();

      await expect(
        execTool('railway_get_project', { projectId: 'rp_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('railway_list_deployments', { projectId: 'rp_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('railway_redeploy_deployment', { deploymentId: 'rd_1' }, stdCtx)
      ).resolves.toBeTruthy();

      await expect(execTool('linear_list_issues', {}, stdCtx)).resolves.toBeTruthy();
      await expect(
        execTool('linear_get_issue', { issueId: 'lin_1' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('linear_create_issue', { teamId: 't_1', title: 'New' }, stdCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('linear_update_issue', { issueId: 'lin_1', title: 'Updated' }, stdCtx)
      ).resolves.toBeTruthy();

      const jiraCtx = createMockContext(mockFetch, {
        token: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee:dev@example.com:secret',
      });
      await expect(
        execTool('jira_search_issues', { jql: 'project = ENG' }, jiraCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('jira_get_issue', { issueKey: 'ENG-1' }, jiraCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('jira_create_issue', { projectKey: 'ENG', summary: 'Create issue' }, jiraCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('jira_add_comment', { issueKey: 'ENG-1', body: 'Added comment' }, jiraCtx)
      ).resolves.toBeTruthy();

      const trelloCtx = createMockContext(mockFetch, { token: 'trelloKey123:trelloTok456' });
      await expect(
        execTool('trello_list_board_lists', { boardId: 'brd_1' }, trelloCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('trello_list_cards', { listId: 'lst_1' }, trelloCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('trello_create_card', { listId: 'lst_1', name: 'Card' }, trelloCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('trello_move_card', { cardId: 'crd_1', listId: 'lst_2' }, trelloCtx)
      ).resolves.toBeTruthy();
    });

    it('executes Notion, Slack, YouTube, Todoist, Discord & Telegram expansions', async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';

        // Notion
        if (url.includes('api.notion.com/v1')) {
          if (url.includes('/databases/')) {
            return makeJsonResponse({
              id: '11111111-1111-4111-8111-11111111db01',
              object: 'database',
              properties: {},
            });
          }
          if (url.includes('/blocks/')) {
            return makeJsonResponse({
              results: [
                {
                  id: '11111111-1111-4111-8111-11111111bk01',
                  type: 'paragraph',
                  paragraph: { rich_text: [{ plain_text: 'Body' }] },
                },
              ],
            });
          }
          if (url.includes('/comments') && method === 'POST') return makeJsonResponse({ id: 'nc_1', object: 'comment' });
          if (url.includes('/comments')) return makeJsonResponse({ results: [{ id: 'nc_1' }] });
          if (url.includes('/users')) return makeJsonResponse({ results: [{ id: 'nu_1', name: 'Alice' }] });
          if (url.includes('/pages/') && method === 'PATCH') {
            return makeJsonResponse({
              id: '11111111-1111-4111-8111-11111111pg01',
              archived: true,
            });
          }
        }

        // Slack
        if (url.includes('slack.com/api/')) {
          if (url.includes('conversations.replies')) return makeJsonResponse({ ok: true, messages: [{ ts: '1.1', text: 'hi' }] });
          if (url.includes('users.list')) return makeJsonResponse({ ok: true, members: [{ id: 'U1', name: 'alice' }] });
          if (url.includes('chat.getPermalink')) return makeJsonResponse({ ok: true, permalink: 'https://slack.com/archives/C1/p1' });
          if (url.includes('reactions.add')) return makeJsonResponse({ ok: true });
          if (url.includes('chat.update')) return makeJsonResponse({ ok: true, ts: '1.1', channel: 'C1' });
          if (url.includes('conversations.setTopic')) return makeJsonResponse({ ok: true, topic: 'Deploy' });
        }

        // YouTube
        if (url.includes('youtubeanalytics.googleapis.com')) {
          return makeJsonResponse({
            columnHeaders: [{ name: 'video' }, { name: 'views' }],
            rows: [['vid1', 1200]],
          });
        }
        if (url.includes('googleapis.com/youtube/v3')) {
          if (url.includes('/playlistItems')) {
            return makeJsonResponse({ items: [{ id: 'pli_1', snippet: { title: 'Video 1' } }] });
          }
          if (url.includes('/videos')) {
            return makeJsonResponse({
              items: [
                { id: 'vid1', snippet: { title: 'V1' }, statistics: { viewCount: '100', likeCount: '10' } },
                { id: 'vid2', snippet: { title: 'V2' }, statistics: { viewCount: '200', likeCount: '20' } },
              ],
            });
          }
          if (url.includes('/comments') && method === 'POST') {
            return makeJsonResponse({ id: 'ytc_1', snippet: { textOriginal: 'Thanks!' } });
          }
        }

        // Todoist
        if (url.includes('api.todoist.com/api/v1')) {
          if (url.includes('/sections')) {
            return makeJsonResponse({
              results: [{ id: 'sec_1', name: 'Doing', project_id: 'tp_1', section_order: 1 }],
              next_cursor: null,
            });
          }
          if (url.includes('/labels')) {
            return makeJsonResponse({
              results: [{ id: 'lbl_1', name: 'urgent', color: 'red', order: 1 }],
              next_cursor: null,
            });
          }
          if (url.includes('/tasks/t1/reopen')) return makeNoContentResponse();
          if (url.includes('/tasks/t1')) {
            return makeJsonResponse({
              id: 't1',
              content: 'Updated task',
              project_id: 'tp_1',
              labels: [],
              priority: 1,
            });
          }
          if (url.includes('/projects') && method === 'POST') return makeJsonResponse({ id: 'tp_1', name: 'Q3' });
        }

        // Discord
        if (url.includes('discord.com/api/v10')) {
          if (url.endsWith('/channels/123456789012345678')) {
            return makeJsonResponse({
              id: '123456789012345678',
              type: 0,
              guild_id: '987654321098765432',
              name: 'general',
            });
          }
          if (url.includes('/guilds/987654321098765432/threads/active')) {
            return makeJsonResponse({
              threads: [
                {
                  id: '111111111111111111',
                  name: 'Active thread',
                  type: 11,
                  guild_id: '987654321098765432',
                  parent_id: '123456789012345678',
                },
              ],
            });
          }
          if (url.includes('/messages/223456789012345678/reactions/')) {
            return makeNoContentResponse();
          }
          if (url.includes('/messages/223456789012345678/threads') && method === 'POST') {
            return makeJsonResponse({
              id: '111111111111111112',
              name: 'Triage thread',
              type: 11,
              guild_id: '987654321098765432',
              parent_id: '123456789012345678',
            });
          }
          if (url.includes('/messages/223456789012345678') && method === 'PATCH') {
            return makeJsonResponse({
              id: '223456789012345678',
              channel_id: '123456789012345678',
              content: 'Edited',
              timestamp: '2026-06-01T10:00:00Z',
            });
          }
          if (url.includes('/messages')) {
            return makeJsonResponse([
              {
                id: '223456789012345678',
                channel_id: '123456789012345678',
                content: 'Hello',
                timestamp: '2026-06-01T10:00:00Z',
                type: 0,
                author: { id: '1', username: 'bot', bot: true },
              },
            ]);
          }
        }

        // Telegram
        if (url.includes('api.telegram.org/bot')) {
          if (url.endsWith('/getMe')) {
            return makeJsonResponse({
              ok: true,
              result: { id: 1, is_bot: true, first_name: 'ActionBridge', username: 'actionbridge_bot' },
            });
          }
          if (url.endsWith('/getChat')) {
            return makeJsonResponse({
              ok: true,
              result: { id: -1001, type: 'supergroup', title: 'Alerts' },
            });
          }
          if (url.endsWith('/editMessageText')) {
            return makeJsonResponse({
              ok: true,
              result: {
                message_id: 42,
                chat: { id: -1001, type: 'supergroup' },
                date: 1700000000,
                text: 'Edited',
              },
            });
          }
          if (url.endsWith('/pinChatMessage')) return makeJsonResponse({ ok: true, result: true });
        }

        return makeJsonResponse({});
      }) as unknown as typeof fetch;

      // Notion
      const notionCtx = createMockContext(mockFetch);
      await expect(
        execTool('notion_get_database', { databaseId: '11111111-1111-4111-8111-11111111db01' }, notionCtx)
      ).resolves.toMatchObject({ databaseId: '11111111-1111-4111-8111-11111111db01' });
      await expect(
        execTool('notion_list_block_children', { blockId: '11111111-1111-4111-8111-11111111bk01' }, notionCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('notion_list_comments', { blockId: '11111111-1111-4111-8111-11111111bk01' }, notionCtx)
      ).resolves.toBeTruthy();
      await expect(execTool('notion_list_users', {}, notionCtx)).resolves.toBeTruthy();
      await expect(
        execTool(
          'notion_create_comment',
          { pageId: '11111111-1111-4111-8111-11111111pg01', text: 'Note' },
          notionCtx
        )
      ).resolves.toBeTruthy();
      await expect(
        execTool('notion_archive_page', { pageId: '11111111-1111-4111-8111-11111111pg01' }, notionCtx)
      ).resolves.toMatchObject({ archived: true });

      // Slack
      const slackCtx = createMockContext(mockFetch, {
        scopes: ['channels:history', 'users:read', 'reactions:write', 'chat:write', 'channels:manage'],
      });
      await expect(
        execTool(
          'slack_read_thread',
          { channelId: 'C12345678', threadTs: '1700000000.000100' },
          slackCtx
        )
      ).resolves.toBeTruthy();
      await expect(execTool('slack_list_users', {}, slackCtx)).resolves.toBeTruthy();
      await expect(
        execTool(
          'slack_get_permalink',
          { channelId: 'C12345678', messageTs: '1700000000.000100' },
          slackCtx
        )
      ).resolves.toBeTruthy();
      await expect(
        execTool(
          'slack_add_reaction',
          { channelId: 'C12345678', messageTs: '1700000000.000100', emoji: 'thumbsup' },
          slackCtx
        )
      ).resolves.toBeTruthy();
      await expect(
        execTool(
          'slack_update_message',
          { channelId: 'C12345678', messageTs: '1700000000.000100', text: 'Updated' },
          slackCtx
        )
      ).resolves.toBeTruthy();
      await expect(
        execTool('slack_set_channel_topic', { channelId: 'C12345678', topic: 'Deploy' }, slackCtx)
      ).resolves.toBeTruthy();

      // YouTube
      const ytCtx = createMockContext(mockFetch, {
        scopes: [
          'https://www.googleapis.com/auth/youtube.readonly',
          'https://www.googleapis.com/auth/yt-analytics.readonly',
          'https://www.googleapis.com/auth/youtube.force-ssl',
        ],
      });
      await expect(
        execTool('youtube_list_playlist_items', { playlistId: 'PL1' }, ytCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('youtube_compare_videos', { videoIds: ['vid1', 'vid2'] }, ytCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool(
          'youtube_get_top_videos_analytics',
          { startDate: '2026-01-01', endDate: '2026-01-31' },
          ytCtx
        )
      ).resolves.toBeTruthy();
      await expect(
        execTool('youtube_reply_to_comment', { parentCommentId: 'comment-1', text: 'Thanks!' }, ytCtx)
      ).resolves.toBeTruthy();

      // Todoist
      const todoCtx = createMockContext(mockFetch, { scopes: ['data:read_write'] });
      await expect(execTool('todoist_list_sections', {}, todoCtx)).resolves.toBeTruthy();
      await expect(execTool('todoist_list_labels', {}, todoCtx)).resolves.toBeTruthy();
      await expect(
        execTool('todoist_update_task', { taskId: 't1', content: 'Updated task' }, todoCtx)
      ).resolves.toBeTruthy();
      await expect(execTool('todoist_reopen_task', { taskId: 't1' }, todoCtx)).resolves.toBeTruthy();
      await expect(execTool('todoist_create_project', { name: 'Q3' }, todoCtx)).resolves.toBeTruthy();

      // Discord
      const discordCtx = createMockContext(mockFetch, { authMethod: 'bot_token' });
      await expect(
        execTool('discord_read_messages', { channelId: '123456789012345678' }, discordCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('discord_list_active_threads', { guildId: '987654321098765432' }, discordCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool(
          'discord_create_thread',
          {
            channelId: '123456789012345678',
            messageId: '223456789012345678',
            name: 'Triage thread',
          },
          discordCtx
        )
      ).resolves.toBeTruthy();
      await expect(
        execTool(
          'discord_add_reaction',
          { channelId: '123456789012345678', messageId: '223456789012345678', emoji: '👍' },
          discordCtx
        )
      ).resolves.toBeTruthy();
      await expect(
        execTool(
          'discord_edit_message',
          { channelId: '123456789012345678', messageId: '223456789012345678', content: 'Edited' },
          discordCtx
        )
      ).resolves.toBeTruthy();

      // Telegram
      const tgCtx = createMockContext(mockFetch, {
        token: '123456789:test-bot-token-AAAAAAAAAAAAAAAAAAAA',
        authMethod: 'bot_token',
      });
      await expect(execTool('telegram_get_bot_info', {}, tgCtx)).resolves.toBeTruthy();
      await expect(execTool('telegram_get_chat', { chatId: '-1001' }, tgCtx)).resolves.toBeTruthy();
      await expect(
        execTool('telegram_edit_message', { chatId: '-1001', messageId: 42, text: 'Edited' }, tgCtx)
      ).resolves.toBeTruthy();
      await expect(
        execTool('telegram_pin_message', { chatId: '-1001', messageId: 42 }, tgCtx)
      ).resolves.toBeTruthy();
    });
  });

  describe('ToolExecutionEngine approval gate & destination extraction for new writes', () => {
    let closeBundle: (() => Promise<void>) | undefined;

    beforeEach(() => {
      closeBundle = undefined;
    });

    it('gates a new Phase 5 write tool, extracts destination metadata, executes once after approval, and blocks replay', async () => {
      let writeCalls = 0;
      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';
        if (url.includes('api.atlassian.com/ex/jira/') && url.endsWith('/issue') && method === 'POST') {
          writeCalls += 1;
          return makeJsonResponse({ id: '1009', key: 'ENG-9', self: 'https://jira/1009' });
        }
        return makeJsonResponse({});
      }) as unknown as typeof fetch;

      const bundle = await createTestServer({ fetchImpl: mockFetch });
      closeBundle = bundle.close;

      try {
        const user = await registerTestUser(bundle.baseUrl, {
          email: 'phase5-approval@example.com',
          name: 'Phase 5 Tester',
          password: 'Password123!',
        });

        const enc = encryptSecret(
          'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee:dev@example.com:secret',
          buildConnectionAad(user.userId, 'jira'),
          bundle.server.ctx.keyring
        );

        await bundle.dbHandle.db.insert(providerConnections).values({
          userId: user.userId,
          provider: 'jira',
          authMethod: 'api_key',
          status: 'connected',
          externalAccountId: 'jira-acct-1',
          externalAccountName: 'dev@example.com',
          scopes: ['jira:catalog'],
          encryptedAccessToken: enc.ciphertext,
          encryptionKeyVersion: enc.keyVersion,
        });

        const rawArguments = {
          projectKey: 'ENG',
          summary: 'Automate release checklist',
          issueType: 'Task',
        };

        let approvalId = '';
        try {
          await bundle.server.ctx.toolEngine.executeTool({
            userId: user.userId,
            toolName: 'jira_create_issue',
            rawArguments,
            source: 'explorer',
          });
          throw new Error('Expected APPROVAL_REQUIRED');
        } catch (err: unknown) {
          const e = err as { code?: string; metadata?: { approvalId?: string } };
          expect(e.code).toBe('APPROVAL_REQUIRED');
          approvalId = e.metadata?.approvalId ?? '';
          expect(approvalId).toBeTruthy();
        }
        expect(writeCalls).toBe(0);

        const listRes = await fetch(`${bundle.baseUrl}/api/approvals`, {
          headers: { Cookie: user.cookie },
        });
        expect(listRes.ok).toBe(true);
        const listJson = (await listRes.json()) as {
          approvals: Array<{ id: string; destination?: string | null }>;
        };
        const approvalItem = listJson.approvals.find((a) => a.id === approvalId);
        expect(approvalItem?.destination).toBe('ENG');

        const approveRes = await fetch(`${bundle.baseUrl}/api/approvals/${approvalId}/approve`, {
          method: 'POST',
          headers: {
            Cookie: user.cookie,
            'X-CSRF-Token': user.csrfToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        expect(approveRes.ok).toBe(true);

        const result = await bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'jira_create_issue',
          rawArguments: { ...rawArguments, _approvalId: approvalId },
          source: 'explorer',
        });
        expect(result).toBeTruthy();
        expect(writeCalls).toBe(1);

        await expect(
          bundle.server.ctx.toolEngine.executeTool({
            userId: user.userId,
            toolName: 'jira_create_issue',
            rawArguments: { ...rawArguments, _approvalId: approvalId },
            source: 'explorer',
          })
        ).rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
        expect(writeCalls).toBe(1);
      } finally {
        await closeBundle?.();
      }
    });
  });
});
