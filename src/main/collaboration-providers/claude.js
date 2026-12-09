import { probeCollaborationProvider } from './capabilities.js';
import { providerAdapter, runJSONProcess, failure, providerEvents, cli, sessionId } from './process.js';

export function claudeArguments({ conversationId, model, reasoningEffort, toolsConfig = {} }) {
  const args = ['--print', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'manual', '--permission-prompts', 'none'];
  args.push(conversationId ? '--resume' : '--session-id', conversationId || sessionId());
  if (model) args.push('--model', model);
  if (reasoningEffort && reasoningEffort !== 'default') args.push('--effort', reasoningEffort);
  args.push('--allowedTools', ['list_collaborators', 'request_collaboration', 'get_collaboration', 'send_collaboration_message', 'wait_for_collaboration', 'cancel_collaboration', 'report_collaboration', 'publish_collaboration_artifact', 'read_collaboration_artifact'].map(name => 'mcp__botlogik__' + name).join(','));
  args.push(...(toolsConfig.args || []));
  return args;
}
export function createClaudeProvider({ env = process.env, spawnProcess, command, prepareConnection } = {}) {
  return providerAdapter(async input => {
    let connection;
    try {
      if (!spawnProcess) {
        const capability = await probeCollaborationProvider('claude', { env, command });
        if (!capability.available) return failure(capability.reason, capability.code);
      }
      connection = input.toolsConfig?.args || input.toolsConfig?.env ? input.toolsConfig : await prepareConnection?.(input) || {};
      const runEnv = { ...env, ...connection.env };
      const args = claudeArguments({ ...input, toolsConfig: connection });
      let conversationId = input.conversationId || args[args.indexOf('--session-id') + 1], final, providerError;
      const events = providerEvents(input);
      const result = await runJSONProcess({ ...input, signal: events.signal, command: await cli('claude', runEnv, command), args, env: runEnv, spawnProcess,
        onRecord(record) {
          if (record.session_id) conversationId = record.session_id;
          if (record.type === 'system' && record.subtype === 'init') events.emit({ type: 'started', conversationId });
          if (record.type === 'result') final = record;
          if (record.type === 'error') providerError = record.error?.message || record.message;
        } });
      const eventError = await events.settle();
      if (eventError) return { ...failure(eventError, 'event_delivery_failed'), conversationId };
      if (result.parseError) return { ...failure('Provider emitted malformed structured output.', 'invalid_output'), conversationId };
      if (result.aborted) return { kind: 'interrupted', conversationId };
      if (result.timedOut) return { ...failure('Worker exceeded its execution deadline.', 'limit_reached'), conversationId };
      if (result.error || providerError) return { ...failure(result.error || providerError), conversationId };
      if (final?.permission_denials?.length) return { ...failure('Claude denied a required tool. Review worker permissions before retrying.', 'approval_required'), conversationId };
      if (!final || final.is_error || final.subtype !== 'success' || result.exitCode !== 0) return { ...failure(final?.errors?.join('\n') || final?.result || result.stderr || 'Claude exited without a successful structured result.', /max_turns|budget/.test(final?.subtype || '') ? 'limit_reached' : undefined), conversationId };
      if (typeof final.result !== 'string' || !final.result.trim()) return { ...failure('Claude returned no final report.', 'invalid_output'), conversationId };
      return { kind: 'completed', content: final.result, conversationId, usage: { inputTokens: final.usage?.input_tokens, outputTokens: final.usage?.output_tokens, cost: final.total_cost_usd } };
    } catch (error) { return failure(error); }
    finally { connection?.dispose?.(); }
  });
}
