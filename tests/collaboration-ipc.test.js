import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artifactPreview, registerCollaborationIPC } from '../src/main/collaboration-ipc.js';

test('collaboration IPC constructs user authority and rejects untrusted frames', async () => {
  const handlers = new Map(); const calls = [];
  const sender = { id: 12, mainFrame: {} };
  const manager = { ready: Promise.resolve(), snapshot: async () => ({ revision: 4 }),
    message: async (context, input) => { calls.push({ context, input }); return { ok: true }; } };
  const dispose = registerCollaborationIPC({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
    BrowserWindow: { fromWebContents: value => value === sender ? {} : null }, manager
  });
  const valid = { sender, senderFrame: sender.mainFrame };
  assert.deepEqual(await handlers.get('collaboration:snapshot')(valid), { revision: 4 });
  await assert.rejects(handlers.get('collaboration:snapshot')({ sender, senderFrame: {} }), /BotLogik window/);
  await assert.rejects(handlers.get('collaboration:snapshot')({ sender: {}, senderFrame: {} }), /BotLogik window/);
  await handlers.get('collaboration:reply')(valid, { taskId: 'one', content: 'Answer', role: 'worker', messageId: 'dedupe' });
  assert.equal(calls[0].context.role, 'user');
  assert.equal(calls[0].context.sessionId, 'window:12');
  assert.equal(calls[0].input.idempotencyKey, 'dedupe');
  await assert.rejects(handlers.get('collaboration:reply')(valid, []), /Invalid/);
  dispose(); assert.equal(handlers.size, 0);
});


test('artifact previews return inert UTF-8 or recognized image bytes, never executable paths', () => {
  assert.equal(artifactPreview({ name: 'report.html', mime: 'text/html', bytes: Buffer.from('<script>bad()</script>') }).content, '<script>bad()</script>');
  assert.throws(() => artifactPreview({ name: 'program', mime: 'application/octet-stream', bytes: Buffer.from('executable') }), /safe preview/);
  assert.throws(() => artifactPreview({ mime: 'text/plain', bytes: Buffer.from([0xff]) }), /UTF-8/);
  assert.throws(() => artifactPreview({ mime: 'text/plain', bytes: Buffer.from('a\0b') }), /Binary/);
  assert.equal(artifactPreview({ mime: 'text/plain', bytes: Buffer.from([137,80,78,71,13,10,26,10]) }).mime, 'image/png');
});
