import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { validConversationId } from './conversation-history.js';

// Separate from config.json so simultaneous settings writes cannot erase chat identity.
export function createConversationUsage(path, { now = () => new Date().toISOString() } = {}) {
  let state, pending = Promise.resolve();
  const enqueue = action => {
    const result = pending.then(async () => {
      if (!state) {
        try { const saved = JSON.parse(await readFile(path, 'utf8')); state = { last: saved.last || {}, used: saved.used || {} }; }
        catch (error) { if (error.code !== 'ENOENT') throw error; state = { last: {}, used: {} }; }
      }
      return action();
    });
    pending = result.catch(() => {});
    return result;
  };
  async function save() {
    // Keep only bounded metadata, never prompts or transcript content.
    state.last = Object.fromEntries(Object.entries(state.last).sort((a,b) => b[1].lastUsedAt.localeCompare(a[1].lastUsedAt)).slice(0, 200));
    state.used = Object.fromEntries(Object.entries(state.used).sort((a,b) => b[1].localeCompare(a[1])).slice(0, 1000));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
  function update(input, begin) {
    return enqueue(async () => {
      const { root, provider, generation, conversationId } = input;
      if (!root?.startsWith('/') || !['claude', 'codex'].includes(provider) || !generation) throw new Error('Invalid conversation usage.');
      if (!begin && state.last[root]?.generation !== generation) return;
      const entry = { generation, provider, conversationId: validConversationId(conversationId) ? conversationId : null, lastUsedAt: now() };
      state.last[root] = entry;
      if (entry.conversationId) state.used[JSON.stringify([root, provider, entry.conversationId])] = entry.lastUsedAt;
      await save();
    });
  }
  return {
    begin: input => update(input, true),
    touch: input => update(input, false),
    snapshot: () => enqueue(() => structuredClone(state))
  };
}

export function applyConversationUsage(sessions, agents, usage) {
  const lastChats = {};
  const withUsage = sessions.map(session => ({ ...session,
    lastUsedAt: usage.used[JSON.stringify([session.canonicalCwd || session.cwd, session.provider, session.conversationId])] || null
  }));
  for (const agent of agents) {
    const last = usage.last[agent.path];
    if (!last) { lastChats[agent.id] = { status: 'untracked' }; continue; }
    const session = withUsage.find(s => s.agentId === agent.id && s.provider === last.provider && s.conversationId === last.conversationId);
    lastChats[agent.id] = { status: !last.conversationId ? 'unconfirmed' : session ? 'ready' : 'unavailable',
      provider: last.provider, conversationId: last.conversationId, lastUsedAt: last.lastUsedAt };
  }
  withUsage.sort((a,b) => Date.parse(b.lastUsedAt || b.updatedAt) - Date.parse(a.lastUsedAt || a.updatedAt));
  return { sessions: withUsage, lastChats };
}

// PTY kill is asynchronous. Wait for its exit before refreshing saved transcripts.
export function waitForTerminalExit(process, timeout = 5000) {
  return new Promise(resolve => {
    let subscription;
    const finish = () => { clearTimeout(timer); subscription?.dispose(); resolve(); };
    const timer = setTimeout(finish, timeout);
    subscription = process.onExit(finish);
  });
}
