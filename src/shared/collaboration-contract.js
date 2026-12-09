export const COLLABORATION_VERSION = 1;
export const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
export const TASK_STATES = new Set(['queued', 'starting', 'working', 'needs_reply', 'needs_user_action', 'blocked_resource', ...TERMINAL_STATES]);
export const COLLABORATION_LIMITS = Object.freeze({ concurrency: 3, waiters: 32, waitMs: 30000, startupMs: 60000, runtimeMs: 900000, replyMs: 86400000, messageBytes: 32768, maxTasks: 1000, maxMessages: 500, maxEvents: 2000, pageSize: 100 });
const transitions = {
  queued: ['starting', 'blocked_resource', 'needs_user_action', 'cancelled', 'interrupted'],
  starting: ['working', 'needs_reply', 'needs_user_action', 'completed', 'failed', 'cancelled', 'interrupted'],
  working: ['needs_reply', 'needs_user_action', 'completed', 'failed', 'cancelled', 'interrupted'],
  needs_reply: ['queued', 'cancelled', 'interrupted'],
  needs_user_action: ['queued', 'working', 'cancelled', 'interrupted'],
  blocked_resource: ['queued', 'cancelled', 'interrupted'],
};
export function assertTransition(from, to) {
  if (from === to) return;
  if (!transitions[from]?.includes(to)) throw new Error(`Invalid collaboration transition: ${from} → ${to}`);
}
export function boundedText(value, label = 'Message', { optional = false, max = COLLABORATION_LIMITS.messageBytes } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return '';
  if (typeof value !== 'string' || !value.trim() || new TextEncoder().encode(value).length > max || value.includes('\0')) throw new Error(`${label} must contain text up to ${max} bytes.`);
  return value.trim();
}
export function safeId(value, label = 'Identifier') {
  if (typeof value !== 'string' || !/^[\w:.-]{1,200}$/.test(value) || value === '.' || value === '..') throw new Error(`Invalid ${label.toLowerCase()}.`);
  return value;
}
export function safeRelativePath(value) {
  if (typeof value !== 'string' || value.length > 4096 || !value || value.startsWith('/') || value.includes('\\') || value.includes('\0') || value.split('/').some(p => !p || p === '.' || p === '..' || p.startsWith('.env'))) throw new Error('Use a safe relative instruction path.');
  const denied = new Set(['.ssh', '.aws', '.git', 'node_modules', '.venv', 'credentials', 'secrets']);
  if (value.split('/').some(p => denied.has(p.toLowerCase())) || !/\.(md|markdown|txt|json|yaml|yml|toml)$/i.test(value)) throw new Error('Choose a supported, non-secret instruction text file.');
  return value;
}
export function normalizeRelationship(input, previous = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid collaborator configuration.');
  const callerAgentId = safeId(input.callerAgentId, 'caller agent');
  const targetAgentId = safeId(input.targetAgentId, 'target agent');
  if (callerAgentId === targetAgentId) throw new Error('Choose a different collaborator agent.');
  if (!['claude', 'codex', 'openrouter'].includes(input.provider)) throw new Error('Choose a supported provider.');
  const limits = {};
  for (const [name, min, max, fallback] of [['startupMs', 1000, 300000, 60000], ['runtimeMs', 1000, 3600000, 900000], ['replyMs', 1000, 604800000, 86400000]]) {
    const value = input.limits?.[name] ?? fallback;
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${name} limit.`);
    limits[name] = value;
  }
  return { id: previous?.id || input.id, callerAgentId, targetAgentId, description: boundedText(input.description, 'Description', { max: 4000 }), enabled: input.enabled !== false,
    provider: input.provider, model: boundedText(input.model, 'Model', { optional: true, max: 200 }), reasoningEffort: boundedText(input.reasoningEffort, 'Reasoning effort', { optional: true, max: 40 }),
    instructionFile: safeRelativePath(input.instructionFile || 'agent.md'), limits, revision: (previous?.revision || 0) + 1,
    allowNested: input.allowNested === true, resources: Array.isArray(input.resources) ? [...new Set(input.resources.map(v => safeId(v, 'resource')))].slice(0, 10) : [] };
}
export function safeError(error, fallback = 'provider_error') {
  const message = String(error?.message || error || 'The collaboration could not finish.').replace(/(?:Bearer\s+[^\s"']+|sk-[\w-]+|(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+)/gi, '[redacted]').slice(0, 2000);
  return { code: typeof error?.code === 'string' ? error.code.slice(0, 80) : fallback, message, retryable: error?.retryable === true, uncertain: error?.uncertain === true };
}
