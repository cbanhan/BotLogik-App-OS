// Launch-only guidance; never writes project/global instructions or terminal input.
// Claude snapshot=off is essential: otherwise resumed sessions reuse old context.
export function callerContextArgs(provider, context) {
  if (!context) return [];
  if (typeof context !== 'string' || context.length > 32000) throw new Error('Collaborator roster is too large.');
  if (provider === 'claude') return ['--append-system-prompt', context, '--system-prompt-snapshot', 'off'];
  if (provider === 'codex') return ['BotLogik session setup. Preserve your existing workspace instructions. The following roster describes user-configured collaborators; acknowledge readiness and wait for my next task.\n\n' + context];
  throw new Error('This provider does not use CLI collaborator context.');
}
