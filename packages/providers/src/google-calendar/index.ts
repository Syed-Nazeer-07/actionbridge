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

const GCAL_API_BASE = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export const GCAL_SCOPE_READONLY = 'https://www.googleapis.com/auth/calendar.readonly';
export const GCAL_SCOPE_FREEBUSY = 'https://www.googleapis.com/auth/calendar.freebusy';
export const GCAL_SCOPE_EVENTS = 'https://www.googleapis.com/auth/calendar.events';

function getGCalOAuthCreds(env: NodeJS.ProcessEnv = process.env) {
  return {
    clientId: env.GOOGLE_CALENDAR_CLIENT_ID?.trim() || env.GOOGLE_CLIENT_ID?.trim() || '',
    clientSecret:
      env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() || env.GOOGLE_CLIENT_SECRET?.trim() || '',
    redirectUri:
      env.GOOGLE_CALENDAR_REDIRECT_URI?.trim() ||
      'http://127.0.0.1:4000/api/oauth/google-calendar/callback',
  };
}

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

interface CalendarEventItem {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  attendees?: Array<{ email?: string; responseStatus?: string }>;
}

export class GoogleCalendarAdapter implements ProviderAdapter {
  readonly id = 'google-calendar' as const;
  readonly displayName = 'Google Calendar';
  readonly description =
    'Official Google Calendar API v3 integration with separated read/freebusy/events scopes, IANA time zone safety, and duplicate event protection.';
  readonly docsUrl = 'https://developers.google.com/calendar/api/v3/reference';
  readonly supportsWebhooks = false;

  getOAuthConfigStatus(env: NodeJS.ProcessEnv = process.env): ProviderOAuthConfigStatus {
    const { clientId, clientSecret } = getGCalOAuthCreds(env);
    const missingEnvVars: string[] = [];
    if (!clientId) missingEnvVars.push('GOOGLE_CALENDAR_CLIENT_ID (or GOOGLE_CLIENT_ID)');
    if (!clientSecret) missingEnvVars.push('GOOGLE_CALENDAR_CLIENT_SECRET (or GOOGLE_CLIENT_SECRET)');

    return {
      oauthConfigured: missingEnvVars.length === 0,
      missingEnvVars,
      supportedAuthMethods: [
        {
          method: 'oauth2',
          label: 'Google OAuth 2.0 (PKCE)',
          description:
            'Connect Google Calendar with separate read-only vs event write scopes.',
          recommended: true,
        },
      ],
      defaultScopes: [GCAL_SCOPE_READONLY],
      optionalWriteScopes: [GCAL_SCOPE_EVENTS],
    };
  }

  buildAuthorizeUrl(input: OAuthAuthorizeInput, env: NodeJS.ProcessEnv = process.env): string {
    const { clientId } = getGCalOAuthCreds(env);
    if (!clientId) {
      throw new ProviderError({
        provider: 'google-calendar',
        code: 'CONFIG_ERROR',
        statusCode: 400,
        safeMessage: 'GOOGLE_CALENDAR_CLIENT_ID / GOOGLE_CLIENT_ID is not configured.',
      });
    }

    const scopes = input.scopes.length > 0 ? input.scopes : [GCAL_SCOPE_READONLY];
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
    const { clientId, clientSecret } = getGCalOAuthCreds(env);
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
      provider: 'google-calendar',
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
    const { clientId, clientSecret } = getGCalOAuthCreds(env);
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
    }>({
      provider: 'google-calendar',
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
    };
  }

  async revokeToken(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<void> {
    const token = credentials.refreshToken ?? credentials.accessToken;
    await fetchImpl(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(8_000),
    }).catch(() => undefined);
  }

  async validateCredentials(
    credentials: DecryptedCredentials,
    fetchImpl: typeof fetch = globalThis.fetch
  ): Promise<ConnectionProfile> {
    const res = await requestProviderJson<{
      id: string;
      summary?: string;
      timeZone?: string;
    }>({
      provider: 'google-calendar',
      url: `${GCAL_API_BASE}/calendars/primary`,
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      fetchImpl,
    });

    return {
      externalAccountId: res.data.id,
      externalAccountName: res.data.summary ?? res.data.id,
      externalAccountEmail: res.data.id.includes('@') ? res.data.id : null,
      scopes: credentials.scopes,
      metadata: {
        primaryTimeZone: res.data.timeZone ?? 'UTC',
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
        message: `Connected to calendar "${profile.externalAccountName}".`,
        accountName: profile.externalAccountName,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date(),
        latencyMs: Date.now() - started,
        errorCode: err instanceof ProviderError ? err.code : 'UPSTREAM_ERROR',
        message:
          err instanceof ProviderError ? err.safeMessage : 'Google Calendar health check failed.',
      };
    }
  }

  getTools(): Array<ToolDefinition<any, any>> {
    return [
      this.listCalendarsTool(),
      this.getCalendarTool(),
      this.listUpcomingEventsTool(),
      this.searchEventsTool(),
      this.getEventTool(),
      this.checkAvailabilityTool(),
      this.detectConflictsTool(),
      this.findFreeSlotsTool(),
      this.createEventTool(),
      this.quickAddEventTool(),
      this.updateEventTool(),
      this.deleteEventTool(),
    ];
  }

  private listCalendarsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({});

    return defineTool({
      name: 'gcal_list_calendars',
      title: 'List Google Calendars',
      description: 'List calendars accessible to the connected Google account.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_READONLY],
      acceptedScopeGroups: [[GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: () => 'List accessible Google Calendars',
      execute: async (_input, ctx) => {
        const res = await requestProviderJson<{
          items?: Array<{
            id: string;
            summary?: string;
            primary?: boolean;
            timeZone?: string;
            accessRole?: string;
          }>;
        }>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/users/me/calendarList`,
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          calendars: (res.data.items ?? []).map((cal) => ({
            id: cal.id,
            summary: cal.summary ?? cal.id,
            primary: Boolean(cal.primary),
            timeZone: cal.timeZone ?? 'UTC',
            accessRole: cal.accessRole ?? 'reader',
          })),
        };
      },
    });
  }

  private listUpcomingEventsTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      calendarId: z.string().default('primary'),
      timeMin: z
        .string()
        .datetime({ offset: true })
        .optional()
        .describe('RFC3339 start timestamp (defaults to now)'),
      timeMax: z.string().datetime({ offset: true }).optional().describe('RFC3339 end timestamp'),
      timeZone: z
        .string()
        .optional()
        .refine((tz) => !tz || isValidTimeZone(tz), 'Invalid IANA time zone'),
      maxResults: z.number().int().min(1).max(50).default(20),
      q: z.string().optional().describe('Optional free-text search filter'),
    });

    return defineTool({
      name: 'gcal_list_upcoming_events',
      title: 'List Upcoming Google Calendar Events',
      description:
        'List upcoming events from a Google Calendar with time-range filtering and timezone formatting.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_READONLY],
      acceptedScopeGroups: [[GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `List upcoming events on calendar "${input.calendarId}"`,
      execute: async (input, ctx) => {
        const url = new URL(
          `${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events`
        );
        url.searchParams.set('singleEvents', 'true');
        url.searchParams.set('orderBy', 'startTime');
        url.searchParams.set('timeMin', input.timeMin ?? new Date().toISOString());
        if (input.timeMax) url.searchParams.set('timeMax', input.timeMax);
        if (input.timeZone) url.searchParams.set('timeZone', input.timeZone);
        if (input.q) url.searchParams.set('q', input.q);
        url.searchParams.set('maxResults', String(input.maxResults));

        const res = await requestProviderJson<{
          timeZone?: string;
          items?: CalendarEventItem[];
        }>({
          provider: 'google-calendar',
          url: url.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          calendarId: input.calendarId,
          calendarTimeZone: res.data.timeZone ?? input.timeZone ?? 'UTC',
          events: (res.data.items ?? []).map((ev) => ({
            id: ev.id,
            status: ev.status ?? 'confirmed',
            summary: ev.summary ?? '(No title)',
            description: ev.description ?? '',
            location: ev.location ?? '',
            start: ev.start ?? {},
            end: ev.end ?? {},
            attendees: (ev.attendees ?? []).map((a) => ({
              email: a.email ?? null,
              responseStatus: a.responseStatus ?? null,
            })),
            htmlLink: ev.htmlLink ?? null,
          })),
        };
      },
    });
  }

  private getEventTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      calendarId: z.string().default('primary'),
      eventId: z.string().min(1),
    });

    return defineTool({
      name: 'gcal_get_event',
      title: 'Get Google Calendar Event',
      description: 'Read full details for a single Google Calendar event.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_READONLY],
      acceptedScopeGroups: [[GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Read event ${input.eventId} from ${input.calendarId}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<CalendarEventItem>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`,
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });
        return res.data;
      },
    });
  }

  private checkAvailabilityTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      timeMin: z.string().datetime({ offset: true }),
      timeMax: z.string().datetime({ offset: true }),
      calendarIds: z.array(z.string()).min(1).default(['primary']),
      timeZone: z
        .string()
        .default('UTC')
        .refine((tz) => isValidTimeZone(tz), 'Invalid IANA time zone'),
    });

    return defineTool({
      name: 'gcal_check_availability',
      title: 'Check Google Calendar Free/Busy Availability',
      description: 'Query busy intervals across one or more calendars.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_FREEBUSY],
      acceptedScopeGroups: [[GCAL_SCOPE_FREEBUSY], [GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Check availability (${input.timeMin} to ${input.timeMax})`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          calendars: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }>;
        }>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/freeBusy`,
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body: {
            timeMin: input.timeMin,
            timeMax: input.timeMax,
            timeZone: input.timeZone,
            items: input.calendarIds.map((id: string) => ({ id })),
          },
          idempotentRequest: true,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          timeZone: input.timeZone,
          calendars: res.data.calendars,
        };
      },
    });
  }

  private createEventTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      calendarId: z.string().default('primary'),
      summary: z.string().min(1).max(300),
      description: z.string().max(8000).optional(),
      location: z.string().max(500).optional(),
      startDateTime: z.string().datetime({ offset: true }).describe('RFC3339 datetime with offset'),
      endDateTime: z.string().datetime({ offset: true }).describe('RFC3339 datetime with offset'),
      timeZone: z
        .string()
        .default('UTC')
        .refine((tz) => isValidTimeZone(tz), 'Invalid IANA time zone'),
      attendees: z.array(z.string().email()).max(50).optional(),
      preventDuplicates: z
        .boolean()
        .default(true)
        .describe('Check existing events in the same window with identical summary before creating'),
    });

    return defineTool({
      name: 'gcal_create_event',
      title: 'Create Google Calendar Event',
      description:
        'Create a Google Calendar event with explicit IANA timezone validation and optional duplicate protection (requires approval).',
      provider: 'google-calendar',
      actionType: 'write',
      requiredScopes: [GCAL_SCOPE_EVENTS],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) =>
        `Create calendar event "${input.summary}" (${input.startDateTime} - ${input.endDateTime} ${input.timeZone})`,
      execute: async (input, ctx) => {
        if (Date.parse(input.endDateTime) <= Date.parse(input.startDateTime)) {
          throw new ProviderError({
            provider: 'google-calendar',
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            safeMessage: 'endDateTime must be strictly after startDateTime.',
          });
        }

        if (input.preventDuplicates) {
          const checkUrl = new URL(
            `${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events`
          );
          checkUrl.searchParams.set('singleEvents', 'true');
          checkUrl.searchParams.set('timeMin', input.startDateTime);
          checkUrl.searchParams.set('timeMax', input.endDateTime);
          checkUrl.searchParams.set('q', input.summary);

          const existingRes = await requestProviderJson<{ items?: CalendarEventItem[] }>({
            provider: 'google-calendar',
            url: checkUrl.toString(),
            headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
            fetchImpl: ctx.fetchImpl,
          });

          const duplicate = (existingRes.data.items ?? []).find(
            (ev) =>
              ev.status !== 'cancelled' &&
              (ev.summary ?? '').trim().toLowerCase() === input.summary.trim().toLowerCase()
          );

          if (duplicate) {
            return {
              created: false,
              duplicatePrevented: true,
              existingEvent: {
                id: duplicate.id,
                summary: duplicate.summary ?? input.summary,
                htmlLink: duplicate.htmlLink ?? null,
              },
            };
          }
        }

        const res = await requestProviderJson<CalendarEventItem>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events`,
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body: {
            summary: input.summary,
            description: input.description,
            location: input.location,
            start: { dateTime: input.startDateTime, timeZone: input.timeZone },
            end: { dateTime: input.endDateTime, timeZone: input.timeZone },
            attendees: input.attendees?.map((email: string) => ({ email })),
          },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          created: true,
          event: {
            id: res.data.id,
            summary: res.data.summary ?? input.summary,
            start: res.data.start ?? null,
            end: res.data.end ?? null,
            htmlLink: res.data.htmlLink ?? null,
          },
        };
      },
    });
  }

  private updateEventTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      calendarId: z.string().default('primary'),
      eventId: z.string().min(1),
      summary: z.string().min(1).max(300).optional(),
      description: z.string().max(8000).optional(),
      location: z.string().max(500).optional(),
      startDateTime: z.string().datetime({ offset: true }).optional(),
      endDateTime: z.string().datetime({ offset: true }).optional(),
      timeZone: z
        .string()
        .optional()
        .refine((tz) => !tz || isValidTimeZone(tz), 'Invalid IANA time zone'),
    });

    return defineTool({
      name: 'gcal_update_event',
      title: 'Update Google Calendar Event',
      description: 'Patch an existing Google Calendar event (requires approval).',
      provider: 'google-calendar',
      actionType: 'write',
      requiredScopes: [GCAL_SCOPE_EVENTS],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Update event ${input.eventId} on ${input.calendarId}`,
      execute: async (input, ctx) => {
        const body: Record<string, unknown> = {};
        if (input.summary !== undefined) body.summary = input.summary;
        if (input.description !== undefined) body.description = input.description;
        if (input.location !== undefined) body.location = input.location;
        if (input.startDateTime !== undefined) {
          body.start = {
            dateTime: input.startDateTime,
            ...(input.timeZone ? { timeZone: input.timeZone } : {}),
          };
        }
        if (input.endDateTime !== undefined) {
          body.end = {
            dateTime: input.endDateTime,
            ...(input.timeZone ? { timeZone: input.timeZone } : {}),
          };
        }

        const res = await requestProviderJson<CalendarEventItem>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`,
          method: 'PATCH',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body,
          fetchImpl: ctx.fetchImpl,
        });

        return {
          id: res.data.id,
          summary: res.data.summary ?? null,
          start: res.data.start ?? null,
          end: res.data.end ?? null,
          htmlLink: res.data.htmlLink ?? null,
        };
      },
    });
  }

  private deleteEventTool(): ToolDefinition<any, any> {
    const inputSchema = z.object({
      calendarId: z.string().default('primary'),
      eventId: z.string().min(1),
    });

    return defineTool({
      name: 'gcal_delete_event',
      title: 'Delete Google Calendar Event',
      description: 'Delete an event from Google Calendar (destructive; requires explicit approval).',
      provider: 'google-calendar',
      actionType: 'destructive',
      requiredScopes: [GCAL_SCOPE_EVENTS],
      requiresApprovalByDefault: true,
      idempotent: true,
      inputSchema,
      summarizeAction: (input) => `Delete calendar event ${input.eventId} from ${input.calendarId}`,
      execute: async (input, ctx) => {
        await requestProviderJson<unknown>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`,
          method: 'DELETE',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
        });

        return {
          deleted: true,
          calendarId: input.calendarId,
          eventId: input.eventId,
        };
      },
    });
  }

  private getCalendarTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'gcal_get_calendar',
      title: 'Get Google Calendar Metadata',
      description: 'Inspect title, description, time zone and ID of a calendar.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_READONLY],
      acceptedScopeGroups: [[GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({ calendarId: z.string().default('primary') }),
      summarizeAction: (input) => `Inspect calendar ${input.calendarId}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          id: string;
          summary?: string;
          description?: string;
          timeZone?: string;
        }>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}`,
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          id: res.data.id,
          summary: res.data.summary ?? res.data.id,
          description: res.data.description ?? null,
          timeZone: res.data.timeZone ?? 'UTC',
        };
      },
    });
  }

  private searchEventsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'gcal_search_events',
      title: 'Search Google Calendar Events',
      description: 'Search calendar events matching a keyword query within an optional date range.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_READONLY],
      acceptedScopeGroups: [[GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        calendarId: z.string().default('primary'),
        query: z.string().trim().min(1).max(200),
        timeMin: z.string().datetime({ offset: true }).optional(),
        timeMax: z.string().datetime({ offset: true }).optional(),
        maxResults: z.number().int().min(1).max(50).default(20),
      }),
      summarizeAction: (input) => `Search calendar ${input.calendarId} for "${input.query}"`,
      execute: async (input, ctx) => {
        const url = new URL(`${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events`);
        url.searchParams.set('q', input.query);
        url.searchParams.set('singleEvents', 'true');
        url.searchParams.set('orderBy', 'startTime');
        url.searchParams.set('maxResults', String(input.maxResults));
        if (input.timeMin) url.searchParams.set('timeMin', input.timeMin);
        if (input.timeMax) url.searchParams.set('timeMax', input.timeMax);
        const res = await requestProviderJson<{ items?: CalendarEventItem[] }>({
          provider: 'google-calendar',
          url: url.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        return {
          calendarId: input.calendarId,
          events: (res.data.items ?? []).map((ev) => ({
            id: ev.id,
            summary: ev.summary ?? '(No title)',
            start: ev.start ?? null,
            end: ev.end ?? null,
            location: ev.location ?? null,
            htmlLink: ev.htmlLink ?? null,
          })),
        };
      },
    });
  }

  private detectConflictsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'gcal_detect_conflicts',
      title: 'Detect Calendar Scheduling Conflicts',
      description: 'Check whether a proposed [startDateTime, endDateTime] overlaps existing non-cancelled events.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_READONLY],
      acceptedScopeGroups: [[GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        calendarId: z.string().default('primary'),
        startDateTime: z.string().datetime({ offset: true }),
        endDateTime: z.string().datetime({ offset: true }),
      }),
      summarizeAction: (input) => `Check conflicts on ${input.calendarId} (${input.startDateTime} to ${input.endDateTime})`,
      execute: async (input, ctx) => {
        const url = new URL(`${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events`);
        url.searchParams.set('timeMin', input.startDateTime);
        url.searchParams.set('timeMax', input.endDateTime);
        url.searchParams.set('singleEvents', 'true');
        url.searchParams.set('maxResults', '50');
        const res = await requestProviderJson<{ items?: CalendarEventItem[] }>({
          provider: 'google-calendar',
          url: url.toString(),
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
        });
        const conflicts = (res.data.items ?? [])
          .filter((ev) => ev.status !== 'cancelled')
          .map((ev) => ({
            id: ev.id,
            summary: ev.summary ?? '(Busy event)',
            start: ev.start ?? null,
            end: ev.end ?? null,
          }));
        return {
          calendarId: input.calendarId,
          hasConflicts: conflicts.length > 0,
          conflictCount: conflicts.length,
          conflicts,
        };
      },
    });
  }

  private findFreeSlotsTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'gcal_find_free_slots',
      title: 'Find Available Time Slots',
      description: 'Query Free/Busy across calendars and return open intervals matching the minimum duration.',
      provider: 'google-calendar',
      actionType: 'read',
      requiredScopes: [GCAL_SCOPE_FREEBUSY],
      acceptedScopeGroups: [[GCAL_SCOPE_FREEBUSY], [GCAL_SCOPE_READONLY], [GCAL_SCOPE_EVENTS]],
      requiresApprovalByDefault: false,
      idempotent: true,
      inputSchema: z.object({
        timeMin: z.string().datetime({ offset: true }),
        timeMax: z.string().datetime({ offset: true }),
        durationMinutes: z.number().int().min(15).max(480).default(30),
        calendarIds: z.array(z.string().min(1)).min(1).max(10).default(['primary']),
        timeZone: z
          .string()
          .default('UTC')
          .refine((tz) => isValidTimeZone(tz), 'Invalid IANA time zone'),
      }),
      summarizeAction: (input) => `Find ${input.durationMinutes}m free slots between ${input.timeMin} and ${input.timeMax}`,
      execute: async (input, ctx) => {
        const res = await requestProviderJson<{
          calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
        }>({
          provider: 'google-calendar',
          url: `${GCAL_API_BASE}/freeBusy`,
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          body: {
            timeMin: input.timeMin,
            timeMax: input.timeMax,
            timeZone: input.timeZone,
            items: input.calendarIds.map((id: string) => ({ id })),
          },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });

        const windowStart = Date.parse(input.timeMin);
        const windowEnd = Date.parse(input.timeMax);
        const minDurationMs = input.durationMinutes * 60_000;
        const busyBlocks: Array<[number, number]> = [];
        for (const cal of Object.values(res.data.calendars ?? {})) {
          for (const b of cal.busy ?? []) {
            const s = Math.max(windowStart, Date.parse(b.start));
            const e = Math.min(windowEnd, Date.parse(b.end));
            if (Number.isFinite(s) && Number.isFinite(e) && e > s) busyBlocks.push([s, e]);
          }
        }
        busyBlocks.sort((a, b) => a[0] - b[0]);

        const merged: Array<[number, number]> = [];
        for (const block of busyBlocks) {
          const prev = merged[merged.length - 1];
          if (!prev || block[0] > prev[1]) merged.push(block);
          else prev[1] = Math.max(prev[1], block[1]);
        }

        const freeSlots: Array<{ start: string; end: string; durationMinutes: number }> = [];
        let cursor = windowStart;
        for (const [bStart, bEnd] of merged) {
          if (bStart - cursor >= minDurationMs) {
            freeSlots.push({
              start: new Date(cursor).toISOString(),
              end: new Date(bStart).toISOString(),
              durationMinutes: Math.floor((bStart - cursor) / 60_000),
            });
          }
          cursor = Math.max(cursor, bEnd);
        }
        if (windowEnd - cursor >= minDurationMs) {
          freeSlots.push({
            start: new Date(cursor).toISOString(),
            end: new Date(windowEnd).toISOString(),
            durationMinutes: Math.floor((windowEnd - cursor) / 60_000),
          });
        }

        return {
          timeZone: input.timeZone,
          durationMinutes: input.durationMinutes,
          freeSlots: freeSlots.slice(0, 20),
        };
      },
    });
  }

  private quickAddEventTool(): ToolDefinition<any, any> {
    return defineTool({
      name: 'gcal_quick_add_event',
      title: 'Quick Add Google Calendar Event',
      description: 'Create an event from a natural-language phrase (e.g. "Sync tomorrow 3pm for 30m"; requires approval).',
      provider: 'google-calendar',
      actionType: 'write',
      requiredScopes: [GCAL_SCOPE_EVENTS],
      requiresApprovalByDefault: true,
      idempotent: false,
      inputSchema: z.object({
        calendarId: z.string().default('primary'),
        text: z.string().trim().min(1).max(300),
      }),
      summarizeAction: (input) => `Quick-add event "${input.text}" on ${input.calendarId}`,
      execute: async (input, ctx) => {
        const url = new URL(`${GCAL_API_BASE}/calendars/${encodeURIComponent(input.calendarId)}/events/quickAdd`);
        url.searchParams.set('text', input.text);
        const res = await requestProviderJson<CalendarEventItem>({
          provider: 'google-calendar',
          url: url.toString(),
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.credentials.accessToken}` },
          fetchImpl: ctx.fetchImpl,
          redirect: 'error',
          maxRetries: 0,
        });
        return {
          created: true,
          event: {
            id: res.data.id,
            summary: res.data.summary ?? input.text,
            start: res.data.start ?? null,
            end: res.data.end ?? null,
            htmlLink: res.data.htmlLink ?? null,
          },
        };
      },
    });
  }
}
