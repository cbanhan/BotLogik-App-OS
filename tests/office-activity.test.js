import test from 'node:test';
import assert from 'node:assert/strict';
import { projectOfficeActivity } from '../src/renderer/office-activity.js';
import { officeDesks } from '../src/renderer/office-scene.js';

test('Office distinguishes live sessions from confirmed work and blocking prompts',()=>{
 assert.equal(projectOfficeActivity({processStatus:'running'}).status,'idle');
 assert.equal(projectOfficeActivity({processStatus:'running'}).label,'Session open');
 for(const [state,status] of Object.entries({working:'working','needs-input':'waiting','needs-approval':'approval',ready:'idle','session-open':'idle'})) {
  assert.equal(projectOfficeActivity({processStatus:'running',activity:{state}}).status,status);
 }
 assert.equal(projectOfficeActivity({processStatus:'stopped',activity:{state:'working'}}).status,'idle','stale working hooks cannot animate a stopped session');
 assert.equal(projectOfficeActivity({starting:true}).status,'starting');
});

test('scheduled work requires live working evidence and remains identifiable separately from manual work',()=>{
 assert.equal(projectOfficeActivity({scheduled:true,processStatus:'running'}).status,'idle');
 const working=projectOfficeActivity({scheduled:true,processStatus:'running',activity:{state:'working'}});
 assert.equal(working.status,'working');assert.equal(working.source,'scheduled');assert.equal(working.label,'Scheduled · Working');
 const waiting=projectOfficeActivity({scheduled:true,processStatus:'running',activity:{state:'needs-approval'}});
 assert.equal(waiting.status,'approval');assert.match(waiting.label,/Scheduled/);
});

test('OpenRouter approval pauses working even while its request remains busy',()=>{
 assert.equal(projectOfficeActivity({router:{busy:true,pending:null}}).status,'working');
 assert.equal(projectOfficeActivity({router:{busy:true,pending:{id:'approval'}}}).status,'approval');
 assert.equal(projectOfficeActivity({router:{busy:false,pending:null}}).status,'idle');
 assert.equal(projectOfficeActivity({router:{busy:true}}).source,'openrouter');
});

test('active and attention filters include solo activity without creating collaboration helpers',()=>{
 const agents=['working','approval','idle'].map(id=>({id,name:id}));
 const activities=new Map(agents.map(a=>[a.id,{status:a.id}]));
 const active=officeDesks(agents,[],{filter:'active',activities});
 assert.deepEqual(active.map(d=>d.agent.id),['working','approval']);
 assert.ok(active.every(d=>d.helpers.length===0));
 assert.deepEqual(officeDesks(agents,[],{filter:'attention',activities}).map(d=>d.agent.id),['approval']);
});

test('Office carries observed description, timestamp, and usage scope without inventing missing metadata',()=>{
 const absent=projectOfficeActivity({processStatus:'running'});
 assert.equal(Object.hasOwn(absent,'description'),false);assert.equal(Object.hasOwn(absent,'startedAt'),false);assert.equal(Object.hasOwn(absent,'usage'),false);
 const usage={requests:7,scope:'conversation'};
 const actual=projectOfficeActivity({router:{busy:true},description:'Read <literal> evidence',startedAt:'2026-01-01T00:00:00Z',usage});
 assert.equal(actual.description,'Read <literal> evidence');assert.equal(actual.startedAt,'2026-01-01T00:00:00Z');assert.deepEqual(actual.usage,usage);
 assert.equal(Object.hasOwn(projectOfficeActivity({startedAt:'invalid'}),'startedAt'),false);
 assert.equal(projectOfficeActivity({router:{busy:false,error:'Synthetic provider error'}}).status,'error');
});
