import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';

const source = await readFile(new URL('../src/main/main.js', import.meta.url), 'utf8');
function harness({ failure = false } = {}) {
 const app = new EventEmitter(), calls = [];
 let finish;
 const stopped = new Promise((resolve, reject) => { finish = () => failure ? reject(new Error('Synthetic persistence failure')) : resolve(); });
 const context = { app, collaborationQuitReady:false, collaborationClosing:false,
  collaboration:{close(){calls.push('runtime');return stopped;}},
  appControl:{async close(){calls.push('transport');}},
  console:{warn(){calls.push('diagnostic');}}
 };
 app.quit = () => calls.push('quit');
 vm.runInNewContext(source.slice(source.lastIndexOf("app.on('will-quit'")),context);
 return { app,calls,finish,context };
}
const event = () => ({defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}});
const flush = () => new Promise(resolve=>setImmediate(resolve));

test('renderer veto before will-quit leaves workers and scoped tool connections alive', async()=>{
 const f=harness();
 f.app.emit('before-quit',event());
 // A beforeunload veto means Electron never emits will-quit.
 await flush();assert.deepEqual(f.calls,[]);assert.equal(f.context.collaborationClosing,false);
});

test('accepted quit waits for runtime shutdown once before revoking transport and quitting again',async()=>{
 const f=harness(), first=event();f.app.emit('will-quit',first);
 assert.equal(first.defaultPrevented,true);assert.deepEqual(f.calls,['runtime']);
 const duplicate=event();f.app.emit('will-quit',duplicate);
 assert.equal(duplicate.defaultPrevented,true);assert.deepEqual(f.calls,['runtime']);
 f.finish();await flush();
 assert.deepEqual(f.calls,['runtime','transport','quit']);
 const final=event();f.app.emit('will-quit',final);
 assert.equal(final.defaultPrevented,false);assert.deepEqual(f.calls,['runtime','transport','quit']);
});

test('runtime shutdown failure is diagnosed but does not strand final app quit',async()=>{
 const f=harness({failure:true});f.app.emit('will-quit',event());f.finish();await flush();
 assert.deepEqual(f.calls,['runtime','diagnostic','transport','quit']);
});

test('terminal End Session uses captured caller identity and awaits worker shutdown without touching a specialist terminal',async()=>{
 const calls=[],caller={agentId:'alpha',sessionId:'caller-uuid'};let finish;
 const workerStopped=new Promise(resolve=>{finish=resolve;});
 const owned={appContext:caller,monitor:{dispose(){calls.push('monitor');}},appControl:{dispose(){calls.push('revoke');}},process:{kill(){calls.push('kill');}}};
 const specialist={process:{kill(){throw Error('Unrelated manual specialist must survive');}}};
 const context={terminalSessions:new Map([['1:alpha',owned],['1:beta',specialist]]),runningAgentPowerKeys:new Set(['1:alpha','1:beta']),waitForTerminalExit:async()=>{},rememberConversation:async()=>{},syncSleepBlocker(){},collaboration:{endSession(c){assert.equal(c,caller);calls.push('workers');return workerStopped;}}};
 const start=source.indexOf('function stopTerminalSession('),end=source.indexOf('\nfunction stopWindowTerminalSessions',start);
 vm.runInNewContext(source.slice(start,end),context);
 let complete=false;const stopping=context.stopTerminalSession('1:alpha').then(()=>{complete=true;});
 await flush();assert.equal(complete,false);assert.deepEqual(calls,['monitor','revoke','workers','kill']);
 assert.equal(context.terminalSessions.has('1:beta'),true);assert.equal(context.runningAgentPowerKeys.has('1:beta'),true);
 finish();await stopping;assert.equal(complete,true);
});
