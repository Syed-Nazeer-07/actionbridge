import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { mcpEndpoints, providerConnections, toolPolicies } from '@actionbridge/db';
import { createDefaultProviderRegistry, DRIVE_FILE_SCOPE, GMAIL_SEND_SCOPE } from '@actionbridge/providers';
import { createTestServer, registerTestUser } from './helpers.js';

const METADATA = 'https://www.googleapis.com/auth/gmail.metadata';
const botToken = '123456789:test-bot-token-AAAAAAAAAAAAAAAAAAAA';

type Account = Awaited<ReturnType<typeof registerTestUser>>;
type Bundle = Awaited<ReturnType<typeof createTestServer>>;

async function account(bundle: Bundle, email: string) {
  return registerTestUser(bundle.baseUrl, { email, name: 'Test Person', password: 'StrongPassword123!' });
}

function client(bundle: Bundle, user: Account) {
  const request = (path: string, method = 'GET', body?: unknown) => fetch(bundle.baseUrl + path, {
    method, redirect: 'manual',
    headers: { Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const run = (toolName: string, rawArguments: Record<string, unknown>) =>
    bundle.server.ctx.toolEngine.executeTool({ userId: user.userId, toolName, rawArguments, source: 'explorer' });
  /** Asks, checks nothing was sent, approves, then runs it once. */
  const approved = async (toolName: string, args: Record<string, unknown>, sent: () => number) => {
    const before = sent();
    let approvalId = '';
    try { await run(toolName, args); } catch (error) {
      expect(error).toMatchObject({ code: 'APPROVAL_REQUIRED' });
      approvalId = (error as { metadata: { approvalId: string } }).metadata.approvalId;
    }
    expect(approvalId).toBeTruthy();
    expect(sent()).toBe(before);
    expect((await request('/api/approvals/' + approvalId + '/approve', 'POST', {})).status).toBe(200);
    const result = await run(toolName, { ...args, _approvalId: approvalId });
    expect(sent()).toBe(before + 1);
    return result;
  };
  return { request, run, approved };
}

describe('Telegram', () => {
  it('connects a bot, sends only after approval and never exposes the token', async () => {
    const sent: unknown[] = [];
    let failure: Response | null = null;
    const bundle = await createTestServer({ fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://api.telegram.org');
      expect(url.pathname.startsWith('/bot' + botToken + '/')).toBe(true);
      expect(init?.redirect).toBe('error');
      if (url.pathname.endsWith('/getMe')) return Response.json({ ok: true, result: { id: 123456789, is_bot: true, first_name: 'Test', username: 'test_bot' } });
      if (url.pathname.endsWith('/getUpdates')) {
        expect(url.search).toBe('');
        const chat = { id: -100200, type: 'supergroup', title: 'Releases' };
        return Response.json({ ok: true, result: [
          { update_id: 1, message: { chat } }, { update_id: 2, message: { chat } },
          { update_id: 3, my_chat_member: { chat: { id: 42, type: 'private', first_name: 'Sam', last_name: 'Lee' } } },
          { update_id: 4, poll: {} },
        ] });
      }
      if (failure) return failure;
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, result: { message_id: 7 } });
    } });
    try {
      const owner = await account(bundle, 'telegram@example.test');
      const { request, run, approved } = client(bundle, owner);

      // An account made before this app existed has an app list without it.
      const [endpoint] = await bundle.dbHandle.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, owner.userId));
      await bundle.dbHandle.db.update(mcpEndpoints).set({ allowedProviders: ['github'] }).where(eq(mcpEndpoints.id, endpoint!.id));
      await bundle.dbHandle.db.delete(toolPolicies).where(and(eq(toolPolicies.userId, owner.userId), eq(toolPolicies.provider, 'telegram')));

      expect((await request('/api/integrations/telegram/connect-token', 'POST', { authMethod: 'bot_token', token: 'not/a/../bot-token' })).status).toBe(400);
      const connected = await request('/api/integrations/telegram/connect-token', 'POST', { authMethod: 'bot_token', token: botToken });
      expect(connected.status).toBe(200);
      expect(await connected.json()).toMatchObject({ connection: { externalAccountName: '@test_bot' } });
      const [after] = await bundle.dbHandle.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.id, endpoint!.id));
      expect(after!.allowedProviders).toEqual(['github', 'telegram']);
      expect(await (await request('/api/integrations')).text()).not.toContain(botToken);

      expect((await run('telegram_list_chats', {})).data).toEqual({ chats: [
        { chatId: '-100200', type: 'supergroup', name: 'Releases' }, { chatId: '42', type: 'private', name: 'Sam Lee' },
      ] });
      expect((await approved('telegram_send_message', { chatId: '-100200', text: 'Build passed' }, () => sent.length)).data).toEqual({ chatId: '-100200', messageId: 7 });
      expect(sent).toEqual([{ chat_id: '-100200', text: 'Build passed' }]);

      // A second reconnect must not bring back an app the owner removed from the list.
      await bundle.dbHandle.db.update(mcpEndpoints).set({ allowedProviders: ['github'] }).where(eq(mcpEndpoints.id, endpoint!.id));
      expect((await request('/api/integrations/telegram/connect-token', 'POST', { authMethod: 'bot_token', token: botToken })).status).toBe(200);
      expect((await bundle.dbHandle.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.id, endpoint!.id)))[0]!.allowedProviders).toEqual(['github']);

      failure = Response.json({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }, { status: 400 });
      let approvalId = '';
      await run('telegram_send_message', { chatId: '5', text: 'Hi' }).catch((error) => { approvalId = error.metadata.approvalId; });
      await request('/api/approvals/' + approvalId + '/approve', 'POST', {});
      const error = await run('telegram_send_message', { chatId: '5', text: 'Hi', _approvalId: approvalId }).catch((caught) => caught);
      expect(error.message).toContain('chat not found');
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(botToken);
    } finally { await bundle.close(); }
  });
});

describe('Google Sheets', () => {
  it('adds rows as plain values after approval, within the existing Drive permission', async () => {
    const appends: { url: URL; body: unknown }[] = [];
    const bundle = await createTestServer({
      envOverrides: { GOOGLE_DRIVE_CLIENT_ID: 'drive-client', GOOGLE_DRIVE_CLIENT_SECRET: 'drive-secret' },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'sheets-access', refresh_token: 'sheets-refresh', expires_in: 3600, scope: DRIVE_FILE_SCOPE });
        if (url.hostname === 'www.googleapis.com') return Response.json({ user: { permissionId: 'owner', displayName: 'Drive User' } });
        expect(url.hostname).toBe('sheets.googleapis.com');
        expect(init?.method).toBe('POST');
        appends.push({ url, body: JSON.parse(String(init?.body)) });
        return url.pathname === '/v4/spreadsheets'
          ? Response.json({ spreadsheetId: 'sheet1', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet1' })
          : Response.json({ updates: { updatedRange: 'Log!A2:C2', updatedCells: 3 } });
      },
    });
    try {
      const owner = await account(bundle, 'sheets@example.test');
      const { request, approved } = client(bundle, owner);
      const start = await (await request('/api/oauth/google-drive/start', 'POST', {})).json() as { authorizeUrl: string };
      await request('/api/oauth/google-drive/callback?code=code&state=' + encodeURIComponent(new URL(start.authorizeUrl).searchParams.get('state')!));

      expect((await approved('sheets_create_spreadsheet', { title: 'Release log' }, () => appends.length)).data).toMatchObject({ fileId: 'sheet1' });
      const values = ['=IMPORTXML("https://example.com")', 3, true];
      const added = await approved('sheets_append_row', { fileId: 'sheet1', sheetName: "Sam's log", values }, () => appends.length);
      expect(added.data).toEqual({ fileId: 'sheet1', updatedRange: 'Log!A2:C2', updatedCells: 3 });
      const call = appends[1]!;
      expect(decodeURIComponent(call.url.pathname)).toBe("/v4/spreadsheets/sheet1/values/'Sam''s log'!A1:append");
      expect(Object.fromEntries(call.url.searchParams)).toEqual({ valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
      expect(call.body).toEqual({ values: [values] });
    } finally { await bundle.close(); }
  });
});

describe('Gmail send', () => {
  it('asks for the send permission only when chosen and sends the approved message', async () => {
    let granted = METADATA;
    const sent: string[] = [];
    const bundle = await createTestServer({
      envOverrides: { GMAIL_CLIENT_ID: 'gmail-client', GMAIL_CLIENT_SECRET: 'gmail-secret' },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'gmail-access', refresh_token: 'gmail-refresh', expires_in: 3600, scope: granted });
        if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'owner@example.test' });
        expect(url.pathname).toBe('/gmail/v1/users/me/messages/send');
        sent.push(Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, 'base64url').toString('utf8'));
        return Response.json({ id: 'message-1' });
      },
    });
    try {
      const owner = await account(bundle, 'gmail@example.test');
      const { request, run, approved } = client(bundle, owner);
      const connect = async (includeWriteScopes: boolean) => {
        const start = await (await request('/api/oauth/gmail/start', 'POST', { includeWriteScopes })).json() as { authorizeUrl: string };
        const url = new URL(start.authorizeUrl);
        await request('/api/oauth/gmail/callback?code=code&state=' + encodeURIComponent(url.searchParams.get('state')!));
        const [row] = await bundle.dbHandle.db.select().from(providerConnections).where(eq(providerConnections.userId, owner.userId));
        return { asked: url.searchParams.get('scope'), saved: row!.scopes };
      };
      const message = { to: 'sam@example.test', subject: 'Déploiement terminé ✅', body: 'Line one\nLine two' };

      expect(await connect(false)).toEqual({ asked: METADATA, saved: [METADATA] });
      await expect(run('gmail_send_email', message)).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE' });

      granted = METADATA + ' ' + GMAIL_SEND_SCOPE;
      expect(await connect(true)).toEqual({ asked: granted, saved: [METADATA, GMAIL_SEND_SCOPE] });
      await expect(run('gmail_send_email', { ...message, subject: 'Hi\r\nBcc: other@example.test' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      await expect(run('gmail_send_email', { ...message, to: 'sam@example.test, other@example.test' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect((await approved('gmail_send_email', message, () => sent.length)).data).toEqual({ messageId: 'message-1' });

      const [head, content] = sent[0]!.split('\r\n\r\n');
      expect(head).toContain('To: sam@example.test\r\nSubject: =?UTF-8?B?');
      expect(head).not.toMatch(/Bcc|Cc:/);
      const subject = [...head!.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map(match => Buffer.from(match[1]!, 'base64').toString('utf8')).join('');
      expect(subject).toBe(message.subject);
      expect(Buffer.from(content!, 'base64').toString('utf8')).toBe('Line one\r\nLine two');
    } finally { await bundle.close(); }
  });

  it('keeps the send permission when a refresh names no scopes', async () => {
    const adapter = createDefaultProviderRegistry().getProvider('gmail')!;
    const env = { GMAIL_CLIENT_ID: 'client', GMAIL_CLIENT_SECRET: 'secret' };
    const refreshed = await adapter.refreshToken!('refresh', async () => Response.json({ access_token: 'abc', expires_in: 3600 }), env);
    expect(refreshed.scopes).toEqual([]); // the token manager keeps the saved list
  });
});
