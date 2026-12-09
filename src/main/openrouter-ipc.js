import { randomUUID } from 'node:crypto';
import { executeLocalTool } from './openrouter-tools.js';
import { join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { findMentionFiles } from './openrouter-files.js';
import { createOpenRouter } from './openrouter.js';

export function registerOpenRouter({ ipcMain, BrowserWindow, safeStorage, shell, directory, getAgents, showFiles, getIgnoredNames = async () => [], canStart, onActivity = () => {}, onTrace = () => {}, getCollaborationContext = async () => '', collaborationTools = [], executeCollaborationTool, endCollaborationSession = async () => {} }) {
  const senders = new Map();
  const aliases = new Map();
  const bindings = new Map();
  const workspaceAgents = new Map();
  const callerSessions = new Map(), endGenerations = new Map();
  const callerKey = (owner, root, id) => JSON.stringify([owner, root, id]);
  async function endCaller(owner, root, id) {
    const key = callerKey(owner, root, id), context = callerSessions.get(key);
    // Remove before awaiting so a later explicit send can establish a new epoch.
    callerSessions.delete(key);
    const cancelled = context ? endCollaborationSession(context) : Promise.resolve();
    const stopped = router.stop(root, owner, id);
    const outcomes = await Promise.allSettled([cancelled, stopped]);
    const failed = outcomes.find(outcome => outcome.status === 'rejected');
    if (failed) throw failed.reason;
    return { stopped: true };
  }
  const router = createOpenRouter({ directory: join(directory, 'openrouter'), safeStorage, getIgnoredNames, getContext: getCollaborationContext, extraTools: collaborationTools,
    executeTool(root, name, args, options) {
      if (collaborationTools.some(tool => (tool.function?.name || tool.name) === name)) {
        if (!executeCollaborationTool) throw new Error('Collaboration tools unavailable.');
        return executeCollaborationTool(root, name, args, options);
      }
      if (name === 'show_files') {
        const owner = senders.get(options.owner);
        if (!owner || !showFiles) throw new Error('Editor navigation is unavailable.');
        return showFiles({ owner, agentId: workspaceAgents.get(root), root }, args, options.signal);
      }
      return executeLocalTool(root, name, args, options);
    },
    onTrace(root, id, event) { onTrace({ agentId: workspaceAgents.get(root), provider: 'openrouter', id, conversationId: id }, event); },
    onChange(owner, chat) {
      const sender = senders.get(owner);
      if (!chat.background && sender && !sender.isDestroyed()) sender.send('openrouter:changed', chat);
      onActivity(chat.root, router.isRunning(chat.root));
    }
  });
  function trusted(event) {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('OpenRouter is only available in the app window.');
    if (!senders.has(event.sender.id)) {
      const owner = event.sender.id;
      senders.set(owner, event.sender);
      event.sender.once('destroyed', () => {
        for (const [key, context] of callerSessions) if (context.owner === owner) { callerSessions.delete(key); void endCollaborationSession(context).catch(() => {}); }
        router.stopOwner(owner); senders.delete(owner);
      });
    }
  }
  async function workspace(event, input) {
    trusted(event);
    const agent = (await getAgents()).find(a => a.id === input?.agentId && a.path === input?.path);
    if (!agent) throw new Error('Select a connected workspace.');
    const root = await realpath(agent.path);
    aliases.set(agent.path, root);
    workspaceAgents.set(root, agent.id);
    bindings.set(`${agent.id}:${agent.path}`, root);
    return root;
  }
  ipcMain.handle('openrouter:openLink', (event, url) => {
    trusted(event);
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('Unsupported link.');
    return shell.openExternal(parsed.href);
  });
  ipcMain.handle('openrouter:openKeys', event => { trusted(event); return shell.openExternal('https://openrouter.ai/settings/keys'); });
  for (const method of ['status', 'models', 'saveKey', 'removeKey']) {
    ipcMain.handle(`openrouter:${method}`, async (event, value) => { trusted(event); return router[method](value); });
  }
  for (const method of ['list', 'get', 'create', 'send', 'stop', 'endSession', 'decide', 'modelPreference', 'mentionFiles', 'pin', 'remove']) {
    ipcMain.handle(`openrouter:${method}`, async (event, input = {}) => {
      trusted(event);
      const generationKey = JSON.stringify([event.sender.id, input.agentId, input.path, method === 'endSession' ? input.conversationId : input.id]);
      const generation = endGenerations.get(generationKey) || 0;
      if (method === 'endSession') endGenerations.set(generationKey, generation + 1);
      const cancelling = method === 'stop' || method === 'endSession' || method === 'decide';
      const root = cancelling ? bindings.get(`${input.agentId}:${input.path}`) : await workspace(event, input);
      if (!root) throw new Error('No OpenRouter session for this workspace.');
      if (method === 'send' && (endGenerations.get(generationKey) || 0) !== generation) throw new Error('This OpenRouter session has ended.');
      let caller;
      if (method === 'send') {
        if (typeof input.id !== 'string' || !input.id) throw new Error('Select an OpenRouter conversation.');
        const key = callerKey(event.sender.id, root, input.id);
        caller = callerSessions.get(key);
        if (!caller) { caller = { role: 'caller', agentId: input.agentId, sessionId: randomUUID(), conversationId: input.id, owner: event.sender.id }; callerSessions.set(key, caller); }
      }
      if (method === 'send' || method === 'create') await canStart(input.agentId, root);
      if (caller && callerSessions.get(callerKey(event.sender.id, root, input.id)) !== caller) throw new Error('This OpenRouter session has ended.');
      if (method === 'endSession') {
        if (typeof input.conversationId !== 'string' || !input.conversationId) throw new Error('Select an OpenRouter conversation.');
        return endCaller(event.sender.id, root, input.conversationId);
      }
      if (method === 'mentionFiles') return findMentionFiles(root, input.query, await getIgnoredNames());
      if (method === 'modelPreference') return router.modelPreference(root, input.model);
      if (method === 'pin') return router.pin(root, input.id, input.pinned);
      if (method === 'remove') return router.remove(root, input.id);
      if (method === 'list') return (await router.list(root)).filter(chat => !chat.background);
      if (method === 'get') return router.get(root, input.id);
      if (method === 'create') return router.create(root, input.model);
      if (method === 'send') return router.send(root, event.sender.id, input, { sessionId: caller.sessionId });
      if (method === 'stop') return router.stop(root, event.sender.id);
      if (method === 'decide') return router.decide(root, event.sender.id, input.id, input.allowed);
    });
  }
  const cleanup = () => router.purgeStale().catch(error => console.error('OpenRouter history cleanup failed:', error.message));
  void cleanup();
  setInterval(cleanup, 60 * 60 * 1000).unref();
  const running = router.isRunning;
  router.isRunning = path => running(aliases.get(path) || path);
  return router;
}
