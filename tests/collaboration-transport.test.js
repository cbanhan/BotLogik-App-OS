import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAppControlBridge } from '../src/main/app-control.js';
import { createCollaborationManager } from '../src/main/collaboration-manager.js';
import { createCollaborationStore } from '../src/main/collaboration-store.js';
import { createCollaborationTools } from '../src/main/collaboration-tools.js';

async function rpc(connection, name, args) {
  const url = connection.args[0] === '--mcp-config' ? JSON.parse(connection.args[1]).mcpServers.botlogik.url
    : JSON.parse(connection.args.find(arg => arg.startsWith('mcp_servers.botlogik.url=')).slice('mcp_servers.botlogik.url='.length));
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${connection.env.BOTLOGIK_CONTROL_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: Math.random().toString(), method: 'tools/call', params: { name, arguments: args } }) });
  const payload = await response.json();
  if (payload.result?.isError) throw new Error(payload.result.content[0].text);
  return JSON.parse(payload.result.content[0].text);
}
test('real authenticated MCP connects caller wait to worker result; late adapter text cannot overwrite report', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'botlogik-transport-')));
  const agents = await Promise.all(['caller', 'worker'].map(async id => { const path = join(directory, id); await mkdir(path); await writeFile(join(path, 'agent.md'), 'Verify facts.'); return { id, path }; }));
  let tools, release;
  const gate = new Promise(resolve => { release = resolve; });
  const bridge = createAppControlBridge({ toolsFor: context => tools.toolsFor(context), executeTool: (context, name, args, signal) => tools.execute(context, name, args, signal) });
  const store = createCollaborationStore({ directory: join(directory, 'state') });
  const manager = createCollaborationManager({ store, getAgents: async () => agents, prepareWorker: context => bridge.prepare('claude', context), providers: { claude: { async run({ task, toolsConfig, emit }) {
    await emit({ type: 'started', conversationId: 'worker-thread' }); await gate;
    await rpc(toolsConfig, 'report_collaboration', { taskId: task.id, kind: 'final_result', content: 'Committed source-backed report.' });
    return { kind: 'completed', content: 'Late stale adapter response' };
  } } } });
  tools = createCollaborationTools({ manager });
  t.after(async () => { release(); await manager.close(); await bridge.close(); await rm(directory, { recursive: true, force: true }); });
  await manager.ready;
  const relation = await manager.saveRelationship({ callerAgentId: 'caller', targetAgentId: 'worker', provider: 'claude', description: 'Research claims.', instructionFile: 'agent.md' });
  const caller = await bridge.prepare('claude', { role: 'caller', agentId: 'caller', sessionId: 'manual-caller' });
  const task = await rpc(caller, 'request_collaboration', { relationshipId: relation.id, brief: 'Find evidence.', idempotencyKey: 'unique-request' });
  let current;
  for (let i = 0; i < 100; i++) { current = await manager.getTask({ role: 'user' }, { taskId: task.id }); if (current.status === 'working') break; await new Promise(r => setTimeout(r, 5)); }
  assert.equal(current.status, 'working');
  const started = Date.now();
  const waiting = rpc(caller, 'wait_for_collaboration', { taskId: task.id, afterSequence: current.sequence, timeoutMs: 30000 });
  release();
  const result = await waiting;
  assert.equal(result.status, 'completed'); assert.equal(result.result.content, 'Committed source-backed report.'); assert.ok(Date.now() - started < 2000);
  await assert.rejects(rpc(caller, 'report_collaboration', { taskId: task.id, kind: 'final_result', content: 'Forged' }), /Unknown app tool/);
  const later = await manager.getTask({ role: 'user' }, { taskId: task.id }); assert.equal(later.result.content, 'Committed source-backed report.');
});

for (const callerProvider of ['claude', 'codex', 'openrouter']) {
  for (const workerProvider of ['claude', 'codex', 'openrouter']) {
    test(`provider routing ${callerProvider} caller → ${workerProvider} worker preserves scopes and independent sessions`, async t => {
      const directory = await realpath(await mkdtemp(join(tmpdir(), 'botlogik-provider-matrix-')));
      const agents = await Promise.all(['requester', 'specialist'].map(async id => {
        const path = join(directory, id); await mkdir(path); await writeFile(join(path, 'agent.md'), 'Synthetic specialist: verify supplied facts.'); return { id, path };
      }));
      let manager, tools;
      const bridge = createAppControlBridge({ toolsFor: context => tools.toolsFor(context), executeTool: (context, name, args, signal) => tools.execute(context, name, args, signal) });
      const launches = [];
      const providers = Object.fromEntries(['claude', 'codex', 'openrouter'].map(provider => [provider, { async run({ task, attempt, agent, context, toolsConfig, emit }) {
        launches.push({ provider, attemptId: attempt.id, agentId: agent.id, root: agent.path, conversationId: `thread-${provider}-${attempt.id}` });
        assert.equal(provider, workerProvider);
        assert.equal(task.relationshipSnapshot.provider, workerProvider);
        assert.equal(agent.id, 'specialist'); assert.equal(context.agentId, 'specialist');
        assert.equal(context.role, 'worker'); assert.equal(context.taskId, task.id); assert.equal(context.attemptId, attempt.id);
        assert.notEqual(context.sessionId, `manual-${callerProvider}`);
        assert.notEqual(context.sessionId, 'existing-specialist-manual-session');
        assert.match(context.prompt, /Synthetic specialist/);
        await emit({ type: 'started', conversationId: `thread-${provider}-${attempt.id}` });
        const report = { taskId: task.id, kind: 'final_result', content: `Evidence delivered through ${provider}.` };
        if (provider === 'openrouter') {
          assert.deepEqual(toolsConfig, {});
          await tools.execute(context, 'report_collaboration', report);
        } else {
          assert.ok(toolsConfig.env.BOTLOGIK_CONTROL_TOKEN);
          assert.equal(toolsConfig.args[0], provider === 'claude' ? '--mcp-config' : '-c');
          await rpc(toolsConfig, 'report_collaboration', report);
        }
        return { kind: 'completed', content: 'Do not overwrite the committed worker report.' };
      } }]));
      const store = createCollaborationStore({ directory: join(directory, 'state') });
      manager = createCollaborationManager({ store, getAgents: async () => agents, providers, prepareWorker: async context => {
        const task = await manager.getTask(context, { taskId: context.taskId });
        return task.relationshipSnapshot.provider === 'openrouter' ? {} : bridge.prepare(task.relationshipSnapshot.provider, context);
      } });
      tools = createCollaborationTools({ manager });
      t.after(async () => { await manager.close(); await bridge.close(); await rm(directory, { recursive: true, force: true }); });
      await manager.ready;
      const relationship = await manager.saveRelationship({ callerAgentId: 'requester', targetAgentId: 'specialist', provider: workerProvider, description: 'Verify this narrowly scoped brief.', instructionFile: 'agent.md' });
      const callerContext = { role: 'caller', agentId: 'requester', sessionId: `manual-${callerProvider}`, conversationId: `conversation-${callerProvider}` };
      const connection = callerProvider === 'openrouter' ? null : await bridge.prepare(callerProvider, callerContext);
      const dispatch = (name, args) => connection ? rpc(connection, name, args) : tools.execute(callerContext, name, args);
      const cards = await dispatch('list_collaborators', {});
      assert.equal(cards[0].provider, workerProvider);
      const request = { relationshipId: relationship.id, brief: 'Verify the supplied synthetic fact.', idempotencyKey: `matrix-${callerProvider}-${workerProvider}` };
      const task = await dispatch('request_collaboration', request);
      assert.equal(task.targetRoot, undefined, 'Caller receives no internal worker filesystem identity');
      assert.equal((await dispatch('request_collaboration', request)).id, task.id);
      let result = await dispatch('get_collaboration', { taskId: task.id });
      for (let n = 0; n < 20 && result.status !== 'completed'; n++) result = await dispatch('wait_for_collaboration', { taskId: task.id, afterSequence: result.cursor, timeoutMs: 1000 });
      assert.equal(result.status, 'completed');
      assert.equal(result.result.content, `Evidence delivered through ${workerProvider}.`);
      assert.equal(launches.length, 1); assert.equal(launches[0].root, agents[1].path);
      const saved = await manager.getTask({ role: 'user' }, { taskId: task.id });
      assert.equal(saved.attempts[0].conversationId, launches[0].conversationId);
      await assert.rejects(dispatch('report_collaboration', { taskId: task.id, kind: 'final_result', content: 'Caller spoof' }), /Unknown app tool|cannot access/);
      const intruder = { ...callerContext, sessionId: 'unrelated-session', conversationId: 'unrelated-conversation' };
      if (callerProvider === 'openrouter') await assert.rejects(tools.execute(intruder, 'get_collaboration', { taskId: task.id }), /cannot access/);
      else { const other = await bridge.prepare(callerProvider, intruder); await assert.rejects(rpc(other, 'get_collaboration', { taskId: task.id }), /cannot access/); other.dispose(); }
      connection?.dispose();
    });
  }
}
