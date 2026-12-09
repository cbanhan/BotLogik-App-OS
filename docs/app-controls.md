# Assistant app controls

Ask any supported assistant: “Open version bump.md,” “Show the edit you made in XYZ.js,” or “Show the code you implemented.” The `show_files` tool opens up to 10 supported workspace text files as editor tabs and focuses the first. Optional inclusive, 1-based ranges highlight the code and scroll to the first range. Multiple ranges can be highlighted in each file.

```json
{
  "files": [
    { "path": "src/example.js", "ranges": [{ "startLine": 33, "endLine": 40 }] },
    { "path": "tests/example.test.js", "ranges": [{ "startLine": 12, "endLine": 19 }] }
  ]
}
```

Highlights show the assistant’s selected code. They are not an audit of authorship or a before/after diff. The assistant should inspect current file contents before choosing lines. Existing read-only Git Status remains available for comparing changes. Deleted lines cannot be highlighted in the current file.

The editor opens from Agent only mode into Split mode. Tabs retain unsaved drafts. Highlighting a file with unsaved edits or a disk conflict fails with an explanation, since saved line numbers may no longer match the draft. Opening without ranges preserves that draft and reports it in the result. Highlights clear on content changes, closing the tab, or **Clear highlights**; they are not written to disk.

## Provider integration

- OpenRouter advertises the tool alongside its local tools and dispatches to the owning app window. Navigation requires no extra BotLogik approval. Write/command approvals remain unchanged.
- New and resumed manual Claude Code sessions receive `--mcp-config` with the built-in `botlogik` HTTP MCP server. New/resumed Codex sessions receive equivalent `-c mcp_servers.botlogik.*` overrides. No workspace or global provider configuration is rewritten. Already running terminals need to be ended and relaunched. Provider trust, MCP policies, tool approvals, or disabled servers can prevent tool access; check the provider’s `/mcp` interface if needed.
- Scheduled/unattended runs and regular shells do not receive the app-control connection.

Launch configuration follows the [Claude MCP documentation](https://code.claude.com/docs/en/mcp) and [Codex MCP documentation](https://developers.openai.com/codex/mcp/). The connection implements [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports) with JSON responses, protocol negotiation to 2025-03-26, and no event stream.

## Boundaries and lifecycle

The server binds to `127.0.0.1` on an ephemeral port, rejects browser Origin headers and unexpected Host headers, and requires an unguessable per-launch bearer token supplied through the child environment. Credentials are not in launch arguments. Each token is bound to one workspace/window and revoked on session exit, replacement, or app shutdown. This protects against unrelated requests, not against processes already running with the user’s privileges.

Paths must be relative, existing supported text files within that session’s workspace. Traversal, symlinks, secret/dependency paths excluded by local-tool policy, Global File Ignores, unsupported/binary files, files over the editor limit, and invalid ranges are rejected. Up to 20 ranges per file are accepted.

Navigation succeeds only after the owning renderer acknowledges the displayed result. It cannot change workspaces: if the user is elsewhere, the assistant receives an error. A workspace switch, cancellation, window closure, or timeout stops remaining navigation; already opened tabs stay open. Concurrent navigation requests fail explicitly. The navigation tool exposes no file writes or shell execution. The same authenticated transport now also carries scoped collaboration tools; see below.

## Validation

`npm test` covers the shared contract, launch configuration, authenticated MCP discovery/calls, token revocation, cancellation, acknowledgement ownership, timeouts, and OpenRouter result routing. `npm run test:app-control` runs an isolated Electron/Monaco test with synthetic files, including a 500-line document, multiple tabs/ranges, scrolling, clearing, drafts, expiration, and workspace isolation. Workspace and OpenRouter smoke tests cover adjacent behavior.

Development validation also confirmed an isolated Claude Code 2.1.332 MCP health check and Codex 0.174.0 parsing of the launch-only server configuration. No live model prompts or signed-release verification were performed; model tool selection and user-specific MCP policy remain provider-controlled.


## Collaboration tools on the same connection

New/resumed manual sessions also discover their authorized collaborator tools. Workers receive separate task/attempt-scoped tokens and do not receive `show_files`. Collaboration requests, waits, and replies run in the main process without requiring the worker workspace to be visible. The visible-workspace and renderer-acknowledgement restrictions above still apply to editor navigation.

Claude receives launch-only appended collaborator guidance. Codex receives a visible launch/resume setup prompt, preserving its existing developer configuration. Live roster edits are available through `list_collaborators`; BotLogik never injects input into an already running terminal. Native OpenRouter dispatches equivalent collaboration tools directly.

Cancelling an MCP wait or disconnecting its caller ends that pending wait, not the durable task. Use explicit task cancellation to stop work. Scoped worker tools can report questions/results and publish bounded artifacts; these do not grant arbitrary filesystem or shell authority. See [Agent collaboration](collaboration.md) for permissions, lifecycle, capability baselines, and validation boundaries.
