import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { appTools } from '../shared/app-tools.js';

export function appControlArgs(provider, url) {
  if (provider === 'claude') return ['--mcp-config', JSON.stringify({ mcpServers: { botlogik: {
    type: 'http', url, headers: { Authorization: 'Bearer ${BOTLOGIK_CONTROL_TOKEN}' }
  } } })];
  if (provider === 'codex') return ['-c', `mcp_servers.botlogik.url=${JSON.stringify(url)}`,
    '-c', 'mcp_servers.botlogik.bearer_token_env_var="BOTLOGIK_CONTROL_TOKEN"'];
  throw new Error('Unsupported app-control provider.');
}

// Stateless Streamable HTTP: no SSE stream, subscriptions, or persistent MCP session.
export function createAppControlBridge({ execute, toolsFor = () => appTools, instructionsFor = () => 'Use show_files when the user asks to open a file or see your implementation in BotLogik.', executeTool }) {
  const sessions = new Map();
  let server, starting;
  async function start() {
    if (starting) return starting;
    starting = (async () => {
      server = createServer(async (req, res) => {
        const record = sessions.get((req.headers.authorization || '').replace(/^Bearer /, ''));
        if (!record || req.headers.origin || req.headers.host !== `127.0.0.1:${server.address().port}` || req.url !== '/mcp') {
          res.writeHead(403).end(); req.resume(); return;
        }
        if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); req.resume(); return; }
        let body = '', message;
        try {
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body) > 262144) { res.writeHead(413).end(); return; }
          }
          message = JSON.parse(body);
          if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || Array.isArray(message)) throw new Error('Invalid JSON-RPC request.');
        } catch { if (!res.destroyed) res.writeHead(400).end(); return; }
        if (record.controller.signal.aborted) { res.writeHead(410).end(); return; }
        if (message.id === undefined) {
          if (message.method === 'notifications/cancelled') record.calls.get(message.params?.requestId)?.abort();
          res.writeHead(202).end(); return;
        }
        const reply = result => { if (!res.destroyed && !res.writableEnded) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...result })); };
        if (message.method === 'initialize') return reply({ result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'BotLogik', version: '1.0.0' }, instructions: await instructionsFor(record.context) } });
        if (message.method === 'ping') return reply({ result: {} });
        if (message.method === 'tools/list') return reply({ result: { tools: await toolsFor(record.context) } });
        if (message.method !== 'tools/call') return reply({ error: { code: -32601, message: 'Method not found' } });
        if (record.calls.has(message.id)) return reply({ error: { code: -32600, message: 'Request ID is already active.' } });
        if (record.calls.size >= 32) return reply({ error: { code: -32000, message: 'Too many active tool calls.' } });
        const call = new AbortController();
        const disconnected = () => { if (!res.writableEnded) call.abort(); };
        res.once('close', disconnected);
        record.calls.set(message.id, call);
        try {
          const name = message.params?.name;
          if (!(await toolsFor(record.context)).some(tool => tool.name === name)) throw new Error('Unknown app tool.');
          const signal = AbortSignal.any([record.controller.signal, call.signal]);
          const result = name === 'show_files'
            ? await execute(record.context, message.params.arguments, signal)
            : await executeTool(record.context, name, message.params.arguments, signal);
          reply({ result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
        } catch (error) { reply({ result: { isError: true, content: [{ type: 'text', text: error.message }] } }); }
        finally { record.calls.delete(message.id); res.removeListener('close', disconnected); }
      });
      server.requestTimeout = 10000;
      server.headersTimeout = 10000;
      // Leave connection capacity for worker reports while up to 32 waits are open.
      server.maxConnections = 128;
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      server.unref();
      return `http://127.0.0.1:${server.address().port}/mcp`;
    })().catch(error => { starting = null; server?.close(); throw error; });
    return starting;
  }
  return {
    async prepare(provider, context) {
      const url = await start();
      const token = randomBytes(32).toString('hex');
      const controller = new AbortController();
      sessions.set(token, { context, controller, calls: new Map() });
      return { args: appControlArgs(provider, url), env: { BOTLOGIK_CONTROL_TOKEN: token },
        dispose() { sessions.delete(token); controller.abort(); } };
    },
    async close() {
      for (const { controller } of sessions.values()) controller.abort();
      sessions.clear();
      server?.closeAllConnections();
      if (server?.listening) await new Promise(resolve => server.close(resolve));
      starting = null;
    }
  };
}

// Requests succeed only after the owning renderer acknowledges the visible result.
export function createNavigationRequests({ timeout = 15000 } = {}) {
  const pending = new Map();
  return {
    request(owner, payload, signal) {
      signal.throwIfAborted();
      if (owner.isDestroyed()) throw new Error('BotLogik window is closed.');
      if ([...pending.values()].some(p => p.owner === owner)) throw new Error('Another editor navigation is in progress. Try again after it finishes.');
      return new Promise((resolve, reject) => {
        const id = randomUUID();
        const finish = (error, result) => {
          clearTimeout(timer); pending.delete(id); signal.removeEventListener('abort', abort); owner.removeListener('destroyed', abort);
          if (!owner.isDestroyed()) owner.send('app-control:cancel', { id });
          error ? reject(error) : resolve(result);
        };
        const abort = () => finish(new Error('Editor navigation stopped.'));
        const timer = setTimeout(() => finish(new Error('Editor navigation timed out; the visible result was not confirmed.')), timeout);
        pending.set(id, { owner, finish });
        signal.addEventListener('abort', abort, { once: true }); owner.once('destroyed', abort);
        owner.send('app-control:show-files', { ...payload, id, expiresAt: Date.now() + timeout });
      });
    },
    acknowledge(owner, { id, error, result } = {}) {
      const entry = pending.get(id);
      if (entry?.owner !== owner) return false;
      entry.finish(error ? new Error(String(error).slice(0, 1000)) : null, result);
      return true;
    }
  };
}
