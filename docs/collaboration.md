# Agent collaboration

BotLogik lets a connected agent request work from another connected agent. The specialist runs in its own background conversation, using its configured workspace instructions and provider. You can continue using the specialist's manual terminal or OpenRouter chat while the background request runs.

An agent identifies a workspace and its configuration. A session identifies one conversation. A collaboration task records a request, its messages, execution attempts, and results. Scheduled runs do not receive the collaboration tool connection in this version. Background tasks never replace the target's manual terminal or change **Continue last chat**.

## Configure a collaborator

Saved collaborators appear in their own section, with provider, enabled status, and an Edit control. The collaborator being edited is marked separately from the new-collaborator form.

1. Select the requesting agent and choose **Add/Manage Collaborator Agents** below the launch options, or **Collaborators** in the workspace header.
2. Choose another connected agent. Describe what it does and when the requesting agent should ask it for help.
3. Select the worker provider, model, and supported reasoning effort. BotLogik automatically detects the instruction entry file in the collaborator’s root folder from `CLAUDE.md`, `agent.md`, or `agents.md`, with any letter casing, and displays the exact filename. The provider catalogue reports readiness and permission limitations. If no supported root entry exists, saving is blocked with guidance to add one.
4. Set the active runtime limit and save. The default is 15 minutes.
5. Ask the requesting agent to use its collaborator. Existing terminal sessions can call `list_collaborators` to retrieve current settings; relaunch if that session predates the collaboration tool connection.

Relationships are one-way. Adding Research to Writer does not add Writer to Research. Each caller can describe the same specialist differently. Worker model settings are independent of manual and scheduled model settings. Disable a relationship through its edit form or remove it to prevent new requests; existing tasks retain their configuration snapshot and can be cancelled separately.

Advanced settings enable nested collaboration and name exclusive resources. Nesting is off by default, with depth and chain limits. Matching resource names coordinate background jobs, for example two requests using the same browser profile. They do not intercept arbitrary commands in a manual terminal or provide a filesystem sandbox. A read-only worker and a manual session can still contend for an external browser or service; configure appropriate resources and tool access.

## Instructions and provider differences

BotLogik reads the automatically detected instruction entry file explicitly for a worker. Detection is independent of the selected provider; the field is read-only. Existing relationships with a custom instruction path retain that path after validation. Standard root filenames are detected again when settings are opened or the provider changes, preserving the filename’s actual casing. Instruction files must be supported text, within the connected workspace, and cannot traverse symlinks or excluded secret directories. Context is bounded; oversized instructions or conversations produce an error instead of silent truncation. Project instruction files and global provider settings are not rewritten.

| Provider | Caller awareness | Background execution and permissions |
| --- | --- | --- |
| Claude Code | Launch-only appended system guidance on new/resumed sessions; snapshot reuse is disabled for that launch so the roster can refresh | Structured print-mode output and exact conversation resume. Explicitly scoped BotLogik collaboration tools are allowed. Other tools retain provider permissions; a denied required action becomes **Needs action**. |
| Codex | A visible setup prompt is passed when launching/resuming a session with collaborators. It asks the model to acknowledge readiness and wait; existing developer instructions are preserved. | Structured execution with a read-only sandbox and no interactive approval prompts. Only the named BotLogik collaboration tools receive launch-only approval overrides. Other tools may be unavailable or denied. |
| OpenRouter | Current collaborator guidance is included on each native-chat turn | Native local file tools and user-approved commands/writes. Background approvals appear in the task inspector. Workspace MCP configurations and Claude/Codex-specific skills are not automatically loaded. |

Claude **2.1.332** and Codex **0.174.0** are the conservative capability baselines. Before starting a CLI worker, BotLogik checks the installed version and required help flags. Older or incompatible installations fail with an actionable setup state before a model request. A newer version passing discovery is not a claim that every tool or account configuration has been live-tested.

There is no native CLI approval-forwarding interface in this implementation. A denied CLI action does not turn into an OpenRouter-style approval dialog; review the provider/tool configuration and explicitly retry. Scheduled-run permission bypass is never inherited by collaboration workers. Native OpenRouter write/command approvals remain explicit and cannot be granted by another model.

OpenRouter workers need a selected model, or a saved OpenRouter model for the target workspace. They do not inherit the model of an unrelated active chat. No provider fallback occurs silently.

## Messages, waiting, and results

A request returns a durable task ID. The specialist can publish progress, partial findings, a clarification question, a final result, or output artifacts. Clarifications suspend work until the requester or user replies. The reply targets the current question and resumes the specialist's exact recorded conversation in a new execution attempt.

`wait_for_collaboration` waits **up to** 30 seconds. It returns as soon as new messages, results, questions, or an actionable failure are available. It does not run repeated model requests while waiting. Clients use the returned cursor to retrieve subsequent events; cancelling a wait does not cancel the task.

Immediate delivery means completing an outstanding tool invocation. An idle interactive terminal with no pending tool call is not automatically given a new turn. Results stay in the durable task inbox for its next retrieval or explicit resume. BotLogik never types a reply or presses Enter inside your terminal. The Office's report animation is decorative and never delays delivery.

The worker's final report is committed before callers and views are notified. Late process output cannot overwrite an already committed completion or cancellation. Process exit code zero alone does not mean the requested task succeeded.

## Inspect, approve, and recover

Choose **Tasks** in the workspace header to open the Office room focused on that agent, or use the global **Tasks** control for the whole room. Click a helper, outstanding request, activity entry, or List row to inspect a task. A task shows its participants, provider/model, messages, attempts, elapsed time, measured usage when supplied, output files, and available actions. Elapsed time includes waiting; cost is unavailable when the provider does not report it.

- **Needs reply:** respond as yourself in the inspector, or let the requester answer the current clarification.
- **Needs action:** review authentication, setup, permissions, or limits. An expired login immediately wakes a waiting caller. **Resolve login** provides the provider login command and can open a separate system Terminal; it never reads credentials or changes the target's manual session.
- **Pending OpenRouter approval:** review the exact proposed action and approve or decline it. Decisions are tied to the task, attempt, and approval ID.
- **Failed or interrupted:** inspect any effects, then choose **Retry original settings**. An uncertain run may have changed files or external services; retry is explicit. Retry retains the original provider, model and instruction path (file contents are read again). After changing those collaborator settings, create a new request.
- **Cancel task:** stops that task's worker. Completed changes are not undone.

No blind automatic retry follows an uncertain write or a failed billed request. Unsupported models, missing CLI tools, denied actions, authentication problems, provider errors, and deadlines remain distinct from success. Unrecognized diagnostics are reported as unknown/provider errors, not guessed to be login failures.

## Output artifacts

Workers can publish UTF-8 text through `publish_collaboration_artifact` using its `content` field without needing filesystem write permission. Inline text is limited to 32 KB. A worker with appropriate tool access can also publish a file from its task-specific output directory: up to 10 MB per file, 100 files and 100 MB per task. Publishing content and a path together is rejected.

Committed artifacts are immutable snapshots with a content hash. Preview rechecks membership, size, and hash. The inspector displays inert UTF-8 text (up to 1 MB) and recognized PNG/JPEG/WebP bytes. It does not execute files, render arbitrary HTML, or open arbitrary output paths in the system. Unsupported formats have no preview.

The task output directory lives in application storage. A read-only Codex worker and OpenRouter's workspace-relative file tool cannot write arbitrary files there; the text-content publishing tool is the supported way to return a text artifact under those restrictions. Arbitrary binary generation still depends on the worker's actual tools and permissions.

## Persistence, lifecycle, and limits

Collaboration data lives under `~/.agent-logik/collaboration/`, separate from ordinary app configuration. Metadata mutations are serialized, written through temporary files and atomic rename, and published only after persistence succeeds. Task text and artifacts are local plaintext with restrictive filesystem permissions; do not treat this as encrypted storage.

- Default capacity: three executing worker turns, at most six resident workers, and bounded wait connections. Suspended waits and human approvals release execution capacity. Resource leases and nested-request limits prevent unrestricted fan-out.
- Startup defaults to 60 seconds. Active runtime defaults to 15 minutes. Reply/user-action waits default to 24 hours. These are runtime bounds, not guaranteed dollar caps.
- Task history and message sizes are bounded. Storage pressure produces an error rather than evicting active work.
- History retains the newest 25 finished, unpinned tasks; older finished records are removed during maintenance. The existing 30-day expiry also applies. Active tasks, pinned records, and the dependency chains of active work remain protected. **Pin task** retains a record; **Delete task** removes an inactive task and its artifacts after confirmation.
- Provider transcripts are separate from task records. OpenRouter background transcripts remain protected while their task is retained; task removal releases that protection for normal history cleanup. Claude/Codex transcripts are not deleted by deleting a task.
- **End Session** stops that manual session’s collaboration tasks and their nested workers, including queued work and pending approvals. Other sessions—including your own conversation with the specialist—remain independent. A later conversation starts a new caller session; ended work cannot be retried from the old session. OpenRouter **Stop** stops the current generation without ending its collaboration session. **New Chat** starts a fresh chat while existing collaboration tasks remain available; use **End Session** to stop the old session’s workers.
- Switching workspaces, hiding Office, and closing the inspector do not cancel workers. On macOS, an app-owned worker may continue with no window while the app remains running.
- Explicit app quit interrupts unfinished work and stops workers. Reopening preserves history and requires recovery of interrupted/queued work; it never silently replays uncertain actions. There is no daemon or execution after the app quits.
- Background work participates in sleep prevention and blocks automatic-update restart while active. System shutdown, forced termination, or lost power can still interrupt work.

The Office and task inspector use authoritative snapshots. They do not own execution or determine whether a tool call succeeded.

## Developer map and validation

- `collaboration-contract.js`: states, limits, validation and relationship schema.
- `collaboration-store.js`: owned, versioned serialized persistence.
- `collaboration-manager.js`: tasks, attempts, messages, waiters, approvals, resources, artifacts and retention.
- `collaboration-context.js` / `collaboration-tools.js`: instruction bootstrap and scoped model tools.
- `collaboration-providers/`: CLI capability probes, structured runners, native OpenRouter adapter and caller context.
- `collaboration-ipc.js` / `preload.js`: trusted UI operations and safe artifact previews.
- `app-control.js`: authenticated per-session MCP transport; background collaboration is independent of editor-navigation visibility restrictions.

Run `npm run test:collaboration`, `npm test`, and `npm run build`. Use `npm run test:office`, `npm run test:openrouter`, `npm run test:app-control`, and `npm run test:workspace` for the corresponding Electron regressions.

During development on 2026-12-09, isolated live probes verified Claude 2.1.332 instruction loading, new/resumed appended context refresh, and scoped MCP wait/report calls. A separate two-turn live Claude check used the actual manager, store and authenticated bridge: the worker asked a clarification, was suspended, then resumed the same conversation after a requester reply and returned the expected result. Codex 0.174.0 verified a workspace instruction response and scoped MCP wait/report calls through the actual adapter and authenticated bridge. The initial Codex probe with user configuration disabled timed out; a normal-configuration probe succeeded. A first Codex MCP probe exposed approval requirements, which were corrected with named-tool overrides and reverified.

Automated tests use synthetic workspaces and mocked model/process responses for races, auth failures, approvals, cancellation, retention, and concurrent OpenRouter sessions. A separate test exercises real local HTTP MCP between the manager and a mocked worker. These checks do not establish live OpenRouter billing, every caller/worker/model combination, arbitrary user tool setups, or signed-release behavior.

References: [Claude programmatic execution](https://code.claude.com/docs/en/headless), [Codex configuration reference](https://developers.openai.com/codex/config-reference), [Office view](office.md).
