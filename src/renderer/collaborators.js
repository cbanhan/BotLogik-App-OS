import './collaborators.css';
import { agentName, taskActive } from './collaboration-state.js';

export function setupCollaborators({ api, state, agents, currentAgent, showTasks, toast = () => {} }) {
  const dialog = document.createElement('dialog'); dialog.className = 'collab-dialog'; dialog.id = 'collaborator-dialog';
  dialog.setAttribute('aria-labelledby', 'collaborator-title');
  dialog.innerHTML = `<header><h2 id="collaborator-title">Collaborator agents</h2><button type="button" data-close aria-label="Close collaborator settings">×</button></header>
    <p data-owner></p>
    <section class="collab-saved-section" data-saved-section aria-labelledby="collab-saved-title">
      <div class="collab-saved-heading"><h3 id="collab-saved-title">Saved collaborators</h3><span class="collab-saved-count" data-saved-count></span></div>
      <p class="collab-saved-hint">These agents are already configured. Choose Edit to update one.</p>
      <div class="collab-relationships" data-list></div>
    </section>
    <form class="collab-editor" aria-labelledby="collab-editor-title"><h3 id="collab-editor-title" data-heading>Add a collaborator</h3>
      <label>Agent<select name="target" required></select></label>
      <label>What does this agent do, and when should it help?<textarea name="description" maxlength="4000" required placeholder="Investigate complex questions, verify claims, and return sources and counterarguments."></textarea></label>
      <div class="collab-fields"><label>Worker provider<select name="provider"><option value="claude">Claude Code</option><option value="codex">Codex</option><option value="openrouter">OpenRouter</option></select></label>
      <label>Model<select name="model"><option value="">Provider default</option></select></label>
      <label>Reasoning effort<select name="effort"><option value="">Provider default</option></select></label>
      <label>Instruction entry file (detected automatically)<input name="instruction" maxlength="4096" readonly aria-readonly="true" placeholder="Checking the agent folder…"></label>
      <label>Active runtime limit (minutes)<input name="minutes" type="number" min="1" max="60" value="15" required></label>
      <label class="collab-check"><input name="enabled" type="checkbox" checked> Enabled</label></div>
      <details><summary>Advanced coordination</summary>
      <label class="collab-check"><input name="nested" type="checkbox"> Allow this worker to use its configured collaborators</label>
      <label>Exclusive resource names (comma-separated)<input name="resources" maxlength="1000" placeholder="research-browser"></label>
      <p>Matching resource names queue background jobs that share a browser profile or other exclusive resource. This does not lock manual terminal actions.</p></details>
      <p data-readiness role="status"></p><p>Each request runs in its own background conversation. The target's manual chat and model settings stay independent. Tool permissions still apply.</p>
      <p>New or resumed chats receive collaborator guidance. In an existing terminal, ask the agent to list its collaborators; BotLogik never types into it.</p>
      <p data-error class="collab-error" role="alert"></p>
      <div class="collab-actions"><button type="button" data-new>Clear form</button><button type="submit" class="collab-primary" data-save>Save collaborator</button></div>
    </form>`;
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector), form = $('form'), field = name => form.elements.namedItem(name);
  const launch = document.createElement('button'); launch.id = 'add-collaborator'; launch.className = 'launch-card mt-2 w-full rounded-lg px-3 py-3 text-left'; launch.textContent = 'Add/Manage Collaborator Agents';
  const summary = document.createElement('p'); summary.className = 'collab-launch-summary'; summary.id = 'collaborator-summary';
  document.getElementById('launch-terminal')?.after(launch, summary);
  const header = document.createElement('button'); header.id = 'manage-collaborators'; header.className = 'workspace-control mr-2'; header.textContent = 'Manage collaborators'; header.setAttribute('aria-haspopup', 'dialog'); header.setAttribute('aria-label', 'Add/Manage Collaborator Agents'); header.title = 'Add/Manage Collaborator Agents';
  const inbox = document.createElement('button'); inbox.id = 'collaboration-tasks'; inbox.className = 'workspace-control mr-2'; inbox.textContent = 'Tasks';
  document.getElementById('terminal-end-session')?.before(header, inbox);
  let owner = null, editing = null, epoch = 0, catalog = [], busy = false, unavailable = false, catalogLoading = false;
  function error(text = '') { $('[data-error]').textContent = text; }
  function setBusy(value) { busy = value; $('[data-save]').disabled = value || unavailable || !field('target').value || !field('instruction').value.trim(); }
  function list() {
    const host = $('[data-list]');
    const focused = host.contains(document.activeElement) ? { id: document.activeElement.closest('[data-relationship-id]')?.dataset.relationshipId, action: document.activeElement.dataset.relationshipAction } : null;
    host.replaceChildren();
    const relationships = state.get().relationships.filter(item => item.callerAgentId === owner?.id);
    $('[data-saved-count]').textContent = `${relationships.length} saved · ${relationships.filter(item => item.enabled !== false).length} enabled`;
    $('.collab-saved-hint').hidden = !relationships.length;
    for (const relationship of relationships) {
      const selected = editing?.id === relationship.id;
      const card = document.createElement('article'); card.className = 'collab-relationship'; card.dataset.relationshipId = relationship.id; card.dataset.editing = String(selected);
      const heading = document.createElement('div'); heading.className = 'collab-card-heading';
      const identity = document.createElement('div'); identity.className = 'collab-card-identity';
      const title = document.createElement('strong'); title.textContent = agentName(agents(), relationship.targetAgentId);
      const provider = document.createElement('span'); provider.className = 'collab-provider-label'; provider.textContent = `${({ claude: 'Claude Code', codex: 'Codex', openrouter: 'OpenRouter' })[relationship.provider] || relationship.provider}${relationship.model ? ` · ${relationship.model}` : ''}`;
      identity.append(title, provider);
      const badges = document.createElement('div'); badges.className = 'collab-card-badges';
      const status = document.createElement('span'); status.className = 'collab-enabled-badge'; status.dataset.enabled = String(relationship.enabled !== false); status.textContent = relationship.enabled === false ? 'Disabled' : 'Enabled'; badges.append(status);
      if (selected) { const editingBadge = document.createElement('span'); editingBadge.className = 'collab-editing-badge'; editingBadge.textContent = 'Editing'; badges.append(editingBadge); }
      heading.append(identity, badges);
      const description = document.createElement('p'); description.textContent = relationship.description;
      const actions = document.createElement('div'); actions.className = 'collab-actions';
      const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Edit'; edit.dataset.relationshipAction = 'edit'; edit.setAttribute('aria-pressed', String(selected)); edit.setAttribute('aria-label', `Edit ${title.textContent} collaborator`); edit.onclick = () => populate(relationship);
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove'; remove.dataset.relationshipAction = 'remove'; remove.setAttribute('aria-label', `Remove ${title.textContent} collaborator`);
      remove.onclick = async () => {
        if (busy) return;
        const id = relationship.id, operationEpoch = epoch, operationOwner = owner?.id;
        const isCurrent = () => dialog.open && epoch === operationEpoch && owner?.id === operationOwner;
        setBusy(true); error();
        try { await api.removeRelationship({ id, expectedRevision: relationship.revision }); await refresh(); if (isCurrent() && editing?.id === id) populate(); }
        catch (e) { if (isCurrent()) error(e.message || String(e)); } finally { if (isCurrent() && !catalogLoading) setBusy(false); }
      };
      actions.append(edit, remove); card.append(heading, description, actions); host.append(card);
    }
    if (!host.children.length) { const empty = document.createElement('p'); empty.className = 'collab-saved-empty'; empty.textContent = 'No saved collaborators yet. Add your first one below.'; host.append(empty); }
    if (focused?.id && focused.action) [...host.querySelectorAll('[data-relationship-id]')].find(card => card.dataset.relationshipId === focused.id)?.querySelector(`[data-relationship-action="${focused.action}"]`)?.focus({ preventScroll: true });
  }
  async function refresh() { state.apply(await api.snapshot()); }
  function efforts(value = '') {
    const select = field('effort'); select.replaceChildren(new Option('Provider default', ''));
    const model = catalog.find(item => item.id === field('model').value);
    for (const effort of model?.efforts || []) select.add(new Option(effort, effort));
    if (value && ![...select.options].some(o => o.value === value)) { const option = new Option(`${value} · unavailable`, value); option.disabled = true; select.add(option); }
    select.value = value; select.disabled = !model?.efforts?.length;
  }
  async function loadCatalog(selected = {}) {
    const request = ++epoch, target = agents().find(a => a.id === field('target').value), provider = field('provider').value;
    catalog = []; unavailable = false; field('model').replaceChildren(new Option('Provider default', '')); efforts();
    if (!target) { unavailable = true; catalogLoading = false; field('instruction').value = ''; $('[data-readiness]').textContent = 'Connect another agent to add a collaborator.'; setBusy(false); return; }
    const sameSavedTarget = editing?.targetAgentId === target.id;
    if (field('instruction').dataset.agentId !== target.id) field('instruction').value = sameSavedTarget ? editing.instructionFile || '' : '';
    field('instruction').dataset.agentId = target.id;
    field('instruction').placeholder = 'Checking the agent folder…';
    catalogLoading = true; $('[data-readiness]').textContent = 'Checking provider readiness…'; setBusy(true);
    try {
      const data = api.catalog ? await api.catalog({ agentId: target.id, path: target.path, provider, ...(sameSavedTarget ? { relationshipId: editing.id } : {}) }) : {};
      if (request !== epoch || !dialog.open) return;
      catalog = Array.isArray(data.models) ? data.models : [];
      field('instruction').value = typeof data.instructionFile === 'string' ? data.instructionFile : '';
      field('instruction').placeholder = 'No instruction file found';
      for (const model of catalog) { const option = new Option(model.label || model.name || model.id, model.id); option.disabled = model.disabled === true; field('model').add(option); }
      if (selected.model && !catalog.some(model => model.id === selected.model)) { const option = new Option(`${selected.model} · unavailable`, selected.model); option.disabled = true; field('model').add(option); }
      field('model').value = selected.model || ''; efforts(selected.reasoningEffort || '');
      unavailable = data.available === false || !field('instruction').value.trim();
      $('[data-readiness]').textContent = data.reason || (!field('instruction').value.trim()
        ? 'No instruction file found. Add CLAUDE.md, agent.md, or agents.md to the collaborator’s root folder; any letter casing is supported.'
        : data.details || (provider === 'openrouter' ? 'Uses native local tools. Workspace MCP presets are not loaded.' : 'Provider readiness is checked again when work starts.'));
    } catch (e) { if (request !== epoch) return; unavailable = true; $('[data-readiness]').textContent = `Readiness check failed: ${e.message || e}`; }
    finally { if (request === epoch) { catalogLoading = false; setBusy(false); } }
  }
  function populate(relationship = null) {
    editing = relationship; form.reset(); error();
    const targets = agents().filter(agent => agent.id !== owner?.id); field('target').replaceChildren();
    for (const target of targets) field('target').add(new Option(target.name, target.id));
    if (relationship && !targets.some(a => a.id === relationship.targetAgentId)) { const missing = new Option('Disconnected agent', relationship.targetAgentId); missing.disabled = true; field('target').add(missing); }
    if (relationship) {
      field('target').value = relationship.targetAgentId; field('description').value = relationship.description || '';
      field('provider').value = relationship.provider; field('instruction').value = relationship.instructionFile || '';
      field('enabled').checked = relationship.enabled !== false; field('nested').checked = relationship.allowNested === true; field('resources').value = (relationship.resources || []).join(', ');
      field('minutes').value = Math.max(1, Math.round((relationship.limits?.activeMs || relationship.limits?.runtimeMs || 900000) / 60000));
    }
    $('[data-heading]').textContent = relationship ? 'Edit collaborator' : 'Add a collaborator';
    list();
    void loadCatalog(relationship || {});
  }
  async function open() {
    const agent = currentAgent(); if (!agent || !api) return;
    owner = agent; $('[data-owner]').textContent = `Available to ${agent.name}. Relationships are one-way.`;
    dialog.showModal(); list(); populate();
    try { await refresh(); if (dialog.open) list(); } catch (e) { error(e.message || String(e)); }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy || unavailable || !owner || !form.reportValidity()) return;
    if (!field('instruction').value.trim()) { error('An instruction entry file must be detected before saving.'); return; }
    if (field('model').selectedOptions[0]?.disabled || field('effort').selectedOptions[0]?.disabled) { error('Choose an available model and reasoning effort.'); return; }
    const request = { ...(editing || {}), callerAgentId: owner.id, targetAgentId: field('target').value,
      description: field('description').value.trim(), provider: field('provider').value, model: field('model').value,
      reasoningEffort: field('effort').value, allowNested: field('nested').checked, resources: field('resources').value.split(',').map(value => value.trim()).filter(Boolean), instructionFile: field('instruction').value.trim(), enabled: field('enabled').checked,
      limits: { ...(editing?.limits || {}), runtimeMs: Number(field('minutes').value) * 60000 }, ...(editing ? { expectedRevision: editing.revision } : {}) };
    const operationEpoch = epoch, operationOwner = owner.id;
    const isCurrent = () => dialog.open && epoch === operationEpoch && owner?.id === operationOwner;
    setBusy(true); error();
    try {
      await api.saveRelationship(request); await refresh();
      if (!isCurrent()) return;
      list(); populate(); toast('Collaborator saved. New requests use this configuration.');
    }
    catch (e) { if (isCurrent()) error(e.message || String(e)); }
    finally { if (isCurrent() && !catalogLoading) setBusy(false); }
  });
  $('[data-close]').onclick = () => dialog.close(); $('[data-new]').onclick = () => populate();
  field('provider').onchange = () => loadCatalog(); field('target').onchange = () => loadCatalog(); field('model').onchange = () => efforts();
  dialog.addEventListener('close', () => { epoch++; }); launch.onclick = open; header.onclick = open;
  inbox.onclick = () => { if (showTasks(currentAgent()?.id) !== false && dialog.open) dialog.close(); };
  function sync() {
    const agent = currentAgent(); header.hidden = inbox.hidden = !agent || !api; launch.hidden = summary.hidden = !api;
    if (dialog.open && owner?.id !== agent?.id) dialog.close();
    const count = state.get().relationships.filter(r => r.callerAgentId === agent?.id && r.enabled !== false).length;
    summary.textContent = count ? `${count} collaborator${count === 1 ? '' : 's'} available · Background sessions stay separate` : 'Give this agent a specialist it can ask for help.';
    header.textContent = count ? `Manage collaborators (${count})` : 'Manage collaborators';
    const tasks = state.get().tasks.filter(t => t.callerAgentId === agent?.id || t.targetAgentId === agent?.id);
    inbox.textContent = `Tasks${tasks.filter(taskActive).length ? ` (${tasks.filter(taskActive).length})` : ''}`;
  }
  const unsubscribe = state.subscribe(() => { sync(); if (dialog.open) list(); }); sync();
  return { sync, open, dispose() { epoch++; unsubscribe(); dialog.remove(); launch.remove(); summary.remove(); header.remove(); inbox.remove(); } };
}
