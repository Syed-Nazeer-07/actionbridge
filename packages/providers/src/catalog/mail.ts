import { z } from 'zod';
import { ProviderError } from '@actionbridge/shared';
import { requestProviderJson } from '../core/http-client.js';
import { validatedResponse, verifiedHealth } from '../core/verified-health.js';
import { defineTool, type DecryptedCredentials, type ProviderAdapter } from '../core/types.js';

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

/** RFC 2047 encoded words, so a subject cannot read differently from what was approved. */
function headerText(value:string) {
  if (/^[\x20-\x7e]*$/.test(value) && !value.includes('=?')) return value;
  const words:string[] = [];
  let part = '';
  for (const char of value) {
    if (Buffer.byteLength(part+char) > 45) { words.push(part); part = ''; }
    part += char;
  }
  words.push(part);
  return words.map(word=>'=?UTF-8?B?'+Buffer.from(word).toString('base64')+'?=').join('\r\n ');
}

function plainTextMail(to:string, subject:string, body:string) {
  const content = Buffer.from(body.replace(/\r?\n/g,'\r\n')).toString('base64').replace(/.{1,76}/g,'$&\r\n');
  return ['To: '+to,'Subject: '+headerText(subject),'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64','',content].join('\r\n');
}

export function mailAdapter(id:'gmail'|'outlook'):ProviderAdapter {
  const google = id === 'gmail';
  const displayName = google ? 'Gmail' : 'Outlook';
  const scope = google ? 'https://www.googleapis.com/auth/gmail.metadata' : 'Mail.ReadBasic';
  const scopes = google ? [scope] : ['User.Read', scope];
  const optional = google ? [GMAIL_SEND_SCOPE] : [];
  const withOptional = (granted:string[]) => [...scopes, ...optional.filter(s=>granted.includes(s))];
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
    if (!scopes.every(s=>granted.includes(s)) || granted.some(s=>![...scopes,...optional,'offline_access','openid','profile','email'].includes(s)))
      throw new ProviderError({provider:id,code:'FORBIDDEN_SCOPE',statusCode:403,safeMessage:'Unexpected mailbox permissions. Reconnect with the requested scopes.'});
    // A refresh that names no scopes leaves the saved ones as they were.
    const kept=t.scope===undefined && body.grant_type==='refresh_token' ? [] : withOptional(granted);
    return {accessToken:t.access_token,refreshToken:t.refresh_token,scopes:kept,expiresAt:new Date(Date.now()+t.expires_in*1000)};
  };
  const read=async (path:string,creds:DecryptedCredentials,fetchImpl=globalThis.fetch)=>
    (await requestProviderJson({provider:id,url:base+path,headers:{Authorization:'Bearer '+creds.accessToken},fetchImpl,redirect:'error'})).data;
  const validateCredentials=async(creds:DecryptedCredentials,fetchImpl=globalThis.fetch)=>{
    const data=await read(google?'/profile':'?$select=id,displayName',creds,fetchImpl);
    const account=google ? validatedResponse(z.object({emailAddress:z.string().min(1)}).safeParse(data),id).emailAddress :
      validatedResponse(z.object({id:z.string().min(1)}).safeParse(data),id).id;
    return {externalAccountId:account,externalAccountName:google?account:displayName,scopes:withOptional(creds.scopes)};
  };
  const title=google?'List Gmail labels':'List Outlook folders';
  return {
    id,displayName,supportsWebhooks:false,description:google?'List labels, and send plain text email if you allow it. Never reads message bodies.':title+' without downloading message bodies.',
    docsUrl:google?'https://developers.google.com/workspace/gmail/api':'https://learn.microsoft.com/graph/api/user-list-mailfolders',
    getOAuthConfigStatus(env=process.env){
      const missingEnvVars=keys.filter(k=>!env[k]);
      return {oauthConfigured:!missingEnvVars.length,missingEnvVars,defaultScopes:scopes,optionalWriteScopes:optional,
        supportedAuthMethods:[{method:'oauth2',label:displayName+' OAuth',description:google?'Reads mailbox metadata. Sending is a separate permission you can add.':'Read mailbox metadata only.',recommended:true}]};
    },
    buildAuthorizeUrl(input,env=process.env){
      const url=new URL(google?'https://accounts.google.com/o/oauth2/v2/auth':ms+'/authorize');
      const params=new URLSearchParams({client_id:config(env).client_id,redirect_uri:input.redirectUri,response_type:'code',
        state:input.state,code_challenge:input.codeChallenge,code_challenge_method:'S256',scope:google?withOptional(input.scopes).join(' '):scopes.join(' ')+' offline_access'});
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
      }}),
      ...(google?[defineTool({provider:id,name:'gmail_send_email',title:'Send email with Gmail',description:'Send a plain text email from the connected address to one recipient.',
        actionType:'write',requiredScopes:[GMAIL_SEND_SCOPE],requiresApprovalByDefault:true,idempotent:false,
        inputSchema:z.object({to:z.email().max(254).describe('One email address'),
          subject:z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/,'Subject must be a single line.'),
          body:z.string().min(1).max(20000)}).strict(),
        summarizeAction:input=>'Email '+input.to+': '+input.subject,
        execute:async(input,ctx)=>{
          const response=await requestProviderJson({provider:id,method:'POST',url:base+'/messages/send',headers:{Authorization:'Bearer '+ctx.credentials.accessToken},
            body:{raw:Buffer.from(plainTextMail(input.to,input.subject,input.body)).toString('base64url')},fetchImpl:ctx.fetchImpl,redirect:'error',maxRetries:0});
          return {messageId:validatedResponse(z.object({id:z.string().min(1)}).safeParse(response.data),id).id};
        }})]:[])],
  };
}
