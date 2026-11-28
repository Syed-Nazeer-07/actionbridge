import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, providerConnections } from '@actionbridge/db';
import {
  GCAL_SCOPE_EVENTS,
  GCAL_SCOPE_READONLY,
  GITHUB_SCOPE_PUBLIC_REPO,
  GITHUB_SCOPE_READ_USER,
  GITHUB_SCOPE_REPO,
  NOTION_SCOPE_READ,
  NOTION_SCOPE_WRITE,
  SLACK_SCOPE_CHANNELS_HISTORY,
  SLACK_SCOPE_CHANNELS_READ,
  SLACK_SCOPE_CHAT_WRITE,
  YOUTUBE_SCOPE_ANALYTICS,
  YOUTUBE_SCOPE_FORCE_SSL,
  YOUTUBE_SCOPE_READONLY,
  YOUTUBE_SCOPE_UPLOAD,
} from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('All 5 Provider Integrations, OAuth PKCE & Token Refresh', () => {
  it('handles provider OAuth PKCE callback, single-flight token refresh, and invalid_grant revocation', async () => {
    let refreshCount = 0;
    let simulateRevoked = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        const bodyStr = String(init?.body ?? '');
        if (bodyStr.includes('grant_type=authorization_code')) {
          return new Response(
            JSON.stringify({
              access_token: 'ya29.initial_short_lived',
              refresh_token: '1//refresh_abc',
              expires_in: 30, // expiring soon (< 120s) to trigger refresh
              scope: `${YOUTUBE_SCOPE_READONLY} ${YOUTUBE_SCOPE_ANALYTICS}`,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (bodyStr.includes('grant_type=refresh_token')) {
          refreshCount += 1;
          await new Promise((r) => setTimeout(r, 40));
          if (simulateRevoked) {
            return new Response(JSON.stringify({ error: 'invalid_grant' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(
            JSON.stringify({
              access_token: 'ya29.refreshed_token_xyz',
              expires_in: 3600,
              scope: `${YOUTUBE_SCOPE_READONLY} ${YOUTUBE_SCOPE_ANALYTICS}`,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }

      if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'UC_TEST_1',
                snippet: { title: 'Test Creator Channel', customUrl: '@testcreator' },
                statistics: { viewCount: '5000', subscriberCount: '250', videoCount: '12' },
                contentDetails: { relatedPlaylists: { uploads: 'UU_TEST_1' } },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not found', { status: 404 });
    };

    const bundle = await createTestServer({ fetchImpl: mockFetch });
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'oauth@actionbridge.dev',
        name: 'OAuth Tester',
        password: 'StrongPassword123!',
      });

      // Start YouTube OAuth
      const startRes = await fetch(`${bundle.baseUrl}/api/oauth/youtube/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: user.cookie,
          'X-CSRF-Token': user.csrfToken,
        },
        body: JSON.stringify({ includeWriteScopes: false }),
      });
      expect(startRes.status).toBe(200);
      const { authorizeUrl } = (await startRes.json()) as { authorizeUrl: string };
      const authParsed = new URL(authorizeUrl);
      const state = authParsed.searchParams.get('state')!;
      expect(authParsed.searchParams.get('code_challenge_method')).toBe('S256');

      // Callback completes and stores encrypted tokens
      const cbRes = await fetch(
        `${bundle.baseUrl}/api/oauth/youtube/callback?code=auth_code_123&state=${encodeURIComponent(state)}`,
        { redirect: 'manual' }
      );
      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get('location')).toContain('/integrations?connected=youtube');

      // Replaying same state is blocked
      const replayRes = await fetch(
        `${bundle.baseUrl}/api/oauth/youtube/callback?code=auth_code_123&state=${encodeURIComponent(state)}`,
        { redirect: 'manual' }
      );
      expect(replayRes.headers.get('location')).toContain('invalid_or_expired_state');

      // Concurrent tool calls share single-flight refresh
      const [r1, r2] = await Promise.all([
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'youtube_get_my_channel',
          rawArguments: {},
          source: 'explorer',
        }),
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'youtube_get_my_channel',
          rawArguments: {},
          source: 'explorer',
        }),
      ]);

      expect(refreshCount).toBe(1);
      expect((r1.data as { title: string }).title).toBe('Test Creator Channel');
      expect((r2.data as { id: string }).id).toBe('UC_TEST_1');

      // Force token expiry and simulate upstream invalid_grant -> marks needs_reauth
      simulateRevoked = true;
      await bundle.dbHandle.db
        .update(providerConnections)
        .set({ tokenExpiresAt: new Date(Date.now() - 10_000) })
        .where(eq(providerConnections.userId, user.userId));

      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'youtube_get_my_channel',
          rawArguments: {},
          source: 'explorer',
        })
      ).rejects.toThrow(/refresh failed/i);

      const [afterFail] = await bundle.dbHandle.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.userId, user.userId));
      expect(afterFail?.status).toBe('needs_reauth');
    } finally {
      await bundle.close();
    }
  });

  it('verifies YouTube (Data/Analytics/Resumable Upload), GitHub, Notion (2025-09-03), Slack, and Google Calendar adapters & scopes', async () => {
    let youtubeQuotaExhausted = false;
    let uploadStatusReceived: string | null = null;
    let gcalCreatedCount = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      // --- YouTube ---
      if (url.startsWith('https://www.googleapis.com/youtube/v3/videos?part=snippet%2Cstatistics')) {
        if (youtubeQuotaExhausted) {
          return new Response(
            JSON.stringify({
              error: {
                code: 403,
                message: 'The request cannot be completed because you have exceeded your quota.',
                errors: [{ reason: 'quotaExceeded' }],
              },
            }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'vid_top_1',
                snippet: { title: 'Video Top', publishedAt: '2026-01-01T00:00:00Z' },
                statistics: { viewCount: '9000', likeCount: '400', commentCount: '25' },
              },
              {
                id: 'vid_low_2',
                snippet: { title: 'Video Low', publishedAt: '2026-01-02T00:00:00Z' },
                statistics: { viewCount: '120', likeCount: '10', commentCount: '1' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'UC_MY',
                snippet: { title: 'ActionBridge Studio' },
                contentDetails: { relatedPlaylists: { uploads: 'UU_MY' } },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems')) {
        return new Response(
          JSON.stringify({
            items: [
              { contentDetails: { videoId: 'vid_low_2' } },
              { contentDetails: { videoId: 'vid_top_1' } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://youtubeanalytics.googleapis.com/v2/reports')) {
        return new Response(
          JSON.stringify({
            columnHeaders: [
              { name: 'views', columnType: 'METRIC', dataType: 'INTEGER' },
              { name: 'estimatedMinutesWatched', columnType: 'METRIC', dataType: 'INTEGER' },
            ],
            rows: [[9120, 34200]],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://93.184.216.34/clip.mp4') {
        return new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': '8' },
        });
      }

      if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          status?: { privacyStatus?: string };
        };
        uploadStatusReceived = parsed.status?.privacyStatus ?? null;
        return new Response('', {
          status: 200,
          headers: { Location: 'https://www.googleapis.com/upload/youtube/v3/session/abc' },
        });
      }

      if (url === 'https://www.googleapis.com/upload/youtube/v3/session/abc' && method === 'PUT') {
        return new Response(
          JSON.stringify({
            id: 'yt_uploaded_99',
            snippet: { title: 'Private Upload' },
            status: { privacyStatus: uploadStatusReceived ?? 'private' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // --- GitHub ---
      if (url.startsWith('https://api.github.com/repos/acme/app/contents/README.md')) {
        return new Response(
          JSON.stringify({
            type: 'file',
            name: 'README.md',
            path: 'README.md',
            size: 11,
            sha: 'sha123',
            encoding: 'base64',
            content: Buffer.from('Hello World').toString('base64'),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // --- Notion ---
      if (url === 'https://api.notion.com/v1/databases/db_123') {
        expect((init?.headers as Record<string, string>)['Notion-Version']).toBe('2025-09-03');
        return new Response(
          JSON.stringify({ id: 'db_123', data_sources: [{ id: 'ds_456', name: 'Tasks' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://api.notion.com/v1/data_sources/ds_456/query') {
        return new Response(
          JSON.stringify({
            has_more: false,
            next_cursor: null,
            results: [
              {
                id: 'page_1',
                url: 'https://notion.so/page_1',
                properties: { Name: { type: 'title', title: [{ plain_text: 'Ship ActionBridge' }] } },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // --- Slack ---
      if (url.startsWith('https://slack.com/api/conversations.history')) {
        return new Response(JSON.stringify({ ok: false, error: 'not_in_channel' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.startsWith('https://slack.com/api/chat.postMessage')) {
        return new Response(
          JSON.stringify({ ok: true, channel: 'C123', ts: '1700000000.000100', message: { text: 'Hi' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // --- Google Calendar ---
      if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
        if (method === 'GET') {
          const items =
            gcalCreatedCount > 0
              ? [
                  {
                    id: 'ev_1',
                    status: 'confirmed',
                    summary: 'Architecture Review',
                    htmlLink: 'https://calendar.google.com/ev_1',
                  },
                ]
              : [];
          return new Response(JSON.stringify({ items }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (method === 'POST') {
          gcalCreatedCount += 1;
          return new Response(
            JSON.stringify({
              id: 'ev_1',
              summary: 'Architecture Review',
              htmlLink: 'https://calendar.google.com/ev_1',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }

      return new Response(`Unhandled URL: ${url}`, { status: 404 });
    };

    const bundle = await createTestServer({
      fetchImpl: mockFetch,
      envOverrides: { ALLOWED_MEDIA_HOSTS: '93.184.216.34' },
    });

    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'providers@actionbridge.dev',
        name: 'Providers Tester',
        password: 'StrongPassword123!',
      });
      const keyring = parseKeyringFromEnv(bundle.server.ctx.env);

      // Seed connections across all 5 providers
      const seedConn = async (provider: any, scopes: string[]) => {
        const enc = encryptSecret(
          `tok_${provider}`,
          buildConnectionAad(user.userId, provider),
          keyring
        );
        await bundle.dbHandle.db.insert(providerConnections).values({
          userId: user.userId,
          provider,
          authMethod: 'oauth2',
          status: 'connected',
          externalAccountId: `ext_${provider}`,
          externalAccountName: `${provider} Account`,
          scopes,
          encryptedAccessToken: enc.ciphertext,
          encryptionKeyVersion: enc.keyVersion,
        });
      };

      await seedConn('youtube', [
        YOUTUBE_SCOPE_READONLY,
        YOUTUBE_SCOPE_ANALYTICS,
        YOUTUBE_SCOPE_FORCE_SSL,
        YOUTUBE_SCOPE_UPLOAD,
      ]);
      await seedConn('github', [GITHUB_SCOPE_READ_USER, GITHUB_SCOPE_PUBLIC_REPO]);
      await seedConn('notion', [NOTION_SCOPE_READ, NOTION_SCOPE_WRITE]);
      await seedConn('slack', [
        SLACK_SCOPE_CHANNELS_READ,
        SLACK_SCOPE_CHANNELS_HISTORY,
        SLACK_SCOPE_CHAT_WRITE,
      ]);
      await seedConn('google-calendar', [GCAL_SCOPE_READONLY, GCAL_SCOPE_EVENTS]);

      // 1. YouTube sorted by views + Analytics + Quota Exhaustion + Resumable Upload default private
      const ytList = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'youtube_list_my_videos',
        rawArguments: { sortBy: 'views', maxResults: 5 },
        source: 'explorer',
      });
      expect((ytList.data as { videos: Array<{ videoId: string }> }).videos[0]!.videoId).toBe(
        'vid_top_1'
      );

      const ytAnalytics = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'youtube_get_channel_analytics',
        rawArguments: { startDate: '2026-01-01', endDate: '2026-01-31' },
        source: 'explorer',
      });
      expect((ytAnalytics.data as { rows: Array<{ views: number }> }).rows[0]!.views).toBe(9120);

      // Quota exhaustion returns 429 QUOTA_EXHAUSTED cleanly
      youtubeQuotaExhausted = true;
      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'youtube_get_video_statistics',
          rawArguments: { videoIds: ['vid_top_1'] },
          source: 'explorer',
        })
      ).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED', statusCode: 429 });
      youtubeQuotaExhausted = false;

      // SSRF blocked upload
      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'youtube_upload_video',
          rawArguments: { title: 'Evil', mediaUrl: 'https://169.254.169.254/latest' },
          source: 'workflow',
          skipApprovalGate: true,
        })
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

      // Valid resumable upload defaults to private
      const ytUpload = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'youtube_upload_video',
        rawArguments: { title: 'Private Upload', mediaUrl: 'https://93.184.216.34/clip.mp4' },
        source: 'workflow',
        skipApprovalGate: true,
      });
      expect((ytUpload.data as { privacyStatus: string }).privacyStatus).toBe('private');

      // 2. GitHub read succeeds, write blocked by read-only scope (public_repo without repo)
      const ghRead = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'github_read_file',
        rawArguments: { owner: 'acme', repo: 'app', path: 'README.md' },
        source: 'explorer',
      });
      expect((ghRead.data as { content: string }).content).toBe('Hello World');

      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'github_create_issue',
          rawArguments: { owner: 'acme', repo: 'app', title: 'Need write scope' },
          source: 'explorer',
        })
      ).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE' });
      expect(GITHUB_SCOPE_REPO).toBe('repo');

      // 3. Notion 2025-09-03 database -> data_source resolution
      const notionRes = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'notion_query_data_source',
        rawArguments: { databaseId: 'db_123' },
        source: 'explorer',
      });
      expect((notionRes.data as { dataSourceId: string }).dataSourceId).toBe('ds_456');
      expect((notionRes.data as { rows: Array<{ title: string }> }).rows[0]!.title).toBe(
        'Ship ActionBridge'
      );

      // 4. Slack private_channel guard, not_in_channel error, search:read guard
      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'slack_list_conversations',
          rawArguments: { types: 'private_channel' },
          source: 'explorer',
        })
      ).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE' });

      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'slack_read_messages',
          rawArguments: { channelId: 'C123' },
          source: 'explorer',
        })
      ).rejects.toThrow(/not a member/i);

      await expect(
        bundle.server.ctx.toolEngine.executeTool({
          userId: user.userId,
          toolName: 'slack_search_messages',
          rawArguments: { query: 'deploy' },
          source: 'explorer',
        })
      ).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE' });

      // 5. Google Calendar duplicate prevention
      const gcal1 = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'gcal_create_event',
        rawArguments: {
          summary: 'Architecture Review',
          startDateTime: '2026-12-01T10:00:00Z',
          endDateTime: '2026-12-01T11:00:00Z',
          timeZone: 'America/New_York',
        },
        source: 'workflow',
        skipApprovalGate: true,
      });
      expect((gcal1.data as { created: boolean }).created).toBe(true);

      const gcal2 = await bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId,
        toolName: 'gcal_create_event',
        rawArguments: {
          summary: 'Architecture Review',
          startDateTime: '2026-12-01T10:00:00Z',
          endDateTime: '2026-12-01T11:00:00Z',
          timeZone: 'America/New_York',
        },
        source: 'workflow',
        skipApprovalGate: true,
      });
      expect((gcal2.data as { duplicatePrevented: boolean }).duplicatePrevented).toBe(true);
      expect(gcalCreatedCount).toBe(1);
    } finally {
      await bundle.close();
    }
  });
});
