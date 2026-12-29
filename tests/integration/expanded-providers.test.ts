import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { providerConnections } from '@actionbridge/db';
import { createDefaultProviderRegistry, DRIVE_FILE_SCOPE } from '@actionbridge/providers';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Expanded integration catalog', () => {
  it('registers 29 providers and 211 actions with immutable shared schema metadata', () => {
    const registry = createDefaultProviderRegistry();
    expect(registry.listProviders()).toHaveLength(29);
    expect(registry.listCatalog()).toHaveLength(211);
    for (const [provider, count] of [['discord', 9], ['todoist', 10], ['google-drive', 15]] as const) {
      const tools = registry.listCatalog(provider);
      expect(tools).toHaveLength(count);
      expect(tools.every(tool => tool.actionType === 'read' || tool.requiresApprovalByDefault)).toBe(true);
      expect(tools.every(tool => tool.actionType !== 'destructive')).toBe(true);
      expect(registry.listCatalog(provider)[0]).toBe(tools[0]);
      expect(Object.isFrozen(tools[0]!.inputJsonSchema)).toBe(true);
    }
  });

  it('verifies credentials, restricts scope, isolates tenant connection state and gates provider writes', async () => {
    const guildId = '123456789012345678', channelId = '123456789012345679', dmId = '123456789012345680';
    const discordToken = 'test-discord-bot-token', todoistToken = 'test-todoist-personal-token', driveToken = 'test-drive-access-token';
    const writes: string[] = [];
    const json = (value: unknown) => Response.json(value);
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const method = init?.method ?? 'GET';
      expect(init?.redirect).toBe('error');
      if (url.hostname === 'discord.com') {
        if (url.pathname.endsWith('/users/@me')) return json({id:guildId,username:'Notify Bot',bot:headers.get('Authorization') === 'Bot '+discordToken});
        expect(headers.get('Authorization')).toBe('Bot '+discordToken);
        if (url.pathname.endsWith('/users/@me/guilds')) return json([{id:guildId,name:'Test server'}]);
        if (url.pathname.endsWith('/guilds/'+guildId+'/channels')) return json([{id:channelId,name:'updates',type:0},{id:dmId,name:'voice',type:2}]);
        if (url.pathname.endsWith('/channels/'+channelId)) return json({id:channelId,guild_id:guildId,name:'updates',type:0});
        if (url.pathname.endsWith('/channels/'+dmId)) return json({id:dmId,type:1});
        if (url.pathname.endsWith('/channels/'+channelId+'/messages')) {
          expect(method).toBe('POST');
          expect(JSON.parse(String(init?.body))).toEqual({content:'Hello @everyone',allowed_mentions:{parse:[],replied_user:false}});
          writes.push('discord'); return json({id:guildId,channel_id:channelId});
        }
      }
      if (url.hostname === 'api.todoist.com') {
        expect(headers.get('Authorization')).toBe('Bearer '+todoistToken);
        if (url.pathname.endsWith('/sync')) {
          expect(new URLSearchParams(String(init?.body)).get('resource_types')).toBe('["user"]');
          return json({user:{id:'owner-1',full_name:'Test User'}});
        }
        if (url.pathname.endsWith('/projects')) return json({results:[{id:'p1',name:'Work'}],next_cursor:'cursor'});
        if (url.pathname.endsWith('/tasks') && method === 'GET') {
          expect(url.searchParams.get('project_id')).toBe('p1');
          return json({results:[{id:'t1',content:'Review release'}],next_cursor:null});
        }
        if (url.pathname.endsWith('/tasks') && method === 'POST') {
          expect(JSON.parse(String(init?.body))).toMatchObject({content:'Ship release',project_id:'p1'});
          writes.push('todoist'); return json({id:'t2',content:'Ship release'});
        }
        if (url.pathname.endsWith('/tasks/t1')) return json({id:'t1',content:'Review release'});
        if (url.pathname.endsWith('/tasks/t2/close')) { writes.push('complete'); return new Response(null,{status:204}); }
      }
      if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get('client_id')).toBe('drive-client');
        expect(body.get('code_verifier')).toBeTruthy();
        return json({access_token:driveToken,refresh_token:'drive-refresh',expires_in:3600,scope:DRIVE_FILE_SCOPE});
      }
      if (url.hostname === 'www.googleapis.com') {
        expect(headers.get('Authorization')).toBe('Bearer '+driveToken);
        if (url.pathname.endsWith('/about')) return json({user:{permissionId:'drive-owner',displayName:'Drive User'}});
        if (url.pathname.endsWith('/files') && method === 'GET') {
          expect(url.searchParams.get('q')).toContain("name contains 'O\\'Brien'");
          return json({files:[{id:'f1',name:"O'Brien"}],nextPageToken:'page2'});
        }
        if (url.pathname.includes('/upload/drive/v3/files')) {
          expect(headers.get('Content-Type')).toMatch(/^multipart\/related; boundary=/);
          expect(String(init?.body)).toContain('Hello from ActionBridge');
          writes.push('drive-text'); return json({id:'f2',name:'notes.txt'});
        }
        if (url.pathname.endsWith('/files') && method === 'POST') {
          expect(JSON.parse(String(init?.body))).toMatchObject({name:'Project',mimeType:'application/vnd.google-apps.folder'});
          writes.push('drive-folder'); return json({id:'f3',name:'Project'});
        }
        if (url.pathname.endsWith('/files/f1') && method === 'GET') return json({id:'f1',name:"O'Brien"});
        if (url.pathname.endsWith('/files/f2') && method === 'PATCH') {
          expect(JSON.parse(String(init?.body))).toEqual({name:'renamed.txt'});
          writes.push('drive-rename'); return json({id:'f2',name:'renamed.txt'});
        }
      }
      throw Error('Unexpected upstream request: '+url.pathname+' '+method);
    };
    const bundle = await createTestServer({fetchImpl:mockFetch,envOverrides:{GOOGLE_DRIVE_CLIENT_ID:'drive-client',GOOGLE_DRIVE_CLIENT_SECRET:'drive-secret'}});
    try {
      const owner = await registerTestUser(bundle.baseUrl,{email:'expanded@example.test',name:'Expanded Owner',password:'StrongPassword123!'});
      const other = await registerTestUser(bundle.baseUrl,{email:'expanded-other@example.test',name:'Other Owner',password:'StrongPassword123!'});
      const request = (path:string, method='GET', body?:unknown, user=owner) => fetch(bundle.baseUrl+path,{method,headers:{Cookie:user.cookie,'X-CSRF-Token':user.csrfToken,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual'});
      expect((await request('/api/integrations/discord/connect-token','POST',{authMethod:'bot_token',token:'not-a-bot-token'})).status).toBe(403);
      expect((await request('/api/integrations/discord/connect-token','POST',{authMethod:'bot_token',token:discordToken})).status).toBe(200);
      expect((await request('/api/integrations/todoist/connect-token','POST',{authMethod:'pat',token:todoistToken})).status).toBe(200);
      expect((await request('/api/oauth/google-drive/start','POST',{extraScopes:['https://www.googleapis.com/auth/drive']})).status).toBe(403);
      const start=await request('/api/oauth/google-drive/start','POST',{});
      expect(start.status).toBe(200);
      const authorize = new URL((await start.json() as {authorizeUrl:string}).authorizeUrl);
      expect(authorize.searchParams.get('scope')).toBe(DRIVE_FILE_SCOPE);
      expect(authorize.searchParams.get('include_granted_scopes')).toBe('false');
      expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
      const cb=await request('/api/oauth/google-drive/callback?code=test-code&state='+encodeURIComponent(authorize.searchParams.get('state')!));
      expect(cb.headers.get('location')).toContain('connected=google-drive');
      const response=await request('/api/integrations');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const responseText=await response.text();
      for(const token of [discordToken,todoistToken,driveToken,'drive-refresh','encryptedAccessToken']) expect(responseText).not.toContain(token);
      const integrations=JSON.parse(responseText).integrations;
      expect(integrations).toHaveLength(29);
      expect(integrations.filter((item:any)=>item.connection.status==='connected')).toHaveLength(3);
      const otherData=await (await request('/api/integrations','GET',undefined,other)).json() as {integrations:{connection:{status:string}}[]};
      expect(otherData.integrations.every(item=>item.connection.status!=='connected')).toBe(true);
      const rows=await bundle.dbHandle.db.select().from(providerConnections).where(eq(providerConnections.userId,owner.userId));
      expect(rows).toHaveLength(3);
      for(const row of rows) expect([discordToken,todoistToken,driveToken]).not.toContain(row.encryptedAccessToken);
      const execute = (toolName:string, arguments_:Record<string,unknown>)=>bundle.server.ctx.toolEngine.executeTool({userId:owner.userId,toolName,rawArguments:arguments_,source:'explorer'});
      expect((await execute('discord_list_servers',{})).data).toMatchObject({servers:[{id:guildId}]});
      expect((await execute('discord_list_channels',{guildId})).data).toMatchObject({channels:[{id:channelId}]});
      expect((await execute('discord_get_channel',{channelId})).data).toMatchObject({channel:{id:channelId}});
      await expect(execute('discord_get_channel',{channelId:dmId})).rejects.toMatchObject({code:'FORBIDDEN'});
      expect((await execute('todoist_list_projects',{})).data).toMatchObject({next_cursor:'cursor'});
      expect((await execute('todoist_list_tasks',{projectId:'p1'})).data).toMatchObject({results:[{id:'t1'}]});
      expect((await execute('todoist_get_task',{taskId:'t1'})).data).toMatchObject({task:{id:'t1'}});
      expect((await execute('drive_get_file',{fileId:'f1'})).data).toMatchObject({file:{id:'f1'}});
      expect((await execute('drive_list_files',{nameContains:"O'Brien"})).data).toMatchObject({nextPageToken:'page2'});
      const approved = async (toolName:string, args:Record<string,unknown>) => {
        const before=writes.length;
        let approvalId='';
        try { await execute(toolName,args); } catch(error) {
          expect(error).toMatchObject({code:'APPROVAL_REQUIRED'});
          approvalId=(error as {metadata:{approvalId:string}}).metadata.approvalId;
        }
        expect(approvalId).toBeTruthy();
        expect(writes).toHaveLength(before);
        expect((await request('/api/approvals/'+approvalId+'/approve','POST',{},other)).status).toBe(404);
        expect((await request('/api/approvals/'+approvalId+'/approve','POST',{})).status).toBe(200);
        const result = await execute(toolName,{...args,_approvalId:approvalId});
        await expect(execute(toolName,{...args,_approvalId:approvalId})).rejects.toMatchObject({code:'APPROVAL_INVALID'});
        return result;
      };
      await approved('discord_send_message',{channelId,content:'Hello @everyone'});
      await approved('todoist_create_task',{content:'Ship release',projectId:'p1'});
      await approved('todoist_complete_task',{taskId:'t2'});
      await approved('drive_create_folder',{name:'Project'});
      await approved('drive_create_text_file',{name:'notes.txt',content:'Hello from ActionBridge'});
      await approved('drive_rename_file',{fileId:'f2',name:'renamed.txt'});
      expect(writes).toEqual(['discord','todoist','complete','drive-folder','drive-text','drive-rename']);
    } finally { await bundle.close(); }
  });
});
