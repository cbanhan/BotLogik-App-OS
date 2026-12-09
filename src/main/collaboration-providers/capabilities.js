import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveCli } from '../cli-discovery.js';
const exec = promisify(execFile);
const cache = new Map();
export const COLLABORATION_PROVIDER_BASELINES = Object.freeze({ claude: '2.1.332', codex: '0.174.0' });
function atLeast(version, baseline) {
  const current = version.split('.').map(Number), minimum = baseline.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if (current[i] !== minimum[i]) return current[i] > minimum[i]; }
  return true;
}
// Discovery invokes only version/help; no model request, credential file read,
// workspace mutation, or auth operation. Help checks reject removed flags.
export async function probeCollaborationProvider(provider, { env = process.env, command, execFileImpl = exec, refresh = false } = {}) {
  if (!COLLABORATION_PROVIDER_BASELINES[provider]) return { available: false, code: 'provider_unavailable', reason: 'Unsupported collaboration provider.' };
  try {
    const executable = command || await resolveCli(provider, env), key = `${provider}:${executable}`;
    const saved = cache.get(key);
    if (!refresh && execFileImpl === exec && saved && Date.now() - saved.time < 300000) return saved.value;
    const options = { env, timeout: 10000, maxBuffer: 256000, windowsHide: true };
    const [versionResult, helpResult] = await Promise.all([
      execFileImpl(executable, ['--version'], options),
      execFileImpl(executable, provider === 'claude' ? ['--help'] : ['exec', '--help'], options)
    ]);
    const version = versionResult.stdout.match(/\b(\d+\.\d+\.\d+)\b/)?.[1];
    const flags = provider === 'claude' ? ['--output-format', '--permission-mode', '--permission-prompts', '--allowedTools', '--resume', '--system-prompt-snapshot'] : ['--json', '--config', '--sandbox'];
    const available = !!version && atLeast(version, COLLABORATION_PROVIDER_BASELINES[provider]) && flags.every(flag => helpResult.stdout.includes(flag));
    const value = { available, version: version || '', baseline: COLLABORATION_PROVIDER_BASELINES[provider],
      ...(available ? {} : { code: 'unsupported_version' }),
      reason: available ? (provider === 'claude' ? 'Structured worker; scoped collaboration tools allowed. Other tools retain provider permissions; denied tools need action.' : 'Structured worker in read-only sandbox; scoped collaboration tools allowed. External tools may require setup or permissions.') : `This provider lacks verified collaboration flags. Update to ${COLLABORATION_PROVIDER_BASELINES[provider]} or a compatible newer version.`,
      capabilities: { structuredOutput: available, exactResume: available, humanApprovalBridge: false, workspaceMCP: available, writableSandbox: false } };
    if (execFileImpl === exec) cache.set(key, { time: Date.now(), value });
    return value;
  } catch (error) {
    return { available: false, code: /CLI_NOT_FOUND|ENOENT/.test(error.message) ? 'cli_missing' : 'provider_unavailable', reason: 'Could not verify the installed provider version and collaboration flags.' };
  }
}
