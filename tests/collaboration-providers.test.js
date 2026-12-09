import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createClaudeProvider, claudeArguments } from '../src/main/collaboration-providers/claude.js';
import { createOpenRouterProvider } from '../src/main/collaboration-providers/openrouter.js';
import { createCodexProvider, codexArguments } from '../src/main/collaboration-providers/codex.js';
import { runJSONProcess } from '../src/main/collaboration-providers/process.js';
function fixture(records, code = 0) {
  const launches = [];
  const spawnProcess = (command, args, options) => {
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => queueMicrotask(() => child.emit('close', null, 'SIGKILL'));
    launches.push({ command, args, options, child });
    child.stdin.on('finish', () => queueMicrotask(() => { for (const record of records) child.stdout.write(JSON.stringify(record) + '\n'); child.emit('close', code, null); }));
    return child;
  };
  return { spawnProcess, launches, command: '/fixture/provider', env: {} };
}
const input = { root: '/fixture', taskId: 'task', attemptId: 'attempt', prompt: 'Inspect only' };
test('Claude uses independent exact sessions, structured results, and no permission bypass', async () => {
  const f = fixture([{ type: 'system', subtype: 'init', session_id: 'session' }, { type: 'result', subtype: 'success', result: 'Report', usage: { input_tokens: 1 } }]);
  const events = [];
  const outcome = await createClaudeProvider(f).start({ ...input, onEvent: e => events.push(e) });
  assert.equal(outcome.status, 'completed'); assert.equal(outcome.result, 'Report'); assert.equal(outcome.conversationId, 'session');
  assert.equal(f.launches[0].options.cwd, input.root); assert.equal(events[0].type, 'started');
  assert.equal(f.launches[0].args.includes('--dangerously-skip-permissions'), false);
  const args = claudeArguments({ conversationId: 'exact' }); assert.equal(args[args.indexOf('--resume') + 1], 'exact'); assert.match(args[args.indexOf('--allowedTools') + 1], /mcp__botlogik__report_collaboration/);
});
test('Claude auth and permission failures are actionable; exit zero without result is failure', async () => {
  const denied = fixture([{ type: 'result', subtype: 'success', result: 'Could not run', permission_denials: [{ tool_name: 'Bash' }] }]);
  assert.equal((await createClaudeProvider(denied).start(input)).error.code, 'approval_required');
  const auth = fixture([{ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Authentication required; token=secret'] }]);
  const outcome = await createClaudeProvider(auth).start(input);
  assert.equal(outcome.status, 'needs_user_action'); assert.equal(outcome.error.code, 'auth_required'); assert.doesNotMatch(outcome.error.message, /secret/);
  assert.equal((await createClaudeProvider(fixture([])).start(input)).status, 'failed');
});
test('Codex requires final agent message AND completed turn, retaining exact thread', async () => {
  const f = fixture([{ type: 'thread.started', thread_id: 'thread' }, { type: 'item.completed', item: { type: 'agent_message', text: 'Findings' } }, { type: 'turn.completed', usage: { input_tokens: 2 } }]);
  const outcome = await createCodexProvider(f).start(input);
  assert.equal(outcome.status, 'completed'); assert.equal(outcome.conversationId, 'thread');
  const args = codexArguments({ conversationId: 'thread' });
  assert.ok(args.includes('resume')); assert.deepEqual(args.slice(-2), ['thread', '-']); assert.ok(args.includes('sandbox_mode="read-only"'));
  const incomplete = fixture([{ type: 'item.completed', item: { type: 'agent_message', text: 'Partial' } }]);
  assert.equal((await createCodexProvider(incomplete).start(input)).error.code, 'invalid_output');
});
test('process cancellation settles and terminates its child without waiting for timeout', async () => {
  const controller = new AbortController(); let killed = false;
  const spawnProcess = () => { const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => { killed = true; queueMicrotask(() => child.emit('close', null, 'SIGKILL')); }; return child; };
  const run = runJSONProcess({ command: 'fixture', args: [], prompt: '', signal: controller.signal, spawnProcess, onRecord() {} });
  controller.abort(); assert.equal((await run).aborted, true); assert.equal(killed, true);
});

test('capability discovery rejects old versions or missing flags without model execution', async () => {
  const { probeCollaborationProvider } = await import('../src/main/collaboration-providers/capabilities.js');
  const calls = [];
  const execFileImpl = async (_command, args) => { calls.push(args); return { stdout: args[0] === '--version' ? 'Claude Code 2.1.100' : '--output-format --permission-mode --permission-prompts --allowedTools --resume --system-prompt-snapshot' }; };
  const result = await probeCollaborationProvider('claude', { command: '/fixture', execFileImpl });
  assert.equal(result.available, false); assert.equal(result.code, 'unsupported_version');
  assert.deepEqual(calls, [['--version'], ['--help']]);
  const missing = await probeCollaborationProvider('codex', { command: '/fixture', execFileImpl: async (_c, args) => ({ stdout: args[0] === '--version' ? 'codex-cli 0.174.0' : '--json' }) });
  assert.equal(missing.available, false);
});

test('expired authentication is actionable without mistaking cache expiry for login failure', async () => {
  const { failure } = await import('../src/main/collaboration-providers/process.js');
  for (const message of ['OAuth token expired', 'Access token has expired. Sign in again.', 'Refresh-token expired', 'Your session has expired.', 'Session expired. Please log in again.']) {
    assert.equal(failure(message).error.code, 'auth_required', message);
    assert.equal(failure(message).kind, 'needs_user_action');
  }
  assert.equal(failure('The cache entry expired.').error.code, 'provider_error');
  assert.equal(failure('Browser cache session expired during cleanup').error.code, 'provider_error');
});

test('managed adapter respects manager cancellation rather than a second wall-clock deadline', async () => {
  const f = fixture([]);
  const spawnProcess = (command, args, options) => {
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => queueMicrotask(() => child.emit('close', null, 'SIGKILL'));
    child.stdin.on('finish', () => setTimeout(() => { child.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'Completed after a suspended wait.' }) + '\n'); child.emit('close', 0, null); }, 25));
    return child;
  };
  const outcome = await createClaudeProvider({ ...f, spawnProcess }).run({ task: { id: 'task', relationshipSnapshot: {} }, attempt: { id: 'attempt' }, agent: { path: '/fixture' }, context: 'Inspect', timeoutMs: 1, signal: new AbortController().signal });
  assert.equal(outcome.kind, 'completed');
});

test('failed event persistence kills a still-running worker and returns a typed error immediately', async () => {
  let killed = false;
  const spawnProcess = () => {
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { killed = true; queueMicrotask(() => child.emit('close', null, 'SIGKILL')); };
    child.stdin.on('finish', () => child.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'worker' }) + '\n'));
    return child;
  };
  const outcome = await createClaudeProvider({ spawnProcess, command: '/fixture', env: {} }).start({ ...input, timeoutMs: 1000, onEvent: async () => { throw new Error('Disk write failed'); } });
  assert.equal(killed, true); assert.equal(outcome.status, 'failed'); assert.equal(outcome.error.code, 'event_delivery_failed');
});

test('UTF-8 final reports survive stdout chunks split inside a codepoint', async () => {
  const text = 'Verified: café 🌈';
  const spawnProcess = () => {
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    child.stdin.on('finish', () => {
      const bytes = Buffer.from(JSON.stringify({ type: 'result', subtype: 'success', result: text }) + '\n');
      const point = bytes.indexOf(Buffer.from('🌈')) + 2;
      child.stdout.write(bytes.subarray(0, point)); child.stdout.write(bytes.subarray(point)); child.emit('close', 0, null);
    });
    return child;
  };
  const outcome = await createClaudeProvider({ spawnProcess, command: '/fixture', env: {} }).start(input);
  assert.equal(outcome.result, text);
});

test('Codex explicit command permission denial blocks completion, ordinary nonzero exit does not', async () => {
  const records = output => [
    { type: 'item.completed', item: { type: 'command_execution', exit_code: 1, aggregated_output: output } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Final response' } }, { type: 'turn.completed' }
  ];
  const blocked = await createCodexProvider(fixture(records('touch: output: Read-only file system'))).start(input);
  assert.equal(blocked.status, 'needs_user_action'); assert.equal(blocked.error.code, 'approval_required');
  assert.equal((await createCodexProvider(fixture(records('No matching text found'))).start(input)).status, 'completed');
  assert.ok(codexArguments({}).includes('mcp_servers.botlogik.tools.read_collaboration_artifact.approval_mode="approve"'));
  assert.match(claudeArguments({}).join(' '), /mcp__botlogik__read_collaboration_artifact/);
});

test('OpenRouter resumed worker reports observed attempt requests, never cumulative or unverifiable token/cost totals', async()=>{
 let requests=40;const ids=[];
 const router={async get(root,id){ids.push(id);return {usage:{requests,tokens:7000,cost:0},messages:[{role:'assistant',content:'Verified report'}]};},async send(){requests+=2;}};
 const provider=createOpenRouterProvider({router});
 const first=await provider.run({...input,conversationId:'exact-worker-conversation'});
 assert.equal(first.kind,'completed');assert.deepEqual(first.usage,{requests:2});
 const resumed=await provider.run({...input,attemptId:'later',conversationId:first.conversationId});
 assert.deepEqual(resumed.usage,{requests:2});assert.equal(requests,44);
 assert.ok(ids.every(id=>id==='exact-worker-conversation'));
});

test('OpenRouter omits attempt usage when request counters are missing, invalid, or reset',async()=>{
 for(const [before,after] of [[undefined,2],[4,undefined],[4,2],[-1,2],[1.5,3],[0,NaN]]) {
  let sent=false;
  const router={async get(){return {usage:{requests:sent?after:before,tokens:0,cost:0.25,costReported:true},messages:[{role:'assistant',content:'Report'}]};},async send(){sent=true;}};
  const result=await createOpenRouterProvider({router}).run({...input,conversationId:'same'});
  assert.equal(result.kind,'completed');assert.equal(Object.hasOwn(result,'usage'),false);
 }
});

test('OpenRouter new worker snapshots its new chat baseline before sending',async()=>{
 const calls=[];let requests=0;
 const router={async modelPreference(){return {model:'synthetic'};},async create(){calls.push('create');return {id:'new-worker'};},async get(root,id){calls.push('get:'+id);return {usage:{requests},messages:[{role:'assistant',content:'Report'}]};},async send(){calls.push('send');requests++;}};
 const result=await createOpenRouterProvider({router}).run(input);
 assert.deepEqual(calls,['create','get:new-worker','send','get:new-worker']);
 assert.deepEqual(result.usage,{requests:1});
});
