import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollaborationState, taskChanges, taskTitle } from '../src/renderer/collaboration-state.js';
import { officeDesks, agentColor, taskOfficeActivity, taskOfficeMetrics } from '../src/renderer/office-scene.js';

test('full snapshots reject stale/duplicate revisions and safely reconcile gaps', () => {
 const state = createCollaborationState(); let updates = 0; state.subscribe(()=>updates++);
 assert.equal(state.apply({revision:2,relationships:[],tasks:[{id:'one',status:'working'}]}),true);
 assert.equal(state.apply({revision:1,relationships:[],tasks:[{id:'one',status:'queued'}]}),false);
 assert.equal(state.apply({revision:2,relationships:[],tasks:[]}),false);
 assert.equal(state.apply({revision:7,relationships:[],tasks:[{id:'one',status:'completed'}]}),true);
 assert.equal(state.get().tasks[0].status,'completed'); assert.equal(updates,2);
});
test('restoring completed results never generates fake delivery; live transitions do', () => {
 const done={id:'task',status:'completed',callerAgentId:'a',targetAgentId:'b'};
 assert.deepEqual(taskChanges({revision:-1,tasks:[]},{revision:1,tasks:[done]}),[]);
 assert.deepEqual(taskChanges({revision:1,tasks:[{...done,status:'working'}]},{revision:2,tasks:[done]}),[{taskId:'task',type:'result',from:'b',to:'a'}]);
 assert.deepEqual(taskChanges({revision:2,tasks:[done]},{revision:3,tasks:[done]}),[]);
});
test('desks are stable and simultaneous sessions are capped without hiding total work', () => {
 const agents=[{id:'a',name:'Caller'},{id:'b',name:'Specialist'},{id:'c',name:'Other'}];
 const tasks=Array.from({length:8},(_,i)=>({id:`t${i}`,callerAgentId:'a',targetAgentId:'b',status:'working'}));
 const desks=officeDesks(agents,tasks);
 assert.deepEqual(desks.map(d=>d.agent.id),['a','b','c']); assert.equal(desks[1].helpers.length,3); assert.equal(desks[1].extraHelpers,5);
 assert.deepEqual(officeDesks(agents,tasks,{followTaskId:'t0'}).map(d=>d.agent.id),['a','b']);
 assert.equal(agentColor('b'),desks[1].color);
});
test('title uses the durable brief message and not a fabricated status summary',()=>{
 assert.equal(taskTitle({messages:[{kind:'brief',content:'Find primary sources'}]}),'Find primary sources');
});


test('office activity distinguishes executing work from queueing, replies, and blocked work', () => {
 const worker = {id:'task',callerAgentId:'a',targetAgentId:'b',status:'working'};
 assert.equal(taskOfficeActivity(worker).flow,'active');
 for (const status of ['queued','starting']) assert.equal(taskOfficeActivity({...worker,status}).flow,'pending');
 const reply = taskOfficeActivity({...worker,status:'needs_reply'});
 assert.equal(reply.flow,'reply'); assert.match(reply.workerLabel,/waiting for requester/i);
 for (const status of ['needs_user_action','blocked_resource']) assert.equal(taskOfficeActivity({...worker,status}).flow,'paused');
 for (const status of ['completed','failed','cancelled','interrupted']) assert.equal(taskOfficeActivity({...worker,status}).flow,'none');
});

test('elapsed and usage describe the actual attempt and freeze after completion',()=>{
 const start='2026-01-01T00:00:00Z',now=Date.parse(start)+65000;
 const task={status:'working',createdAt:start,currentAttemptId:'new',attempts:[{id:'old',startedAt:start,usage:{tokens:9999}},{id:'new',startedAt:start,usage:{inputTokens:12,outputTokens:4,cost:0}}]};
 assert.equal(taskOfficeMetrics(task,now).elapsed,'Attempt elapsed 1m 5s');
 assert.match(taskOfficeMetrics(task,now).usage,/12 input tokens.*4 output tokens.*\$0\.0000/);
 assert.doesNotMatch(taskOfficeMetrics(task,now).usage,/9999|9,999/);
 const done={...task,status:'completed',updatedAt:new Date(now).toISOString()};
 assert.equal(taskOfficeMetrics(done,now+999000).elapsed,'Attempt elapsed 1m 5s');
 assert.equal(taskOfficeMetrics({status:'working',attempts:[{usage:{tokens:-1,cost:NaN}}]},now).usage,'Usage unavailable');
 assert.equal(taskOfficeMetrics({status:'working'},now).elapsed,'Elapsed unavailable');
 assert.equal(taskOfficeMetrics({status:'working',createdAt:start,attempts:[{id:'unknown-start'}]},now).elapsed,'Since requested 1m 5s');
});

test('Office pins outrank sorting, activity puts attention first, and default order remains stable',()=>{
 const agents=[{id:'z',name:'Zulu'},{id:'a',name:'Alpha'},{id:'m',name:'Middle'}];
 const activities=new Map([['a',{status:'working'}],['m',{status:'approval'}]]);
 const ids=options=>officeDesks(agents,[],options).map(d=>d.agent.id);
 assert.deepEqual(ids({}),['z','a','m']);
 assert.deepEqual(ids({sort:'name'}),['a','m','z']);
 assert.deepEqual(ids({sort:'activity',activities}),['m','a','z']);
 assert.deepEqual(ids({sort:'activity',activities,pinnedAgents:['z']}),['z','m','a']);
 assert.deepEqual(agents.map(a=>a.id),['z','a','m'],'sorting must not reorder shared agent registry');
});
