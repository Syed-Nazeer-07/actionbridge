import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { workflows, workflowRuns, users } from '@actionbridge/db';
import { computeNextRunAt, isValidCronExpression, planScheduledOccurrences } from '@actionbridge/workflows';
import { WorkflowScheduler } from '../../apps/worker/src/scheduler.js';
import { WorkflowQueueManager } from '../../apps/worker/src/queue.js';
import { createTestServer, registerTestUser } from './helpers.js';

const now = new Date('2030-06-03T12:30:25.000Z');
const cursor = new Date('2030-06-03T12:00:00.000Z');
const minutes = (dates: Date[]) => dates.map(d=>d.toISOString().slice(11,16));

describe('UTC scheduling and missed occurrence policies',()=>{
  it('rejects malformed fields and finds future rare schedules',()=>{
    for (const expr of ['foo * * * *','60 * * * *','*/0 * * * *','10-2 * * * *','1,,2 * * * *','* * * 13 *','* * * * 7','1/2 * * * *']) expect(isValidCronExpression(expr)).toBe(false);
    expect(isValidCronExpression('*/15 1-4 * * 1,3,5')).toBe(true);
    expect(computeNextRunAt('0 0 29 2 *',new Date('2029-03-01T00:00:00Z'))?.toISOString()).toBe('2032-02-29T00:00:00.000Z');
    expect(computeNextRunAt('0 0 31 2 *',now)).toBeNull();
  });
  it('defaults to current occurrence and bounds opted-in recovery',()=>{
    expect(planScheduledOccurrences('0 * * * *',cursor,now,'skip')?.due).toHaveLength(0);
    expect(minutes(planScheduledOccurrences('0 * * * *',cursor,now,'run_latest')!.due)).toEqual(['12:00']);
    expect(minutes(planScheduledOccurrences('*/10 * * * *',cursor,now,'catch_up')!.due)).toEqual(['12:00','12:10','12:20','12:30']);
    const bounded = planScheduledOccurrences('* * * * *',new Date('2030-05-01T00:00:00Z'),now,'catch_up')!;
    expect(bounded.due).toHaveLength(10);
    expect(minutes(bounded.due)).toEqual(['12:21','12:22','12:23','12:24','12:25','12:26','12:27','12:28','12:29','12:30']);
    expect(bounded.nextRunAt?.toISOString()).toBe('2030-06-03T12:31:00.000Z');
    expect(planScheduledOccurrences('0 * * * *',new Date('2030-05-01T00:00:00Z'),now,'run_latest')!.due[0]?.toISOString()).toBe('2030-06-03T12:00:00.000Z');
    expect(planScheduledOccurrences('0 * * * *',null,now,'catch_up')!.due).toHaveLength(0);
    expect(planScheduledOccurrences('* * * * *',new Date('2030-06-03T12:31:00Z'),now,'catch_up')).toBeNull();
  });
});

async function exerciseDurableCursor(databaseUrl?: string) {
  const bundle = await createTestServer({databaseUrl,queueDriver:'redis',envOverrides:{QUEUE_DRIVER:'redis',REDIS_URL:process.env.ACTIONBRIDGE_TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15'}});
  const db = bundle.dbHandle.db;
  const engine = bundle.server.ctx.workflowEngine;
  const logger = pino({level:'silent'});
  const queue = new WorkflowQueueManager({driver:'redis',redisUrl:process.env.ACTIONBRIDGE_TEST_REDIS_URL,workflowEngine:engine,logger});
  const scheduler = new WorkflowScheduler({db,workflowEngine:engine,queueManager:queue,logger});
  let userId: string | undefined;
  try {
    const user = await registerTestUser(bundle.baseUrl,{email:'schedule-'+randomUUID()+'@example.com',name:'Schedule test',password:'StrongPassword123!'});
    userId = user.userId;
    const headers = {'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken};
    const create = async (cron:string,missedPolicy?:string)=>{
      return fetch(bundle.baseUrl+'/api/workflows',{method:'POST',headers,body:JSON.stringify({
        name:'Durable schedule',triggerType:'schedule',triggerConfig:{cron,...(missedPolicy ? {missedPolicy}: {})},
        steps:[{id:'format',name:'Format',type:'transform',outputTemplate:{message:'test'}}],
      })});
    };
    expect((await create('60 * * * *')).status).toBe(400);
    expect((await create('* * * * *','unlimited')).status).toBe(400);
    expect((await create('0 0 31 2 *')).status).toBe(400);
    const response = await create('*/10 * * * *','catch_up');
    expect(response.status).toBe(201);
    const {workflow} = await response.json() as {workflow:{id:string}};
    await db.update(workflows).set({nextRunAt:cursor}).where(eq(workflows.id,workflow.id));
    // Concurrent workers must not advance past uncommitted runs or double enqueue.
    const results = await Promise.all([engine.enqueueDueScheduledRuns(workflow.id,now),engine.enqueueDueScheduledRuns(workflow.id,now)]);
    expect(results.reduce((sum,rows)=>sum+rows.length,0)).toBe(4);
    const readRuns=()=>db.select().from(workflowRuns).where(eq(workflowRuns.workflowId,workflow.id));
    const runs=await readRuns();
    expect(runs).toHaveLength(4);
    expect(new Set(runs.map(r=>r.triggerEventId)).size).toBe(4);
    expect(runs.every(r=>r.status==='queued'&&r.attempt===0)).toBe(true);
    expect(runs.map(r=>r.triggerPayload.scheduledAt).sort()).toEqual(['2030-06-03T12:00:00.000Z','2030-06-03T12:10:00.000Z','2030-06-03T12:20:00.000Z','2030-06-03T12:30:00.000Z']);
    const [advanced]=await db.select().from(workflows).where(eq(workflows.id,workflow.id));
    expect(advanced?.nextRunAt?.toISOString()).toBe('2030-06-03T12:40:00.000Z');
    // Recreate a scheduler: the cursor and unique event IDs live in PostgreSQL.
    if (!databaseUrl) expect(await scheduler.sweepDueWorkflows(now)).toBe(0);
    expect(await engine.enqueueDueScheduledRuns(workflow.id,now)).toHaveLength(0);
    // A stale cursor must not replay existing persisted runs.
    await db.update(workflows).set({nextRunAt:cursor}).where(eq(workflows.id,workflow.id));
    expect(await engine.enqueueDueScheduledRuns(workflow.id,now)).toHaveLength(0);
    expect(await readRuns()).toHaveLength(4);
    // Disabled/paused schedules cannot generate recovery runs.
    await db.update(workflows).set({paused:true,nextRunAt:cursor}).where(eq(workflows.id,workflow.id));
    expect(await engine.enqueueDueScheduledRuns(workflow.id,now)).toHaveLength(0);
    const resumed=await fetch(bundle.baseUrl+'/api/workflows/'+workflow.id,{method:'PATCH',headers,body:JSON.stringify({paused:false})});
    expect(resumed.status).toBe(200);
    const resumedBody=await resumed.json() as {workflow:{nextRunAt:string}};
    expect(new Date(resumedBody.workflow.nextRunAt).getTime()).toBeGreaterThan(Date.now()-60_000);
    const metadata=await fetch(bundle.baseUrl+'/api/workflows/'+workflow.id,{method:'PATCH',headers,body:JSON.stringify({name:'Renamed schedule'})});
    expect(metadata.status).toBe(200);
    expect((await metadata.json() as {workflow:{nextRunAt:string}}).workflow.nextRunAt).toBe(resumedBody.workflow.nextRunAt);
    // Exercise an actual Redis-backed scheduled run, but only with a newly
    // authorized definition and a harmless transform in the disposable DB.
    if (databaseUrl) {
      const live = await create('* * * * *');
      expect(live.status).toBe(201);
      const {workflow: current} = await live.json() as {workflow:{id:string}};
      const minute = new Date(Math.floor(Date.now()/60_000)*60_000);
      await db.update(workflows).set({nextRunAt:minute}).where(eq(workflows.id,current.id));
      const due = await engine.enqueueDueScheduledRuns(current.id,minute);
      expect(due).toHaveLength(1);
      await queue.startWorker();
      await queue.enqueueRun({runId:due[0]!.run.id,workflowId:current.id,userId:user.userId},due[0]!.retryPolicy);
      await expect.poll(async()=>(await db.select().from(workflowRuns).where(eq(workflowRuns.id,due[0]!.run.id)))[0]?.status,{timeout:15_000}).toBe('succeeded');
      expect(await engine.enqueueDueScheduledRuns(current.id,minute)).toHaveLength(0);
    }
  } finally {
    await scheduler.stop();
    if(userId) await db.delete(users).where(eq(users.id,userId));
    await queue.close();
    await bundle.close();
  }
}

describe('Durable schedule cursor',()=>{
  it('persists, deduplicates and preserves cursor across concurrent sweeps',async()=>exerciseDurableCursor(),60_000);
  it.skipIf(!process.env.ACTIONBRIDGE_TEST_POSTGRES_URL || !process.env.ACTIONBRIDGE_TEST_REDIS_URL)('uses real PostgreSQL row locks and atomic cursor persistence',async()=>exerciseDurableCursor(process.env.ACTIONBRIDGE_TEST_POSTGRES_URL),60_000);
});
