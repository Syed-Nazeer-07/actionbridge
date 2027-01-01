import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { googleSigninStates, mcpEndpoints, toolPolicies, users } from '@actionbridge/db';
import { AppError, PROVIDER_IDS, computeCodeChallengeS256, decryptSecret, encryptSecret, generateCodeVerifier, generateRandomToken, hashToken } from '@actionbridge/shared';
import { z } from 'zod';
import { createUserSession, setAuthCookies } from '../auth.js';
import type { ApiContext } from '../context.js';

const COOKIE = 'ab_google_flow';
const AAD = 'actionbridge:google-signin:v1';
const routes = new Set(['/overview','/integrations','/mcp','/explorer','/approvals','/workflows','/activity','/settings','/oauth/consent']);
const callbackPath = '/api/auth/google/callback';
const inputSchema = z.object({ next: z.string().max(4096).optional(), mode: z.enum(['signin','signup']).optional() });
const envelopeSchema = z.object({ nonce:z.string(), verifier:z.string(), next:z.string(), mode:z.enum(['signin','signup']) });
const claimsSchema = z.object({
  iss: z.enum(['https://accounts.google.com','accounts.google.com']),
  aud: z.string(), azp: z.string().optional(), sub:z.string().min(1).max(255),
  exp:z.number().int(), iat:z.number().int(), nonce:z.string(),
  email:z.string().email().max(255), email_verified:z.literal(true),
  name:z.string().max(250).optional(),
});
const jwksSchema = z.object({keys:z.array(z.object({kid:z.string(),kty:z.literal('RSA'),n:z.string(),e:z.string(),alg:z.string().optional(),use:z.string().optional()}))});

function destination(value?:string) {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020]/.test(value)) return '/overview';
  try { const url=new URL(value,'https://actionbridge.invalid'); return url.origin==='https://actionbridge.invalid' && routes.has(url.pathname) ? url.pathname+url.search+url.hash : '/overview'; } catch { return '/overview'; }
}

function config(ctx:ApiContext) {
  const id=ctx.env.GOOGLE_SIGNIN_CLIENT_ID?.trim();
  const secret=ctx.env.GOOGLE_SIGNIN_CLIENT_SECRET?.trim();
  const redirect=ctx.env.GOOGLE_SIGNIN_REDIRECT_URI?.trim();
  if (!id || !secret || !redirect) return null;
  try {
    const url=new URL(redirect);
    if (url.pathname!==callbackPath || url.search || url.hash || url.username || url.password) return null;
    if (url.protocol!=='https:' && !(ctx.env.NODE_ENV!=='production' && url.protocol==='http:' && ['localhost','127.0.0.1'].includes(url.hostname))) return null;
    return {id,secret,redirect:url.toString(),origin:url.origin,secure:url.protocol==='https:'};
  } catch { return null; }
}

async function identity(ctx:ApiContext, token:string, clientId:string, nonce:string) {
  if (token.length>16384) throw Error('Invalid identity token');
  const parts=token.split('.');
  if(parts.length!==3 || parts.some(part=>!/^[A-Za-z0-9_-]+$/.test(part))) throw Error('Invalid identity token');
  const header=z.object({alg:z.literal('RS256'),kid:z.string().min(1).max(200)}).parse(JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8')));
  const response=await ctx.fetchImpl('https://www.googleapis.com/oauth2/v3/certs',{redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok) throw Error('Google signing keys unavailable');
  const keys=jwksSchema.parse(await response.json()).keys;
  const jwk=keys.find(key=>key.kid===header.kid && (!key.alg || key.alg==='RS256') && (!key.use || key.use==='sig'));
  if(!jwk) throw Error('Unknown signing key');
  const key=createPublicKey({key:{kty:'RSA',n:jwk.n,e:jwk.e},format:'jwk'});
  if(!verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),key,Buffer.from(parts[2]!, 'base64url'))) throw Error('Invalid signature');
  const claims=claimsSchema.parse(JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')));
  const now=Math.floor(Date.now()/1000);
  if(claims.aud!==clientId || (claims.azp && claims.azp!==clientId) || claims.nonce!==nonce || claims.exp<=now || claims.iat>now+60 || claims.iat<now-600) throw Error('Invalid identity claims');
  return claims;
}

export async function registerGoogleSigninRoutes(app:FastifyInstance,ctx:ApiContext) {
  app.get('/api/auth/google/status',async (_request,reply)=>{
    reply.header('Cache-Control','no-store');
    const cfg=config(ctx);
    return {enabled:!!cfg,origin:cfg?.origin??null};
  });
  app.post('/api/auth/google/start',{config:{rateLimit:{max:15,timeWindow:'1 minute'}}},async(request,reply)=>{
    const cfg=config(ctx);
    if(!cfg) throw new AppError({code:'CONFIG_ERROR',statusCode:503,safeMessage:'Google sign-in is not configured.'});
    if(request.headers.origin!==cfg.origin) throw new AppError({code:'CSRF_INVALID',statusCode:403,safeMessage:'Open the configured ActionBridge address to continue with Google.'});
    const input=inputSchema.parse(request.body??{});
    const state=generateRandomToken(), browser=generateRandomToken(), nonce=generateRandomToken(), verifier=generateCodeVerifier();
    const envelope=encryptSecret(JSON.stringify({nonce,verifier,next:destination(input.next),mode:input.mode??'signin'}),AAD,ctx.keyring).ciphertext;
    await ctx.db.delete(googleSigninStates).where(lt(googleSigninStates.expiresAt,new Date()));
    await ctx.db.insert(googleSigninStates).values({stateHash:hashToken(state),browserHash:hashToken(browser),envelope,expiresAt:new Date(Date.now()+600000)});
    reply.setCookie(COOKIE,browser,{httpOnly:true,sameSite:'lax',secure:cfg.secure,path:'/api/auth/google',maxAge:600});
    reply.header('Cache-Control','no-store');
    const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search=new URLSearchParams({client_id:cfg.id,redirect_uri:cfg.redirect,response_type:'code',scope:'openid email profile',state,nonce,code_challenge:computeCodeChallengeS256(verifier),code_challenge_method:'S256',prompt:'select_account'}).toString();
    return {authorizeUrl:url.toString()};
  });
  app.get('/api/auth/google/callback',{config:{rateLimit:{max:30,timeWindow:'1 minute'}}},async(request,reply)=>{
    const cfg=config(ctx);
    if(!cfg) return reply.code(503).send({error:{message:'Google sign-in is not configured.'}});
    reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer');
    reply.clearCookie(COOKIE,{path:'/api/auth/google',httpOnly:true,sameSite:'lax',secure:cfg.secure});
    let mode='signin', next='/overview';
    const failure=(code:string)=>reply.redirect(cfg.origin+'/auth?'+new URLSearchParams({mode,next,google_error:code}).toString());
    try {
      const q=z.object({state:z.string().max(128),code:z.string().max(4096).optional(),error:z.string().max(200).optional()}).parse(request.query);
      const browser=request.cookies[COOKIE];
      if(!browser) return failure('expired');
      const [flow]=await ctx.db.delete(googleSigninStates).where(and(eq(googleSigninStates.stateHash,hashToken(q.state)),eq(googleSigninStates.browserHash,hashToken(browser)),gt(googleSigninStates.expiresAt,new Date()))).returning({envelope:googleSigninStates.envelope});
      if(!flow) return failure('expired');
      const saved=envelopeSchema.parse(JSON.parse(decryptSecret(flow.envelope,AAD,ctx.keyring)));
      mode=saved.mode;next=destination(saved.next);
      if(q.error || !q.code) return failure('cancelled');
      const tokenRes=await ctx.fetchImpl('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:cfg.id,client_secret:cfg.secret,code:q.code,code_verifier:saved.verifier,redirect_uri:cfg.redirect,grant_type:'authorization_code'}),redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!tokenRes.ok) return failure('failed');
      const token=z.object({id_token:z.string().max(16384)}).parse(await tokenRes.json());
      const profile=await identity(ctx,token.id_token,cfg.id,saved.nonce);
      const email=profile.email.trim().toLowerCase();
      // Identity is the immutable Google subject, never an email lookup. Existing
      // password accounts are not linked or taken over automatically.
      let [user]=await ctx.db.select({id:users.id}).from(users).where(eq(users.googleSubject,profile.sub)).limit(1);
      if(!user) {
        // Signing in to an existing account does not count; only a new one does.
        const [taken]=await ctx.db.select({id:users.id}).from(users).where(eq(users.email,email)).limit(1);
        if(!taken) {
          try { ctx.signups.take('all'); } catch { return failure('busy'); }
        }
        const result=await ctx.db.transaction(async tx=>{
          const [existing]=await tx.select({id:users.id}).from(users).where(eq(users.email,email)).limit(1);
          if(existing) return null;
          const [created]=await tx.insert(users).values({email,name:profile.name?.trim().slice(0,120)||email.split('@')[0]!,passwordHash:'google-only',googleSubject:profile.sub,emailVerifiedAt:new Date()}).onConflictDoNothing().returning({id:users.id});
          if(!created) return null;
          const [endpoint]=await tx.insert(mcpEndpoints).values({userId:created.id,slug:'u-'+randomBytes(5).toString('hex'),name:'Default MCP Gateway',enabled:true,allowedProviders:[...PROVIDER_IDS],requireApprovalForWrites:true}).returning({id:mcpEndpoints.id});
          const tools=ctx.registry.listTools();
          if(tools.length) await tx.insert(toolPolicies).values(tools.map(tool=>({userId:created.id,endpointId:endpoint!.id,provider:tool.provider,toolName:tool.name,enabled:tool.actionType==='read',requireApproval:tool.requiresApprovalByDefault,maxCallsPerMinute:30})));
          return created;
        });
        if(!result) {
          [user]=await ctx.db.select({id:users.id}).from(users).where(eq(users.googleSubject,profile.sub)).limit(1);
          if(!user) return failure('account_exists');
        } else user=result;
      }
      const session=await createUserSession(ctx.db,user.id,request,ctx.env);
      setAuthCookies(reply,session.rawToken,session.csrfToken,session.expiresAt,{...ctx.env,APP_BASE_URL:cfg.origin});
      return reply.redirect(cfg.origin+next);
    } catch {
      // Never log OAuth codes, tokens, state, or provider error payloads.
      return failure('failed');
    }
  });
}
