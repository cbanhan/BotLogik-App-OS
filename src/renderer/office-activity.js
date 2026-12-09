// Process liveness alone is not evidence that an agent is doing work.
export function projectOfficeActivity({ processStatus = 'idle', activity, router, scheduled = false, starting = false, description, startedAt, usage } = {}) {
  const source = scheduled ? 'scheduled' : router ? 'openrouter' : 'manual';
  const project = (status, label, detail = '') => ({ status, label: scheduled ? `Scheduled · ${label}` : label, source, detail,
    ...(typeof description === 'string' && description.trim() ? { description } : typeof activity?.detail === 'string' && activity.detail.trim() ? { description: activity.detail } : {}),
    ...(typeof startedAt === 'string' && Number.isFinite(Date.parse(startedAt)) ? { startedAt } : {}),
    ...(usage && typeof usage === 'object' ? { usage } : {}) });
  if (starting) return project('starting', 'Starting');
  if (router) {
    if (!router.busy && router.error) return project('error', 'Error', router.error);
    if (router.pending) return project('approval', 'Needs approval', 'Open the OpenRouter session to review its request.');
    return router.busy ? project('working', 'Working') : project('idle', 'Ready');
  }
  if (activity?.state === 'error' && ['running', 'stopped'].includes(processStatus)) return project('error', 'Error', activity.detail);
  if (processStatus !== 'running') return project('idle', processStatus === 'stopped' ? 'Stopped' : 'Idle');
  switch (activity?.state) {
    case 'working': return project('working', 'Working', activity.detail);
    case 'needs-approval': return project('approval', 'Needs approval', activity.detail);
    case 'needs-input': return project('waiting', 'Needs input', activity.detail);
    case 'ready': return project('idle', 'Ready', activity.detail);
    default: return project('idle', 'Session open', activity?.detail || 'The process is open; detailed activity is unavailable.');
  }
}
