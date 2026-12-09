import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { COLLABORATION_VERSION, TASK_STATES, normalizeRelationship, safeId } from '../shared/collaboration-contract.js';

// A single app process owns this store. The Electron host must establish its
// single-instance lock before opening it. Failed writes never publish state.
export function createCollaborationStore({ directory, fileName = 'state.json', now = () => new Date().toISOString() }) {
  const path = join(directory, fileName);
  const lockPath = join(directory, '.owner.json'), owner = randomUUID();
  let state, tail = Promise.resolve(), failure, ownsLock = false, closed = false;
  const ready = (async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      let handle;
      try { handle = await open(lockPath, 'wx', 0o600); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        // Serialize stale-owner reclamation too. Without this second lock a
        // loser could unlink a newly created owner's lock after reading an old PID.
        const recoveryPath = join(directory, '.owner-recovery');
        const recovery = await open(recoveryPath, 'wx', 0o600);
        try {
          const previous = JSON.parse(await readFile(lockPath, 'utf8'));
          if (!Number.isInteger(previous.pid) || previous.pid <= 0) throw new Error('Invalid storage owner.');
          let alive = true;
          try { process.kill(previous.pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; else throw e; }
          if (alive) throw new Error('Another BotLogik process owns collaboration storage.');
          await rm(lockPath);
          handle = await open(lockPath, 'wx', 0o600);
        } finally { await recovery.close(); await rm(recoveryPath, { force: true }); }
      }
      try { await handle.writeFile(JSON.stringify({ pid: process.pid, owner })); await handle.sync(); ownsLock = true; }
      finally { await handle.close(); }
    } catch { throw new Error('Collaboration storage is locked by another app instance or needs recovery. Close other BotLogik instances before retrying.'); }
    try {
      state = JSON.parse(await readFile(path, 'utf8'));
      if (state.version !== COLLABORATION_VERSION || !Number.isSafeInteger(state.revision) || !Array.isArray(state.relationships) || !Array.isArray(state.tasks)
        || state.tasks.some(t => !t.id || !TASK_STATES.has(t.status) || !Array.isArray(t.messages) || !Array.isArray(t.attempts) || !Array.isArray(t.events))) throw new Error('Unsupported or damaged collaboration store.');
      if (state.tasks.length > 1000 || state.relationships.length > 2500) throw new Error('Collaboration storage exceeds supported limits.');
      const ids = new Set();
      for (const relationship of state.relationships) { safeId(relationship.id); normalizeRelationship(relationship); }
      for (const task of state.tasks) {
        safeId(task.id); safeId(task.callerAgentId); safeId(task.targetAgentId); safeId(task.callerSessionId);
        if (ids.has(task.id) || !Number.isSafeInteger(task.sequence) || task.sequence < 0 || typeof task.targetRoot !== 'string' || !task.targetRoot.startsWith('/') || !task.relationshipSnapshot || !Array.isArray(task.ancestry) || !Number.isInteger(task.depth)) throw new Error('Invalid task record.');
        ids.add(task.id); normalizeRelationship(task.relationshipSnapshot);
        if (task.messages.length > 500 || task.events.length > 2000 || task.messages.some(m => !m.id || typeof m.content !== 'string' || !m.sender || !Number.isInteger(m.sequence)) || task.events.some(e => !Number.isInteger(e.sequence)) || task.attempts.some(a => !a.id || !TASK_STATES.has(a.status))) throw new Error('Invalid task history.');
        if (task.artifacts && (!Array.isArray(task.artifacts) || task.artifacts.some(a => !a.id || !/^[a-f0-9]{64}$/.test(a.sha256) || !Number.isSafeInteger(a.size) || a.size < 0 || a.size > 10485760))) throw new Error('Invalid artifacts.');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') { failure = new Error('Collaboration storage could not be read. Existing data has been preserved.'); throw failure; }
      state = { version: COLLABORATION_VERSION, revision: 0, relationships: [], tasks: [], updatedAt: now() };
    }
  })();
  ready.catch(() => {});
  function enqueue(action) {
    const result = tail.then(async () => { await ready; if (failure) throw failure; if (closed) throw new Error('Collaboration storage is closed.'); return action(); });
    tail = result.catch(() => {}); return result;
  }
  return { directory, ready,
    snapshot: () => enqueue(() => structuredClone(state)),
    transact: action => enqueue(async () => {
      const next = structuredClone(state);
      const value = await action(next);
      next.revision++; next.updatedAt = now();
      const serialized = JSON.stringify(next);
      if (Buffer.byteLength(serialized) > 32 * 1024 * 1024) throw new Error('Collaboration metadata exceeds its 32 MB safety limit. Remove completed history.');
      const temp = join(directory, `.state-${randomUUID()}.tmp`);
      let handle;
      try {
        handle = await open(temp, 'wx', 0o600); await handle.writeFile(serialized); await handle.sync(); await handle.close(); handle = null;
        await rename(temp, path);
      } catch (error) { await handle?.close().catch(() => {}); await rm(temp, { force: true }).catch(() => {}); throw new Error(`Collaboration changes could not be saved (${error.code || 'storage error'}).`); }
      state = next;
      return { value: structuredClone(value), snapshot: structuredClone(state) };
    }),
    flush: () => tail,
    async close() {
      await tail; await ready.catch(() => {}); closed = true;
      if (ownsLock) {
        const current = await readFile(lockPath, 'utf8').then(JSON.parse).catch(() => null);
        if (current?.owner === owner) await rm(lockPath, { force: true });
        ownsLock = false;
      }
    }
  };
}
