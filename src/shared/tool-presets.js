// IDs are persisted through the creation IPC; commands remain main-process owned.
export const TOOL_PRESETS = Object.freeze([
  { id: 'playwright', name: 'Playwright browser', description: 'Let your agent control Chrome: browse, fill forms, manage tabs, take screenshots, and save PDFs.', note: 'Claude Code and Codex · Browser setup on first use' },
]);

export function validateToolPresets(value = []) {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !TOOL_PRESETS.some(tool => tool.id === id))) {
    throw new Error('Choose supported tool presets.');
  }
  return [...new Set(value)];
}
