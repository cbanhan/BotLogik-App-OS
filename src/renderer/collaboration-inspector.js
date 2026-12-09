import './collaborators.css';
import './collaboration-inspector.css';
import { agentName, taskTitle, taskLabel, taskActive } from './collaboration-state.js';

export function setupCollaborationInspector({ api, state, agents, openWorkspace, followTask, openTaskRoom, toast = () => {} }) {
  const dialog = document.createElement('dialog'); dialog.className = 'collab-inspector'; dialog.id = 'collaboration-inspector'; dialog.setAttribute('aria-labelledby', 'ci-title');
  dialog.innerHTML = '<header><h2 id="ci-title">Collaboration tasks</h2><button type="button" data-close aria-label="Close task inspector">×</button></header><div data-body></div><p class="ci-error" data-error role="alert"></p>';
  document.body.append(dialog);
  const preview = document.createElement('dialog'); preview.className = 'collab-inspector'; preview.id = 'collaboration-artifact'; preview.setAttribute('aria-labelledby', 'artifact-title');
  preview.innerHTML = '<header><h2 id="artifact-title">Artifact</h2><button type="button" aria-label="Close artifact preview">×</button></header><div data-preview></div>';
  preview.querySelector('button').onclick = () => preview.close(); document.body.append(preview);
  async function openArtifact(taskId, artifactId) {
    const response = await api.openArtifact({ taskId, artifactId });
    const content = preview.querySelector('[data-preview]'); content.replaceChildren();
    preview.querySelector('h2').textContent = response.name || 'Artifact';
    if (typeof response.content === 'string') {
      const text = document.createElement('pre'); text.textContent = response.content; text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px'; content.append(text);
    } else if (typeof response.dataUrl === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(response.dataUrl)) {
      const image = document.createElement('img'); image.src = response.dataUrl; image.alt = response.name || 'Task artifact'; image.style.maxWidth = '100%'; content.append(image);
    } else throw new Error('This artifact has no supported safe preview.');
    preview.showModal();
  }
  const body = dialog.querySelector('[data-body]'), error = dialog.querySelector('[data-error]');
  let selectedId = null, filterAgent = null, epoch = 0, busy = false;
  const drafts = new Map();
  function node(tag, text, parent = body, className = '') { const el = document.createElement(tag); el.textContent = text; el.className = className; parent.append(el); return el; }
  function button(text, action, parent = body) { const el = node('button', text, parent); el.type = 'button'; el.dataset.actionKey = text; el.disabled = busy; el.onclick = action; return el; }
  async function act(action) {
    if (busy) return; const request = epoch; busy = true; error.textContent = ''; render();
    try { await action(); const snapshot = await api.snapshot(); state.apply(snapshot); }
    catch (e) { if (request === epoch) error.textContent = e.message || String(e); }
    finally { busy = false; render(); }
  }
  function render() {
    if (!dialog.open) return;
    // Preserve the draft even when an authoritative event refreshes the timeline.
    const draft = body.querySelector('textarea'); if (draft?.dataset.taskId) drafts.set(draft.dataset.taskId, draft.value);
    const focused = document.activeElement; const focusKey = focused?.dataset.actionKey; const wasReply = focused === draft;
    const selection = wasReply ? [draft.selectionStart, draft.selectionEnd] : null;
    body.replaceChildren();
    const tasks = state.get().tasks;
    if (!selectedId) {
      const list = tasks.filter(t => !filterAgent || t.callerAgentId === filterAgent || t.targetAgentId === filterAgent).slice().sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      dialog.querySelector('h2').textContent = filterAgent ? `${agentName(agents(), filterAgent)} · Tasks` : 'Collaboration tasks';
      if (!list.length) node('p', 'No collaboration tasks yet. Add a collaborator, then ask your agent to use it.');
      for (const task of list) {
        const row = button('', () => show(task.id)); row.className = 'ci-task-row'; row.dataset.taskId = task.id;
        const description = node('span', `${agentName(agents(), task.callerAgentId)} → ${agentName(agents(), task.targetAgentId)}`, row);
        node('p', taskTitle(task).slice(0, 180), description); node('small', taskLabel(task), row);
      }
      return;
    }
    const task = tasks.find(t => t.id === selectedId);
    if (!task) { node('p', 'This task is no longer available.'); button('All tasks', () => showTasks()); return; }
    dialog.querySelector('h2').textContent = 'Collaboration details';
    button('← All tasks', () => showTasks(filterAgent));
    node('p', `${agentName(agents(), task.callerAgentId)} → ${agentName(agents(), task.targetAgentId)}`, body, 'ci-meta');
    node('p', taskTitle(task)); node('span', taskLabel(task), body, 'ci-status');
    const config = task.relationshipSnapshot || {};
    node('p', `${config.provider || task.provider || 'Provider unavailable'}${config.model ? ` · ${config.model}` : ''} · Created ${new Date(task.createdAt).toLocaleString()}`, body, 'ci-meta');
    const latest = task.attempts?.at(-1), usage = latest?.usage || task.usage;
    const elapsed = node('p', '', body, 'ci-meta'); elapsed.dataset.elapsed = task.id;
    updateElapsed();
    node('p', usage ? `Reported usage: ${JSON.stringify(usage)}` : 'Usage and cost: unavailable unless reported by the provider.', body, 'ci-meta');
    const actions = node('div', '', body, 'ci-actions');
    button('Open worker workspace', () => { dialog.close(); openWorkspace(task.targetAgentId); }, actions);
    if (followTask) button('Follow in Office', () => { if (followTask(task.id) !== false) dialog.close(); }, actions);
    if (api.pin) button(task.pinned ? 'Unpin task' : 'Pin task', () => act(() => api.pin({ taskId: task.id, pinned: !task.pinned })), actions);
    if (!taskActive(task) && api.removeTask) button('Delete task', () => {
      if (!window.confirm('Delete this task record and its output artifacts? Provider conversation history is not deleted.')) return;
      void act(async () => { await api.removeTask({ taskId: task.id }); if (selectedId === task.id) showTasks(filterAgent); });
    }, actions);
    if (taskActive(task)) button('Cancel task', () => act(() => api.cancel({ taskId: task.id })), actions);
    if (['failed','interrupted','needs_user_action','blocked_resource'].includes(task.status) && api.retry) {
      button('Retry original settings', () => {
        if (task.error?.uncertain && !window.confirm('This attempt may have changed files or external services. Retrying can repeat those actions. Start a new attempt?')) return;
        void act(() => api.retry({ taskId: task.id }));
      }, actions);
    }
    if (['failed','interrupted','needs_user_action','blocked_resource'].includes(task.status)) node('p', 'Retry keeps this request’s saved provider, model, and instruction path. Updated file contents at that path are read fresh. After changing collaborator settings, ask the caller to create a new request.', body, 'ci-meta');
    if (task.status === 'blocked_resource' && task.resource) {
      const notice = node('section', '', body, 'ci-alert');
      node('strong', `Waiting for resource: ${task.resource.resource || 'Shared resource'}`, notice);
      const ownerTask = tasks.find(item => item.id === task.resource.owner);
      node('p', ownerTask ? `In use by ${agentName(agents(), ownerTask.targetAgentId)} for ${agentName(agents(), ownerTask.callerAgentId)}.` : `In use by task ${task.resource.owner || 'another background session'}.`, notice);
      if (ownerTask) button('Inspect resource owner', () => show(ownerTask.id), notice);
      node('p', 'This request will be admitted when the resource is released.', notice);
    }
    if (task.error) {
      const notice = node('section', '', body, 'ci-alert'); node('strong', task.error.code || 'Task needs attention', notice); node('p', task.error.message || 'Review provider setup before retrying.', notice);
      if (task.error.uncertain) node('p', 'The previous attempt may have taken action. Check its effects before retrying.', notice);
      if (/auth|login/i.test(task.error.code || '') && api.recovery) button('Resolve login', () => act(async () => {
        const result = await api.recovery({ taskId: task.id });
        toast(result?.message || 'Complete provider sign-in, then explicitly retry the task.');
      }), notice);
    }
    const approval = task.approval;
    if (approval?.status === 'pending') {
      const notice = node('section', '', body, 'ci-alert'); node('h3', 'Your approval is required', notice);
      node('pre', typeof approval.proposal === 'string' ? approval.proposal : JSON.stringify(approval.proposal, null, 2), notice);
      const choices = node('div', '', notice, 'ci-actions');
      button('Approve this action', () => act(() => api.decide({ taskId: task.id, approvalId: approval.id, allowed: true })), choices);
      button('Decline', () => act(() => api.decide({ taskId: task.id, approvalId: approval.id, allowed: false })), choices);
    }
    node('h3', 'Messages'); const messages = node('div', '', body, 'ci-messages');
    for (const message of task.messages || []) {
      const item = node('article', '', messages, 'ci-message');
      node('small', `${message.sender?.role || message.kind || 'Message'} · ${message.kind || ''} · ${new Date(message.createdAt).toLocaleString()}`, item);
      node('p', message.content || '', item);
    }
    if (task.result?.content) { node('h3', 'Result'); node('p', task.result.content); }
    if (task.artifacts?.length) {
      node('h3', 'Files');
      for (const artifact of task.artifacts) button(artifact.name || artifact.relativePath || artifact.id, () => act(() => openArtifact(task.id, artifact.id)));
    }
    if (task.status === 'needs_reply') {
      const form = node('form', '', body, 'ci-reply'); const label = node('label', 'Reply as yourself', form); const input = document.createElement('textarea'); input.dataset.taskId = task.id; input.required = true; input.maxLength = 32000; input.value = drafts.get(task.id) || ''; input.setAttribute('aria-label', 'Reply to collaborator'); label.append(input);
      input.oninput = () => drafts.set(task.id, input.value);
      const submit = node('button', 'Send reply', form); submit.type = 'submit'; submit.disabled = busy;
      const question = [...(task.messages || [])].reverse().find(m => m.kind === 'question');
      form.onsubmit = event => { event.preventDefault(); if (!input.value.trim() || busy) return; const content = input.value.trim(); void act(async () => { await api.reply({ taskId: task.id, content, replyTo: question?.id }); drafts.delete(task.id); input.value = ''; }); };
      if (wasReply) { input.focus(); if (selection) input.setSelectionRange(...selection); }
    }
    if (task.attempts?.length) {
      const details = node('details', ''); node('summary', `Attempts (${task.attempts.length})`, details);
      for (const attempt of task.attempts) node('p', `${attempt.id} · ${attempt.status || 'Recorded'}${attempt.conversationId ? ` · Conversation ${attempt.conversationId}` : ''}`, details, 'ci-meta');
    }
    if (focusKey) [...body.querySelectorAll('[data-action-key]')].find(el => el.dataset.actionKey === focusKey)?.focus({ preventScroll: true });
  }
  function updateElapsed() {
    const target = body.querySelector('[data-elapsed]'); if (!target || !dialog.open) return;
    const task = state.get().tasks.find(t => t.id === target.dataset.elapsed); if (!task) return;
    const end = taskActive(task) ? Date.now() : Date.parse(task.updatedAt);
    const seconds = Math.max(0, Math.floor((end - Date.parse(task.createdAt)) / 1000));
    target.textContent = `Elapsed: ${Math.floor(seconds / 60)}m ${seconds % 60}s · Includes time waiting for replies or user action.`;
  }
  const elapsedTimer = setInterval(updateElapsed, 1000);
  function show(id) { selectedId = id; epoch++; error.textContent = ''; if (!dialog.open) dialog.showModal(); render(); }
  function showTasks(agentId = null) {
    if (openTaskRoom) {
      if (openTaskRoom(agentId) === false) return false;
      if (preview.open) preview.close();
      if (dialog.open) dialog.close();
      selectedId = null; filterAgent = agentId; epoch++; error.textContent = ''; return true;
    }
    selectedId = null; filterAgent = agentId; epoch++; error.textContent = ''; if (!dialog.open) dialog.showModal(); render(); return true;
  }
  dialog.querySelector('[data-close]').onclick = () => dialog.close(); dialog.addEventListener('close', () => { epoch++; });
  const unsubscribe = state.subscribe(render);
  return { show, showTasks, dispose() { clearInterval(elapsedTimer); unsubscribe(); dialog.remove(); preview.remove(); } };
}
