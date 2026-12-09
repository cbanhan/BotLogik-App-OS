import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCollaborationStore } from '../src/main/collaboration-store.js';
import { createCollaborationManager } from '../src/main/collaboration-manager.js';
import { createCollaborationTools } from '../src/main/collaboration-tools.js';
import { loadCollaborationInstructions, buildCallerCollaborationContext } from '../src/main/collaboration-context.js';

const caller = { agentId: 'alpha', sessionId: 'manual-1', conversationId: 'conversation-1', role: 'caller' }, user = { role: 'user' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fixture(t, run = async () => ({ kind: 'completed', content: 'Verified answer.' }), limits = {}, options = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'botlogik-collaboration-')));
  const agents = await Promise.all(['alpha', 'beta', 'gamma'].map(async id => { const path = join(directory, id); await mkdir(path); await writeFile(join(path, 'agent.md'), `You are ${id}. Verify sources.`); return { id, name: id, path }; }));
  const store = createCollaborationStore({ directory: join(directory, 'state') });
  const snapshots = [];
  const manager = createCollaborationManager({ store, getAgents: async () => agents, providers: { claude: { run } }, limits, onChange: s => snapshots.push(s), ...options });
  await manager.ready;
  const relationship = await manager.saveRelationship({ callerAgentId: 'alpha', targetAgentId: 'beta', provider: 'claude', description: 'Investigate claims.', instructionFile: 'agent.md' });
  t.after(async () => { await manager.close().catch(() => {}); await store.close(); await rm(directory, { recursive: true, force: true }); });
  return { directory, store, manager, relationship, snapshots, agents, request: (extra = {}) => manager.request(caller, { relationshipId: relationship.id, brief: 'Investigate this claim.', idempotencyKey: 'request-1', ...extra }) };
}
async function until(manager, id, predicate) {
  for (let n = 0; n < 150; n++) { const task = await manager.getTask(user, { taskId: id }); if (predicate(task)) return task; await sleep(10); }
  throw new Error('Task did not reach expected state.');
}

test('durable result wakes an existing 30-second wait immediately; duplicate request launches once', async t => {
  let release, count = 0;
  const gate = new Promise(r => { release = r; });
  const f = await fixture(t, async ({ emit }) => { count++; await emit({ type: 'started', conversationId: 'worker-1' }); await gate; return { kind: 'completed', content: 'Evidence with sources.', conversationId: 'worker-1' }; });
  const task = await f.request();
  await until(f.manager, task.id, t => t.status === 'working');
  const current = await f.manager.getTask(caller, { taskId: task.id });
  const started = Date.now(), waiting = f.manager.wait(caller, { taskId: task.id, afterSequence: current.sequence, timeoutMs: 30000 });
  assert.equal((await f.request()).id, task.id); release();
  const result = await waiting;
  assert.equal(result.status, 'completed'); assert.ok(Date.now() - started < 1500); assert.equal(count, 1);
  assert.equal(JSON.parse(await readFile(join(f.store.directory, 'state.json'), 'utf8')).tasks[0].result.content, 'Evidence with sources.');
  await assert.rejects(f.request({ brief: 'Different content.' }), /different request/);
});

test('authentication failure wakes waiter and does not retry', async t => {
  let release;
  const gate = new Promise(r => { release = r; });
  const f = await fixture(t, async ({ emit }) => { await emit({ type: 'started' }); await gate; return { kind: 'needs_user_action', error: { code: 'auth_required', message: 'Sign in to Claude.', retryable: true } }; });
  const task = await f.request(), working = await until(f.manager, task.id, t => t.status === 'working');
  const wait = f.manager.wait(caller, { taskId: task.id, afterSequence: working.sequence }); release();
  const result = await wait; assert.equal(result.status, 'needs_user_action'); assert.equal(result.error.code, 'auth_required');
  assert.equal(result.attempts.length, 1);
});

test('clarification resumes a separate attempt with exact worker conversation and reply', async t => {
  let count = 0, resume;
  const f = await fixture(t, async ({ task, attempt }) => {
    count++;
    if (count === 1) return { kind: 'needs_reply', content: 'Which market?', conversationId: 'research-thread' };
    resume = { conversationId: attempt.conversationId, messages: task.messages };
    return { kind: 'completed', content: 'The requested market findings.' };
  });
  const task = await f.request(), question = await until(f.manager, task.id, t => t.status === 'needs_reply');
  await assert.rejects(f.manager.message(caller, { taskId: task.id, content: 'US', replyTo: 'wrong' }), /current clarification/);
  await f.manager.message(caller, { taskId: task.id, content: 'US', replyTo: question.messages.find(m => m.kind === 'question').id, idempotencyKey: 'reply-1' });
  const done = await until(f.manager, task.id, t => t.status === 'completed');
  assert.equal(done.attempts.length, 2); assert.equal(resume.conversationId, 'research-thread'); assert.ok(resume.messages.some(m => m.kind === 'reply' && m.content === 'US'));
});

test('session ownership, exact conversation resume, and worker role are enforced', async t => {
  const f = await fixture(t);
  const task = await f.request();
  await assert.rejects(f.manager.getTask({ ...caller, sessionId: 'other', conversationId: 'other' }, { taskId: task.id }), /cannot access/);
  assert.equal((await f.manager.getTask({ ...caller, sessionId: 'resumed' }, { taskId: task.id })).id, task.id);
  await assert.rejects(f.manager.report(caller, { taskId: task.id, kind: 'final_result', content: 'Spoofed' }), /cannot access/);
  const tools = createCollaborationTools({ manager: f.manager });
  assert.equal(tools.toolsFor(caller).some(t => t.name === 'report_collaboration'), false);
  const response = await tools.execute(caller, 'get_collaboration', { taskId: task.id });
  assert.equal(response.targetRoot, undefined);
});

test('cancelled wait does not cancel task and cancellation wins over late completion', async t => {
  let release;
  const gate = new Promise(r => { release = r; });
  const f = await fixture(t, async ({ emit }) => { await emit({ type: 'started' }); await gate; return { kind: 'completed', content: 'Too late' }; });
  const task = await f.request(), working = await until(f.manager, task.id, t => t.status === 'working');
  const controller = new AbortController();
  const wait = f.manager.wait(caller, { taskId: task.id, afterSequence: working.sequence }, controller.signal);
  await sleep(5); controller.abort(); await assert.rejects(wait, /wait cancelled/);
  assert.equal((await f.manager.getTask(caller, { taskId: task.id })).status, 'working');
  await f.manager.cancel(caller, task.id); release();
  await sleep(30); assert.equal((await f.manager.getTask(caller, { taskId: task.id })).status, 'cancelled');
});

test('parallel requests create independent sessions and respect runnable capacity', async t => {
  let running = 0, maximum = 0;
  const f = await fixture(t, async ({ emit }) => { running++; maximum = Math.max(maximum, running); await emit({ type: 'started' }); await sleep(20); running--; return { kind: 'completed', content: 'Done' }; }, { concurrency: 2 });
  const tasks = await Promise.all(Array.from({ length: 5 }, (_, i) => f.request({ idempotencyKey: `request-${i}` })));
  await Promise.all(tasks.map(task => until(f.manager, task.id, t => t.status === 'completed')));
  assert.equal(maximum, 2); assert.equal(new Set(tasks.map(t => t.id)).size, 5);
});

test('human-only approvals are scoped to exact task and attempt', async t => {
  const f = await fixture(t, async ({ emit, approve }) => { await emit({ type: 'started' }); const allowed = await approve({ name: 'write_file', path: 'result.md' }); return { kind: 'completed', content: allowed ? 'Approved output.' : 'Action declined.' }; });
  const task = await f.request(), pending = await until(f.manager, task.id, t => !!t.approval);
  await assert.rejects(f.manager.decide(caller, { taskId: task.id, approvalId: pending.approval.id, allowed: true }), /Only the user/);
  await assert.rejects(f.manager.decide(user, { taskId: task.id, approvalId: 'stale', allowed: true }), /no longer active/);
  await f.manager.decide(user, { taskId: task.id, approvalId: pending.approval.id, allowed: false });
  assert.equal((await until(f.manager, task.id, t => t.status === 'completed')).result.content, 'Action declined.');
});

test('storage corruption preserves bytes; owner lock blocks a second writer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'botlogik-store-'));
  const first = createCollaborationStore({ directory }); await first.ready;
  const second = createCollaborationStore({ directory }); await assert.rejects(second.ready, /locked/);
  await first.close(); await writeFile(join(directory, 'state.json'), '{broken');
  const corrupt = createCollaborationStore({ directory }); await assert.rejects(corrupt.ready, /preserved/);
  assert.equal(await readFile(join(directory, 'state.json'), 'utf8'), '{broken');
  await corrupt.close(); await second.close(); await rm(directory, { recursive: true });
});

test('instruction paths reject secret directories and unsupported files', async t => {
  const f = await fixture(t);
  await assert.rejects(loadCollaborationInstructions(f.agents[0].path, '.ssh/id_rsa'), /supported/);
  await assert.rejects(loadCollaborationInstructions(f.agents[0].path, '../agent.md'), /safe relative/);
  await assert.rejects(f.manager.saveRelationship({ callerAgentId: 'alpha', targetAgentId: 'gamma', provider: 'claude', description: 'Research', instructionFile: 'missing.md' }), /ENOENT/);
});

test('new relationships detect actual instruction filename and omitted updates preserve custom entries', async t => {
  const f = await fixture(t), target = f.agents.find(agent => agent.id === 'gamma');
  await rm(join(target.path, 'agent.md'));
  await writeFile(join(target.path, 'AgEnTs.MD'), 'Follow these specialist instructions.');
  let relationship = await f.manager.saveRelationship({ callerAgentId: 'alpha', targetAgentId: 'gamma', provider: 'claude', description: 'Use the configured specialist.' });
  assert.equal(relationship.instructionFile, 'AgEnTs.MD');
  await mkdir(join(target.path, 'docs')); await writeFile(join(target.path, 'docs', 'custom.md'), 'Explicit custom specialist instructions.');
  relationship = await f.manager.saveRelationship({ ...relationship, instructionFile: 'docs/custom.md' });
  const { instructionFile: _instructionFile, ...withoutEntry } = relationship;
  const updated = await f.manager.saveRelationship({ ...withoutEntry, description: 'Updated description only.' });
  assert.equal(updated.instructionFile, 'docs/custom.md');
  assert.equal((await f.manager.snapshot()).relationships.find(r => r.id === relationship.id).instructionFile, 'docs/custom.md');
});

test('omitted instruction entry reports missing root files clearly', async t => {
  const f = await fixture(t), target = f.agents.find(agent => agent.id === 'gamma');
  await rm(join(target.path, 'agent.md'));
  await assert.rejects(f.manager.saveRelationship({ callerAgentId: 'alpha', targetAgentId: 'gamma', provider: 'claude', description: 'Specialist with missing setup.' }), /No instruction file found.*workspace root/);
});

test('large collaborator rosters stay compact without losing discovery or failing manual launch', () => {
  const relationships = Array.from({ length: 50 }, (_, i) => ({ id: `relationship-${i}`, targetAgentId: `agent-${i}`, enabled: true, description: 'Research '.repeat(444) }));
  const context = buildCallerCollaborationContext(relationships);
  assert.ok(Buffer.byteLength(context) < 16000);
  for (const relationship of relationships) assert.ok(context.includes(`${relationship.id}:`));
  assert.match(context, /abbreviated/); assert.match(context, /list_collaborators/);
  const huge = buildCallerCollaborationContext(Array.from({ length: 1000 }, (_, i) => ({ ...relationships[0], id: `relationship-${i}` })));
  assert.ok(Buffer.byteLength(huge) < 16000); assert.match(huge, /additional collaborator/);
});

test('nested worker wait releases capacity and can retrieve its child result', async t => {
  let f;
  f = await fixture(t, async ({ agent, context, emit }) => {
    await emit({ type: 'started', conversationId: `thread-${agent.id}` });
    if (agent.id === 'gamma') {
      const task = (await f.manager.snapshot()).tasks.find(t => t.id === context.taskId);
      return task.messages.some(m => m.kind === 'reply') ? { kind: 'completed', content: 'Specialist evidence.' } : { kind: 'needs_reply', content: 'Which source category?', conversationId: 'thread-gamma' };
    }
    const rel = (await f.manager.listRelationships(context))[0];
    const child = await f.manager.request(context, { relationshipId: rel.id, brief: 'Find evidence.', idempotencyKey: 'child-request' });
    let result = await f.manager.getTask(context, { taskId: child.id });
    while (result.status !== 'completed') {
      if (result.status === 'needs_reply') {
        const question = (await f.manager.getTask(context, { taskId: child.id })).messages.findLast(m => m.kind === 'question');
        await f.manager.message(context, { taskId: child.id, content: 'Primary sources.', replyTo: question.id });
      }
      result = await f.manager.wait(context, { taskId: child.id, afterSequence: result.sequence });
    }
    return { kind: 'completed', content: `Reviewed: ${result.result.content}` };
  }, { concurrency: 1 });
  await f.manager.saveRelationship({ ...f.relationship, allowNested: true });
  await f.manager.saveRelationship({ callerAgentId: 'beta', targetAgentId: 'gamma', provider: 'claude', description: 'Find source evidence.', instructionFile: 'agent.md' });
  const task = await f.request(), result = await until(f.manager, task.id, t => t.status === 'completed');
  assert.equal(result.result.content, 'Reviewed: Specialist evidence.');
});

test('artifact text publishing commits immutable bytes and rejects cross-task access or tampering', async t => {
  let f, descriptor;
  f = await fixture(t, async ({ context, emit }) => {
    await emit({ type: 'started' });
    descriptor = await f.manager.commitArtifact(context, { taskId: context.taskId, name: 'report.md', mime: 'text/markdown', content: '# Verified findings' });
    return { kind: 'completed', content: 'Report is attached.' };
  });
  const task = await f.request(); await until(f.manager, task.id, t => t.status === 'completed');
  const result = await f.manager.readArtifact(caller, { taskId: task.id, artifactId: descriptor.id });
  assert.equal(result.bytes.toString(), '# Verified findings');
  await assert.rejects(f.manager.readArtifact({ ...caller, agentId: 'gamma' }, { taskId: task.id, artifactId: descriptor.id }), /cannot access/);
  await writeFile(join(f.store.directory, 'artifacts', task.id, descriptor.id), 'changed');
  await assert.rejects(f.manager.readArtifact(caller, { taskId: task.id, artifactId: descriptor.id }), /integrity/);
});

test('recovery marks formerly running attempts interrupted without dispatching', async t => {
  const f = await fixture(t), task = await f.request();
  await until(f.manager, task.id, t => t.status === 'completed');
  await f.manager.close();
  const path = join(f.store.directory, 'state.json'), state = JSON.parse(await readFile(path, 'utf8'));
  state.tasks[0].status = 'working'; state.tasks[0].attempts[0].status = 'working'; state.tasks[0].result = null;
  await writeFile(path, JSON.stringify(state));
  const store = createCollaborationStore({ directory: f.store.directory });
  let launched = 0;
  const manager = createCollaborationManager({ store, getAgents: async () => f.agents, providers: { claude: { run: async () => { launched++; } } } });
  await manager.ready;
  assert.equal((await manager.getTask(user, { taskId: task.id })).status, 'interrupted'); assert.equal(launched, 0);
  await manager.close();
});

test('runtime deadline interrupts a hung provider', async t => {
  const f = await fixture(t, async ({ emit, signal }) => { await emit({ type: 'started' }); await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); return { kind: 'interrupted', error: { code: 'cancelled', message: 'Stopped' } }; });
  await f.manager.saveRelationship({ ...f.relationship, limits: { runtimeMs: 1000 } });
  const task = await f.request(), result = await until(f.manager, task.id, t => t.status === 'interrupted');
  assert.equal(result.error.code, 'runtime_limit');
});

test('pending approval pauses the active runtime deadline', async t => {
  const f = await fixture(t, async ({ emit, approve }) => { await emit({ type: 'started' }); await approve({ name: 'write_file', path: 'report.md' }); return { kind: 'completed', content: 'Reviewed decision.' }; });
  await f.manager.saveRelationship({ ...f.relationship, limits: { runtimeMs: 1000 } });
  const task = await f.request(), pending = await until(f.manager, task.id, t => !!t.approval);
  await sleep(1100);
  assert.equal((await f.manager.getTask(user, { taskId: task.id })).status, 'needs_user_action');
  await f.manager.decide(user, { taskId: task.id, approvalId: pending.approval.id, allowed: false });
  assert.equal((await until(f.manager, task.id, t => t.status === 'completed')).result.content, 'Reviewed decision.');
});

test('task removal preserves worker conversation exclusion metadata', async t => {
  const f = await fixture(t, async () => ({ kind: 'completed', content: 'Done', conversationId: 'worker-history' }));
  const task = await f.request(); await until(f.manager, task.id, t => t.status === 'completed'); await sleep(20);
  await f.manager.pin(user, { taskId: task.id, pinned: true });
  assert.equal((await f.manager.getTask(user, { taskId: task.id })).pinned, true);
  await f.manager.removeTask(user, { taskId: task.id });
  const state = await f.manager.snapshot(); assert.equal(state.tasks.length, 0); assert.equal(state.retiredConversations[0].conversationId, 'worker-history');
});

test('stale relationship removal cannot delete a newer configuration', async t => {
  const f = await fixture(t);
  const changed = await f.manager.saveRelationship({ ...f.relationship, description: 'Updated purpose.' });
  await assert.rejects(f.manager.removeRelationship(changed.id, { expectedRevision: f.relationship.revision }), /changed/);
  assert.equal((await f.manager.listRelationships(user))[0].description, 'Updated purpose.');
  await f.manager.removeRelationship(changed.id, { expectedRevision: changed.revision });
  assert.equal((await f.manager.listRelationships(user)).length, 0);
});

for (const sessionId of ['terminal-caller-epoch', 'openrouter-caller-epoch']) {
 test(`End Session cancels exact ${sessionId} chain and approval while preserving other sessions`, async t => {
  const contexts = new Map(), stopped = new Set(); let approvalDecision;
  const f = await fixture(t, async ({ task, context, signal, emit, approve }) => {
   contexts.set(task.id,context); await emit({type:'started'});
   if (task.parentTaskId) approvalDecision = await approve({name:'write_file',path:'report.md'});
   else await new Promise(resolve => { if(signal.aborted) resolve(); else signal.addEventListener('abort',resolve,{once:true}); });
   await sleep(20); stopped.add(task.id);
   return {kind:'completed',content:'Late output must not replace cancellation.'};
  }, {concurrency:4});
  await f.manager.saveRelationship({...f.relationship,allowNested:true});
  const nested = await f.manager.saveRelationship({callerAgentId:'beta',targetAgentId:'gamma',provider:'claude',description:'Inspect evidence.',instructionFile:'agent.md'});
  const owner = {...caller,sessionId};
  const root = await f.manager.request(owner,{relationshipId:f.relationship.id,brief:'Owned root',idempotencyKey:'root'});
  await until(f.manager,root.id,t=>t.status==='working');
  const child = await f.manager.request(contexts.get(root.id),{relationshipId:nested.id,brief:'Owned child',idempotencyKey:'child'});
  await until(f.manager,child.id,t=>t.status==='needs_user_action');
  const other = await f.manager.request({...owner,sessionId:'different-session'},{relationshipId:f.relationship.id,brief:'Same conversation different session',idempotencyKey:'other'});
  const specialist = await f.manager.request({role:'caller',agentId:'beta',sessionId:'specialist-manual-session'},{relationshipId:nested.id,brief:'Independent manual specialist work',idempotencyKey:'specialist'});
  const current = await f.manager.getTask(owner,{taskId:root.id});
  const waiting = f.manager.wait(owner,{taskId:root.id,afterSequence:current.sequence,timeoutMs:30000});
  const ending = f.manager.endSession(owner);
  await assert.rejects(f.manager.request(owner,{relationshipId:f.relationship.id,brief:'Must not escape ending session',idempotencyKey:'race'}),/ended|ending|closed|session/i);
  const result = await ending;
  assert.deepEqual(new Set(result.cancelledTaskIds),new Set([root.id,child.id]));
  assert.equal((await waiting).status,'cancelled');
  assert.equal((await f.manager.getTask(user,{taskId:child.id})).approval.status,'expired');
  assert.equal(approvalDecision,false);
  assert.equal(stopped.has(root.id),true); assert.equal(stopped.has(child.id),true);
  assert.notEqual((await f.manager.getTask(user,{taskId:other.id})).status,'cancelled');
  assert.notEqual((await f.manager.getTask(user,{taskId:specialist.id})).status,'cancelled');
  await assert.rejects(f.manager.request(contexts.get(root.id),{relationshipId:nested.id,brief:'Late nested request',idempotencyKey:'late'}),/ended|ending|active|session/i);
 });
}

test('End Session cancels queued work without launching its provider', async t=>{
 const launched=[];
 const f=await fixture(t,async({task,signal,emit})=>{
  launched.push(task.id);await emit({type:'started'});
  await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  return {kind:'interrupted',error:{code:'cancelled',message:'Stopped'}};
 },{concurrency:1});
 const busy=await f.manager.request({...caller,sessionId:'unrelated-running'},{relationshipId:f.relationship.id,brief:'Keep running',idempotencyKey:'busy'});
 await until(f.manager,busy.id,t=>t.status==='working');
 const queued=await f.request();
 assert.equal((await f.manager.getTask(user,{taskId:queued.id})).status,'queued');
 await f.manager.endSession(caller);
 assert.equal((await f.manager.getTask(user,{taskId:queued.id})).status,'cancelled');
 assert.deepEqual(launched,[busy.id]);
 assert.equal((await f.manager.getTask(user,{taskId:busy.id})).status,'working');
});

test('failed work cannot be retried after its caller session ended',async t=>{
 const f=await fixture(t,async()=>({kind:'failed',error:{code:'synthetic',message:'Synthetic retryable failure',retryable:true}}));
 const task=await f.request();await until(f.manager,task.id,t=>t.status==='failed');
 await f.manager.endSession(caller);
 await assert.rejects(f.manager.retry(user,task.id),/ended|session/i);
 assert.equal((await f.manager.getTask(user,{taskId:task.id})).status,'failed');
});

test('End Session traverses a completed parent to stop its still-active child',async t=>{
 let f,child,nested;
 f=await fixture(t,async({task,context,signal,emit})=>{
  await emit({type:'started'});
  if (!task.parentTaskId) {
   child=await f.manager.request(context,{relationshipId:nested.id,brief:'Independent nested research',idempotencyKey:'child'});
   return {kind:'completed',content:'Root finished before its nested research.'};
  }
  await new Promise(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',resolve,{once:true});});
  return {kind:'interrupted',error:{code:'cancelled',message:'Stopped child'}};
 });
 await f.manager.saveRelationship({...f.relationship,allowNested:true});
 nested=await f.manager.saveRelationship({callerAgentId:'beta',targetAgentId:'gamma',provider:'claude',description:'Research evidence.',instructionFile:'agent.md'});
 const root=await f.request();await until(f.manager,root.id,t=>t.status==='completed');
 await until(f.manager,child.id,t=>t.status==='working');
 await f.manager.endSession(caller);
 assert.equal((await f.manager.getTask(user,{taskId:root.id})).status,'completed');
 assert.equal((await f.manager.getTask(user,{taskId:child.id})).status,'cancelled');
});


test('retention keeps newest 25 eligible finished tasks and removes only committed task files', async t => {
  const removed = [];
  const f = await fixture(t, undefined, {}, { onTaskRemoved: async task => removed.push(task.id) });
  const initial = await f.request(), template = await until(f.manager, initial.id, task => task.status === 'completed');
  while (f.manager.busy) await sleep(5);
  const records = Array.from({ length: 26 }, (_, i) => ({ ...structuredClone(template), id: `retained-${i}`, rootTaskId: `retained-${i}`, updatedAt: new Date(Date.now() - i * 1000).toISOString() }));
  await f.store.transact(state => { state.tasks = records.slice(0, 25); });
  await f.manager.prune();
  assert.equal((await f.manager.snapshot()).tasks.length, 25);
  assert.deepEqual(removed, []);
  for (const kind of ['artifacts', 'outputs']) for (const id of ['retained-0', 'retained-25']) {
    await mkdir(join(f.store.directory, kind, id), { recursive: true });
    await writeFile(join(f.store.directory, kind, id, 'proof.txt'), 'synthetic');
  }
  await f.store.transact(state => { state.tasks.push(records[25]); });
  await f.manager.prune();
  assert.deepEqual((await f.manager.snapshot()).tasks.map(task => task.id), records.slice(0, 25).map(task => task.id));
  assert.deepEqual(removed, ['retained-25']);
  for (const kind of ['artifacts', 'outputs']) {
    await assert.rejects(readFile(join(f.store.directory, kind, 'retained-25', 'proof.txt')), { code: 'ENOENT' });
    assert.equal(await readFile(join(f.store.directory, kind, 'retained-0', 'proof.txt'), 'utf8'), 'synthetic');
  }
});

test('retention preserves pinned and transitive live dependency trees while expiring old eligible history', async t => {
  const f = await fixture(t);
  const initial = await f.request(), template = await until(f.manager, initial.id, task => task.status === 'completed');
  while (f.manager.busy) await sleep(5);
  const old = new Date(Date.now() - 31 * 86400000).toISOString();
  const task = (id, extra = {}) => ({ ...structuredClone(template), id, rootTaskId: id, updatedAt: old, ...extra });
  const records = Array.from({ length: 25 }, (_, i) => task(`recent-${i}`, { updatedAt: new Date(Date.now() - i * 1000).toISOString() }));
  records.push(task('old-eligible'), task('pinned', { pinned: true }),
    task('root'), task('middle', { parentTaskId: 'root', rootTaskId: 'root' }),
    task('active-leaf', { status: 'needs_reply', waitingSince: null, parentTaskId: 'middle', rootTaskId: 'root' }),
    task('completed-child', { parentTaskId: 'active-leaf', rootTaskId: 'root', updatedAt: new Date(Date.now() + 1000).toISOString() }),
    task('shared-live', { status: 'needs_reply', waitingSince: null, parentTaskId: 'missing-root', rootTaskId: 'missing-root' }),
    task('shared-result', { parentTaskId: 'missing-root', rootTaskId: 'missing-root' }));
  await f.store.transact(state => { state.tasks = records; });
  // Pin commits before maintenance selection; it must never use a stale snapshot.
  await f.manager.pin(user, { taskId: 'old-eligible', pinned: true });
  await f.manager.prune();
  assert.equal((await f.manager.snapshot()).tasks.length, records.length);
  await f.manager.pin(user, { taskId: 'old-eligible', pinned: false });
  await f.manager.prune();
  assert.deepEqual(new Set((await f.manager.snapshot()).tasks.map(task => task.id)), new Set(records.filter(task => task.id !== 'old-eligible').map(task => task.id)));
});
