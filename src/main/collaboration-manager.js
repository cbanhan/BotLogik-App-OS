import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { realpath, lstat, readFile, mkdir, open, rename, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { COLLABORATION_LIMITS, TERMINAL_STATES, assertTransition, boundedText, normalizeRelationship, safeError, safeId } from '../shared/collaboration-contract.js';
import { createCollaborationResources } from './collaboration-resources.js';
import { buildWorkerCollaborationContext, detectCollaborationInstructionFile, loadCollaborationInstructions } from './collaboration-context.js';

const clone = value => structuredClone(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = c => ({ role: c.role || 'caller', ...(c.agentId ? { agentId: c.agentId } : {}), ...(c.sessionId ? { sessionId: c.sessionId } : {}) });

export function createCollaborationManager({ store, getAgents, providers = {}, prepareWorker = async () => ({}), onChange = () => {}, onTaskRemoved = async () => {}, limits = {}, now = () => new Date().toISOString() }) {
  const cap = { ...COLLABORATION_LIMITS, ...limits }, active = new Map(), waiters = new Set(), resources = createCollaborationResources();
  let closed = false, pumping = false, pumpAgain = false, recovering = false, queuedCount = 0, metadataBytes = 0;
  const resumeQueue = [];
  const endedSessions = new Set(), endedTasks = new Set();
  const sessionKey = c => JSON.stringify([c.agentId, c.sessionId]);
  function authorize(context, task, workerOnly = false) {
    if (!context || !task) throw new Error('Collaboration task is unavailable.');
    if (context.role === 'user' && !workerOnly) return;
    const worker = context.role === 'worker' && context.taskId === task.id && context.agentId === task.targetAgentId && context.attemptId === task.currentAttemptId;
    if (worker) return;
    const sameCaller = context.agentId === task.callerAgentId && (context.sessionId === task.callerSessionId || context.conversationId && context.conversationId === task.callerConversationId);
    if (!workerOnly && sameCaller) return;
    throw new Error('This session cannot access that collaboration.');
  }
  function append(task, type, content, sender, extra = {}) {
    if (content !== undefined && task.messages.length >= cap.maxMessages) throw new Error('Collaboration message limit reached. Start a new task.');
    if (content !== undefined && (task.messages.reduce((sum, m) => sum + Buffer.byteLength(m.content), 0) + Buffer.byteLength(content) > 128 * 1024 || metadataBytes + Buffer.byteLength(content) * 2 + 65536 > 24 * 1024 * 1024)) throw new Error('Collaboration content storage limit reached. Remove completed history or start a shorter task.');
    task.sequence++; task.updatedAt = now();
    const event = { id: randomUUID(), sequence: task.sequence, type, createdAt: task.updatedAt, ...extra };
    if (content !== undefined) {
      const message = { id: extra.messageId || randomUUID(), sequence: task.sequence, kind: type, content, sender, createdAt: task.updatedAt, ...(extra.replyTo ? { replyTo: extra.replyTo } : {}) };
      task.messages.push(message); event.messageId = message.id;
    }
    task.events.push(event);
    // Status transitions must remain possible even after a chatty worker hits
    // the message budget. The bounded event log advertises gaps to consumers.
    if (task.events.length > cap.maxEvents) task.events.splice(0, task.events.length - cap.maxEvents);
    return event;
  }
  function transition(task, status, extra = {}) {
    assertTransition(task.status, status); task.status = status;
    Object.assign(task, extra); append(task, 'status', undefined, undefined, { status });
    const attempt = task.attempts.find(a => a.id === task.currentAttemptId);
    if (attempt) { attempt.status = status; if (TERMINAL_STATES.has(status)) attempt.finishedAt = now(); }
  }
  function retire(state, task) {
    state.retiredConversations ||= [];
    for (const attempt of task.attempts) if (attempt.conversationId && !state.retiredConversations.some(c => c.provider === task.relationshipSnapshot.provider && c.conversationId === attempt.conversationId && c.root === task.targetRoot)) state.retiredConversations.push({ provider: task.relationshipSnapshot.provider, conversationId: attempt.conversationId, root: task.targetRoot, retiredAt: now() });
    state.retiredConversations = state.retiredConversations.slice(-5000);
  }
  async function mutate(action) {
    const result = await store.transact(async state => {
      const value = await action(state);
      // Preserve messages/results while compacting replay-only events under
      // pressure. Readers receive historyGap and recover from the snapshot.
      if (Buffer.byteLength(JSON.stringify(state)) > 24 * 1024 * 1024) {
        for (const task of state.tasks) task.events = task.events.slice(-32);
        state.retiredConversations = (state.retiredConversations || []).slice(-1000);
      }
      return value;
    });
    metadataBytes = Buffer.byteLength(JSON.stringify(result.snapshot));
    queuedCount = result.snapshot.tasks.filter(t => t.status === 'queued').length;
    for (const waiter of [...waiters]) waiter.check(result.snapshot);
    try { onChange(clone(result.snapshot)); } catch { /* A view cannot invalidate committed work. */ }
    return result.value;
  }
  function page(task, cursor = 0) {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > task.sequence) throw new Error('Invalid collaboration cursor.');
    const events = task.events.filter(e => e.sequence > cursor).slice(0, cap.pageSize);
    const through = events.at(-1)?.sequence ?? cursor;
    return { ...clone(task), events: clone(events), messages: clone(task.messages.filter(m => m.sequence > cursor && m.sequence <= through)), cursor: through, hasMore: task.sequence > through, historyGap: !!task.events.length && cursor < task.events[0].sequence - 1 };
  }
  async function connected(id) {
    const agent = (await getAgents()).find(a => a.id === id);
    if (!agent) throw new Error('The collaborator workspace is no longer connected.');
    const path = await realpath(agent.path);
    if (path !== agent.path) throw new Error('Workspace identity changed. Reconnect the agent.');
    return { ...agent, path };
  }
  async function artifactDirectory(kind, taskId, create = false) {
    let directory = store.directory;
    for (const part of [kind, safeId(taskId)]) {
      directory = join(directory, part);
      if (create) await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const info = await lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Artifact directory is not a regular directory.');
    }
    return directory;
  }
  const ready = (async () => {
    await store.ready;
    const snapshot = await store.snapshot();
    metadataBytes = Buffer.byteLength(JSON.stringify(snapshot));
    queuedCount = snapshot.tasks.filter(t => t.status === 'queued').length;
    if (!snapshot.tasks.some(t => !TERMINAL_STATES.has(t.status))) return;
    recovering = true;
    await mutate(state => {
      for (const task of state.tasks) {
        if (['starting', 'working'].includes(task.status)) transition(task, 'interrupted', { error: { code: 'app_interrupted', message: 'The app stopped before this attempt completed. Inspect any effects before retrying.', uncertain: true, retryable: true } });
        else if (task.status === 'queued' || task.status === 'blocked_resource') { task.status = 'needs_user_action'; append(task, 'status', undefined, undefined, { status: task.status }); task.error = { code: 'recovery_required', message: 'Confirm retry to start this saved request after restart.', retryable: true }; }
        if (task.approval?.status === 'pending') { task.approval.status = 'expired'; task.error = { code: 'approval_expired', message: 'The approval expired when the app stopped. Retry to request a fresh decision.', retryable: true }; }
      }
    });
    recovering = false;
  })();
  ready.catch(() => {});
  function protectedHistory(state) {
    // Keep the complete dependency component of live work: its ancestors,
    // descendants, and their dependencies may still supply context/results.
    const protectedIds = new Set(state.tasks.filter(t => !TERMINAL_STATES.has(t.status) || active.has(t.id)).map(t => t.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const task of state.tasks) {
        const related = [task.id, task.parentTaskId, task.rootTaskId].filter(Boolean);
        if (related.some(id => protectedIds.has(id))) for (const id of related) if (!protectedIds.has(id)) { protectedIds.add(id); changed = true; }
      }
    }
    return protectedIds;
  }
  async function maintain() {
    if (closed) return;
    // This is only a no-op fast path. All removal decisions are recomputed in
    // the serialized transaction, after concurrent pins/retries have committed.
    const snapshot = await store.snapshot(), timestamp = Date.now();
    const protectedIds = protectedHistory(snapshot);
    const eligible = snapshot.tasks.filter(task => TERMINAL_STATES.has(task.status) && !task.pinned && !protectedIds.has(task.id));
    const expiring = snapshot.tasks.some(task => ['needs_reply', 'needs_user_action'].includes(task.status) && task.waitingSince && timestamp - Date.parse(task.waitingSince) > task.relationshipSnapshot.limits.replyMs);
    if (!expiring && eligible.length <= 25 && !eligible.some(task => Date.parse(task.updatedAt) < timestamp - 30 * 86400000)) return;
    const result = await mutate(state => {
      const timestamp = Date.now(), cutoff = timestamp - 30 * 86400000;
      const expired = [];
      for (const task of state.tasks) {
        if (['needs_reply', 'needs_user_action'].includes(task.status) && task.waitingSince && timestamp - Date.parse(task.waitingSince) > task.relationshipSnapshot.limits.replyMs) {
          transition(task, 'interrupted', { error: { code: 'reply_timeout', message: 'The task expired while waiting for a reply or user action.', retryable: true } });
          expired.push(task.id);
        }
      }
      const protectedIds = protectedHistory(state);
      const finished = state.tasks.filter(t => TERMINAL_STATES.has(t.status) && !t.pinned && !protectedIds.has(t.id))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id));
      const removed = finished.filter((task, index) => index >= 25 || Date.parse(task.updatedAt) < cutoff);
      const removedIds = new Set(removed.map(task => task.id));
      for (const task of removed) retire(state, task);
      state.tasks = state.tasks.filter(task => !removedIds.has(task.id));
      return { expired, removed };
    });
    for (const id of result.expired) active.get(id)?.controller.abort();
    for (const task of result.removed) {
      await onTaskRemoved(clone(task)).catch(() => {});
      await rm(join(store.directory, 'artifacts', task.id), { recursive: true, force: true });
      await rm(join(store.directory, 'outputs', task.id), { recursive: true, force: true });
    }
  }
  const maintenance = setInterval(() => void ready.then(maintain).catch(() => {}), 60000); maintenance.unref?.();
  function schedule() { if (closed) return; if (pumping) { pumpAgain = true; return; } queueMicrotask(() => void pump().catch(() => {})); }
  async function pump() {
    await ready;
    if (closed || pumping || recovering) return;
    pumping = true;
    try {
      while (resumeQueue.length && [...active.values()].filter(r => !r.suspended).length < cap.concurrency) {
        const entry = resumeQueue.shift();
        if (!entry.run.controller.signal.aborted) entry.run.resume?.();
        entry.resolve();
      }
      const snapshot = await store.snapshot();
      for (const task of snapshot.tasks.filter(t => t.status === 'queued')) {
        if ([...active.values()].filter(r => !r.suspended).length >= cap.concurrency || active.size >= 6 || closed) break;
        if (active.has(task.id) || endedTasks.has(task.id) || endedSessions.has(sessionKey({ agentId: task.callerAgentId, sessionId: task.callerSessionId }))) continue;
        const lease = resources.acquire(task.id, task.relationshipSnapshot.resources);
        if (!lease.acquired) {
          await mutate(s => { const t = s.tasks.find(t => t.id === task.id); if (t.status === 'queued') transition(t, 'blocked_resource', { resource: lease }); });
          continue;
        }
        const run = { controller: new AbortController(), attemptId: randomUUID(), finished: null, approval: null };
        active.set(task.id, run);
        run.finished = execute(task.id, run).finally(async () => {
          active.delete(task.id); resources.release(task.id);
          if (!closed) {
            await mutate(s => { for (const t of s.tasks) if (t.status === 'blocked_resource') transition(t, 'queued', { resource: null }); }).catch(() => {});
            schedule();
          }
        });
        run.finished.catch(() => {});
      }
    } finally { pumping = false; if (pumpAgain) { pumpAgain = false; schedule(); } }
  }
  async function execute(taskId, run) {
    let startupTimer, runtimeTimer, connection;
    try {
      const task = await mutate(state => {
        const task = state.tasks.find(t => t.id === taskId);
        if (task.status !== 'queued' || endedTasks.has(task.id) || run.controller.signal.aborted) return null;
        const previous = task.attempts.at(-1);
        const attempt = { id: run.attemptId, taskId, status: 'starting', createdAt: now(), conversationId: task.resumeConversationId || previous?.conversationId || null };
        task.attempts.push(attempt); task.currentAttemptId = attempt.id; task.error = null; task.approval = null;
        transition(task, 'starting'); return task;
      });
      if (!task || closed) return;
      const failDeadline = code => {
        const error = { code, message: code === 'startup_timeout' ? 'The provider did not start before its deadline.' : 'The collaboration reached its active runtime limit.', uncertain: true, retryable: true };
        void mutate(s => { const t = s.tasks.find(t => t.id === taskId); if (t.currentAttemptId === run.attemptId && !TERMINAL_STATES.has(t.status)) { transition(t, 'interrupted', { error }); if (t.approval) t.approval.status = 'expired'; } }).finally(() => run.controller.abort()).catch(() => {});
      };
      startupTimer = setTimeout(() => failDeadline('startup_timeout'), task.relationshipSnapshot.limits.startupMs); startupTimer.unref?.();
      runtimeTimer = setTimeout(() => failDeadline('runtime_limit'), task.relationshipSnapshot.limits.runtimeMs); runtimeTimer.unref?.();
      let remainingRuntime = task.relationshipSnapshot.limits.runtimeMs, activeSince = Date.now();
      run.pause = () => { clearTimeout(startupTimer); clearTimeout(runtimeTimer); remainingRuntime -= Date.now() - activeSince; run.suspended = true; runtimeTimer = setTimeout(() => failDeadline('reply_timeout'), task.relationshipSnapshot.limits.replyMs); runtimeTimer.unref?.(); schedule(); };
      run.resume = () => { clearTimeout(runtimeTimer); run.suspended = false; activeSince = Date.now(); runtimeTimer = setTimeout(() => failDeadline('runtime_limit'), Math.max(0, remainingRuntime)); runtimeTimer.unref?.(); };
      const agent = await connected(task.targetAgentId);
      if (agent.path !== task.targetRoot) throw new Error('The collaborator workspace moved. Create a new request.');
      const adapter = providers[task.relationshipSnapshot.provider];
      if (!adapter?.run) throw Object.assign(new Error('This collaboration provider is unavailable.'), { code: 'provider_unavailable' });
      const auth = { role: 'worker', agentId: task.targetAgentId, sessionId: run.attemptId, taskId, attemptId: run.attemptId };
      const prompt = await buildWorkerCollaborationContext({ task, agent, outputDirectory: await artifactDirectory('outputs', taskId, true) });
      run.controller.signal.throwIfAborted();
      connection = await prepareWorker(auth);
      const emit = async event => {
        if (run.controller.signal.aborted) return;
        await mutate(state => {
          const t = state.tasks.find(t => t.id === taskId);
          if (t.currentAttemptId !== run.attemptId || TERMINAL_STATES.has(t.status)) return;
          const a = t.attempts.at(-1);
          if (event.conversationId) a.conversationId = safeId(event.conversationId, 'conversation');
          if ((event.type === 'started' || event.kind === 'started') && t.status === 'starting') { clearTimeout(startupTimer); transition(t, 'working'); }
          if (event.content && ['starting', 'working'].includes(t.status)) append(t, event.kind === 'partial_result' ? 'partial_result' : 'progress', boundedText(event.content), identity(auth));
        });
      };
      run.controller.signal.throwIfAborted();
      const outcome = await adapter.run({ task, attempt: task.attempts.at(-1), agent, context: { ...auth, prompt }, prompt, signal: run.controller.signal, emit, approve: proposal => approve(taskId, run, proposal), toolsConfig: connection, toolConnection: connection });
      clearTimeout(startupTimer);
      await finish(taskId, run, outcome || { kind: 'failed', error: { code: 'invalid_result', message: 'Provider returned no result.' } });
    } catch (error) {
      await finish(taskId, run, { kind: run.controller.signal.aborted ? 'interrupted' : 'failed', error: safeError(error) }).catch(() => {});
    } finally { clearTimeout(startupTimer); clearTimeout(runtimeTimer); connection?.dispose?.(); connection?.cleanup?.(); run.approval?.resolve(false); }
  }
  async function finish(taskId, run, outcome) {
    return mutate(state => {
      const task = state.tasks.find(t => t.id === taskId);
      if (!task || task.currentAttemptId !== run.attemptId) return;
      const attempt = task.attempts.at(-1);
      if (outcome.conversationId) attempt.conversationId = safeId(outcome.conversationId, 'conversation');
      if (!['starting', 'working'].includes(task.status)) return;
      if (outcome.usage && typeof outcome.usage === 'object') attempt.usage = Object.fromEntries(Object.entries(outcome.usage).filter(([key, val]) => ['tokens', 'cost', 'requests', 'inputTokens', 'outputTokens'].includes(key) && Number.isFinite(val) && val >= 0));
      const kind = outcome.kind || outcome.status;
      if (kind === 'completed') {
        const content = boundedText(outcome.content || outcome.result?.content || outcome.result, 'Result');
        append(task, 'final_result', content, { role: 'worker', agentId: task.targetAgentId });
        transition(task, 'completed', { result: { content, createdAt: now() } });
      } else if (kind === 'needs_reply') {
        append(task, 'question', boundedText(outcome.content || outcome.result, 'Question'), { role: 'worker', agentId: task.targetAgentId });
        transition(task, 'needs_reply', { waitingSince: now() });
      } else {
        const status = ['needs_user_action', 'interrupted'].includes(kind) ? kind : 'failed';
        transition(task, status, { error: safeError(outcome.error || 'Provider could not complete the task.'), waitingSince: status === 'needs_user_action' ? now() : null });
      }
    });
  }
  async function approve(taskId, run, proposal) {
    const id = randomUUID();
    let resolve;
    const pending = new Promise(r => { resolve = r; });
    run.approval = { id, resolve };
    await mutate(state => {
      const task = state.tasks.find(t => t.id === taskId);
      if (task.currentAttemptId !== run.attemptId || !['working', 'starting'].includes(task.status)) throw new Error('This attempt is no longer active.');
      task.approval = { id, attemptId: run.attemptId, proposal: JSON.parse(boundedText(JSON.stringify(proposal), 'Approval proposal', { max: 16000 })), createdAt: now(), status: 'pending' };
      transition(task, 'needs_user_action', { error: { code: 'approval_required', message: 'This task requires your approval.' }, waitingSince: now() });
    });
    run.pause?.();
    const abort = () => resolve(false);
    run.controller.signal.addEventListener('abort', abort, { once: true });
    try { if (run.controller.signal.aborted) return false; return await pending; }
    finally { run.controller.signal.removeEventListener('abort', abort); run.approval = null; }
  }
  return {
    ready,
    get busy() { return active.size > 0 || queuedCount > 0; },
    snapshot: async () => { await ready; return store.snapshot(); },
    async listRelationships(context) {
      await ready;
      const state = await store.snapshot();
      return state.relationships.filter(r => context?.role === 'user' || r.callerAgentId === context?.agentId && r.enabled).map(r => clone(r));
    },
    async saveRelationship(input) {
      await ready;
      await connected(input.callerAgentId); const target = await connected(input.targetAgentId);
      const existing = input.id ? (await store.snapshot()).relationships.find(relationship => relationship.id === input.id) : null;
      const omitted = input.instructionFile === undefined || input.instructionFile === null || input.instructionFile === '';
      const instructionFile = omitted
        ? existing?.targetAgentId === target.id ? existing.instructionFile : await detectCollaborationInstructionFile(target.path)
        : input.instructionFile;
      await loadCollaborationInstructions(target.path, instructionFile);
      return mutate(state => {
        const previous = input.id && state.relationships.find(r => r.id === input.id);
        if (input.id && !previous) throw new Error('Collaborator relationship no longer exists.');
        if (previous && input.revision !== previous.revision) throw new Error('Collaborator configuration changed. Reload before saving.');
        const relationship = normalizeRelationship({ ...input, instructionFile }, previous); relationship.id ||= randomUUID();
        if (!previous && state.relationships.length >= 1000 || metadataBytes + Buffer.byteLength(relationship.description) > 24 * 1024 * 1024) throw new Error('Collaborator configuration limit reached.');
        if (state.relationships.some(r => r.id !== relationship.id && r.callerAgentId === relationship.callerAgentId && r.targetAgentId === relationship.targetAgentId)) throw new Error('This collaborator is already configured for that agent.');
        state.relationships = [...state.relationships.filter(r => r.id !== relationship.id), relationship]; return relationship;
      });
    },
    async removeRelationship(id, { expectedRevision } = {}) { await ready; return mutate(s => {
      const relationship = s.relationships.find(r => r.id === id);
      if (relationship && expectedRevision !== undefined && relationship.revision !== expectedRevision) throw new Error('Collaborator configuration changed. Reload before removing.');
      s.relationships = s.relationships.filter(r => r.id !== id);
    }); },
    async request(context, args) {
      await ready;
      if (closed) throw new Error('Collaboration is shutting down.');
      if (!context?.agentId || !context.sessionId) throw new Error('An authenticated caller session is required.');
      const brief = boundedText(args.brief, 'Brief'), key = safeId(args.idempotencyKey, 'idempotency key');
      const extra = ['deliverable', 'context', 'constraints'].map(name => [name, boundedText(args[name], name, { optional: true })]);
      const payload = { relationshipId: args.relationshipId, brief, ...Object.fromEntries(extra) }, requestHash = digest(payload);
      const target = (await store.snapshot()).relationships.find(r => r.id === args.relationshipId);
      if (!target || target.callerAgentId !== context.agentId || !target.enabled) throw new Error('This collaborator is not enabled for the caller.');
      const agent = await connected(target.targetAgentId);
      const task = await mutate(state => {
        if (endedSessions.has(sessionKey(context)) || context.role === 'worker' && endedTasks.has(context.taskId)) throw new Error('This caller session has ended.');
        const existing = state.tasks.find(t => t.callerSessionId === context.sessionId && t.callerAgentId === context.agentId && t.idempotencyKey === key);
        if (existing) { if (existing.requestHash !== requestHash) throw new Error('Idempotency key was already used for a different request.'); return existing; }
        const rel = state.relationships.find(r => r.id === args.relationshipId && r.enabled && r.callerAgentId === context.agentId);
        if (!rel) throw new Error('Collaborator authorization changed.');
        if (state.tasks.length >= cap.maxTasks) throw new Error('Collaboration storage is full. Remove completed tasks before starting more.');
        let parent;
        if (context.role === 'worker') {
          parent = state.tasks.find(t => t.id === context.taskId); authorize(context, parent, true);
          if (TERMINAL_STATES.has(parent.status)) throw new Error('This parent collaboration has finished.');
          if (!parent.relationshipSnapshot.allowNested) throw new Error('Nested collaboration is not enabled.');
          if (active.size + state.tasks.filter(t => t.status === 'queued').length >= 6) throw new Error('Resident worker capacity reached. Finish existing dependencies before requesting more.');
          if ((parent.depth || 0) >= 2 || state.tasks.filter(t => t.rootTaskId === parent.rootTaskId).length >= 8) throw new Error('Collaboration chain limit reached.');
          if ([...(parent.ancestry || []), parent.callerAgentId, parent.targetAgentId].includes(rel.targetAgentId)) throw new Error('This request would create a collaboration cycle.');
        }
        const id = randomUUID(), createdAt = now();
        const task = { id, callerAgentId: context.agentId, targetAgentId: rel.targetAgentId, callerSessionId: context.sessionId, callerConversationId: context.conversationId || null,
          relationshipId: rel.id, relationshipSnapshot: clone(rel), targetRoot: agent.path, idempotencyKey: key, requestHash,
          parentTaskId: parent?.id || null, rootTaskId: parent?.rootTaskId || id, depth: parent ? parent.depth + 1 : 0, ancestry: parent ? [...parent.ancestry, parent.callerAgentId] : [],
          status: 'queued', sequence: 0, createdAt, updatedAt: createdAt, attempts: [], currentAttemptId: null, messages: [], events: [], result: null, error: null };
        append(task, 'brief', [brief, ...extra.filter(([,v]) => v).map(([k,v]) => `${k}: ${v}`)].join('\n\n'), identity(context));
        state.tasks.push(task); return task;
      });
      schedule(); return task;
    },
    async getTask(context, { taskId, afterSequence = 0 }) { await ready; const task = (await store.snapshot()).tasks.find(t => t.id === taskId); authorize(context, task); return page(task, afterSequence); },
    async message(context, { taskId, content, replyTo, idempotencyKey }) {
      await ready; content = boundedText(content);
      const result = await mutate(state => {
        const task = state.tasks.find(t => t.id === taskId); authorize(context, task);
        if (idempotencyKey) {
          safeId(idempotencyKey, 'message id');
          const existing = task.messages.find(m => m.clientKey === idempotencyKey && m.sender.sessionId === context.sessionId && m.sender.role === context.role);
          if (existing) { if (existing.content !== content || existing.replyTo !== replyTo) throw new Error('Message key was used for different content.'); return task; }
        }
        if (TERMINAL_STATES.has(task.status)) throw new Error('Start a new request to follow up on a finished task.');
        if (task.attempts.length >= 16) throw new Error('Task attempt limit reached. Start a new request.');
        if (task.status !== 'needs_reply' || context.role === 'worker' && context.taskId === task.id) throw new Error('The worker is not awaiting a reply.');
        const question = task.messages.findLast(m => m.kind === 'question');
        if (!replyTo || replyTo !== question?.id) throw new Error('Reply to the current clarification question.');
        append(task, 'reply', content, identity(context), { replyTo });
        if (idempotencyKey) task.messages.at(-1).clientKey = idempotencyKey;
        task.resumeConversationId = task.attempts.at(-1)?.conversationId || null;
        transition(task, 'queued', { waitingSince: null }); return task;
      }); schedule(); return result;
    },
    async report(context, { taskId, kind, content }) {
      await ready; content = boundedText(content);
      if (!['question', 'progress', 'partial_result', 'final_result'].includes(kind)) throw new Error('Invalid report kind.');
      const result = await mutate(state => {
        const task = state.tasks.find(t => t.id === taskId); authorize(context, task, true);
        if (!['starting', 'working'].includes(task.status)) throw new Error('This worker attempt is no longer accepting reports.');
        append(task, kind, content, identity(context));
        if (kind === 'question') transition(task, 'needs_reply', { waitingSince: now() });
        if (kind === 'final_result') transition(task, 'completed', { result: { content, createdAt: now() } });
        return task;
      });
      // Let a reporting tool return its acknowledgement before stopping the
      // provider turn. Durable task state wins over later adapter completion.
      if (kind === 'question' || kind === 'final_result') { const run = active.get(taskId); setTimeout(() => run?.controller.abort(), 50).unref?.(); }
      return result;
    },
    async wait(context, { taskId, afterSequence = 0, timeoutMs = cap.waitMs }, signal) {
      await ready;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > cap.waitMs) throw new Error(`Wait must be between 0 and ${cap.waitMs} milliseconds.`);
      if (waiters.size >= cap.waiters) throw new Error('Too many collaboration waits are active.');
      signal?.throwIfAborted();
      const waitingRun = context?.role === 'worker' && context.taskId !== taskId ? active.get(context.taskId) : null;
      if (waitingRun && waitingRun.attemptId === context.attemptId) { waitingRun.waitCount = (waitingRun.waitCount || 0) + 1; if (waitingRun.waitCount === 1) waitingRun.pause?.(); }
      try { return await new Promise((resolve, reject) => {
        let timer, settled = false;
        const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); waiters.delete(waiter); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(value); };
        const abort = () => finish(new Error('Collaboration wait cancelled. The task is still available.'));
        const waiter = { check(state, timedOut = false) {
          try {
            const task = state.tasks.find(t => t.id === taskId); authorize(context, task);
            const result = page(task, afterSequence);
            if (task.sequence > afterSequence || TERMINAL_STATES.has(task.status) || ['needs_reply', 'needs_user_action'].includes(task.status) || timedOut) finish(null, { ...result, timedOut });
          } catch (error) { finish(error); }
        }, cancel: () => finish(new Error('BotLogik is closing. Retrieve the task after reopening.')) };
        // Register first, then read through the serialized store. A commit on
        // either side of the snapshot cannot fall between inspection/subscription.
        waiters.add(waiter); signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) return abort();
        timer = setTimeout(() => void store.snapshot().then(s => waiter.check(s, true), e => finish(e)), timeoutMs);
        void store.snapshot().then(s => waiter.check(s), e => finish(e));
      }); } finally {
        if (waitingRun && waitingRun.attemptId === context.attemptId && --waitingRun.waitCount === 0 && !waitingRun.controller.signal.aborted) {
          await new Promise(resolve => { resumeQueue.push({ run: waitingRun, resolve }); schedule(); });
        }
      }
    },
    async commitArtifact(context, { taskId, path: relativePath, content, name, mime = 'text/plain' }) {
      await ready;
      const task = (await store.snapshot()).tasks.find(t => t.id === taskId); authorize(context, task, true);
      if (!['starting', 'working'].includes(task.status)) throw new Error('This attempt cannot add artifacts.');
      if ((content !== undefined) === (relativePath !== undefined)) throw new Error('Supply either artifact text content or a relative output file path.');
      let bytes;
      if (content !== undefined) bytes = Buffer.from(boundedText(content, 'Artifact content', { max: 32768 }), 'utf8');
      else {
      if (typeof relativePath !== 'string' || relativePath.startsWith('/') || relativePath.includes('\\') || relativePath.includes('\0') || relativePath.split('/').some(p => !p || p === '.' || p === '..' || p.startsWith('.'))) throw new Error('Use a relative file inside this task output directory.');
      const base = await artifactDirectory('outputs', task.id);
      let source = base;
      if ((await lstat(base)).isSymbolicLink()) throw new Error('Artifact output directory changed.');
      for (const part of relativePath.split('/')) { source = join(source, part); if ((await lstat(source)).isSymbolicLink()) throw new Error('Symlinked artifacts are not permitted.'); }
      const sourceHandle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { const info = await sourceHandle.stat(); if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new Error('Artifact must be a file up to 10 MB.'); bytes = await sourceHandle.readFile(); if (bytes.length > 10 * 1024 * 1024) throw new Error('Artifact grew beyond 10 MB.'); }
      finally { await sourceHandle.close(); }
      }
      const artifact = { id: randomUUID(), taskId, attemptId: context.attemptId, name: boundedText(name || relativePath?.split('/').at(-1) || 'report.txt', 'Artifact name', { max: 200 }), mime: boundedText(mime, 'MIME type', { max: 100 }), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), createdAt: now() };
      const directory = await artifactDirectory('artifacts', taskId, true);
      const destination = join(directory, artifact.id), temporary = `${destination}.tmp`;
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, destination);
      try {
        return await mutate(state => {
          const current = state.tasks.find(t => t.id === taskId); authorize(context, current, true);
          if (!['starting', 'working'].includes(current.status)) throw new Error('This attempt stopped before artifact commit.');
          current.artifacts ||= [];
          if (metadataBytes > 24 * 1024 * 1024) throw new Error('Artifact metadata storage limit reached.');
          if (current.artifacts.length >= 100 || current.artifacts.reduce((sum, a) => sum + a.size, 0) + artifact.size > 100 * 1024 * 1024) throw new Error('Task artifact limit reached.');
          current.artifacts.push(artifact); append(current, 'artifact', undefined, identity(context), { artifactId: artifact.id }); return artifact;
        });
      } catch (error) { await rm(destination, { force: true }); throw error; }
    },
    async readArtifact(context, { taskId, artifactId }) {
      await ready; const task = (await store.snapshot()).tasks.find(t => t.id === taskId); authorize(context, task);
      const artifact = task.artifacts?.find(a => a.id === artifactId);
      if (!artifact) throw new Error('Artifact is unavailable.');
      const path = join(await artifactDirectory('artifacts', task.id), safeId(artifact.id));
      if ((await lstat(path)).isSymbolicLink()) throw new Error('Artifact file changed.');
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      let bytes;
      try { const info = await handle.stat(); if (!info.isFile() || info.size !== artifact.size || info.size > 10 * 1024 * 1024) throw new Error('Artifact integrity check failed.'); bytes = await handle.readFile(); } finally { await handle.close(); }
      if (bytes.length !== artifact.size || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw new Error('Artifact integrity check failed.');
      return { ...clone(artifact), bytes };
    },
    async pin(context, { taskId, pinned }) {
      await ready; if (context?.role !== 'user') throw new Error('Only the user can pin task history.');
      return mutate(s => { const task = s.tasks.find(t => t.id === taskId); authorize(context, task); task.pinned = pinned === true; return task; });
    },
    async removeTask(context, { taskId }) {
      await ready; if (context?.role !== 'user') throw new Error('Only the user can remove task history.');
      const removed = await mutate(s => { const task = s.tasks.find(t => t.id === taskId); authorize(context, task); if (!TERMINAL_STATES.has(task.status) || active.has(taskId) || s.tasks.some(t => !TERMINAL_STATES.has(t.status) && (t.rootTaskId === taskId || t.parentTaskId === taskId))) throw new Error('Stop active work before removing this task.'); retire(s, task); s.tasks = s.tasks.filter(t => t.id !== taskId); return task; });
      await onTaskRemoved(removed).catch(() => {});
      await rm(join(store.directory, 'artifacts', taskId), { recursive: true, force: true }); await rm(join(store.directory, 'outputs', taskId), { recursive: true, force: true });
    },
    async prune() { await ready; return maintain(); },
    // Main-process only: identity comes from the captured live caller, never
    // renderer-supplied task IDs or a conversation shared by resumed sessions.
    async endSession(context) {
      if (!context?.agentId || !context.sessionId) throw new Error('A caller session identity is required.');
      endedSessions.add(sessionKey(context)); // Fence requests already awaiting I/O.
      await ready;
      const owned = state => {
        const ids = new Set(state.tasks.filter(t => t.callerAgentId === context.agentId && t.callerSessionId === context.sessionId).map(t => t.id));
        let changed = true;
        while (changed) { changed = false; for (const t of state.tasks) if (!ids.has(t.id) && (ids.has(t.parentTaskId) || ids.has(t.rootTaskId))) { ids.add(t.id); changed = true; } }
        return ids;
      };
      let ids = owned(await store.snapshot());
      try {
        await mutate(state => {
          ids = owned(state);
          for (const task of state.tasks) if (ids.has(task.id)) {
            endedTasks.add(task.id);
            if (!TERMINAL_STATES.has(task.status)) transition(task, 'cancelled');
            if (task.approval?.status === 'pending') task.approval.status = 'expired';
          }
        });
      } finally {
        // Stop work even if persistence failed. Never let a disk error leave
        // a provider spending tokens after its caller was explicitly ended.
        const runs = [...ids].map(id => { endedTasks.add(id); return active.get(id); }).filter(Boolean);
        for (const run of runs) { run.controller.abort(); run.approval?.resolve(false); }
        for (let i = resumeQueue.length - 1; i >= 0; i--) if (runs.includes(resumeQueue[i].run)) resumeQueue.splice(i, 1)[0].resolve();
        let timer;
        try { await Promise.race([Promise.allSettled(runs.map(r => r.finished)), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Some collaborator processes are still stopping.')), 5000); })]); }
        finally { clearTimeout(timer); schedule(); }
      }
      return { cancelledTaskIds: [...ids] };
    },
    async cancel(context, taskId) {
      await ready;
      const result = await mutate(state => { const task = state.tasks.find(t => t.id === taskId); authorize(context, task); if (!TERMINAL_STATES.has(task.status)) transition(task, 'cancelled'); return task; });
      active.get(taskId)?.controller.abort(); return result;
    },
    async retry(context, taskId) {
      await ready;
      if (context?.role !== 'user') throw new Error('A user must confirm a retry.');
      if (active.has(taskId)) throw new Error('Wait for the previous attempt to stop.');
      const result = await mutate(state => {
        const task = state.tasks.find(t => t.id === taskId); authorize(context, task);
        if (endedTasks.has(task.id) || endedSessions.has(sessionKey({ agentId: task.callerAgentId, sessionId: task.callerSessionId }))) throw new Error('The caller session ended. Start a new request from a live session.');
        if (!['failed', 'interrupted', 'needs_user_action', 'blocked_resource'].includes(task.status)) throw new Error('This task cannot be retried.');
        if (task.attempts.length >= 16 || metadataBytes > 24 * 1024 * 1024) throw new Error('Task attempt or storage limit reached. Remove completed history first.');
        if (!state.relationships.some(r => r.id === task.relationshipId && r.enabled)) throw new Error('Enable the collaborator before retrying.');
        task.status = 'queued'; task.error = null; task.approval = null; append(task, 'retry', undefined, identity(context)); return task;
      }); schedule(); return result;
    },
    async decide(context, { taskId, approvalId, allowed }) {
      await ready;
      if (context?.role !== 'user') throw new Error('Only the user can decide this approval.');
      const run = active.get(taskId);
      if (!run?.approval || run.approval.id !== approvalId) throw new Error('This approval is no longer active.');
      const result = await mutate(state => {
        const task = state.tasks.find(t => t.id === taskId); authorize(context, task);
        if (task.status !== 'needs_user_action' || task.approval?.id !== approvalId || task.approval.attemptId !== run.attemptId || task.approval.status !== 'pending') throw new Error('This approval is no longer active.');
        task.approval.status = allowed === true ? 'approved' : 'denied'; transition(task, 'working', { error: null, waitingSince: null }); return task;
      });
      await new Promise(resolve => { resumeQueue.push({ run, resolve }); schedule(); });
      run.approval?.resolve(allowed === true); return result;
    },
    async close() {
      if (closed) return;
      closed = true; clearInterval(maintenance);
      try {
        await ready;
        await mutate(state => { for (const task of state.tasks) if (['starting', 'working', 'needs_reply', 'needs_user_action', 'blocked_resource', 'queued'].includes(task.status)) transition(task, 'interrupted', { error: { code: 'app_interrupted', message: 'BotLogik closed before this task finished.', uncertain: true, retryable: true } }); });
      } finally {
        for (const waiter of [...waiters]) waiter.cancel();
        for (const run of active.values()) { run.controller.abort(); run.approval?.resolve(false); }
        for (const entry of resumeQueue.splice(0)) entry.resolve();
        let timer;
        await Promise.race([Promise.allSettled([...active.values()].map(r => r.finished)), new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
        clearTimeout(timer); await store.flush(); await store.close?.();
      }
    }
  };
}
