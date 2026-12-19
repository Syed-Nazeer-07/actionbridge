import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { defineTool, type ProviderAdapter, type DecryptedCredentials, type ConnectionProfile, type ProviderOAuthConfigStatus, type ToolExecutionContext } from '../core/types.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';

const BASE = 'https://discord.com/api/v10';
export const DISCORD_BOT_SCOPE = 'discord:verified_bot';
const id = z.string().regex(/^\d{16,22}$/);
const channel = z.object({ id, name: z.string().optional(), type: z.number().int(), guild_id: id.optional(), parent_id: id.nullish() });
const guild = z.object({ id, name: z.string() });
const user = z.object({ id, username: z.string(), bot: z.boolean().optional() });
const message = z.object({ id, channel_id: id, content: z.string().optional(), timestamp: z.string().optional() });
function headers(token: string) { return { Authorization: 'Bot ' + token, 'User-Agent': 'DiscordBot (https://github.com/Syed-Nazeer-07/actionbridge, 1.0)' }; }
async function read<T>(path: string, schema: z.ZodType<T>, creds: DecryptedCredentials, fetchImpl: typeof fetch) {
  const res = await requestProviderJson({ provider: 'discord', url: BASE + path, headers: headers(creds.accessToken), fetchImpl, redirect: 'error' });
  return validatedResponse(schema.safeParse(res.data), 'discord');
}
async function assertGuildTextChannel(channelId: string, ctx: ToolExecutionContext) {
  const target = await read('/channels/' + channelId, channel, ctx.credentials, ctx.fetchImpl);
  if (!target.guild_id || target.type !== 0) throw new ProviderError({ provider:'discord', code:'FORBIDDEN', statusCode:403, safeMessage:'Only a server text channel is supported. Direct messages and other channel types are blocked.' });
  return target;
}

export class DiscordAdapter implements ProviderAdapter {
  readonly id = 'discord' as const;
  readonly displayName = 'Discord';
  readonly description = 'Explore your bot’s servers and text channels, then send approved, mention-suppressed notifications.';
  readonly docsUrl = 'https://discord.com/developers/docs/intro';
  readonly supportsWebhooks = false;
  getOAuthConfigStatus(): ProviderOAuthConfigStatus {
    return { oauthConfigured:false, missingEnvVars:[], supportedAuthMethods:[{ method:'bot_token', label:'Discord bot token', description:'Create your own bot in the Discord Developer Portal, grant minimum permissions, and install it in an authorized server. Never use a user account token.', recommended:true }], defaultScopes:[], optionalWriteScopes:[] };
  }
  async validateCredentials(credentials: DecryptedCredentials, fetchImpl: typeof fetch = globalThis.fetch): Promise<ConnectionProfile> {
    if (credentials.authMethod !== 'bot_token') throw new ProviderError({ provider:this.id, code:'FORBIDDEN', statusCode:403, safeMessage:'Discord requires a bot token.' });
    const bot = await read('/users/@me', user, credentials, fetchImpl);
    if (bot.bot !== true) throw new ProviderError({ provider:this.id, code:'FORBIDDEN', statusCode:403, safeMessage:'Discord user accounts are not supported. Connect an authorized bot.' });
    return { externalAccountId:bot.id, externalAccountName:bot.username, scopes:[DISCORD_BOT_SCOPE] };
  }
  checkHealth(credentials: DecryptedCredentials, fetchImpl: typeof fetch = globalThis.fetch) {
    return verifiedHealth(() => this.validateCredentials(credentials, fetchImpl), this.displayName);
  }
  getTools() {
    const common = { provider:this.id, requiredScopes:[DISCORD_BOT_SCOPE] };
    return [
      defineTool({ ...common, name:'discord_list_servers', title:'List Discord servers', description:'List servers that the connected bot belongs to. Results are paginated.', actionType:'read', requiresApprovalByDefault:false, idempotent:true,
        inputSchema:z.object({ limit:z.number().int().min(1).max(100).default(50), after:id.optional() }).strict(), summarizeAction:()=> 'List bot servers',
        execute:async (input,ctx) => {
          const q = new URLSearchParams({ limit:String(input.limit) }); if(input.after) q.set('after',input.after);
          const servers = await read('/users/@me/guilds?' + q, z.array(guild), ctx.credentials, ctx.fetchImpl);
          return { servers, nextAfter:servers.length === input.limit ? servers.at(-1)?.id ?? null : null };
        }}),
      defineTool({ ...common, name:'discord_list_channels', title:'List Discord text channels', description:'List server text channels returned by Discord. Channel permissions still apply.', actionType:'read', requiresApprovalByDefault:false, idempotent:true,
        inputSchema:z.object({ guildId:id }).strict(), summarizeAction:input=>'List text channels in server ' + input.guildId,
        execute:async(input,ctx)=> {
          const channels = await read('/guilds/' + input.guildId + '/channels', z.array(channel), ctx.credentials, ctx.fetchImpl);
          return { channels:channels.filter(c=>c.type===0).map(c=>({id:c.id,name:c.name,parentId:c.parent_id ?? null})) };
        }}),
      defineTool({ ...common, name:'discord_get_channel', title:'Get Discord text channel', description:'Inspect an accessible server text channel by ID. DMs are not supported.', actionType:'read', requiresApprovalByDefault:false, idempotent:true,
        inputSchema:z.object({ channelId:id }).strict(), summarizeAction:input=>'Inspect Discord channel ' + input.channelId,
        execute:async(input,ctx)=> ({ channel:await assertGuildTextChannel(input.channelId,ctx) }) }),
      defineTool({ ...common, name:'discord_send_message', title:'Send Discord message', description:'Send one message to an authorized server text channel. All mentions are suppressed. No DMs or bulk messages.', actionType:'write', requiresApprovalByDefault:true, idempotent:false,
        inputSchema:z.object({ channelId:id, content:z.string().trim().min(1).max(2000) }).strict(), summarizeAction:input=>'Send message to Discord channel ' + input.channelId + ': ' + input.content.slice(0,140),
        execute:async(input,ctx)=>{
          await assertGuildTextChannel(input.channelId,ctx);
          const res=await requestProviderJson({ provider:'discord', url:BASE+'/channels/'+input.channelId+'/messages', method:'POST', headers:headers(ctx.credentials.accessToken), body:{content:input.content,allowed_mentions:{parse:[],replied_user:false}}, fetchImpl:ctx.fetchImpl, redirect:'error', maxRetries:0 });
          return { message:validatedResponse(message.safeParse(res.data),'discord') };
        }})
    ];
  }
}
