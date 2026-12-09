import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerOpenRouter } from '../src/main/openrouter-ipc.js';

test('IPC rejects subframes, unknown workspaces, and launch conflicts before contacting a provider', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'router-ipc-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const handlers = new Map(), mainFrame = {}, sender = Object.assign(new EventEmitter(), { id: 1, mainFrame, send() {}, isDestroyed: () => false });
  const event = { sender, senderFrame: mainFrame };
  const opened = [];
  registerOpenRouter({ directory, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, BrowserWindow: { fromWebContents: s => s === sender }, safeStorage: { isEncryptionAvailable: () => false }, shell: { openExternal: url => opened.push(url) }, getAgents: async () => [{ id: 'a', path: directory }], canStart: async () => { throw new Error('Session conflict'); } });
  await assert.rejects(handlers.get('openrouter:status')({ sender, senderFrame: {} }), /app window/);
  await assert.rejects(handlers.get('openrouter:list')(event, { agentId: 'other', path: directory }), /connected workspace/);
  await assert.rejects(handlers.get('openrouter:create')(event, { agentId: 'a', path: directory, model: 'test/coder' }), /Session conflict/);
  await assert.rejects(handlers.get('openrouter:send')(event, { agentId: 'a', path: directory, id: 'anything', text: 'run' }), /Session conflict/);
  handlers.get('openrouter:openKeys')(event);
  assert.throws(() => handlers.get('openrouter:openLink')(event, 'javascript:alert(1)'), /Unsupported/);
  handlers.get('openrouter:openLink')(event, 'https://example.com/docs');
  assert.deepEqual(opened, ['https://openrouter.ai/settings/keys', 'https://example.com/docs']);
});

test('explicit End Session cancels only its live caller epoch; Stop preserves it and resume gets a fresh epoch', async t=>{
 const directory=await mkdtemp(join(tmpdir(),'router-end-session-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const handlers=new Map(), sends=[],stops=[],ended=[];
 const owner=id=>{const mainFrame={};return Object.assign(new EventEmitter(),{id,mainFrame,send(){},isDestroyed:()=>false});};
 const a=owner(1),b=owner(2),event=sender=>({sender,senderFrame:sender.mainFrame});
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const router=registerOpenRouter({directory,ipcMain:{handle:(n,f)=>handlers.set(n,f)},BrowserWindow:{fromWebContents:s=>[a,b].includes(s)},safeStorage:{isEncryptionAvailable:()=>false},shell:{},getAgents:async()=>[{id:'alpha',path:directory}],canStart:async()=>{},endCollaborationSession:async context=>{ended.push(context);await gate;}});
 router.send=async(root,owner,input,options)=>{sends.push({owner,id:input.id,sessionId:options.sessionId});};
 router.stop=async(root,owner,id)=>{stops.push({owner,id});};
 const args={agentId:'alpha',path:directory,id:'chat-same',text:'Synthetic'};
 await handlers.get('openrouter:send')(event(a),args);
 await handlers.get('openrouter:send')(event(b),args);
 await handlers.get('openrouter:stop')(event(a),args);
 assert.equal(ended.length,0);
 await handlers.get('openrouter:send')(event(a),args);
 assert.equal(sends[0].sessionId,sends[2].sessionId);
 let complete=false;
 const ending=handlers.get('openrouter:endSession')(event(a),{...args,conversationId:args.id}).then(()=>{complete=true;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(complete,false,'End Session waits for worker cancellation');
 assert.equal(ended.length,1);assert.equal(ended[0].sessionId,sends[0].sessionId);
 assert.notEqual(ended[0].sessionId,sends[1].sessionId);
 assert.deepEqual(stops.at(-1),{owner:1,id:'chat-same'});
 release();await ending;
 await handlers.get('openrouter:send')(event(a),args);
 assert.notEqual(sends.at(-1).sessionId,sends[0].sessionId);
 await handlers.get('openrouter:send')(event(b),args);
 assert.equal(sends.at(-1).sessionId,sends[1].sessionId);
 await assert.rejects(handlers.get('openrouter:endSession')({sender:a,senderFrame:{}},{...args,conversationId:args.id}),/app window/);
});

for (const pauseAt of ['workspace','canStart']) {
 test(`End Session rejects a send already paused in ${pauseAt}`,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'router-end-race-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const handlers=new Map(),mainFrame={},sender=Object.assign(new EventEmitter(),{id:1,mainFrame,send(){},isDestroyed:()=>false});
  const event={sender,senderFrame:mainFrame};let pause=false,release,entered;
  const gate=new Promise(r=>{release=r;}),atGate=new Promise(r=>{entered=r;});
  const block=async where=>{if(pause&&pauseAt===where){entered();await gate;}};
  const router=registerOpenRouter({directory,ipcMain:{handle:(n,f)=>handlers.set(n,f)},BrowserWindow:{fromWebContents:s=>s===sender},safeStorage:{isEncryptionAvailable:()=>false},shell:{},getAgents:async()=>{await block('workspace');return[{id:'alpha',path:directory}];},canStart:async()=>block('canStart')});
  let sends=0;router.send=async()=>{sends++;};router.stop=async()=>{};
  const input={agentId:'alpha',path:directory,id:'chat-id',text:'Synthetic'};
  await handlers.get('openrouter:send')(event,input);pause=true;
  const pending=handlers.get('openrouter:send')(event,input);
  const rejected=assert.rejects(pending,/session has ended/);
  await atGate;await handlers.get('openrouter:endSession')(event,{...input,conversationId:input.id});
  release();await rejected;assert.equal(sends,1);
 });
}
