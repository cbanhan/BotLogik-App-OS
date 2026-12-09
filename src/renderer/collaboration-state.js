export const TERMINAL_TASK_STATES = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
export const ATTENTION_TASK_STATES = new Set(['needs_reply', 'needs_user_action', 'blocked_resource', 'failed', 'interrupted']);
export const TASK_LABELS = {
  queued: 'Queued', starting: 'Starting', working: 'Working', needs_reply: 'Needs reply',
  needs_user_action: 'Needs your action', blocked_resource: 'Waiting for resource', completed: 'Completed',
  failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted'
};
export const taskLabel = task => TASK_LABELS[task?.status] || 'Status unavailable';
export const taskActive = task => !TERMINAL_TASK_STATES.has(task?.status);
export const taskNeedsAttention = task => ATTENTION_TASK_STATES.has(task?.status);
export function taskTitle(task) { return String(task?.brief || task?.title || task?.messages?.find(m => ['request', 'brief'].includes(m.kind))?.content || 'Collaboration request'); }
export function agentName(agents, id) { return agents.find(agent => agent.id === id)?.name || 'Disconnected agent'; }

// Full snapshots are atomic. A revision gap is safe because no incremental patch is applied.
export function createCollaborationState() {
  let value = { revision: -1, relationships: [], tasks: [] };
  const listeners = new Set();
  return {
    get: () => value,
    apply(snapshot) {
      if (!snapshot || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 || snapshot.revision <= value.revision
        || !Array.isArray(snapshot.relationships) || !Array.isArray(snapshot.tasks)) return false;
      const previous = value;
      value = snapshot;
      for (const listener of listeners) listener(value, previous);
      return true;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  };
}

export function taskChanges(previous, next) {
  const byId = new Map(previous.tasks.map(task => [task.id, task]));
  if (previous.revision < 0) return []; // Rehydration is not live delivery.
  return next.tasks.flatMap(task => {
    const before = byId.get(task.id);
    if (!before) return [{ taskId: task.id, type: 'request', from: task.callerAgentId, to: task.targetAgentId }];
    if (task.status === 'completed' && before.status !== 'completed') return [{ taskId: task.id, type: 'result', from: task.targetAgentId, to: task.callerAgentId }];
    if (task.status === 'needs_reply' && before.status !== 'needs_reply') return [{ taskId: task.id, type: 'question', from: task.targetAgentId, to: task.callerAgentId }];
    return [];
  }).slice(-12);
}
