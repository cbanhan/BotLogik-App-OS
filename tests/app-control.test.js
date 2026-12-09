import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createAppControlBridge, createNavigationRequests, appControlArgs } from '../src/main/app-control.js';
import { appTools, validateShowFiles } from '../src/shared/app-tools.js';
import { localTools } from '../src/main/openrouter-tools.js';

test('all providers share the show_files contract and reject invalid navigation', () => {
  assert.deepEqual(localTools.find(t => t.function.name === 'show_files').function.parameters, appTools[0].inputSchema);
  assert.deepEqual(validateShowFiles({ files: [{ path: 'version bump.md', ranges: [{ startLine: 33, endLine: 36 }] }] })[0].ranges, [{ startLine: 33, endLine: 36 }]);
  for (const path of ['/tmp/file', '../file', 'x/../file', 'x\\file', '.', 'x//file']) assert.throws(() => validateShowFiles({ files: [{ path }] }));
  for (const ranges of [[{ startLine: 0, endLine: 3 }], [{ startLine: 4, endLine: 3 }], [{ startLine: 1.5, endLine: 3 }], [{ startLine: 1, endLine: 10000001 }]]) assert.throws(() => validateShowFiles({ files: [{ path: 'a.md', ranges }] }));
  assert.throws(() => validateShowFiles({ files: Array(11).fill({ path: 'a.md' }) }));
  assert.throws(() => validateShowFiles({ files: [{ path: 'a.md' }, { path: 'a.md' }] }));
  assert.match(appControlArgs('claude', 'http://127.0.0.1:1/mcp')[1], /\$\{BOTLOGIK_CONTROL_TOKEN\}/);
  assert.match(appControlArgs('codex', 'http://127.0.0.1:1/mcp').join(' '), /bearer_token_env_var/);
});

test('authenticated MCP supports discovery, calls, workspace binding, and revocation', async t => {
  const calls = [];
  const bridge = createAppControlBridge({ execute: async (context, args) => { calls.push({ context, args }); return { focused: args.files[0].path }; } });
  t.after(() => bridge.close());
  const session = await bridge.prepare('claude', { agentId: 'one' });
  const url = JSON.parse(session.args[1]).mcpServers.botlogik.url;
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${session.env.BOTLOGIK_CONTROL_TOKEN}` };
  const rpc = async (method, params) => (await fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  assert.equal((await fetch(url, { method: 'POST' })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Origin: 'https://example.com' } })).status, 403);
  assert.equal((await fetch(url, { headers })).status, 405);
  assert.equal((await rpc('initialize', { protocolVersion: '2025-11-25' })).result.protocolVersion, '2025-03-26');
  assert.equal((await rpc('tools/list')).result.tools[0].name, 'show_files');
  const args = { files: [{ path: 'a.md' }] };
  assert.equal((await rpc('tools/call', { name: 'show_files', arguments: args })).result.isError, undefined);
  assert.deepEqual(calls, [{ context: { agentId: 'one' }, args }]);
  assert.equal((await rpc('tools/call', { name: 'run_command' })).result.isError, true);
  session.dispose();
  assert.equal((await fetch(url, { method: 'POST', headers })).status, 403);
});

class Owner extends EventEmitter {
  sent = [];
  isDestroyed() { return false; }
  send(channel, payload) { this.sent.push({ channel, payload }); }
}
test('navigation awaits owning-window acknowledgement; rejects cancellation and timeout', async () => {
  const navigation = createNavigationRequests({ timeout: 20 });
  const owner = new Owner(), other = new Owner(), controller = new AbortController();
  const first = navigation.request(owner, { agentId: 'one' }, controller.signal);
  const id = owner.sent[0].payload.id;
  assert.throws(() => navigation.request(owner, {}, controller.signal), /in progress/);
  assert.equal(navigation.acknowledge(other, { id, result: {} }), false);
  navigation.acknowledge(owner, { id, result: { focused: 'a.md' } });
  assert.deepEqual(await first, { focused: 'a.md' });
  const cancelled = navigation.request(owner, {}, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, /stopped/);
  await assert.rejects(navigation.request(owner, {}, new AbortController().signal), /timed out/);
  assert.equal(navigation.acknowledge(owner, { id }), false);
});

test('ending a terminal session aborts an in-flight MCP tool', async t => {
  let began;
  const started = new Promise(resolve => { began = resolve; });
  const bridge = createAppControlBridge({ execute: async (_context, _args, signal) => {
    began();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Session ended')), { once: true }));
  } });
  t.after(() => bridge.close());
  const session = await bridge.prepare('claude', {});
  const url = JSON.parse(session.args[1]).mcpServers.botlogik.url;
  const response = fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${session.env.BOTLOGIK_CONTROL_TOKEN}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'show_files', arguments: {} } }) });
  await started;
  session.dispose();
  assert.equal((await (await response).json()).result.isError, true);
});

test('MCP cancellation notifications abort only their own tool call', async t => {
  let began;
  const started = new Promise(resolve => { began = resolve; });
  const bridge = createAppControlBridge({ execute: async (_context, _args, signal) => {
    began();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true }));
  } });
  t.after(() => bridge.close());
  const session = await bridge.prepare('claude', {});
  const url = JSON.parse(session.args[1]).mcpServers.botlogik.url;
  const headers = { Authorization: `Bearer ${session.env.BOTLOGIK_CONTROL_TOKEN}` };
  const post = message => fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...message }) });
  const response = post({ id: 3, method: 'tools/call', params: { name: 'show_files', arguments: {} } });
  await started;
  assert.equal((await post({ method: 'notifications/cancelled', params: { requestId: 3 } })).status, 202);
  assert.equal((await (await response).json()).result.isError, true);
});

test('collaboration tools are session scoped and independent of navigation', async t => {
  const schemas = [{ name: 'wait_for_collaboration', inputSchema: { type: 'object' } }];
  const seen = [];
  const bridge = createAppControlBridge({
    execute: () => { throw new Error('Navigation must not run'); },
    toolsFor: context => context.role === 'worker' ? schemas : appTools,
    instructionsFor: context => `Role: ${context.role}`,
    executeTool: async (context, name, args, signal) => {
      signal.throwIfAborted(); seen.push({ context, name, args }); return { state: 'completed' };
    }
  });
  t.after(() => bridge.close());
  const session = await bridge.prepare('claude', { role: 'worker', taskId: 'task-one' });
  const url = JSON.parse(session.args[1]).mcpServers.botlogik.url;
  const rpc = async (method, params) => (await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${session.env.BOTLOGIK_CONTROL_TOKEN}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  assert.equal((await rpc('initialize')).result.instructions, 'Role: worker');
  assert.deepEqual((await rpc('tools/list')).result.tools, schemas);
  assert.equal((await rpc('tools/call', { name: 'show_files', arguments: {} })).result.isError, true);
  const result = await rpc('tools/call', { name: 'wait_for_collaboration', arguments: { taskId: 'task-one' } });
  assert.equal(JSON.parse(result.result.content[0].text).state, 'completed');
  assert.equal(seen[0].context.taskId, 'task-one');
});
