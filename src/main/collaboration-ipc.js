export function artifactPreview(artifact) {
  const bytes = Buffer.from(artifact.bytes);
  const base = { name: artifact.name, mime: artifact.mime, size: bytes.length };
  const png = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpeg = bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  const mime = png ? 'image/png' : jpeg ? 'image/jpeg' : webp ? 'image/webp' : null;
  if (mime) return { ...base, mime, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
  if (bytes.length > 1024 * 1024) throw new Error('Text preview is limited to 1 MB.');
  if (!/^(text\/|application\/(json|xml)$)/.test(artifact.mime || '')) throw new Error('This artifact type has no safe preview. Executable files are never opened.');
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('This artifact is not UTF-8 text.'); }
  if (content.includes('\0')) throw new Error('Binary artifacts cannot be previewed as text.');
  return { ...base, content };
}

// UI authority is granted only here; model-facing tools never accept a user role.
export function registerCollaborationIPC({ ipcMain, BrowserWindow, manager, catalog, recover }) {
  function trusted(event) {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Use collaboration controls in the BotLogik window.');
    }
    return { role: 'user', sessionId: `window:${event.sender.id}` };
  }
  const handlers = {
    snapshot: () => manager.snapshot(),
    listRelationships: (_context, input) => manager.listRelationships({ role: 'user', agentId: input.agentId }),
    saveRelationship: (_context, input) => manager.saveRelationship(input),
    removeRelationship: (_context, input) => manager.removeRelationship(input.id, { expectedRevision: input.expectedRevision }),
    getTask: (context, input) => manager.getTask(context, input),
    reply: (context, input) => manager.message(context, { ...input, idempotencyKey: input.messageId || input.idempotencyKey }),
    cancel: (context, input) => manager.cancel(context, input.taskId),
    retry: (context, input) => manager.retry(context, input.taskId),
    decide: (context, input) => manager.decide(context, input),
    pin: (context, input) => manager.pin(context, input),
    removeTask: (context, input) => manager.removeTask(context, input),
    catalog: (_context, input) => catalog(input),
    recovery: (context, input, event) => recover(context, input, event.sender),
    openArtifact: async (context, input) => {
      return artifactPreview(await manager.readArtifact(context, input));
    }
  };
  for (const [name, action] of Object.entries(handlers)) {
    ipcMain.handle(`collaboration:${name}`, async (event, input = {}) => {
      const context = trusted(event);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid collaboration request.');
      await manager.ready;
      return action(context, input, event);
    });
  }
  return () => { for (const name of Object.keys(handlers)) ipcMain.removeHandler(`collaboration:${name}`); };
}
