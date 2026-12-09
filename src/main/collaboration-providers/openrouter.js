import { providerAdapter, failure } from './process.js';
import { executeLocalTool } from '../openrouter-tools.js';

export function createOpenRouterProvider({ router, getRouter, tools = [], executeTool } = {}) {
  return providerAdapter(async input => {
    const client = router || getRouter?.();
    if (!client) return failure('OpenRouter is unavailable.', 'provider_unavailable');
    let conversationId = input.conversationId, denied = false;
    try {
      if (!conversationId) {
        const model = input.model || (await client.modelPreference(input.root)).model;
        if (!model) return failure('Choose an OpenRouter worker model in collaborator settings.', 'model_required');
        const chat = await client.create(input.root, model, { background: true });
        conversationId = chat.id;
      }
      const beforeRequests = (await client.get(input.root, conversationId)).usage?.requests;
      await input.onEvent?.({ type: 'started', conversationId });
      await client.send(input.root, `collaboration:${input.taskId}`, { id: conversationId, text: input.prompt, maxRequests: 12 }, {
        background: true, signal: input.signal, approve: async proposal => { const allowed = input.approve ? await input.approve(proposal) : false; if (!allowed) denied = true; return allowed; }, tools,
        executeTool: async (root, name, args, options) => {
          if (name === 'show_files') return { error: 'Background workers cannot navigate the editor.' };
          if (tools.some(tool => (tool.function?.name || tool.name) === name)) {
            if (!executeTool) throw new Error('Collaboration tool unavailable.');
            return executeTool(input, name, args, options);
          }
          return executeLocalTool(root, name, args, options);
        }
      });
      const chat = await client.get(input.root, conversationId);
      if (input.signal?.aborted) return { kind: 'interrupted', conversationId };
      if (denied) return { ...failure('A required worker action needs user approval.', 'approval_required'), conversationId };
      if (chat.error) return { ...failure(chat.error), conversationId };
      if (chat.notice) return { ...failure(chat.notice, 'limit_reached'), conversationId };
      const last = chat.messages.at(-1);
      if (last?.role !== 'assistant' || !last.content || last.tool_calls?.length) return { ...failure('OpenRouter did not return a final report.', 'invalid_output'), conversationId };
      // Chat totals span resumed attempts, and missing provider token/cost
      // reporting is represented as zero. Only the observed request delta is
      // trustworthy attempt-local usage.
      const afterRequests = chat.usage?.requests;
      const usage = Number.isSafeInteger(beforeRequests) && Number.isSafeInteger(afterRequests) && beforeRequests >= 0 && afterRequests >= beforeRequests
        ? { requests: afterRequests - beforeRequests } : undefined;
      return { kind: 'completed', content: last.content, conversationId, ...(usage ? { usage } : {}) };
    } catch (error) { return { ...failure(error), conversationId }; }
  });
}
