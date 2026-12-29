import { z } from 'zod';
import { downloadSafeMedia, ProviderError } from '@actionbridge/shared';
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
  ToolExecutionContext,
} from '../core/types.js';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3/videos';
const YOUTUBE_ANALYTICS_BASE = 'https://youtubeanalytics.googleapis.com/v2/reports';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export const YOUTUBE_SCOPE_READONLY = 'https://www.googleapis.com/auth/youtube.readonly';
export const YOUTUBE_SCOPE_ANALYTICS = 'https://www.googleapis.com/auth/yt-analytics.readonly';
export const YOUTUBE_SCOPE_FORCE_SSL = 'https://www.googleapis.com/auth/youtube.force-ssl';
export const YOUTUBE_SCOPE_UPLOAD = 'https://www.googleapis.com/auth/youtube.upload';
export const YOUTUBE_API_KEY_PUBLIC_SCOPE = 'youtube:api_key_public';

function getGoogleOAuthCreds(env: NodeJS.ProcessEnv = process.env) {
  return {
    clientId: env.GOOGLE_CLIENT_ID?.trim() || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET?.trim() || '',
    redirectUri:
      env.YOUTUBE_REDIRECT_URI?.trim() || 'http://127.0.0.1:4000/api/oauth/youtube/callback',
  };
}

function buildYouTubeAuth(
  url: string,
  credentials: DecryptedCredentials
): { url: string; headers: Record<string, string> } {
  if (credentials.authMethod === 'api_key') {
    const parsed = new URL(url);
    parsed.searchParams.set('key', credentials.accessToken);
    return { url: parsed.toString(), headers: {} };
  }
  return {
    url,
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
    },
  };
}

interface YouTubeListResponse<T> {
  items?: T[];
  nextPageToken?: string;
  pageInfo?: { totalResults?: number; resultsPerPage?: number };
}

interface YouTubeVideoItem {
  id: string;
  snippet?: {
    title?: string;
    description?: string;
    channelId?: string;
    channelTitle?: string;
    publishedAt?: string;
    categoryId?: string;
    tags?: string[];
    thumbnails?: Record<string, { url?: string }>;
  };
  statistics?: {
    viewCount?: string;
    likeCount?: string;
    commentCount?: string;
    favoriteCount?: string;
  };
  contentDetails?: {
    duration?: string;
  };
  status?: {
    privacyStatus?: string;
    uploadStatus?: string;
    madeForKids?: boolean;
  };
}

interface YouTubeChannelItem {
  id: string;
  snippet?: {
    title?: string;
    description?: string;
    customUrl?: string;
    publishedAt?: string;
    thumbnails?: Record<string, { url?: string }>;
  };
  statistics?: {
    viewCount?: string;
    subscriberCount?: string;
    videoCount?: string;
    hiddenSubscriberCount?: boolean;
  };
  contentDetails?: {
    relatedPlaylists?: {
      uploads?: string;
      likes?: string;
    };
  };
}

export class YouTubeAdapter implements ProviderAdapter {
  readonly id = 'youtube' as const;
  readonly displayName = 'YouTube';
  readonly description =
    'Official YouTube Data API v3 & Analytics API v2 integration for channels, videos, comments, playlists, analytics, and resumable private uploads.';
  readonly docsUrl = 'https://developers.google.com/youtube/v3';
  readonly supportsWebhooks = false;

  getOAuthConfigStatus(env: NodeJS.ProcessEnv = process.env): ProviderOAuthConfigStatus {
    const { clientId, clientSecret } = getGoogleOAuthCreds(env);
    const missingEnvVars: string[] = [];
    if (!clientId) missingEnvVars.push('GOOGLE_CLIENT_ID');
    if (!clientSecret) missingEnvVars.push('GOOGLE_CLIENT_SECRET');

    return {
      oauthConfigured: missingEnvVars.length === 0,
      missingEnvVars,
      supportedAuthMethods: [
        {
          method: 'oauth2',
          label: 'Google OAuth 2.0 (PKCE)',
          description:
            'Connect your YouTube channel for private reads, comments, playlists, creator analytics, and video uploads.',
          recommended: true,
        },
        {
          method: 'api_key',
          label: 'Google API Key (Public Read-Only)',
          description:
            'Official Google API key restricted to public video searches, public video statistics, and public comments.',
        },
      ],
      defaultScopes: [YOUTUBE_SCOPE_READONLY, YOUTUBE_SCOPE_ANALYTICS],
      optionalWriteScopes: [YOUTUBE_SCOPE_FORCE_SSL, YOUTUBE_SCOPE_UPLOAD],
    };
  }

  buildAuthorizeUrl(input: OAuthAuthorizeInput, env: NodeJS.ProcessEnv = process.env): string {
    const { clientId } = getGoogleOAuthCreds(env);
    if (!clientId) {
      throw new ProviderError({
        provider: 'youtube',
        code: 'CONFIG_ERROR',
        statusCode: 400,
        safeMessage: 'GOOGLE_CLIENT_ID is not configured on the server.',
      });
    }

    const scopes =
      input.scopes.length > 0 ? input.scopes : [YOUTUBE_SCOPE_READONLY, YOUTUBE_SCOPE_ANALYTICS];

    const url = new URL(GOOGLE_AUTH_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scopes.join(' '));
    url.searchParams.set('state', input.state);
    url.searchParams.set('code_challenge', input.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('include_granted_scopes', 'true');
    return url.toString();
  }

  async exchangeCode(
    input: OAuthCallbackInput,
    fetchImpl: typeof fetch = globalThis.fetch,
    env: NodeJS.ProcessEnv = process.env
  ): Promise<ProviderTokenSet> {
    const { clientId, clientSecret } = getGoogleOAuthCreds(env);
    const body = new URLSearchParams({
      code: input.code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: input.codeVerifier,
    });

    const res = await requestProviderJson<{
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
    }>({
      provider: 'youtube',
      url: GOOGLE_TOKEN_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      fetchImpl,
    });

    return {
      accessToken: res.data.access_token,
      refreshToken: res.data.refresh_token,
      expiresAt: res.data.expires_in ? new Date(Date.now() + res.data.expires_in * 1000) : null,
      scopes: (res.data.scope ?? '').split(' ').filter(Boolean),
      tokenType: res.data.token_type,
    };
  }

  async refreshToken(
    refreshToken: string,
    fetchImpl: typeof fetch = globalThis.fetch,
    env: NodeJS.ProcessEnv = process.env
  ): Promise<ProviderTokenSet> {
    const { clientId, clientSecret } = getGoogleOAuthCreds(env);
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const res = await requestProviderJson<{
      access_token: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
    }>({
      provider: 'youtube',
      url: GOOGLE_TOKEN_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      fetchImpl,
    });

    return {
      accessToken: res.data.access_token,
      refreshToken,
      expiresAt: res.data.expires_in ? new Date(Date.now() + res.data.expires_in * 1000) : null,
      scopes: (res.data.scope ?? '').split(' ').filter(Boolean),
      tokenType: res.data.token_type,
    };
  }

  async revokeToken(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<void> {
    if (credentials.authMethod !== 'oauth2') return;
    const tokenToRevoke = credentials.refreshToken ?? credentials.accessToken;
    await fetchImpl(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(tokenToRevoke)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(8_000),
    }).catch(() => undefined);
  }

  async validateCredentials(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<ConnectionProfile> {
    if (credentials.authMethod === 'api_key') {
      const target = buildYouTubeAuth(
        `${YOUTUBE_API_BASE}/videos?part=id,snippet&chart=mostPopular&maxResults=1`,
        credentials
      );
      await requestProviderJson({
        provider: 'youtube',
        url: target.url,
        headers: target.headers,
        fetchImpl,
      });
      return {
        externalAccountId: 'youtube-public-api-key',
        externalAccountName: 'YouTube Public Data API Key',
        scopes: [YOUTUBE_API_KEY_PUBLIC_SCOPE],
        metadata: { publicReadOnly: true },
      };
    }

    const res = await requestProviderJson<YouTubeListResponse<YouTubeChannelItem>>({
      provider: 'youtube',
      url: `${YOUTUBE_API_BASE}/channels?part=snippet,statistics,contentDetails&mine=true`,
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      fetchImpl,
    });

    const channel = res.data.items?.[0];
    if (!channel) {
      return {
        externalAccountId: 'youtube-no-channel',
        externalAccountName: 'Google Account (No YouTube Channel)',
        scopes: credentials.scopes,
        metadata: { hasChannel: false },
      };
    }

    return {
      externalAccountId: channel.id,
      externalAccountName: channel.snippet?.title ?? channel.id,
      scopes: credentials.scopes,
      metadata: {
        customUrl: channel.snippet?.customUrl ?? null,
        uploadsPlaylistId: channel.contentDetails?.relatedPlaylists?.uploads ?? null,
        subscriberCount: channel.statistics?.subscriberCount ?? null,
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
        message: `Connected to ${profile.externalAccountName}.`,
        accountName: profile.externalAccountName,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date(),
        latencyMs: Date.now() - started,
        errorCode: err instanceof ProviderError ? err.code : 'UPSTREAM_ERROR',
        message: err instanceof ProviderError ? err.safeMessage : 'YouTube health check failed.',
      };
    }
  }

  getTools(): Array<ToolDefinition<any, any>> {
    return [
      this.searchVideosTool(),
      this.getVideoTool(),
      this.getVideoStatisticsTool(),
      this.getMyChannelTool(),
      this.listMyVideosTool(),
      this.listPlaylistsTool(),
      this.listPlaylistItemsTool(),
      this.listCommentsTool(),
      this.listCommentRepliesTool(),
      this.compareVideosTool(),
      this.getChannelAnalyticsTool(),
      this.getTopVideosAnalyticsTool(),
      this.updateVideoTool(),
      this.managePlaylistTool(),
      this.postCommentTool(),
      this.replyToCommentTool(),
      this.uploadVideoTool(),
    ];
  }

  private searchVideosTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      query: z.string().min(1).max(200).describe('Search query string'),
      maxResults: z.number().int().min(1).max(25).default(10).describe('Maximum results (1-25)'),
      order: z
        .enum(['relevance', 'date', 'viewCount', 'rating'])
        .default('relevance')
        .describe('Sort order'),
      channelId: z.string().optional().describe('Optional filter by channel ID'),
      pageToken: z.string().optional().describe('Pagination token'),
    });

    return defineTool({
      name: 'youtube_search_videos',
      title: 'Search YouTube Videos',
      description: 'Search public YouTube videos using the official YouTube Data API v3.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      acceptedScopeGroups: [[YOUTUBE_SCOPE_READONLY], [YOUTUBE_API_KEY_PUBLIC_SCOPE]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Search YouTube videos for "${input.query}"`,
      execute: async (input, ctx: ToolExecutionContext) => {
        const url = new URL(`${YOUTUBE_API_BASE}/search`);
        url.searchParams.set('part', 'snippet');
        url.searchParams.set('type', 'video');
        url.searchParams.set('q', input.query);
        url.searchParams.set('maxResults', String(input.maxResults));
        url.searchParams.set('order', input.order);
        if (input.channelId) url.searchParams.set('channelId', input.channelId);
        if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);

        const req = buildYouTubeAuth(url.toString(), ctx.credentials);
        const res = await requestProviderJson<
          YouTubeListResponse<{
            id?: { videoId?: string };
            snippet?: YouTubeVideoItem['snippet'];
          }>
        >({
          provider: 'youtube',
          url: req.url,
          headers: req.headers,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          nextPageToken: res.data.nextPageToken ?? null,
          totalResults: res.data.pageInfo?.totalResults ?? null,
          videos: (res.data.items ?? []).map((item) => ({
            videoId: item.id?.videoId ?? null,
            title: item.snippet?.title ?? '',
            description: item.snippet?.description ?? '',
            channelId: item.snippet?.channelId ?? null,
            channelTitle: item.snippet?.channelTitle ?? null,
            publishedAt: item.snippet?.publishedAt ?? null,
            url: item.id?.videoId ? `https://www.youtube.com/watch?v=${item.id.videoId}` : null,
          })),
        };
      },
    });
  }

  private getVideoTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      videoId: z.string().min(3).max(64).describe('YouTube Video ID'),
    });

    return defineTool({
      name: 'youtube_get_video',
      title: 'Get YouTube Video Details',
      description: 'Fetch metadata, status, duration, and statistics for a YouTube video.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      acceptedScopeGroups: [[YOUTUBE_SCOPE_READONLY], [YOUTUBE_API_KEY_PUBLIC_SCOPE]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Get YouTube video details for ${input.videoId}`,
      execute: async (input, ctx) => {
        const url = new URL(`${YOUTUBE_API_BASE}/videos`);
        url.searchParams.set('part', 'snippet,contentDetails,statistics,status');
        url.searchParams.set('id', input.videoId);
        const req = buildYouTubeAuth(url.toString(), ctx.credentials);

        const res = await requestProviderJson<YouTubeListResponse<YouTubeVideoItem>>({
          provider: 'youtube',
          url: req.url,
          headers: req.headers,
          fetchImpl: ctx.fetchImpl,
        });

        const video = res.data.items?.[0];
        if (!video) {
          throw new ProviderError({
            provider: 'youtube',
            code: 'NOT_FOUND',
            statusCode: 404,
            safeMessage: `Video "${input.videoId}" was not found or is not accessible.`,
          });
        }

        return {
          id: video.id,
          title: video.snippet?.title ?? '',
          description: video.snippet?.description ?? '',
          channelId: video.snippet?.channelId ?? null,
          channelTitle: video.snippet?.channelTitle ?? null,
          publishedAt: video.snippet?.publishedAt ?? null,
          tags: video.snippet?.tags ?? [],
          duration: video.contentDetails?.duration ?? null,
          privacyStatus: video.status?.privacyStatus ?? null,
          statistics: {
            viewCount: Number(video.statistics?.viewCount ?? 0),
            likeCount: Number(video.statistics?.likeCount ?? 0),
            commentCount: Number(video.statistics?.commentCount ?? 0),
          },
          url: `https://www.youtube.com/watch?v=${video.id}`,
        };
      },
    });
  }

  private getVideoStatisticsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      videoIds: z
        .array(z.string().min(3).max(64))
        .min(1)
        .max(25)
        .describe('One or more YouTube video IDs'),
    });

    return defineTool({
      name: 'youtube_get_video_statistics',
      title: 'Get YouTube Public Video Statistics',
      description:
        'Retrieve public view counts, like counts, and comment counts for up to 25 YouTube videos.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      acceptedScopeGroups: [[YOUTUBE_SCOPE_READONLY], [YOUTUBE_API_KEY_PUBLIC_SCOPE]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Fetch public YouTube statistics for ${input.videoIds.length} video(s)`,
      execute: async (input, ctx) => {
        const url = new URL(`${YOUTUBE_API_BASE}/videos`);
        url.searchParams.set('part', 'snippet,statistics');
        url.searchParams.set('id', input.videoIds.join(','));
        const req = buildYouTubeAuth(url.toString(), ctx.credentials);

        const res = await requestProviderJson<YouTubeListResponse<YouTubeVideoItem>>({
          provider: 'youtube',
          url: req.url,
          headers: req.headers,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          videos: (res.data.items ?? []).map((v) => ({
            videoId: v.id,
            title: v.snippet?.title ?? '',
            publishedAt: v.snippet?.publishedAt ?? null,
            viewCount: Number(v.statistics?.viewCount ?? 0),
            likeCount: Number(v.statistics?.likeCount ?? 0),
            commentCount: Number(v.statistics?.commentCount ?? 0),
          })),
        };
      },
    });
  }

  private getMyChannelTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({});
    return defineTool({
      name: 'youtube_get_my_channel',
      title: 'Get Connected YouTube Channel',
      description: 'Retrieve the authenticated user’s YouTube channel metadata and statistics.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: () => 'Get connected YouTube channel details',
      execute: async (_input, ctx) => {
        const res = await requestProviderJson<YouTubeListResponse<YouTubeChannelItem>>({
          provider: 'youtube',
          url: `${YOUTUBE_API_BASE}/channels?part=snippet,statistics,contentDetails&mine=true`,
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });
        const channel = res.data.items?.[0];
        if (!channel) {
          throw new ProviderError({
            provider: 'youtube',
            code: 'NOT_FOUND',
            statusCode: 404,
            safeMessage: 'No YouTube channel found for the connected Google account.',
          });
        }
        return {
          id: channel.id,
          title: channel.snippet?.title ?? '',
          description: channel.snippet?.description ?? '',
          customUrl: channel.snippet?.customUrl ?? null,
          publishedAt: channel.snippet?.publishedAt ?? null,
          uploadsPlaylistId: channel.contentDetails?.relatedPlaylists?.uploads ?? null,
          statistics: {
            viewCount: Number(channel.statistics?.viewCount ?? 0),
            subscriberCount: channel.statistics?.hiddenSubscriberCount
              ? null
              : Number(channel.statistics?.subscriberCount ?? 0),
            videoCount: Number(channel.statistics?.videoCount ?? 0),
          },
        };
      },
    });
  }

  private listMyVideosTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      maxResults: z.number().int().min(1).max(25).default(10).describe('Number of videos to list'),
      sortBy: z
        .enum(['recent', 'views'])
        .default('recent')
        .describe('Sort returned videos by upload recency or viewCount'),
      pageToken: z.string().optional().describe('Pagination token for uploads playlist'),
    });

    return defineTool({
      name: 'youtube_list_my_videos',
      title: 'List Connected Channel Videos',
      description:
        'List recent uploads or top viewed videos from the connected user’s YouTube channel.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `List ${input.maxResults} videos from connected YouTube channel (sort: ${input.sortBy})`,
      execute: async (input, ctx) => {
        const channelRes = await requestProviderJson<YouTubeListResponse<YouTubeChannelItem>>({
          provider: 'youtube',
          url: `${YOUTUBE_API_BASE}/channels?part=contentDetails,snippet&mine=true`,
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });
        const channel = channelRes.data.items?.[0];
        const uploadsPlaylistId = channel?.contentDetails?.relatedPlaylists?.uploads;
        if (!channel || !uploadsPlaylistId) {
          throw new ProviderError({
            provider: 'youtube',
            code: 'NOT_FOUND',
            statusCode: 404,
            safeMessage: 'Could not locate an uploads playlist for the connected YouTube channel.',
          });
        }

        const plUrl = new URL(`${YOUTUBE_API_BASE}/playlistItems`);
        plUrl.searchParams.set('part', 'snippet,contentDetails');
        plUrl.searchParams.set('playlistId', uploadsPlaylistId);
        plUrl.searchParams.set('maxResults', String(input.sortBy === 'views' ? 25 : input.maxResults));
        if (input.pageToken) plUrl.searchParams.set('pageToken', input.pageToken);

        const plRes = await requestProviderJson<
          YouTubeListResponse<{
            contentDetails?: { videoId?: string; videoPublishedAt?: string };
            snippet?: { title?: string; publishedAt?: string };
          }>
        >({
          provider: 'youtube',
          url: plUrl.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        const videoIds = (plRes.data.items ?? [])
          .map((item) => item.contentDetails?.videoId)
          .filter((id): id is string => Boolean(id));

        if (videoIds.length === 0) {
          return {
            channelId: channel.id,
            channelTitle: channel.snippet?.title ?? '',
            nextPageToken: null,
            videos: [],
          };
        }

        const vidUrl = new URL(`${YOUTUBE_API_BASE}/videos`);
        vidUrl.searchParams.set('part', 'snippet,statistics,status,contentDetails');
        vidUrl.searchParams.set('id', videoIds.join(','));

        const vidRes = await requestProviderJson<YouTubeListResponse<YouTubeVideoItem>>({
          provider: 'youtube',
          url: vidUrl.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        let mapped = (vidRes.data.items ?? []).map((v) => ({
          videoId: v.id,
          title: v.snippet?.title ?? '',
          publishedAt: v.snippet?.publishedAt ?? null,
          privacyStatus: v.status?.privacyStatus ?? null,
          duration: v.contentDetails?.duration ?? null,
          viewCount: Number(v.statistics?.viewCount ?? 0),
          likeCount: Number(v.statistics?.likeCount ?? 0),
          commentCount: Number(v.statistics?.commentCount ?? 0),
          url: `https://www.youtube.com/watch?v=${v.id}`,
        }));

        if (input.sortBy === 'views') {
          mapped = mapped.sort((a, b) => b.viewCount - a.viewCount).slice(0, input.maxResults);
        }

        return {
          channelId: channel.id,
          channelTitle: channel.snippet?.title ?? '',
          nextPageToken: plRes.data.nextPageToken ?? null,
          videos: mapped,
        };
      },
    });
  }

  private listPlaylistsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      channelId: z
        .string()
        .optional()
        .describe('Channel ID (defaults to connected user channel when omitted)'),
      maxResults: z.number().int().min(1).max(25).default(15),
      pageToken: z.string().optional(),
    });

    return defineTool({
      name: 'youtube_list_playlists',
      title: 'List YouTube Playlists',
      description: 'List playlists belonging to the connected channel or a specified channelId.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        input.channelId
          ? `List playlists for YouTube channel ${input.channelId}`
          : 'List playlists for connected YouTube channel',
      execute: async (input, ctx) => {
        const url = new URL(`${YOUTUBE_API_BASE}/playlists`);
        url.searchParams.set('part', 'snippet,contentDetails,status');
        url.searchParams.set('maxResults', String(input.maxResults));
        if (input.channelId) {
          url.searchParams.set('channelId', input.channelId);
        } else {
          url.searchParams.set('mine', 'true');
        }
        if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);

        const res = await requestProviderJson<
          YouTubeListResponse<{
            id: string;
            snippet?: { title?: string; description?: string; publishedAt?: string };
            contentDetails?: { itemCount?: number };
            status?: { privacyStatus?: string };
          }>
        >({
          provider: 'youtube',
          url: url.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          nextPageToken: res.data.nextPageToken ?? null,
          playlists: (res.data.items ?? []).map((p) => ({
            id: p.id,
            title: p.snippet?.title ?? '',
            description: p.snippet?.description ?? '',
            itemCount: p.contentDetails?.itemCount ?? 0,
            privacyStatus: p.status?.privacyStatus ?? null,
            publishedAt: p.snippet?.publishedAt ?? null,
          })),
        };
      },
    });
  }

  private listCommentsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      videoId: z.string().min(3).max(64).describe('YouTube video ID'),
      maxResults: z.number().int().min(1).max(50).default(20),
      order: z.enum(['relevance', 'time']).default('relevance'),
      pageToken: z.string().optional(),
    });

    return defineTool({
      name: 'youtube_list_comments',
      title: 'List YouTube Video Comments',
      description: 'Read top-level comment threads and reply counts on a YouTube video.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      acceptedScopeGroups: [[YOUTUBE_SCOPE_READONLY], [YOUTUBE_API_KEY_PUBLIC_SCOPE]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List comments on YouTube video ${input.videoId}`,
      execute: async (input, ctx) => {
        const url = new URL(`${YOUTUBE_API_BASE}/commentThreads`);
        url.searchParams.set('part', 'snippet,replies');
        url.searchParams.set('videoId', input.videoId);
        url.searchParams.set('maxResults', String(input.maxResults));
        url.searchParams.set('order', input.order);
        url.searchParams.set('textFormat', 'plainText');
        if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);

        const req = buildYouTubeAuth(url.toString(), ctx.credentials);
        const res = await requestProviderJson<
          YouTubeListResponse<{
            id: string;
            snippet?: {
              totalReplyCount?: number;
              topLevelComment?: {
                id: string;
                snippet?: {
                  authorDisplayName?: string;
                  textDisplay?: string;
                  likeCount?: number;
                  publishedAt?: string;
                };
              };
            };
          }>
        >({
          provider: 'youtube',
          url: req.url,
          headers: req.headers,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          nextPageToken: res.data.nextPageToken ?? null,
          comments: (res.data.items ?? []).map((thread) => {
            const top = thread.snippet?.topLevelComment;
            return {
              threadId: thread.id,
              commentId: top?.id ?? thread.id,
              author: top?.snippet?.authorDisplayName ?? '',
              text: top?.snippet?.textDisplay ?? '',
              likeCount: top?.snippet?.likeCount ?? 0,
              replyCount: thread.snippet?.totalReplyCount ?? 0,
              publishedAt: top?.snippet?.publishedAt ?? null,
            };
          }),
        };
      },
    });
  }

  private listCommentRepliesTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      parentCommentId: z.string().min(3).describe('Top-level comment ID'),
      maxResults: z.number().int().min(1).max(50).default(20),
      pageToken: z.string().optional(),
    });

    return defineTool({
      name: 'youtube_list_comment_replies',
      title: 'List YouTube Comment Replies',
      description: 'Retrieve replies to a specific YouTube comment via comments.list.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      acceptedScopeGroups: [[YOUTUBE_SCOPE_READONLY], [YOUTUBE_API_KEY_PUBLIC_SCOPE]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List replies for YouTube comment ${input.parentCommentId}`,
      execute: async (input, ctx) => {
        const url = new URL(`${YOUTUBE_API_BASE}/comments`);
        url.searchParams.set('part', 'snippet');
        url.searchParams.set('parentId', input.parentCommentId);
        url.searchParams.set('maxResults', String(input.maxResults));
        url.searchParams.set('textFormat', 'plainText');
        if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);

        const req = buildYouTubeAuth(url.toString(), ctx.credentials);
        const res = await requestProviderJson<
          YouTubeListResponse<{
            id: string;
            snippet?: {
              authorDisplayName?: string;
              textDisplay?: string;
              likeCount?: number;
              publishedAt?: string;
            };
          }>
        >({
          provider: 'youtube',
          url: req.url,
          headers: req.headers,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          nextPageToken: res.data.nextPageToken ?? null,
          replies: (res.data.items ?? []).map((reply) => ({
            commentId: reply.id,
            author: reply.snippet?.authorDisplayName ?? '',
            text: reply.snippet?.textDisplay ?? '',
            likeCount: reply.snippet?.likeCount ?? 0,
            publishedAt: reply.snippet?.publishedAt ?? null,
          })),
        };
      },
    });
  }

  private getChannelAnalyticsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      startDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
        .describe('Start date (YYYY-MM-DD)'),
      endDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
        .describe('End date (YYYY-MM-DD)'),
      metrics: z
        .array(z.enum(['views', 'estimatedMinutesWatched', 'averageViewDuration', 'subscribersGained', 'likes', 'comments']))
        .min(1)
        .default(['views', 'estimatedMinutesWatched', 'averageViewDuration', 'subscribersGained']),
      dimensions: z.enum(['day', 'video', 'country']).optional(),
      maxResults: z.number().int().min(1).max(50).default(25),
    });

    return defineTool({
      name: 'youtube_get_channel_analytics',
      title: 'Get Private Creator Analytics (YouTube Analytics API)',
      description:
        'Fetch private creator-only metrics (watch time, average view duration, subscribers gained) via YouTube Analytics API v2. Requires yt-analytics.readonly OAuth scope.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_ANALYTICS],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Fetch YouTube creator analytics (${input.startDate} to ${input.endDate})`,
      execute: async (input, ctx) => {
        const url = new URL(YOUTUBE_ANALYTICS_BASE);
        url.searchParams.set('ids', 'channel==MINE');
        url.searchParams.set('startDate', input.startDate);
        url.searchParams.set('endDate', input.endDate);
        url.searchParams.set('metrics', input.metrics.join(','));
        if (input.dimensions) {
          url.searchParams.set('dimensions', input.dimensions);
          if (input.dimensions !== 'day') {
            url.searchParams.set('sort', `-${input.metrics[0]}`);
            url.searchParams.set('maxResults', String(input.maxResults));
          }
        }

        const res = await requestProviderJson<{
          columnHeaders?: Array<{ name: string; columnType: string; dataType: string }>;
          rows?: Array<Array<string | number>>;
        }>({
          provider: 'youtube',
          url: url.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        const headers = (res.data.columnHeaders ?? []).map((h) => h.name);
        const rows = (res.data.rows ?? []).map((row) =>
          Object.fromEntries(headers.map((h, i) => [h, row[i] ?? null]))
        );

        return {
          startDate: input.startDate,
          endDate: input.endDate,
          columns: headers,
          rows,
        };
      },
    });
  }

  private updateVideoTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      videoId: z.string().min(3).max(64).describe('YouTube video ID to update'),
      title: z.string().min(1).max(100).optional(),
      description: z.string().max(5000).optional(),
      tags: z.array(z.string().max(50)).max(30).optional(),
      privacyStatus: z.enum(['private', 'unlisted', 'public']).optional(),
    });

    return defineTool({
      name: 'youtube_update_video',
      title: 'Update YouTube Video Metadata / Visibility',
      description:
        'Update title, description, tags, or privacy status of an owned YouTube video (requires explicit approval).',
      provider: 'youtube',
      actionType: 'write',
      requiredScopes: [YOUTUBE_SCOPE_FORCE_SSL],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Update YouTube video ${input.videoId}${input.privacyStatus ? ` (visibility -> ${input.privacyStatus})` : ''}`,
      execute: async (input, ctx) => {
        const existingUrl = new URL(`${YOUTUBE_API_BASE}/videos`);
        existingUrl.searchParams.set('part', 'snippet,status');
        existingUrl.searchParams.set('id', input.videoId);

        const existingRes = await requestProviderJson<YouTubeListResponse<YouTubeVideoItem>>({
          provider: 'youtube',
          url: existingUrl.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        const existing = existingRes.data.items?.[0];
        if (!existing?.snippet) {
          throw new ProviderError({
            provider: 'youtube',
            code: 'NOT_FOUND',
            statusCode: 404,
            safeMessage: `Video "${input.videoId}" not found for your channel.`,
          });
        }

        const parts = ['snippet'];
        const payload: Record<string, unknown> = {
          id: input.videoId,
          snippet: {
            title: input.title ?? existing.snippet.title ?? '',
            description: input.description ?? existing.snippet.description ?? '',
            categoryId: existing.snippet.categoryId ?? '22',
            tags: input.tags ?? existing.snippet.tags ?? [],
          },
        };

        if (input.privacyStatus) {
          parts.push('status');
          payload.status = {
            privacyStatus: input.privacyStatus,
          };
        }

        const updateRes = await requestProviderJson<YouTubeVideoItem>({
          provider: 'youtube',
          url: `${YOUTUBE_API_BASE}/videos?part=${parts.join(',')}`,
          method: 'PUT',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body: payload,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          id: updateRes.data.id,
          title: updateRes.data.snippet?.title ?? null,
          description: updateRes.data.snippet?.description ?? null,
          privacyStatus: updateRes.data.status?.privacyStatus ?? existing.status?.privacyStatus ?? null,
        };
      },
    });
  }

  private managePlaylistTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      operation: z.enum(['create_playlist', 'add_video']),
      title: z.string().min(1).max(150).optional().describe('Required for create_playlist'),
      description: z.string().max(5000).optional(),
      privacyStatus: z.enum(['private', 'unlisted', 'public']).default('private'),
      playlistId: z.string().optional().describe('Required for add_video'),
      videoId: z.string().optional().describe('Required for add_video'),
    });

    return defineTool({
      name: 'youtube_manage_playlist',
      title: 'Manage YouTube Playlists',
      description:
        'Create a playlist (defaults to private) or add a video to an existing playlist.',
      provider: 'youtube',
      actionType: 'write',
      requiredScopes: [YOUTUBE_SCOPE_FORCE_SSL],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema,
      summarizeAction: (input) =>
        input.operation === 'create_playlist'
          ? `Create YouTube playlist "${input.title ?? ''}" (${input.privacyStatus})`
          : `Add video ${input.videoId ?? ''} to playlist ${input.playlistId ?? ''}`,
      execute: async (input, ctx) => {
        if (input.operation === 'create_playlist') {
          if (!input.title) {
            throw new ProviderError({
              provider: 'youtube',
              code: 'VALIDATION_ERROR',
              statusCode: 400,
              safeMessage: 'title is required when operation is "create_playlist".',
            });
          }
          const res = await requestProviderJson<{
            id: string;
            snippet?: { title?: string };
            status?: { privacyStatus?: string };
          }>({
            provider: 'youtube',
            url: `${YOUTUBE_API_BASE}/playlists?part=snippet,status`,
            method: 'POST',
            headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
            body: {
              snippet: {
                title: input.title,
                description: input.description ?? '',
              },
              status: {
                privacyStatus: input.privacyStatus,
              },
            },
            fetchImpl: ctx.fetchImpl,
          });
          return {
            playlistId: res.data.id,
            title: res.data.snippet?.title ?? input.title,
            privacyStatus: res.data.status?.privacyStatus ?? input.privacyStatus,
          };
        }

        if (!input.playlistId || !input.videoId) {
          throw new ProviderError({
            provider: 'youtube',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: 'playlistId and videoId are required when operation is "add_video".',
          });
        }

        const res = await requestProviderJson<{ id: string }>({
          provider: 'youtube',
          url: `${YOUTUBE_API_BASE}/playlistItems?part=snippet`,
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body: {
            snippet: {
              playlistId: input.playlistId,
              resourceId: {
                kind: 'youtube#video',
                videoId: input.videoId,
              },
            },
          },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          playlistItemId: res.data.id,
          playlistId: input.playlistId,
          videoId: input.videoId,
        };
      },
    });
  }

  private postCommentTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      text: z.string().min(1).max(2000).describe('Comment text'),
      videoId: z.string().optional().describe('Target video ID for a new top-level comment'),
      parentCommentId: z.string().optional().describe('Parent comment ID when posting a reply'),
    });

    return defineTool({
      name: 'youtube_post_comment',
      title: 'Post YouTube Comment or Reply',
      description: 'Publish a new top-level comment on a video or reply to an existing comment.',
      provider: 'youtube',
      actionType: 'write',
      requiredScopes: [YOUTUBE_SCOPE_FORCE_SSL],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema,
      summarizeAction: (input) =>
        input.parentCommentId
          ? `Reply to YouTube comment ${input.parentCommentId}`
          : `Post comment on YouTube video ${input.videoId ?? ''}`,
      execute: async (input, ctx) => {
        if (input.parentCommentId) {
          const res = await requestProviderJson<{
            id: string;
            snippet?: { textDisplay?: string; publishedAt?: string };
          }>({
            provider: 'youtube',
            url: `${YOUTUBE_API_BASE}/comments?part=snippet`,
            method: 'POST',
            headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
            body: {
              snippet: {
                parentId: input.parentCommentId,
                textOriginal: input.text,
              },
            },
            fetchImpl: ctx.fetchImpl,
          });
          return {
            commentId: res.data.id,
            parentCommentId: input.parentCommentId,
            text: res.data.snippet?.textDisplay ?? input.text,
            publishedAt: res.data.snippet?.publishedAt ?? null,
          };
        }

        if (!input.videoId) {
          throw new ProviderError({
            provider: 'youtube',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: 'Either videoId (for top-level comment) or parentCommentId (for reply) is required.',
          });
        }

        const res = await requestProviderJson<{
          id: string;
          snippet?: {
            topLevelComment?: { id: string; snippet?: { textDisplay?: string; publishedAt?: string } };
          };
        }>({
          provider: 'youtube',
          url: `${YOUTUBE_API_BASE}/commentThreads?part=snippet`,
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body: {
            snippet: {
              videoId: input.videoId,
              topLevelComment: {
                snippet: {
                  textOriginal: input.text,
                },
              },
            },
          },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          threadId: res.data.id,
          commentId: res.data.snippet?.topLevelComment?.id ?? res.data.id,
          videoId: input.videoId,
          text: res.data.snippet?.topLevelComment?.snippet?.textDisplay ?? input.text,
          publishedAt: res.data.snippet?.topLevelComment?.snippet?.publishedAt ?? null,
        };
      },
    });
  }

  private uploadVideoTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      title: z.string().min(1).max(100),
      description: z.string().max(5000).default(''),
      mediaUrl: z.string().url().describe('HTTPS URL to the media file (SSRF-validated)'),
      tags: z.array(z.string().max(50)).max(20).optional(),
      categoryId: z.string().default('22'),
      privacyStatus: z
        .enum(['private', 'unlisted', 'public'])
        .default('private')
        .describe('Defaults to private unless explicitly specified and approved'),
    });

    return defineTool({
      name: 'youtube_upload_video',
      title: 'Upload YouTube Video (Resumable)',
      description:
        'Upload a video from a verified external HTTPS media URL using official YouTube resumable upload. Defaults to private visibility and requires explicit approval.',
      provider: 'youtube',
      actionType: 'write',
      requiredScopes: [YOUTUBE_SCOPE_UPLOAD],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema,
      summarizeAction: (input) =>
        `Upload YouTube video "${input.title}" as ${input.privacyStatus} from ${input.mediaUrl}`,
      execute: async (input, ctx) => {
        const allowedHosts = (ctx.env.ALLOWED_MEDIA_HOSTS ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const maxBytes = Number(ctx.env.MAX_MEDIA_UPLOAD_BYTES ?? 104_857_600);

        const { bytes: mediaBytes, contentType } = await downloadSafeMedia(input.mediaUrl, {
          allowedHosts: allowedHosts.length > 0 ? allowedHosts : undefined,
          maxBytes,
          // Production always uses the DNS-pinned HTTPS transport.
          ...(ctx.env.NODE_ENV === 'test' && ctx.fetchImpl !== globalThis.fetch ? { testFetch: ctx.fetchImpl } : {}),
        });

        // Step 1: Initiate YouTube Resumable Upload session
        const initRes = await requestProviderJson<unknown>({
          provider: 'youtube',
          url: `${YOUTUBE_UPLOAD_BASE}?uploadType=resumable&part=snippet,status`,
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ctx.credentials.accessToken}`,
            'X-Upload-Content-Length': String(mediaBytes.byteLength),
            'X-Upload-Content-Type': contentType,
          },
          body: {
            snippet: {
              title: input.title,
              description: input.description,
              tags: input.tags ?? [],
              categoryId: input.categoryId,
            },
            status: {
              privacyStatus: input.privacyStatus,
              selfDeclaredMadeForKids: false,
            },
          },
          fetchImpl: ctx.fetchImpl,
        });

        const uploadLocation = initRes.headers.get('location');
        if (!uploadLocation) {
          throw new ProviderError({
            provider: 'youtube',
            code: 'UPSTREAM_ERROR',
            statusCode: 502,
            safeMessage: 'YouTube did not return a resumable upload session location.',
          });
        }

        // Step 2: PUT binary stream to resumable upload URL
        const uploadRes = await requestProviderJson<YouTubeVideoItem>({
          provider: 'youtube',
          url: uploadLocation,
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${ctx.credentials.accessToken}`,
            'Content-Type': contentType,
            'Content-Length': String(mediaBytes.byteLength),
          },
          body: mediaBytes,
          timeoutMs: 60_000,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          videoId: uploadRes.data.id,
          title: uploadRes.data.snippet?.title ?? input.title,
          privacyStatus: uploadRes.data.status?.privacyStatus ?? input.privacyStatus,
          url: uploadRes.data.id ? `https://www.youtube.com/watch?v=${uploadRes.data.id}` : null,
        };
      },
    });
  }

  private listPlaylistItemsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'youtube_list_playlist_items',
      title: 'List YouTube Playlist Videos',
      description: 'List videos inside a specific YouTube playlist via playlistItems.list.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      acceptedScopeGroups: [[YOUTUBE_SCOPE_READONLY], [YOUTUBE_API_KEY_PUBLIC_SCOPE]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        playlistId: z.string().min(2).max(120),
        maxResults: z.number().int().min(1).max(50).default(25),
        pageToken: z.string().optional(),
      }),
      summarizeAction: (input) => `List items in YouTube playlist ${input.playlistId}`,
      execute: async (input, ctx) => {
        const url = new URL(`${YOUTUBE_API_BASE}/playlistItems`);
        url.searchParams.set('part', 'snippet,contentDetails');
        url.searchParams.set('playlistId', input.playlistId);
        url.searchParams.set('maxResults', String(input.maxResults));
        if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);

        const req = buildYouTubeAuth(url.toString(), ctx.credentials);
        const res = await requestProviderJson<
          YouTubeListResponse<{
            id: string;
            snippet?: { title?: string; position?: number; resourceId?: { videoId?: string } };
            contentDetails?: { videoId?: string; videoPublishedAt?: string };
          }>
        >({
          provider: 'youtube',
          url: req.url,
          headers: req.headers,
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });

        return {
          playlistId: input.playlistId,
          nextPageToken: res.data.nextPageToken ?? null,
          items: (res.data.items ?? []).map((item) => ({
            playlistItemId: item.id,
            videoId: item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? null,
            title: item.snippet?.title ?? '',
            position: item.snippet?.position ?? 0,
            publishedAt: item.contentDetails?.videoPublishedAt ?? null,
          })),
        };
      },
    });
  }

  private compareVideosTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'youtube_compare_videos',
      title: 'Compare YouTube Video Metrics',
      description: 'Compare views, likes, comments and engagement rates side-by-side across 2 to 10 videos.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_READONLY],
      acceptedScopeGroups: [[YOUTUBE_SCOPE_READONLY], [YOUTUBE_API_KEY_PUBLIC_SCOPE]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        videoIds: z.array(z.string().min(3).max(64)).min(2).max(10),
      }),
      summarizeAction: (input) => `Compare performance of ${input.videoIds.length} YouTube videos`,
      execute: async (input, ctx) => {
        const url = new URL(`${YOUTUBE_API_BASE}/videos`);
        url.searchParams.set('part', 'snippet,statistics');
        url.searchParams.set('id', input.videoIds.join(','));

        const req = buildYouTubeAuth(url.toString(), ctx.credentials);
        const res = await requestProviderJson<YouTubeListResponse<YouTubeVideoItem>>({
          provider: 'youtube',
          url: req.url,
          headers: req.headers,
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });

        const videos = (res.data.items ?? []).map((v) => {
          const views = Number(v.statistics?.viewCount ?? 0);
          const likes = Number(v.statistics?.likeCount ?? 0);
          const comments = Number(v.statistics?.commentCount ?? 0);
          const engagementRate = views > 0 ? Math.round(((likes + comments) / views) * 10_000) / 100 : 0;
          return {
            videoId: v.id,
            title: v.snippet?.title ?? '',
            publishedAt: v.snippet?.publishedAt ?? null,
            views,
            likes,
            comments,
            engagementRatePercent: engagementRate,
          };
        });
        videos.sort((a, b) => b.views - a.views);

        return {
          comparedCount: videos.length,
          topByViews: videos[0]?.videoId ?? null,
          videos,
        };
      },
    });
  }

  private getTopVideosAnalyticsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'youtube_get_top_videos_analytics',
      title: 'Top YouTube Videos Analytics Report',
      description: 'Fetch top-performing videos for a date range ranked by views or watch time via YouTube Analytics API.',
      provider: 'youtube',
      actionType: 'read',
      requiredScopes: [YOUTUBE_SCOPE_ANALYTICS],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD'),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD'),
        sortBy: z.enum(['views', 'estimatedMinutesWatched', 'subscribersGained', 'likes']).default('views'),
        maxResults: z.number().int().min(1).max(25).default(10),
      }),
      summarizeAction: (input) => `Fetch top ${input.maxResults} videos by ${input.sortBy} (${input.startDate} to ${input.endDate})`,
      execute: async (input, ctx) => {
        const url = new URL(YOUTUBE_ANALYTICS_BASE);
        url.searchParams.set('ids', 'channel==MINE');
        url.searchParams.set('startDate', input.startDate);
        url.searchParams.set('endDate', input.endDate);
        url.searchParams.set('dimensions', 'video');
        url.searchParams.set('metrics', 'views,estimatedMinutesWatched,averageViewDuration,likes,subscribersGained');
        url.searchParams.set('sort', `-${input.sortBy}`);
        url.searchParams.set('maxResults', String(input.maxResults));

        const res = await requestProviderJson<{
          columnHeaders?: Array<{ name: string }>;
          rows?: Array<Array<string | number>>;
        }>({
          provider: 'youtube',
          url: url.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });

        const headers = (res.data.columnHeaders ?? []).map((h) => h.name);
        const rows = (res.data.rows ?? []).map((row) =>
          Object.fromEntries(headers.map((h, i) => [h, row[i] ?? null]))
        );
        return { startDate: input.startDate, endDate: input.endDate, sortBy: input.sortBy, rows };
      },
    });
  }

  private replyToCommentTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'youtube_reply_to_comment',
      title: 'Reply to YouTube Comment',
      description: 'Post a reply to an existing top-level YouTube comment (requires approval).',
      provider: 'youtube',
      actionType: 'write',
      requiredScopes: [YOUTUBE_SCOPE_FORCE_SSL],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z.object({
        parentCommentId: z.string().min(3).max(160),
        text: z.string().min(1).max(2000),
      }),
      summarizeAction: (input) => `Reply to YouTube comment ${input.parentCommentId}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: string;
          snippet?: { parentId?: string; textDisplay?: string; publishedAt?: string };
        }>({
          provider: 'youtube',
          url: `${YOUTUBE_API_BASE}/comments?part=snippet`,
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body: {
            snippet: {
              parentId: input.parentCommentId,
              textOriginal: input.text,
            },
          },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          commentId: res.data.id,
          parentCommentId: res.data.snippet?.parentId ?? input.parentCommentId,
          text: res.data.snippet?.textDisplay ?? input.text,
          publishedAt: res.data.snippet?.publishedAt ?? null,
        };
      },
    });
  }
}
