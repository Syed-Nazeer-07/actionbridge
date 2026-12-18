import { randomBytes,randomUUID,createHash } from 'node:crypto';
import { and,eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { buildGitHubWebhookAad,githubWebhookSubscriptions,providerConnections,workflows } from '@actionbridge/db';
import { AppError,decryptSecret,encryptSecret } from '@actionbridge/shared';
import { getAllowedOrigins,requireSession,verifyCsrfRequest } from './auth.js';
import type { ApiContext } from './context.js';
import { matchesWebhookFilter,webhookResourceId } from './webhook-source.js';

const repositoryNameSchema=z.string().trim().max(201).regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,99}\/[A-Za-z0-9_.-]{1,100}$/)
  .refine(v=>!v.endsWith('/.')&&!v.endsWith('/..'));
const workflowIdSchema=z.object({id:z.uuid()});
const repoResponseSchema=z.object({
  id:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  full_name:repositoryNameSchema,
  permissions:z.object({admin:z.literal(true)}),
});
type Subscription=typeof githubWebhookSubscriptions.$inferSelect;
type Workflow=typeof workflows.$inferSelect;

function registeredWorkflow(wf:Workflow,repositoryId?:string):boolean {
  return wf.triggerType==='webhook_github'&&wf.triggerConfig.sourceMode==='registered'&&wf.triggerConfig.event==='issues'&&
    (repositoryId===undefined||matchesWebhookFilter(wf.triggerConfig.repositoryId,repositoryId));
}
function details(ctx:ApiContext,row:Subscription){
  return {id:row.id,workflowId:row.workflowId,repositoryId:row.repositoryId,repositoryName:row.repositoryName,
    url:ctx.getApiBaseUrl()+'/api/webhooks/github/'+row.id,createdAt:row.createdAt,lastVerifiedAt:row.lastVerifiedAt};
}
function forbidden(message='Repository administration could not be verified. Connect a GitHub account with administrator access.'):never {
  throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:message});
}
async function ownerWorkflow(ctx:ApiContext,id:string,userId:string):Promise<Workflow>{
  const [wf]=await ctx.db.select().from(workflows).where(and(eq(workflows.id,id),eq(workflows.userId,userId))).limit(1);
  if(!wf)throw new AppError({code:'NOT_FOUND',statusCode:404,safeMessage:'Workflow not found.'});
  return wf;
}

// Never trust a caller-supplied repository ID or a display name as proof of
// ownership. Require a fresh authenticated response with admin=true, fail
// closed on missing permissions, and never follow redirects with credentials.
async function verifyRepositoryAdmin(ctx:ApiContext,userId:string,repositoryName:string):Promise<{id:string;name:string}>{
  const [connection]=await ctx.db.select().from(providerConnections).where(and(eq(providerConnections.userId,userId),eq(providerConnections.provider,'github'))).limit(1);
  const adapter=ctx.registry.getProvider('github');
  if(!connection||connection.status!=='connected'||!adapter)forbidden();
  const credentials=await ctx.tokenManager.getValidCredentials(ctx.db,adapter,connection);
  const parsedName=repositoryNameSchema.safeParse(repositoryName);
  if(!parsedName.success)forbidden('Invalid repository name.');
  const [owner,repo]=parsedName.data.split('/');
  let response:Response;
  try{
    response=await ctx.fetchImpl('https://api.github.com/repos/'+encodeURIComponent(owner!)+'/'+encodeURIComponent(repo!),{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(5500),
      headers:{Authorization:'Bearer '+credentials.accessToken,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'ActionBridge/1.0'},
    });
  }catch{
    throw new AppError({code:'UPSTREAM_ERROR',statusCode:502,safeMessage:'GitHub ownership verification was unavailable. Try again.'});
  }
  if(response.status===429||response.status>=500)throw new AppError({code:'UPSTREAM_ERROR',statusCode:503,safeMessage:'GitHub ownership verification was unavailable. Try again.'});
  if(!response.ok)forbidden();
  let raw:unknown;
  try{raw=await response.json();}catch{forbidden();}
  const result=repoResponseSchema.safeParse(raw);
  if(!result.success||result.data.full_name.toLowerCase()!==repositoryName.toLowerCase())forbidden();
  return {id:String(result.data.id),name:result.data.full_name};
}

export async function registerGitHubSubscriptionManagementRoutes(app:FastifyInstance,ctx:ApiContext){
  const allowedOrigins=getAllowedOrigins(ctx.env);
  app.get('/api/workflows/:id/github-webhook',async(request,reply)=>{
    const auth=await requireSession(request,ctx.db);
    const params=workflowIdSchema.safeParse(request.params);
    if(!params.success)throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid workflow ID.'});
    const wf=await ownerWorkflow(ctx,params.data.id,auth.user.id);
    const [row]=await ctx.db.select().from(githubWebhookSubscriptions).where(and(eq(githubWebhookSubscriptions.workflowId,wf.id),eq(githubWebhookSubscriptions.userId,auth.user.id))).limit(1);
    return reply.header('Cache-Control','private, no-store').send({subscription:row?details(ctx,row):null});
  });
  app.post('/api/workflows/:id/github-webhook',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async(request,reply)=>{
    const auth=await requireSession(request,ctx.db);verifyCsrfRequest(request,auth.session,allowedOrigins);
    const params=workflowIdSchema.safeParse(request.params),body=z.object({repository:repositoryNameSchema}).strict().safeParse(request.body);
    if(!params.success||!body.success)throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Enter a repository as owner/name.'});
    const wf=await ownerWorkflow(ctx,params.data.id,auth.user.id);
    if(!registeredWorkflow(wf))throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Select a registered GitHub Issues trigger and save the workflow first.'});
    const verified=await verifyRepositoryAdmin(ctx,auth.user.id,body.data.repository);
    if(!registeredWorkflow(wf,verified.id))forbidden('Repository does not match the workflow source filter.');
    const id=randomUUID(),plainToken=randomBytes(32).toString('hex');
    const encrypted=encryptSecret(plainToken,buildGitHubWebhookAad(auth.user.id,wf.id,id),ctx.keyring);
    const row=await ctx.db.transaction(async tx=>{
      const [current]=await tx.select().from(workflows).where(and(eq(workflows.id,wf.id),eq(workflows.userId,auth.user.id))).for('update').limit(1);
      if(!current||!registeredWorkflow(current,verified.id))throw new AppError({code:'IDEMPOTENCY_CONFLICT',statusCode:409,safeMessage:'Workflow source changed. Reload and retry.'});
      const [created]=await tx.insert(githubWebhookSubscriptions).values({id,workflowId:wf.id,userId:auth.user.id,repositoryId:verified.id,
        repositoryName:verified.name,encryptedSecret:encrypted.ciphertext,encryptionKeyVersion:encrypted.keyVersion,lastVerifiedAt:new Date()})
        .onConflictDoNothing({target:githubWebhookSubscriptions.workflowId}).returning();
      if(!created)throw new AppError({code:'IDEMPOTENCY_CONFLICT',statusCode:409,safeMessage:'A webhook is already registered. Revoke it before creating another.'});
      return created;
    });
    return reply.code(201).header('Cache-Control','private, no-store').send({subscription:details(ctx,row),plainToken});
  });
  app.delete('/api/workflows/:id/github-webhook',async(request,reply)=>{
    const auth=await requireSession(request,ctx.db);verifyCsrfRequest(request,auth.session,allowedOrigins);
    const params=workflowIdSchema.safeParse(request.params);
    if(!params.success)throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid workflow ID.'});
    await ownerWorkflow(ctx,params.data.id,auth.user.id);
    await ctx.db.delete(githubWebhookSubscriptions).where(and(eq(githubWebhookSubscriptions.workflowId,params.data.id),eq(githubWebhookSubscriptions.userId,auth.user.id)));
    return reply.header('Cache-Control','private, no-store').send({ok:true});
  });
}

export function registerGitHubSubscriptionIngress(scoped:FastifyInstance,ctx:ApiContext){
  scoped.post('/api/webhooks/github/:id',{bodyLimit:1024*1024},async(request,reply)=>{
    const params=workflowIdSchema.safeParse(request.params);
    if(!params.success)forbidden('Invalid or revoked webhook.');
    const [row]=await ctx.db.select().from(githubWebhookSubscriptions).where(eq(githubWebhookSubscriptions.id,params.data.id)).limit(1);
    if(!row)forbidden('Invalid or revoked webhook.');
    // Reject non-raw bodies and invalid signatures before parsing or contacting GitHub.
    const header=request.headers['x-hub-signature-256'];
    if(!Buffer.isBuffer(request.body)||typeof header!=='string'||!/^sha256=[a-f0-9]{64}$/i.test(header))forbidden('Invalid webhook signature.');
    const raw=request.body;
    const secret=decryptSecret(row.encryptedSecret,buildGitHubWebhookAad(row.userId,row.workflowId,row.id),ctx.keyring);
    if(!ctx.registry.getProvider('github')?.verifyWebhookSignature?.({headers:request.headers,rawBody:raw,secret}))forbidden('Invalid webhook signature.');
    let payload:Record<string,unknown>;
    try{
      const parsed:unknown=JSON.parse(raw.toString('utf8'));
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Not a JSON object');
      payload=parsed as Record<string,unknown>;
    }catch{throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid webhook body.'});}
    const repo=payload.repository as Record<string,unknown>|undefined;
    if(webhookResourceId(repo?.id)!==row.repositoryId)forbidden('Repository does not match the registered source.');
    const event=request.headers['x-github-event'];
    if(event!=='ping'&&event!=='issues')return reply.send({ok:true,ignored:true});
    if(event==='issues'){
      const issue=payload.issue as Record<string,unknown>|undefined;
      if(typeof payload.action!=='string'||!issue||!webhookResourceId(issue.id)||payload.comment!==undefined||payload.pull_request!==undefined||issue.pull_request!==undefined){
        throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Expected a GitHub Issues event payload.'});
      }
    }
    const verified=await verifyRepositoryAdmin(ctx,row.userId,row.repositoryName);
    if(verified.id!==row.repositoryId)forbidden('Repository identity changed. Revoke and register again.');
    // The subscription and workflow are re-read after the external permission
    // check. Revocation blocks new requests; an already authorized in-flight
    // dispatch is not a cancellable external operation.
    const [active]=await ctx.db.update(githubWebhookSubscriptions).set({lastVerifiedAt:new Date()})
      .where(and(eq(githubWebhookSubscriptions.id,row.id),eq(githubWebhookSubscriptions.userId,row.userId))).returning({id:githubWebhookSubscriptions.id});
    if(!active)forbidden('Invalid or revoked webhook.');
    const wf=await ownerWorkflow(ctx,row.workflowId,row.userId);
    if(!registeredWorkflow(wf,row.repositoryId)||wf.paused||!wf.enabled||event==='ping'||
        (wf.triggerConfig.action&&wf.triggerConfig.action!==payload.action))return reply.send({ok:true,ignored:true});
    // Delivery and event headers are not HMAC-bound. Dedupe identical signed
    // bytes even if a replay modifies X-GitHub-Delivery or rotates the endpoint.
    const eventId='github:registered:'+row.repositoryId+':'+createHash('sha256').update(raw).digest('hex');
    const {run,deduplicated}=await ctx.workflowEngine.enqueueRun({workflow:wf,triggerSource:'webhook_github:issues',triggerEventId:eventId,triggerPayload:payload});
    if(!deduplicated)await ctx.dispatchWorkflowRun({runId:run.id,workflowId:wf.id,userId:wf.userId,maxAttempts:wf.retryPolicy.maxAttempts,backoffMs:wf.retryPolicy.backoffMs});
    return reply.send({ok:true,deduplicated,triggeredRunIds:deduplicated?[]:[run.id]});
  });
}
