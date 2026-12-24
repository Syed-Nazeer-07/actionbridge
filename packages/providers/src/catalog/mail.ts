import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';
import { defineTool, type DecryptedCredentials, type ProviderAdapter } from '../core/types.js';

export function mailAdapter(id:'gmail'|'outlook'):ProviderAdapter {
  const google = id === 'gmail';
  const displayName = google ? 'Gmail' : 'Outlook';
  const scope = google ? 'https://www.googleapis.com/auth/gmail.metadata' : 'Mail.ReadBasic';
  const scopes = google ? [scope] : ['User.Read', scope];
  const ms = 'https://login.microsoftonline.com/common/oauth2/v2.0';
  const base = google ? 'https://gmail.googleapis.com/gmail/v1/users/me' : 'https://graph.microsoft.com/v1.0/me';
  const prefix = id.toUpperCase();
  const keys = [prefix+'_CLIENT_ID',prefix+'_CLIENT_SECRET'];
  const config = (env:NodeJS.ProcessEnv) => {
    const client_id=env[prefix+'_CLIENT_ID'],client_secret=env[prefix+'_CLIENT_SECRET'];
    if(!client_id || !client_secret) throw new ProviderError({provider:id,code:'CONFIG_ERROR',statusCode:400,safeMessage:'Configure '+displayName+' OAuth.'});
    return {client_id,client_secret};
  };
  const exchange = async (body:Record<string,string>, fetchImpl=globalThis.fetch, env=process.env) => {
    const response = await requestProviderJson({provider:id,method:'POST',url:google?'https://oauth2.googleapis.com/token':ms+'/token',
      headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...config(env),...body}),redirect:'error',fetchImpl,maxRetries:0});
    const t=validatedResponse(z.object({access_token:z.string().min(1),refresh_token:z.string().optional(),
      scope:z.string().optional(),expires_in:z.number().positive()}).safeParse(response.data),id);
    const granted=t.scope?.split(/\s+/).map(s=>s.replace('https://graph.microsoft.com/',''))??scopes;
    if (!scopes.every(s=>granted.includes(s)) || granted.some(s=>!scopes.includes(s) && !['offline_access','openid','profile','email'].includes(s)))
      throw new ProviderError({provider:id,code:'FORBIDDEN_SCOPE',statusCode:403,safeMessage:'Unexpected mailbox permissions. Reconnect with the requested scopes.'});
    return {accessToken:t.access_token,refreshToken:t.refresh_token,scopes,expiresAt:new Date(Date.now()+t.expires_in*1000)};
  };
  const read=async (path:string,creds:DecryptedCredentials,fetchImpl=globalThis.fetch)=>
    (await requestProviderJson({provider:id,url:base+path,headers:{Authorization:'Bearer '+creds.accessToken},fetchImpl,redirect:'error'})).data;
  const validateCredentials=async(creds:DecryptedCredentials,fetchImpl=globalThis.fetch)=>{
    const data=await read(google?'/profile':'?$select=id,displayName',creds,fetchImpl);
    const account=google ? validatedResponse(z.object({emailAddress:z.string().min(1)}).safeParse(data),id).emailAddress :
      validatedResponse(z.object({id:z.string().min(1)}).safeParse(data),id).id;
    return {externalAccountId:account,externalAccountName:google?account:displayName,scopes};
  };
  const title=google?'List Gmail labels':'List Outlook folders';
  return {
    id,displayName,supportsWebhooks:false,description:title+' without downloading message bodies.',
    docsUrl:google?'https://developers.google.com/workspace/gmail/api':'https://learn.microsoft.com/graph/api/user-list-mailfolders',
    getOAuthConfigStatus(env=process.env){
      const missingEnvVars=keys.filter(k=>!env[k]);
      return {oauthConfigured:!missingEnvVars.length,missingEnvVars,defaultScopes:scopes,optionalWriteScopes:[],
        supportedAuthMethods:[{method:'oauth2',label:displayName+' OAuth',description:'Read mailbox metadata only.',recommended:true}]};
    },
    buildAuthorizeUrl(input,env=process.env){
      const url=new URL(google?'https://accounts.google.com/o/oauth2/v2/auth':ms+'/authorize');
      const params=new URLSearchParams({client_id:config(env).client_id,redirect_uri:input.redirectUri,response_type:'code',
        state:input.state,code_challenge:input.codeChallenge,code_challenge_method:'S256',scope:google?scope:scopes.join(' ')+' offline_access'});
      if(google){params.set('access_type','offline');params.set('prompt','consent');params.set('include_granted_scopes','false');}
      url.search=params.toString();return url.toString();
    },
    exchangeCode:(input,f,e)=>exchange({grant_type:'authorization_code',code:input.code,redirect_uri:input.redirectUri,code_verifier:input.codeVerifier},f,e),
    refreshToken:(token,f,e)=>exchange({grant_type:'refresh_token',refresh_token:token},f,e),
    validateCredentials,checkHealth:(c,f)=>verifiedHealth(()=>validateCredentials(c,f),displayName),
    getTools:()=>[defineTool({provider:id,name:google?'gmail_list_labels':'outlook_list_folders',title,description:title+' (first 50).',
      actionType:'read',requiredScopes:scopes,requiresApprovalByDefault:false,idempotent:true,inputSchema:z.object({}).strict(),summarizeAction:()=>title,
      execute:async(_,ctx)=>{
        const data=await read(google?'/labels':'/mailFolders?$select=id,displayName&$top=50',ctx.credentials,ctx.fetchImpl);
        const items=google?validatedResponse(z.object({labels:z.array(z.object({id:z.string(),name:z.string()}))}).safeParse(data),id).labels:
          validatedResponse(z.object({value:z.array(z.object({id:z.string(),displayName:z.string()}))}).safeParse(data),id).value;
        return {items:items.slice(0,50)};
      }})],
  };
}
