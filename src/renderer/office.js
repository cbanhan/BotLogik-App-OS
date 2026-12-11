import './office.css';
import { officeDesks, taskOfficeMetrics, officeAgentActive, pixelCharacter, agentColor, OFFICE_PALETTE, taskOfficeActivity, renderOfficeActivityFlows } from './office-scene.js';
import { agentName, taskActive, taskNeedsAttention, taskLabel, taskTitle, taskChanges } from './collaboration-state.js';

export function setupOffice({ state, agents, manualStatus = () => 'Idle', manualActivity = () => ({ status: 'idle' }), inspect, openWorkspace, onOpen, storage = localStorage }) {
  const host = document.createElement('section'); host.id = 'view-office'; host.className = 'office-view'; host.hidden = true; host.setAttribute('aria-label', 'Agent office');
  host.innerHTML = `<div class="office-top"><div><p class="office-kicker">Your agents, together</p><div class="office-name-display"><h1 data-office-name></h1><button type="button" data-edit-name aria-label="Edit office name">Edit name</button></div><form class="office-name-form" hidden><label for="office-name-input">Office name</label><input id="office-name-input" type="text" maxlength="80" autocomplete="off" placeholder="The BotLogik Office" aria-describedby="office-name-help"><span id="office-name-help">Up to 80 characters. Leave blank to restore the default name.</span><div><button type="submit">Save</button><button type="button" data-cancel-name>Cancel</button></div></form><p class="office-subtitle">Independent minds. Shared work. A little room to see it happen.</p></div><div class="office-stats" role="status"></div></div>
    <div class="office-controls"><input type="search" aria-label="Find an agent in the office" placeholder="Find an agent…"><select data-filter aria-label="Filter office"><option value="all">All agents</option><option value="active">Active agents</option><option value="attention">Needs attention</option></select><select data-sort aria-label="Sort office agents"><option value="default">Default order</option><option value="activity">Activity first</option><option value="name">Name</option></select><label><input type="checkbox" data-compact> Compact desks</label><button data-mode="office" aria-pressed="true">Office</button><button data-mode="list" aria-pressed="false">List</button><label><input type="checkbox" data-motion> Animate</label><button data-inbox>All tasks</button><button data-follow hidden>Stop following</button></div>
    <div class="office-themes" role="group" aria-label="Office room theme"><span>Room theme</span></div>
    <p class="office-scope" hidden><span data-scope></span> <button type="button" data-clear-scope>Show all agents</button></p>
    <p class="office-error" role="alert" hidden></p><div class="office-room"><div class="office-empty" data-empty-tasks role="status" hidden><strong>No active tasks running</strong><p>New collaboration requests will appear here. Previous work is available in List and Latest activity.</p></div><div class="office-desks"></div></div><div class="office-task-list" hidden></div>
    <p class="office-note">Desks are your agents. Small helpers are independent background sessions. Deliveries are decorative; results and errors arrive immediately.</p>
    <section class="office-feed"><h2>Latest activity</h2><ol></ol><button type="button" class="office-view-all" data-view-all hidden>View all</button></section>`;
  document.getElementById('view-new-run').parentElement.append(host);
  const $ = selector => host.querySelector(selector);
  const room = $('.office-room'), desks = $('.office-desks'), list = $('.office-task-list');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const themes = [['forest', 'Forest'], ['midnight', 'Midnight'], ['plum', 'Plum'], ['amber', 'Amber'], ['graphite', 'Graphite']];
  const defaultName = 'The BotLogik Office';
  const normalizeName = value => typeof value === 'string' ? value.trim().slice(0, 80) || defaultName : defaultName;
  let prefs = { name: defaultName, mode: 'office', animate: true, appearances: {}, theme: 'forest', compact: false, sort: 'default', pinnedAgents: [] };
  try { const saved = JSON.parse(storage.getItem('botlogik.office.v1') || '{}'); prefs = { ...prefs, ...saved, appearances: saved.appearances || {} }; } catch {}
  if (!['office','list'].includes(prefs.mode)) prefs.mode = 'office';
  if (!themes.some(([id]) => id === prefs.theme)) prefs.theme = 'forest';
  prefs.name = normalizeName(prefs.name);
  prefs.compact = prefs.compact === true;
  if (!['default', 'activity', 'name'].includes(prefs.sort)) prefs.sort = 'default';
  if (!Array.isArray(prefs.pinnedAgents)) prefs.pinnedAgents = [];
  let metricsTimer = null;
  let visible = false, follow = '', query = '', filter = 'all', scopeAgent = '', displayedTasks = [];
  let picker = null;
  const motions = new Set();
  const save = () => { try { storage.setItem('botlogik.office.v1', JSON.stringify(prefs)); } catch {} };
  function node(tag, text, parent, className = '') { const el = document.createElement(tag); el.textContent = text; el.className = className; parent.append(el); return el; }
  const nameDisplay = $('.office-name-display'), nameForm = $('.office-name-form'), nameInput = $('#office-name-input');
  $('[data-office-name]').textContent = prefs.name;
  function closeNameEditor() {
    nameForm.hidden = true; nameDisplay.hidden = false;
    $('[data-edit-name]').focus({ preventScroll: true });
  }
  $('[data-edit-name]').onclick = () => {
    nameInput.value = prefs.name;
    nameDisplay.hidden = true; nameForm.hidden = false;
    nameInput.focus({ preventScroll: true }); nameInput.select();
  };
  nameForm.onsubmit = event => {
    event.preventDefault(); prefs.name = normalizeName(nameInput.value); save();
    $('[data-office-name]').textContent = prefs.name;
    closeNameEditor();
  };
  $('[data-cancel-name]').onclick = closeNameEditor;
  nameForm.onkeydown = event => {
    if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); closeNameEditor(); }
  };
  function applyTheme() {
    host.dataset.theme = prefs.theme;
    for (const button of host.querySelectorAll('[data-room-theme]')) button.setAttribute('aria-pressed', String(button.dataset.roomTheme === prefs.theme));
  }
  const themeGroup = $('.office-themes');
  for (const [id, label] of themes) {
    const button = node('button', '', themeGroup, 'office-theme-choice'); button.type = 'button'; button.dataset.roomTheme = id;
    const swatch = node('span', '', button, 'office-theme-swatch'); swatch.setAttribute('aria-hidden', 'true');
    node('span', label, button);
    button.onclick = () => { prefs.theme = id; save(); applyTheme(); };
  }
  themeGroup.addEventListener('keydown', event => {
    const buttons = [...themeGroup.querySelectorAll('button')], index = buttons.indexOf(document.activeElement);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length].focus({ preventScroll: true });
  });
  applyTheme();
  function stopMotion() { for (const item of motions) { item.animation.cancel(); item.element.remove(); } motions.clear(); }
  function motionAllowed() { return visible && !document.hidden && prefs.animate && !reduced.matches && prefs.mode === 'office'; }
  function syncMotion() {
    $('[data-motion]').checked = prefs.animate && !reduced.matches; $('[data-motion]').disabled = reduced.matches;
    $('[data-motion]').parentElement.title = reduced.matches ? 'Reduced motion is enabled in system settings.' : 'Decorative motion only';
    host.classList.toggle('office-muted', !motionAllowed()); if (!motionAllowed()) stopMotion();
  }
  function appearance(agent, defaultColor) { return { color: defaultColor, style: 'green', ...prefs.appearances[agent.id] }; }
  function closePicker(restoreFocus = false) {
    const previous = picker; picker = null;
    host.querySelector('.office-picker')?.remove();
    for (const trigger of host.querySelectorAll('[data-picker-trigger]')) trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && previous) [...host.querySelectorAll('[data-focus-id]')].find(el => el.dataset.focusId === `${previous.kind === 'color' ? 'color' : 'style'}:${previous.agentId}`)?.focus({ preventScroll: true });
  }
  function drawPicker(desk, agent, kind, focus = false) {
    host.querySelector('.office-picker')?.remove();
    for (const trigger of host.querySelectorAll('[data-picker-trigger]')) trigger.setAttribute('aria-expanded', 'false');
    picker = { agentId: agent.id, kind };
    const trigger = desk.querySelector(`[data-picker-trigger="${kind}"]`); trigger.setAttribute('aria-expanded', 'true');
    const panel = node('div', '', desk, 'office-picker'); panel.dataset.kind = kind; panel.setAttribute('role', 'group'); panel.setAttribute('aria-label', `${agent.name} ${kind === 'color' ? 'character color' : 'desk design'}`);
    node('strong', kind === 'color' ? 'Character color' : 'Desk design', panel);
    const options = node('div', '', panel, 'office-picker-options');
    const colors = ['Sage', 'Lavender', 'Apricot', 'Sky', 'Rose', 'Olive', 'Pink', 'Teal', 'Periwinkle', 'Linen'];
    const choices = kind === 'color' ? OFFICE_PALETTE.map((value, i) => ({ value, label: colors[i] })) : [{ value: 'green', label: 'Classic' }, { value: 'warm', label: 'Writing desk' }, { value: 'studio', label: 'Studio' }];
    const look = appearance(agent, agentColor(agent.id));
    for (const choice of choices) {
      const button = node('button', kind === 'color' ? '' : choice.label, options, kind === 'color' ? 'office-color-choice' : 'office-desk-choice'); button.type = 'button';
      button.dataset[kind === 'color' ? 'color' : 'style'] = choice.value; button.dataset.focusId = `picker:${agent.id}:${kind}:${choice.value}`;
      button.setAttribute('aria-label', choice.label); button.title = choice.label; button.setAttribute('aria-pressed', String(look[kind === 'color' ? 'color' : 'style'] === choice.value));
      if (kind === 'color') button.style.setProperty('--swatch', choice.value);
      button.onclick = () => {
        prefs.appearances[agent.id] = { ...appearance(agent, agentColor(agent.id)), [kind === 'color' ? 'color' : 'style']: choice.value }; save();
        if (kind === 'color') for (const character of desk.querySelectorAll('.office-character')) character.style.setProperty('--character-color', choice.value);
        else desk.dataset.style = choice.value;
        for (const option of options.children) option.setAttribute('aria-pressed', String(option === button));
      };
    }
    options.onkeydown = event => {
      const buttons = [...options.children], index = buttons.indexOf(document.activeElement);
      if (index < 0) return;
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: kind === 'color' ? 5 : 1, ArrowUp: kind === 'color' ? -5 : -1 }[event.key];
      if (step === undefined && !['Home', 'End'].includes(event.key)) return;
      event.preventDefault(); buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + step + buttons.length) % buttons.length].focus({ preventScroll: true });
    };
    const close = node('button', 'Close', panel, 'office-picker-close'); close.type = 'button'; close.dataset.focusId = `picker-close:${agent.id}:${kind}`; close.onclick = () => closePicker(true);
    if (focus) (options.querySelector('[aria-pressed=true]') || options.firstElementChild)?.focus({ preventScroll: true });
  }
  function render() {
    if (!visible) return;
    const scrollTop = host.scrollTop, scrollLeft = host.scrollLeft;
    host.classList.toggle('office-compact', prefs.compact); $('[data-compact]').checked = prefs.compact; $('[data-sort]').value = prefs.sort;
    const allTasks = state.get().tasks, allAgents = agents();
    if (scopeAgent && !allAgents.some(agent => agent.id === scopeAgent)) scopeAgent = '';
    const tasks = allTasks.filter(task => !scopeAgent || task.callerAgentId === scopeAgent || task.targetAgentId === scopeAgent);
    const scopedIds = new Set(scopeAgent ? [scopeAgent, ...tasks.flatMap(task => [task.callerAgentId, task.targetAgentId])] : allAgents.map(agent => agent.id));
    const scopedAgents = allAgents.filter(agent => scopedIds.has(agent.id));
    const activities = new Map(scopedAgents.map(agent => [agent.id, manualActivity(agent.id) || { status: 'idle' }]));
    const workingAgents = scopedAgents.filter(agent => activities.get(agent.id).status === 'working');
    $('.office-scope').hidden = !scopeAgent;
    $('[data-scope]').textContent = scopeAgent ? `Tasks involving ${agentName(allAgents, scopeAgent)}` : '';
    $('[data-empty-tasks]').hidden = tasks.some(taskActive) || scopedAgents.some(agent => officeAgentActive(activities.get(agent.id)));
    $('.office-stats').replaceChildren();
    node('span', `${workingAgents.length} ${workingAgents.length === 1 ? 'agent' : 'agents'} working`, $('.office-stats'));
    node('span', `${tasks.filter(taskActive).length} collaboration tasks`, $('.office-stats'));
    node('span', `${tasks.filter(taskNeedsAttention).length} tasks need attention`, $('.office-stats'));
    node('span', `${scopedAgents.length} desks`, $('.office-stats'));
    for (const button of host.querySelectorAll('[data-mode]')) button.setAttribute('aria-pressed', String(button.dataset.mode === prefs.mode));
    room.hidden = prefs.mode !== 'office'; list.hidden = prefs.mode !== 'list';
    $('[data-follow]').hidden = !follow;
    const focusedId = document.activeElement?.dataset.focusId;
    desks.replaceChildren(); list.replaceChildren();
    const layout = officeDesks(scopedAgents, tasks, { query, filter, followTaskId: follow, activities, sort: prefs.sort, pinnedAgents: prefs.pinnedAgents });
    if (!layout.length) node('p', allAgents.length ? 'No agents match this view.' : 'Connect your first agent to give it a desk.', desks, 'office-empty');
    for (const item of layout) {
      const { agent, helpers, extraHelpers } = item, look = appearance(agent, item.color), activity = activities.get(agent.id);
      const activityLabel = activity.label || ({ working: 'Working', starting: 'Starting', waiting: 'Waiting for input', approval: 'Needs approval', error: 'Error' }[activity.status] || manualStatus(agent.id));
      const desk = node('article', '', desks, 'office-desk'); desk.dataset.agentId = agent.id; desk.dataset.style = look.style; desk.dataset.activity = activity.status; desk.dataset.source = activity.source || 'manual';
      const main = node('button', '', desk, 'office-desk-main'); main.type = 'button'; main.dataset.focusId = `agent:${agent.id}`; main.setAttribute('aria-label', `${agent.name}. ${activityLabel}. Open workspace.`); main.onclick = () => openWorkspace(agent.id);
      const furniture = node('span', '', main, 'office-furniture'); furniture.style.display = 'block'; furniture.setAttribute('aria-hidden', 'true');
      node('span', '', furniture, 'office-table'); node('span', '', furniture, 'office-monitor'); node('span', '', furniture, 'office-plant'); furniture.append(pixelCharacter(look.color, activity.status));
      node('strong', agent.name, main); const activityBadge = node('span', activityLabel, main, 'office-manual-label'); activityBadge.dataset.activity = activity.status; if (activity.detail) activityBadge.title = activity.detail;
      if (activity.description && activity.description !== activityLabel && activity.status !== 'idle') node('span', activity.description, main, 'office-main-description').title = activity.description;
      if (officeAgentActive(activity) || activity.status === 'error') addMainMetrics(agent.id, activity, main);
      const helperHost = node('div', '', desk, 'office-helpers');
      for (const task of helpers) {
        const activity = taskOfficeActivity(task);
        const helper = node('button', '', helperHost, 'office-helper'); helper.type = 'button'; helper.dataset.status = task.status; helper.dataset.taskId = task.id; helper.dataset.focusId = `task:${task.id}`; helper.onclick = () => inspect(task.id);
        helper.append(pixelCharacter(look.color, activity.pose)); const text = node('span', '', helper, 'office-helper-text');
        node('strong', `For ${agentName(allAgents, task.callerAgentId)}`, text); node('small', activity.workerLabel, text); node('span', taskTitle(task), text, 'office-task-description'); addMetrics(task, text); helper.title = taskTitle(task);
      }
      if (extraHelpers) { const more = node('button', `+${extraHelpers} more helpers`, helperHost); more.onclick = () => showTasks(agent.id); }
      const outgoing = tasks.filter(task => task.callerAgentId === agent.id && taskActive(task));
      if (outgoing.length) {
        const requests = node('div', '', desk, 'office-requests');
        for (const task of outgoing.slice(0, 3)) {
          const activity = taskOfficeActivity(task), request = node('button', '', requests, 'office-request');
          request.type = 'button'; request.dataset.status = task.status; request.dataset.taskId = task.id; request.dataset.focusId = `request:${task.id}`;
          request.onclick = () => inspect(task.id); request.title = taskTitle(task);
          node('strong', `${task.status === 'needs_reply' ? 'Reply to' : 'Awaiting'} ${agentName(allAgents, task.targetAgentId)}`, request); node('small', activity.callerLabel, request); node('span', taskTitle(task), request, 'office-task-description'); addMetrics(task, request);
        }
        if (outgoing.length > 3) { const more = node('button', `+${outgoing.length - 3} more requests`, requests); more.onclick = () => showTasks(agent.id); }
      }
      const footer = node('div', '', desk, 'office-desk-footer');
      const pin = node('button', prefs.pinnedAgents.includes(agent.id) ? 'Pinned' : 'Pin', footer, 'office-pin'); pin.type = 'button'; pin.dataset.agentId = agent.id; pin.dataset.focusId = `pin:${agent.id}`; pin.setAttribute('aria-pressed', String(prefs.pinnedAgents.includes(agent.id))); pin.setAttribute('aria-label', `Pin ${agent.name} in Office`); pin.onclick = () => { prefs.pinnedAgents = prefs.pinnedAgents.includes(agent.id) ? prefs.pinnedAgents.filter(id => id !== agent.id) : [...prefs.pinnedAgents, agent.id]; save(); render(); };
      const tasksButton = node('button', 'Tasks', footer); tasksButton.onclick = () => showTasks(agent.id); tasksButton.dataset.focusId = `tasks:${agent.id}`;
      for (const [kind, label] of [['color', 'Color'], ['desk', 'Desk']]) {
        const trigger = node('button', label, footer); trigger.type = 'button'; trigger.dataset.pickerTrigger = kind; trigger.dataset.focusId = `${kind === 'color' ? 'color' : 'style'}:${agent.id}`;
        trigger.setAttribute('aria-label', `Change ${agent.name} ${kind === 'color' ? 'character color' : 'desk style'}`); trigger.setAttribute('aria-expanded', 'false');
        trigger.onclick = () => { if (picker?.agentId === agent.id && picker.kind === kind) closePicker(true); else drawPicker(desk, agent, kind, true); };
      }
      if (picker?.agentId === agent.id) drawPicker(desk, agent, picker.kind);

    }
    const ids = new Set(layout.map(item => item.agent.id));
    if (picker && !ids.has(picker.agentId)) closePicker();
    const fullHistory = prefs.mode === 'list' && !scopeAgent && !query.trim() && filter === 'all' && !follow;
    const shown = fullHistory ? tasks : tasks.filter(task => (ids.has(task.callerAgentId) || ids.has(task.targetAgentId)) && (!follow || task.id === follow));
    displayedTasks = shown.filter(taskActive);
    for (const { agent } of layout.filter(item => officeAgentActive(activities.get(item.agent.id)) || activities.get(item.agent.id).status === 'error')) {
      const activity = activities.get(agent.id), row = node('button', '', list, 'office-agent-activity-row'); row.type = 'button'; row.dataset.agentId = agent.id; row.dataset.focusId = `list-agent:${agent.id}`; row.onclick = () => openWorkspace(agent.id);
      node('strong', agent.name, row); node('span', activity.label || activity.status, row);
      if (activity.description && activity.description !== activity.label) node('span', activity.description, row, 'office-main-description');
      addMainMetrics(agent.id, activity, row);
    }
    for (const task of shown.slice().sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))) {
      const row = node('button', '', list); row.dataset.taskId = task.id; row.dataset.focusId = `list:${task.id}`; row.onclick = () => inspect(task.id);
      node('strong', `${agentName(allAgents, task.callerAgentId)} → ${agentName(allAgents, task.targetAgentId)} · ${taskLabel(task)}`, row);
      node('span', taskTitle(task), row); addMetrics(task, row);
    }
    if (!shown.length) node('p', 'No collaboration tasks in this view. Configure a collaborator from an agent’s launch screen.', list, 'office-empty');
    const feed = $('.office-feed ol'); feed.replaceChildren();
    $('[data-view-all]').hidden = tasks.length <= 8;
    for (const task of tasks.slice().sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 8)) {
      const row = node('li', '', feed), button = node('button', '', row); button.onclick = () => inspect(task.id); button.dataset.focusId = `feed:${task.id}`;
      node('span', `${agentName(allAgents, task.callerAgentId)} → ${agentName(allAgents, task.targetAgentId)}`, button); node('small', taskLabel(task), button);
    }
    if (!tasks.length) node('li', 'Collaboration requests and results will appear here.', feed, 'office-note');
    syncMotion(); syncMetricsTimer();
    renderOfficeActivityFlows(room, desks, displayedTasks);
    if (focusedId) [...host.querySelectorAll('[data-focus-id]')].find(el => el.dataset.focusId === focusedId)?.focus({ preventScroll: true });
    host.scrollTop = scrollTop; host.scrollLeft = scrollLeft;
  }
  function mainMetricsText(activity) {
    const value = taskOfficeMetrics({ status: activity.status === 'error' ? 'failed' : 'working', createdAt: activity.startedAt, updatedAt: activity.finishedAt });
    const elapsed = value.elapsed.replace('Since requested', 'Session elapsed');
    const usage = activity.usage || {}, parts = [];
    const valid = key => Number.isFinite(usage[key]) && usage[key] >= 0;
    if (valid('tokens')) parts.push(`${usage.tokens.toLocaleString()} tokens`);
    if (valid('cost')) parts.push(`$${usage.cost.toFixed(4)}`);
    if (valid('requests')) parts.push(`${usage.requests} requests`);
    return `${elapsed} · ${parts.length ? `Reported ${usage.scope === 'conversation' ? 'conversation' : 'session'}: ${parts.join(' · ')}` : 'Usage unavailable'}`;
  }
  function addMainMetrics(agentId, activity, parent) {
    const metric = node('span', mainMetricsText(activity), parent, 'office-task-metrics office-main-metrics'); metric.dataset.metricsAgentId = agentId;
  }
  function addMetrics(task, parent) {
    const metric = node('span', '', parent, 'office-task-metrics'); metric.dataset.metricsTaskId = task.id;
    const value = taskOfficeMetrics(task); metric.textContent = `${value.elapsed} · ${value.usage}`;
  }
  function syncMetricsTimer() {
    if (metricsTimer) { clearInterval(metricsTimer); metricsTimer = null; }
    if (!visible || document.hidden) return;
    metricsTimer = setInterval(() => {
      for (const metric of host.querySelectorAll('[data-metrics-agent-id]')) metric.textContent = mainMetricsText(manualActivity(metric.dataset.metricsAgentId) || { status: 'idle' });
      const tasks = new Map(state.get().tasks.map(task => [task.id, task]));
      for (const metric of host.querySelectorAll('[data-metrics-task-id]')) {
        const task = tasks.get(metric.dataset.metricsTaskId); if (!task) continue;
        const value = taskOfficeMetrics(task); metric.textContent = `${value.elapsed} · ${value.usage}`;
      }
    }, 15000);
  }
  function showHistory() {
    if (onOpen?.() === false) return false;
    scopeAgent = ''; follow = ''; query = ''; filter = 'all'; prefs.mode = 'list';
    $('[type=search]').value = ''; $('[data-filter]').value = 'all';
    stopMotion(); save(); render();
    host.scrollTop = 0;
    list.tabIndex = -1; list.setAttribute('aria-label', 'All collaboration history'); list.focus({ preventScroll: true });
    return true;
  }
  function showAttention() {
    if (onOpen?.() === false) return false;
    scopeAgent = ''; follow = ''; query = ''; filter = 'attention'; prefs.mode = 'office';
    $('[type=search]').value = ''; $('[data-filter]').value = filter;
    stopMotion(); save(); render(); return true;
  }
  function animate(changes) {
    if (!motionAllowed()) return;
    for (const change of changes.slice(-6)) {
      if (motions.size >= 6) break;
      const from = [...desks.children].find(d => d.dataset.agentId === change.from), to = [...desks.children].find(d => d.dataset.agentId === change.to);
      if (!from || !to) continue;
      const bounds = room.getBoundingClientRect(), a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
      const element = node('button', '', room, 'office-delivery'); element.type = 'button';
      element.setAttribute('aria-label', `Open ${change.type === 'question' ? 'question' : change.type === 'result' ? 'result' : 'request'} from ${agentName(agents(), change.from)} to ${agentName(agents(), change.to)}`);
      element.onclick = () => inspect(change.taskId); element.append(pixelCharacter(agentColor(change.from)));
      const parcel = node('span', change.type === 'question' ? '?' : change.type === 'result' ? '✓' : '✉', element, 'office-parcel'); parcel.setAttribute('aria-hidden', 'true');
      const start = { x: a.left - bounds.left + a.width / 2, y: a.top - bounds.top + 40 }, end = { x: b.left - bounds.left + b.width / 2, y: b.top - bounds.top + 40 };
      element.style.left = '0'; element.style.top = '0';
      const animation = element.animate([{ transform: `translate(${start.x}px,${start.y}px)`, opacity: 0 }, { offset: .15, opacity: 1 }, { transform: `translate(${end.x}px,${end.y}px)`, opacity: 1 }], { duration: 1400, easing: 'ease-in-out' });
      const record = { element, animation }; motions.add(record);
      animation.finished.then(() => { if (document.activeElement === element) to.querySelector('button')?.focus({ preventScroll: true }); element.remove(); motions.delete(record); }).catch(() => {});
    }
  }
  function showTasks(agentId = '') {
    if (onOpen?.() === false) return false;
    scopeAgent = agents().some(agent => agent.id === agentId) ? agentId : '';
    follow = ''; query = ''; filter = 'all'; prefs.mode = 'office';
    $('[type=search]').value = ''; $('[data-filter]').value = 'all';
    stopMotion(); save(); render();
    queueMicrotask(() => { if (visible) { const heading = $('.office-top h1'); heading.tabIndex = -1; heading.focus({ preventScroll: true }); } });
    return true;
  }
  $('[data-compact]').onchange = event => { prefs.compact = event.target.checked; save(); render(); };
  $('[data-sort]').onchange = event => { prefs.sort = event.target.value; save(); render(); };
  $('[type=search]').oninput = event => { query = event.target.value; render(); };
  $('[data-filter]').onchange = event => { filter = event.target.value; render(); };
  for (const button of host.querySelectorAll('[data-mode]')) button.onclick = () => { prefs.mode = button.dataset.mode; stopMotion(); save(); render(); };
  $('[data-motion]').onchange = event => { prefs.animate = event.target.checked; save(); syncMotion(); };
  $('[data-view-all]').onclick = showHistory;
  $('[data-inbox]').onclick = () => showTasks(); $('[data-clear-scope]').onclick = () => showTasks();
  $('[data-follow]').onclick = () => { follow = ''; render(); };
  const onOutsidePicker = event => { if (picker && !event.target.closest('.office-picker, [data-picker-trigger]')) closePicker(); };
  document.addEventListener('pointerdown', onOutsidePicker);
  host.addEventListener('keydown', event => { if (picker && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePicker(true); } });
  const onVisibility = () => { syncMotion(); syncMetricsTimer(); }; document.addEventListener('visibilitychange', onVisibility); reduced.addEventListener('change', onVisibility);
  const resizeObserver = new ResizeObserver(() => { if (visible) renderOfficeActivityFlows(room, desks, displayedTasks); }); resizeObserver.observe(room);
  const unsubscribe = state.subscribe((snapshot, previous) => { render(); animate(taskChanges(previous, snapshot)); });
  return {
    element: host, render, showTasks, showAttention,
    setVisible(value) { visible = value; host.hidden = !value; if (value) render(); else { closePicker(); stopMotion(); syncMotion(); syncMetricsTimer(); } },
    follow(taskId) { if (onOpen?.() === false) return false; follow = taskId; scopeAgent = ''; query = ''; filter = 'all'; prefs.mode = 'office'; $('[type=search]').value = ''; $('[data-filter]').value = 'all'; stopMotion(); save(); render(); return true; },
    error(message) { $('.office-error').textContent = message; $('.office-error').hidden = !message; },
    dispose() { if (metricsTimer) clearInterval(metricsTimer); document.removeEventListener('pointerdown', onOutsidePicker); unsubscribe(); stopMotion(); resizeObserver.disconnect(); document.removeEventListener('visibilitychange', onVisibility); reduced.removeEventListener('change', onVisibility); host.remove(); }
  };
}
