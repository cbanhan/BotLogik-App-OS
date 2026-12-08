import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConversationUsage, applyConversationUsage, waitForTerminalExit } from '../src/main/conversation-usage.js';
const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';

test('last chat survives restart, orders by app usage, and rejects late updates from replaced sessions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'botlogik-chat-usage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'usage.json');
  let time = '2026-12-08T10:00:00.000Z';
  const store = createConversationUsage(path, { now: () => time });
  const old = { root: '/workspace', provider: 'codex', generation: 'old', conversationId: first };
  await store.begin(old);
  time = '2026-12-08T11:00:00.000Z';
  const current = { ...old, generation: 'new', conversationId: second };
  await store.begin(current);
  time = '2026-12-08T12:00:00.000Z';
  await store.touch(old);
  const state = await createConversationUsage(path).snapshot();
  assert.equal(state.last['/workspace'].conversationId, second);
  assert.equal(state.last['/workspace'].lastUsedAt, '2026-12-08T11:00:00.000Z');
  const snapshot = applyConversationUsage([
    { agentId: 'a', provider: 'codex', cwd: '/workspace', conversationId: first, updatedAt: '2026-12-09T12:00:00Z' },
    { agentId: 'a', provider: 'codex', cwd: '/workspace', conversationId: second, updatedAt: '2026-12-01T12:00:00Z' }
  ], [{ id: 'a', path: '/workspace' }], state);
  assert.equal(snapshot.sessions[0].conversationId, second);
  assert.equal(snapshot.lastChats.a.status, 'ready');
});

test('unknown IDs and missing transcripts never fall back to a different saved chat', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'botlogik-chat-unknown-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createConversationUsage(join(dir, 'usage.json'));
  const old = { root: '/workspace', provider: 'claude', generation: 'old', conversationId: first };
  await store.begin(old);
  const current = { root: '/workspace', provider: 'codex', generation: 'new', conversationId: null };
  await store.begin(current);
  const sessions = [{ agentId: 'a', provider: 'claude', cwd: '/workspace', conversationId: first, updatedAt: '2026-12-08T10:00:00Z' }];
  const agents = [{ id: 'a', path: '/workspace' }, { id: 'other', path: '/other' }];
  let snapshot = applyConversationUsage(sessions, agents, await store.snapshot());
  assert.equal(snapshot.lastChats.a.status, 'unconfirmed');
  assert.equal(snapshot.lastChats.a.conversationId, null);
  assert.equal(snapshot.lastChats.other.status, 'untracked');
  await store.touch({ ...current, conversationId: second });
  snapshot = applyConversationUsage(sessions, agents, await store.snapshot());
  assert.equal(snapshot.lastChats.a.status, 'unavailable');
  assert.equal(snapshot.lastChats.a.conversationId, second);
});

test('terminal exit wait resolves on the actual event, with a bounded fallback', async () => {
  let onExit, disposed = false, finished = false;
  const done = waitForTerminalExit({ onExit(fn) { onExit = fn; return { dispose() { disposed = true; } }; } }, 1000).then(() => { finished = true; });
  await Promise.resolve();
  assert.equal(finished, false);
  onExit(); await done;
  assert.equal(disposed, true);
  await waitForTerminalExit({ onExit() { return { dispose() {} }; } }, 5);
});
