import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, providerConnections, workflowRuns, workflowStepRuns } from '@actionbridge/db';
import { SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { DurableWorkflowDispatcher } from '../../apps/worker/src/dispatcher.js';
import { WorkflowQueueManager } from '../../apps/worker/src/queue.js';
import { createTestServer, registerTestUser } from './helpers.js';

const databaseUrl = process.env.ACTIONBRIDGE_TEST_POSTGRES_URL;
const redisUrl = process.env.ACTIONBRIDGE_TEST_REDIS_URL;

describe('Durable workflow execution with real PostgreSQL and Redis', () => {
  it.skipIf(!databaseUrl || !redisUrl)('persists an API run before worker startup and executes it exactly once after dispatch', async () => {
    const bundle = await createTestServer({
      databaseUrl,
      queueDriver: 'redis',
      envOverrides: { QUEUE_DRIVER: 'redis', REDIS_URL: redisUrl! },
    });
    const logger = pino({ level: 'silent' });
    const queue = new WorkflowQueueManager({
      driver: 'redis', redisUrl, workflowEngine: bundle.server.ctx.workflowEngine, logger,
    });
    const dispatcher = new DurableWorkflowDispatcher(bundle.dbHandle.db, queue, logger);
    try {
      expect(bundle.dbHandle.dialect).toBe('postgres');
      const user = await registerTestUser(bundle.baseUrl, {
        email: `durable-${randomUUID()}@actionbridge.dev`, name: 'Durable services', password: 'StrongPassword123!',
      });
      const headers = { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken };
      const created = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST', headers, body: JSON.stringify({
          name: 'Durable PostgreSQL workflow', triggerType: 'manual',
          steps: [{ id: 'format', name: 'Format', type: 'transform', outputTemplate: { message: 'persisted' } }],
        }),
      });
      expect(created.status).toBe(201);
      const { workflow } = await created.json() as { workflow: { id: string } };
      const runResponse = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, {
        method: 'POST', headers, body: '{}',
      });
      expect(runResponse.status).toBe(200);
      const { run } = await runResponse.json() as { run: { id: string; status: string; attempt: number } };
      expect(run.status).toBe('queued');
      expect(run.attempt).toBe(0);
      const readRun = async () => (await bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id)))[0];
      expect((await readRun())?.status).toBe('queued');
      // Queue is not initialized: persisted work must survive this dispatch failure.
      expect(await dispatcher.dispatchPending()).toBe(0);
      expect((await readRun())?.status).toBe('queued');
      await queue.startWorker();
      expect((await queue.checkHealth()).ok).toBe(true);
      await queue.heartbeat(0,0);
      expect(await bundle.server.ctx.automationHealth()).toBe('delayed');
      await queue.heartbeat(Date.now(), Date.now());
      expect(await bundle.server.ctx.automationHealth()).toBe('healthy');
      expect(await dispatcher.dispatchPending()).toBeGreaterThanOrEqual(1);
      await expect.poll(async () => (await readRun())?.status, { timeout: 15_000 }).toBe('succeeded');
      expect((await readRun())?.attempt).toBe(1);
      expect(await dispatcher.dispatchPending()).toBe(0);
      const steps = await bundle.dbHandle.db.select().from(workflowStepRuns).where(eq(workflowStepRuns.workflowRunId, run.id));
      expect(steps).toHaveLength(1);
      expect(steps[0]?.status).toBe('succeeded');
      expect(steps[0]?.attempt).toBe(1);

      // Model a worker lost after claiming a run, with no surviving Redis job.
      const stale = new Date(Date.now() - 20 * 60_000);
      await bundle.dbHandle.db.update(workflowRuns).set({
        status: 'running', heartbeatAt: stale, startedAt: stale, finishedAt: null, dispatchGeneration: 1,
      }).where(eq(workflowRuns.id, run.id));
      await dispatcher.dispatchPending();
      expect((await readRun())?.status).toBe('needs_review');
      expect((await bundle.server.ctx.workflowEngine.executeRun(run.id, 1)).status).toBe('needs_review');
      expect((await readRun())?.attempt).toBe(1);
    } finally {
      await dispatcher.stop();
      await queue.close();
      await bundle.close();
    }
  }, 60_000);
  it.skipIf(!databaseUrl || !redisUrl)('resumes a paused write through a distinct Redis job without replaying the previous generation', async () => {
    let posts=0;
    const bundle=await createTestServer({
      databaseUrl,queueDriver:'redis',envOverrides:{QUEUE_DRIVER:'redis',REDIS_URL:redisUrl!},
      fetchImpl:async(input,init)=>{
        if(String(input)!=='https://slack.com/api/chat.postMessage') return new Response('Unexpected test upstream',{status:404});
        const body=JSON.parse(String(init?.body??'{}'));
        posts++;
        return Response.json({ok:true,channel:body.channel,ts:'1700001234.0001',message:{text:body.text}});
      },
    });
    const logger=pino({level:'silent'});
    const queue=new WorkflowQueueManager({driver:'redis',redisUrl,workflowEngine:bundle.server.ctx.workflowEngine,logger});
    const dispatcher=new DurableWorkflowDispatcher(bundle.dbHandle.db,queue,logger);
    try {
      const user=await registerTestUser(bundle.baseUrl,{email:`approval-${randomUUID()}@actionbridge.dev`,name:'Durable approval',password:'StrongPassword123!'});
      const key=encryptSecret('xoxb-test-only',buildConnectionAad(user.userId,'slack'),parseKeyringFromEnv(bundle.server.ctx.env));
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId:user.userId,provider:'slack',authMethod:'bot_token',status:'connected',scopes:[SLACK_SCOPE_CHANNELS_READ,SLACK_SCOPE_CHAT_WRITE],
        encryptedAccessToken:key.ciphertext,encryptionKeyVersion:key.keyVersion,
      });
      const headers={'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken};
      const created=await fetch(bundle.baseUrl+'/api/workflows',{method:'POST',headers,body:JSON.stringify({
        name:'Durable approval',triggerType:'manual',steps:[{id:'send',name:'Send',type:'action',provider:'slack',toolName:'slack_send_message',requireRunApproval:true,inputMapping:{channelId:'C123',text:'review'}}],
      })});
      expect(created.status).toBe(201);
      const {workflow}=await created.json() as {workflow:{id:string}};
      const res=await fetch(bundle.baseUrl+'/api/workflows/'+workflow.id+'/run',{method:'POST',headers,body:'{}'});
      expect(res.status).toBe(200);
      const {run}=await res.json() as {run:{id:string}};
      const readRun=async()=>(await bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.id,run.id)))[0]!;
      await queue.startWorker();
      await dispatcher.dispatchPending();
      await expect.poll(async()=>(await readRun()).status,{timeout:15000}).toBe('awaiting_approval');
      await expect.poll(()=>queue.getJobState(run.id,0),{timeout:15000}).toBe('completed');
      expect(posts).toBe(0);
      const approval=await fetch(bundle.baseUrl+'/api/workflows/'+workflow.id+'/runs/'+run.id+'/approval',{method:'POST',headers,body:JSON.stringify({stepId:'send',decision:'approve'})});
      expect(approval.status).toBe(200);
      expect(await readRun()).toMatchObject({status:'queued',dispatchGeneration:1});
      await dispatcher.dispatchPending();
      await expect.poll(async()=>(await readRun()).status,{timeout:15000}).toBe('succeeded');
      await expect.poll(()=>queue.getJobState(run.id,1),{timeout:15000}).toBe('completed');
      expect(posts).toBe(1);
      expect((await bundle.server.ctx.workflowEngine.executeRun(run.id,0)).status).toBe('superseded');
      expect(posts).toBe(1);
    } finally {
      await dispatcher.stop();
      await queue.close();
      await bundle.close();
    }
  },60000);
});
