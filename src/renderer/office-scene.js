import { taskActive } from './collaboration-state.js';

export const OFFICE_PALETTE = ['#8bc9aa', '#b6a0e7', '#eab97e', '#84bddb', '#e49d9d', '#c4c77f', '#e89fc8', '#79d2cd', '#aab8e9', '#dbd5bf'];
export function agentColor(id) {
  let hash = 0;
  for (const char of String(id)) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return OFFICE_PALETTE[Math.abs(hash) % 6];
}
export function officeDesks(agents, tasks, { query = '', filter = 'all', followTaskId = '', activities = new Map(), sort = 'default', pinnedAgents = [] } = {}) {
  const follow = tasks.find(task => task.id === followTaskId);
  const text = query.trim().toLocaleLowerCase();
  const pins = new Set(pinnedAgents);
  const rank = agent => ['approval', 'waiting', 'error'].includes(activities.get(agent.id)?.status) || tasks.some(task => (task.callerAgentId === agent.id || task.targetAgentId === agent.id) && ['needs_reply', 'needs_user_action', 'blocked_resource', 'failed', 'interrupted'].includes(task.status)) ? 0 : officeAgentActive(activities.get(agent.id)) || tasks.some(task => (task.callerAgentId === agent.id || task.targetAgentId === agent.id) && taskActive(task)) ? 1 : 2;
  return agents.filter(agent => {
    const related = tasks.filter(task => task.targetAgentId === agent.id || task.callerAgentId === agent.id);
    if (follow && ![follow.callerAgentId, follow.targetAgentId].includes(agent.id)) return false;
    if (text && !agent.name.toLocaleLowerCase().includes(text)) return false;
    const activity = activities.get(agent.id);
    if (filter === 'active' && !officeAgentActive(activity) && !related.some(taskActive)) return false;
    if (filter === 'attention' && !['waiting', 'approval', 'error'].includes(activity?.status) && !related.some(task => ['needs_reply', 'needs_user_action', 'blocked_resource', 'failed', 'interrupted'].includes(task.status))) return false;
    return true;
  }).sort((a, b) => Number(pins.has(b.id)) - Number(pins.has(a.id)) || (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'activity' ? rank(a) - rank(b) : 0)).map(agent => {
    const helpers = tasks.filter(task => task.targetAgentId === agent.id && taskActive(task));
    return { agent, color: agentColor(agent.id), helpers: helpers.slice(0, 3), extraHelpers: Math.max(0, helpers.length - 3) };
  });
}

export function officeAgentActive(activity) {
  return ['working', 'starting', 'waiting', 'approval'].includes(activity?.status);
}

// All artwork is original CSS geometry; no remote assets or simulation engine.
export function pixelCharacter(color, label = '') {
  const body = document.createElement('span'); body.className = 'office-character'; body.style.setProperty('--character-color', color);
  body.setAttribute('aria-hidden', 'true');
  for (const part of ['hair', 'face', 'shirt', 'legs']) { const node = document.createElement('i'); node.className = `pixel-${part}`; body.append(node); }
  if (label) body.dataset.pose = label;
  return body;
}

// These labels describe a collaboration task, never the caller's manual session.
export function taskOfficeActivity(task) {
  const activities = {
    working: ['Working', 'Waiting for result', 'working', 'active'],
    queued: ['Queued', 'Request queued', 'queued', 'pending'],
    starting: ['Starting', 'Worker starting', 'starting', 'pending'],
    needs_reply: ['Waiting for requester', 'Reply requested', 'waiting', 'reply'],
    needs_user_action: ['Paused · needs your action', 'Worker paused for your action', 'attention', 'paused'],
    blocked_resource: ['Waiting for resource', 'Worker waiting for resource', 'waiting', 'paused'],
    completed: ['Completed', 'Result ready', 'done', 'none'],
    failed: ['Failed', 'Worker failed', 'attention', 'none'],
    cancelled: ['Cancelled', 'Request cancelled', 'done', 'none'],
    interrupted: ['Interrupted', 'Worker interrupted', 'attention', 'none'],
  };
  const [workerLabel, callerLabel, pose, flow] = activities[task?.status] || ['Unknown status', 'Unknown status', 'unknown', 'none'];
  return { workerLabel, callerLabel, pose, flow };
}

// Decorative activity sparks are not message deliveries. Actual message couriers
// remain driven by events in office.js; these paths never schedule runtime work.
export function renderOfficeActivityFlows(room, desks, tasks) {
  room.querySelector('.office-flow-layer')?.remove();
  const bounds = room.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const participants = new Map([...desks.children].filter(node => node.dataset.agentId).map(node => [node.dataset.agentId, node]));
  const links = new Map();
  for (const task of tasks) {
    const activity = taskOfficeActivity(task);
    if (activity.flow === 'none' || task.callerAgentId === task.targetAgentId || !participants.has(task.callerAgentId) || !participants.has(task.targetAgentId)) continue;
    const key = JSON.stringify([task.callerAgentId, task.targetAgentId]);
    if (!links.has(key) || activity.flow === 'active') links.set(key, { task, activity });
  }
  if (!links.size) return;
  const layer = document.createElement('div'); layer.className = 'office-flow-layer'; layer.setAttribute('aria-hidden', 'true');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%'); layer.append(svg);
  const originX = bounds.left + room.clientLeft, originY = bounds.top + room.clientTop;
  for (const { task, activity } of [...links.values()].slice(0, 8)) {
    const from = participants.get(task.callerAgentId).getBoundingClientRect(), to = participants.get(task.targetAgentId).getBoundingClientRect();
    let path;
    if (Math.abs(from.top - to.top) < 10) {
      const x1 = from.left + from.width / 2 - originX, x2 = to.left + to.width / 2 - originX;
      const y = from.top - originY + 2, arch = Math.max(24, y - 22);
      path = `M ${x1} ${y} C ${x1} ${arch}, ${x2} ${arch}, ${x2} ${y}`;
    } else {
      const x1 = from.left - originX + 2, x2 = to.left - originX + 2;
      const y1 = from.top - originY + 24, y2 = to.top - originY + 24, gutter = Math.max(5, Math.min(x1, x2) - 16);
      path = `M ${x1} ${y1} C ${gutter} ${y1}, ${gutter} ${y2}, ${x2} ${y2}`;
    }
    const line = document.createElementNS(ns, 'path'); line.setAttribute('d', path); line.classList.add('office-flow-line'); line.dataset.state = activity.flow; svg.append(line);
    if (activity.flow === 'active') {
      for (let index = 0; index < 2; index++) {
        const spark = document.createElement('span'); spark.className = 'office-flow-particle'; spark.style.offsetPath = `path("${path}")`; spark.style.animationDelay = `${-index * 1.8}s`; layer.append(spark);
      }
    }
  }
  room.append(layer);
}

export function taskOfficeMetrics(task, nowMs = Date.now()) {
  const attempt = task.attempts?.find(item => item.id === task.currentAttemptId) || task.attempts?.at(-1);
  const attemptStart = attempt?.startedAt || attempt?.createdAt;
  const start = Date.parse(attemptStart || task.createdAt);
  const end = taskActive(task) ? nowMs : Date.parse(attempt?.finishedAt || task.updatedAt);
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  const duration = seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  const elapsed = Number.isFinite(start) && Number.isFinite(end) ? `${attemptStart ? 'Attempt elapsed' : 'Since requested'} ${duration}` : 'Elapsed unavailable';
  const usage = attempt?.usage || {}, parts = [];
  const valid = key => Number.isFinite(usage[key]) && usage[key] >= 0;
  if (valid('tokens')) parts.push(`${usage.tokens.toLocaleString()} tokens`);
  else { if (valid('inputTokens')) parts.push(`${usage.inputTokens.toLocaleString()} input tokens`); if (valid('outputTokens')) parts.push(`${usage.outputTokens.toLocaleString()} output tokens`); }
  if (valid('cost')) parts.push(`$${usage.cost.toFixed(4)}`);
  if (valid('requests')) parts.push(`${usage.requests} requests`);
  return { elapsed, usage: parts.length ? `Reported this attempt: ${parts.join(' · ')}` : 'Usage unavailable' };
}
