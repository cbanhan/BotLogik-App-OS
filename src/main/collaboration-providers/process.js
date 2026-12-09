import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolveCli } from '../cli-discovery.js';

export function safeDiagnostic(value) {
  return String(value || '').replace(/(?:sk-[\w-]+|Bearer\s+\S+|(?:token|api[_-]?key|password)\s*[=:]\s*\S+)/gi, '[redacted]').slice(0, 1500);
}
export function failure(value, code) {
  const message = safeDiagnostic(value?.message || value);
  const reason = code || (/unauthorized|authentication|not logged in|login required|add your OpenRouter API key|could not unlock.*key|invalid.*(?:key|token)|(?:oauth|access|refresh)[ -]?token (?:has )?expired|(?:login|authentication|auth) session (?:has )?expired|^(?:your )?session (?:has )?expired[.!]?$|session (?:has )?expired.*(?:sign|log)[ -]?in|401\b/i.test(message) ? 'auth_required'
    : /permission|approval|denied/i.test(message) ? 'approval_required'
    : /rate.limit|429\b/i.test(message) ? 'rate_limited'
    : /credits|402\b/i.test(message) ? 'credits_required'
    : /ENOENT|CLI_NOT_FOUND/i.test(message) ? 'cli_missing' : 'provider_error');
  return { kind: ['auth_required', 'approval_required', 'credits_required', 'cli_missing', 'limit_reached', 'model_required', 'provider_unavailable', 'tool_unavailable', 'unsupported_version'].includes(reason) ? 'needs_user_action' : 'failed', error: { code: reason, message: message || 'Provider failed without a diagnostic.', retryable: false } };
}
export function normalizeInput(input) {
  if (input.task) {
    const relationship = input.task.relationshipSnapshot || input.task.relationship || {};
    return { ...input, timeoutMs: 0, root: input.agent?.path || input.task.targetPath, taskId: input.task.id, attemptId: input.attempt?.id,
      conversationId: input.attempt?.conversationId, model: relationship.model, reasoningEffort: relationship.reasoningEffort,
      prompt: typeof input.context === 'string' ? input.context : input.context?.prompt || input.task.brief || '',
      onEvent: event => input.emit?.({ ...event, kind: event.type, content: event.content }) };
  }
  return input;
}
export function providerAdapter(run) {
  return { run: input => run(normalizeInput(input)), async start(input) {
    const outcome = await run(input); return { ...outcome, status: outcome.kind, result: outcome.content };
  } };
}
export function runJSONProcess({ command, args, prompt, root, env, signal, onRecord, spawnProcess = spawn, timeoutMs = 15 * 60_000 }) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ aborted: true });
    let child, buffer = '', stderr = '', bytes = 0, settled = false, timedOut = false, parseError = false;
    const kill = () => { try { if (child?.pid) process.kill(-child.pid, 'SIGKILL'); else child?.kill('SIGKILL'); } catch { child?.kill('SIGKILL'); } };
    const finish = result => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', kill); kill(); resolve({ ...result, stderr: safeDiagnostic(stderr), parseError, timedOut }); };
    // Managed runs use the manager's active-work/reply deadlines and abort signal.
    // An independent wall-clock timeout would incorrectly expire paused work.
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; kill(); finish({}); }, timeoutMs) : null;
    const consume = line => { if (!line.trim()) return; try { onRecord(JSON.parse(line)); } catch { parseError = true; } };
    try {
      child = spawnProcess(command, args, { cwd: root, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      signal?.addEventListener('abort', kill, { once: true });
      child.on('error', error => finish({ error }));
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 8 * 1024 * 1024) return finish({ error: new Error('Provider output exceeded the 8 MB limit.') });
        buffer += chunk.toString(); let end;
        while ((end = buffer.indexOf('\n')) >= 0) { consume(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
      });
      child.stderr.on('data', chunk => { if (stderr.length < 6000) stderr += chunk.toString().slice(0, 6000 - stderr.length); });
      child.on('close', (exitCode, exitSignal) => { consume(buffer); finish({ exitCode, exitSignal, aborted: signal?.aborted }); });
      child.stdin.end(prompt);
    } catch (error) { finish({ error }); }
  });
}
export function providerEvents(input) {
  const controller = new AbortController(), pending = [];
  let eventError;
  return {
    signal: input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal,
    emit(event) {
      // Attach rejection handling in the same turn, even if the child stays alive.
      pending.push(Promise.resolve().then(() => input.onEvent?.(event)).catch(error => {
        eventError ||= error; controller.abort();
      }));
    },
    async settle() { await Promise.all(pending); return eventError; }
  };
}

export async function cli(command, env, injected) { return injected || resolveCli(command, env); }
export const sessionId = () => randomUUID();
