import { probeCollaborationProvider } from './capabilities.js';
import { providerAdapter, runJSONProcess, failure, providerEvents, cli } from './process.js';

export function codexArguments({ conversationId, model, reasoningEffort, toolsConfig = {} }) {
  const args = ['exec', '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"'];
  if (conversationId) args.push('resume');
  args.push('--json', '--skip-git-repo-check');
  if (model) args.push('--model', model);
  if (reasoningEffort && reasoningEffort !== 'default') args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoningEffort)}`);
  args.push(...(toolsConfig.args || []));
  for (const name of ['list_collaborators', 'request_collaboration', 'get_collaboration', 'send_collaboration_message', 'wait_for_collaboration', 'cancel_collaboration', 'report_collaboration', 'publish_collaboration_artifact', 'read_collaboration_artifact']) args.push('-c', `mcp_servers.botlogik.tools.${name}.approval_mode="approve"`);
  if (conversationId) args.push(conversationId);
  args.push('-');
  return args;
}
export function createCodexProvider({ env = process.env, spawnProcess, command, prepareConnection } = {}) {
  return providerAdapter(async input => {
    let connection;
    try {
      if (!spawnProcess) {
        const capability = await probeCollaborationProvider('codex', { env, command });
        if (!capability.available) return failure(capability.reason, capability.code);
      }
      connection = input.toolsConfig?.args || input.toolsConfig?.env ? input.toolsConfig : await prepareConnection?.(input) || {};
      const runEnv = { ...env, ...connection.env };
      let conversationId = input.conversationId, content = '', completed = false, providerError, permissionDenied, usage;
      const events = providerEvents(input);
      const result = await runJSONProcess({ ...input, signal: events.signal, command: await cli('codex', runEnv, command), args: codexArguments({ ...input, toolsConfig: connection }), env: runEnv, spawnProcess,
        onRecord(record) {
          if (record.type === 'thread.started') { conversationId = record.thread_id; events.emit({ type: 'started', conversationId }); }
          if (record.type === 'item.completed' && record.item?.type === 'agent_message') content = record.item.text || '';
          if (record.type === 'turn.completed') { completed = true; usage = record.usage; }
          if (record.type === 'item.completed' && record.item?.type === 'mcp_tool_call' && record.item.error) providerError = record.item.error.message || JSON.stringify(record.item.error);
          if (record.type === 'item.completed' && record.item?.type === 'command_execution' && record.item.exit_code !== 0
            && /permission denied|operation not permitted|read-only file system|sandbox[^\n]*(?:denied|blocked)|approval[^\n]*(?:required|denied|never)/i.test(record.item.aggregated_output || '')) permissionDenied = record.item.aggregated_output;
          if (record.type === 'turn.failed' || record.type === 'error') providerError = record.error?.message || record.message || 'Codex reported a failed turn.';
        } });
      const eventError = await events.settle();
      if (eventError) return { ...failure(eventError, 'event_delivery_failed'), conversationId };
      if (result.parseError) return { ...failure('Provider emitted malformed structured output.', 'invalid_output'), conversationId };
      if (result.aborted) return { kind: 'interrupted', conversationId };
      if (result.timedOut) return { ...failure('Worker exceeded its execution deadline.', 'limit_reached'), conversationId };
      if (permissionDenied) return { ...failure(permissionDenied, 'approval_required'), conversationId };
      if (result.error || providerError || result.exitCode !== 0) return { ...failure(result.error || providerError || result.stderr), conversationId };
      if (!completed || !content.trim()) return { ...failure('Codex exited without a completed turn and final report.', 'invalid_output'), conversationId };
      return { kind: 'completed', content, conversationId, usage: { inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens } };
    } catch (error) { return failure(error); }
    finally { connection?.dispose?.(); }
  });
}
