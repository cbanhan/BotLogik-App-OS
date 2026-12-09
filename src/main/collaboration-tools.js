const string = { type: 'string', minLength: 1, maxLength: 32768 };
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required } });
export const collaborationTools = [
  tool('list_collaborators', 'List configured collaborator agents and when to use them. Configuration is live; tools and permissions differ by provider.'),
  tool('request_collaboration', 'Start independent work with a configured collaborator. Preserve the returned task ID and wait for its answer. Reuse the same idempotency key only for retrying the identical request.', { relationshipId: string, brief: string, deliverable: string, context: string, constraints: string, idempotencyKey: string }, ['relationshipId', 'brief', 'idempotencyKey']),
  tool('get_collaboration', 'Retrieve task state and unread messages. Needs-user-action and failures require intervention, not repeated polling.', { taskId: string, afterSequence: { type: 'integer', minimum: 0 } }, ['taskId']),
  tool('send_collaboration_message', 'Answer a collaborator clarification. Supply the current question message ID as replyTo.', { taskId: string, content: string, replyTo: string, idempotencyKey: string }, ['taskId', 'content', 'replyTo']),
  tool('wait_for_collaboration', 'Wait up to 30 seconds for a collaborator. Returns early for new messages, results, questions or failures. Timeout leaves the task running; use the returned cursor for another wait.', { taskId: string, afterSequence: { type: 'integer', minimum: 0 }, timeoutMs: { type: 'integer', minimum: 0, maximum: 30000 } }, ['taskId']),
  tool('cancel_collaboration', 'Explicitly cancel a collaboration task. Cancelling a wait alone does not cancel work.', { taskId: string }, ['taskId']),
  tool('report_collaboration', 'Worker only: send progress, partial findings, a clarification question, or a final result. A question suspends this worker until the requester replies. A final result completes the task.', { taskId: string, kind: { type: 'string', enum: ['question', 'progress', 'partial_result', 'final_result'] }, content: string }, ['taskId', 'kind', 'content']),
  tool('publish_collaboration_artifact', 'Worker only: commit an immutable output. Supply text content directly, or a path relative to the task output directory. Never supply both.', { taskId: string, path: string, content: string, name: string, mime: string }, ['taskId']),
  tool('read_collaboration_artifact', 'Read a text artifact from an authorized task. Binary and large files remain available in the user inspector.', { taskId: string, artifactId: string }, ['taskId', 'artifactId'])
];
export function createCollaborationTools({ manager }) {
  return { tools: collaborationTools,
    toolsFor: context => collaborationTools.filter(t => !['report_collaboration', 'publish_collaboration_artifact'].includes(t.name) || context?.role === 'worker'),
    async execute(context, name, args = {}, signal) {
      const definition = collaborationTools.find(t => t.name === name);
      if (!definition || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !(k in definition.inputSchema.properties)) || definition.inputSchema.required.some(k => args[k] === undefined)) throw new Error('Invalid collaboration tool request.');
      // Never expose absolute workspace identities or caller idempotency data
      // through cross-agent tool responses. UI snapshots remain trusted-local.
      const clean = value => {
        if (Array.isArray(value)) return value.map(clean);
        if (!value || typeof value !== 'object') return value;
        return Object.fromEntries(Object.entries(value).filter(([key]) => !['targetRoot', 'requestHash', 'idempotencyKey'].includes(key)).map(([k,v]) => [k, clean(v)]));
      };
      let result;
      if (name === 'list_collaborators') result = await manager.listRelationships(context);
      else if (name === 'request_collaboration') result = await manager.request(context, args);
      else if (name === 'get_collaboration') result = await manager.getTask(context, args);
      else if (name === 'send_collaboration_message') result = await manager.message(context, args);
      else if (name === 'wait_for_collaboration') result = await manager.wait(context, args, signal);
      else if (name === 'cancel_collaboration') result = await manager.cancel(context, args.taskId);
      else if (name === 'report_collaboration') result = await manager.report(context, args);
      else if (name === 'publish_collaboration_artifact') result = await manager.commitArtifact(context, args);
      else if (name === 'read_collaboration_artifact') { const artifact = await manager.readArtifact(context, args); const { bytes, ...descriptor } = artifact; result = { ...descriptor, ...(bytes.length <= 100000 && !bytes.includes(0) ? { content: bytes.toString('utf8') } : { notice: 'Binary or large artifact: inspect it in BotLogik.' }) }; }
      return clean(result);
    }
  };
}
