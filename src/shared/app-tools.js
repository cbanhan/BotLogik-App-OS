// One contract for native chat and terminal MCP clients.
const line = { type: 'integer', minimum: 1, maximum: 10000000 };
export const appTools = [{
  name: 'show_files',
  description: 'Open files in the user’s BotLogik editor when asked to show code or edits. Opens up to 10 tabs and focuses the first file. Optionally highlight inclusive, 1-based line ranges and scroll to the first range. Use current workspace-relative paths and current disk line numbers; inspect files first rather than guessing. Highlights identify code you select, not verified authorship or a Git diff. Only works while the user is viewing this workspace. Does not save or discard drafts.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['files'], properties: {
    files: { type: 'array', minItems: 1, maxItems: 10, items: {
      type: 'object', additionalProperties: false, required: ['path'], properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        ranges: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false,
          required: ['startLine', 'endLine'], properties: { startLine: line, endLine: line } } }
      }
    } }
  } }
}];

export function validateShowFiles(args) {
  if (!args || Object.keys(args).some(k => k !== 'files') || !Array.isArray(args.files) || !args.files.length || args.files.length > 10) throw new Error('Provide 1–10 files.');
  const seen = new Set();
  return args.files.map(file => {
    if (!file || Object.keys(file).some(k => !['path', 'ranges'].includes(k)) || typeof file.path !== 'string' || !file.path || file.path.length > 4096 || file.path.includes('\0') || file.path.startsWith('/') || file.path.includes('\\') || file.path.split('/').some(p => !p || p === '.' || p === '..') || seen.has(file.path)) throw new Error('Use unique, relative workspace file paths.');
    seen.add(file.path);
    const ranges = file.ranges ?? [];
    if (!Array.isArray(ranges) || ranges.length > 20 || ranges.some(r => !r || Object.keys(r).some(k => !['startLine', 'endLine'].includes(k)) || !Number.isSafeInteger(r.startLine) || !Number.isSafeInteger(r.endLine) || r.startLine < 1 || r.endLine < r.startLine || r.endLine > 10000000)) throw new Error('Use inclusive line ranges with startLine <= endLine.');
    return { path: file.path, ranges };
  });
}
