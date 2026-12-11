# The BotLogik Office

The optional **Office** view shows connected agents as pixel characters at desks. The main character reflects manual or scheduled session activity, including work without collaborators. Background collaboration tasks appear as matching helpers labeled **For [caller]**. Your manual workspace and background task conversations remain independent.

Home remains the existing dashboard. Office is a view of real collaboration activity, not a prompt dispatcher or a replacement for the terminal.

## Use the office

- Choose **Edit name** beside the Office title to name your room (up to 80 characters). **Save** or Enter applies the name; **Cancel** or Escape discards edits. Saving a blank name restores **The BotLogik Office**. The name is saved locally across app restarts.
- Select **Office** in navigation to open the whole room. Its separate attention button counts collaboration tasks and main sessions needing approval, input, or error recovery. Click it or activate it with the keyboard to open **Needs attention** directly. Workspace **Tasks** focuses on that agent and its collaborators. Both controls return to the room even when List was previously selected. Search agents or filter to **Active agents** and **Needs attention**.
- Click an agent's main character/desk to open its manual workspace. Click a helper to inspect its exact collaboration task.
- Use **Tasks** on a desk to focus the room on that agent. **All tasks** clears that focus. At most three helpers are shown per desk; additional work remains accessible through task controls. Click a helper, request, recent-activity entry, or List row to inspect one task.
- Choose **Follow in Office** from a task inspector to focus on its participants; **Stop following** returns to the general view.
- Use **Compact desks** to fit more agents, and sort by default order, activity, or name. Pin desks to keep them at the front of the Office; these pins are separate from sidebar favorites. Compact mode, sorting, and Office pins are saved locally.
- Choose an **Office room theme**—Forest, Midnight, Plum, Amber, or Graphite—to recolor the room. The choice is saved across app restarts and is separate from each agent’s character color and furniture. Changing it keeps your scroll position and selection.
- **Color** opens a grid of ten character colors; **Desk** offers three furniture styles. The current choice is marked, and selecting a choice keeps your place in the room. Press Escape to close a picker and return focus to its button. These preferences and the selected view mode are saved locally.
- Select **List** for the same collaboration tasks without the spatial scene. The task inspector provides messages, replies, approvals, retry/cancel, pin/delete, and artifact previews in either mode.

When the current room has neither active collaboration tasks nor engaged solo sessions, it says **No active tasks running**. Connected desks remain visible, and completed results remain available through recent activity and List. An empty room does not open a modal or start any work.

## What the motion means

A working main character types and its monitor glows only when the provider reports work. An open terminal alone shows **Session open**, without a working animation. Approval and input prompts have distinct waiting labels; scheduled activity is labeled **Scheduled**. Counts distinguish agents working from collaboration tasks. Brief descriptions use recorded requests or provider activity details. Elapsed time uses recorded start/finish timestamps; usage shows only provider-reported values, with unavailable values marked explicitly. Main-session usage is labeled as conversation-wide; collaboration usage is attempt-specific. OpenRouter background attempts show observed request-count deltas, with tokens and cost omitted when attempt-specific reporting cannot be verified. An elapsed timer is not a progress estimate.

Working helpers have typing/activity poses, and a bounded visual flow connects the requester with its active specialist. Request lanes identify outstanding requests without changing the main character’s manual-session status. Queued or starting tasks are shown as pending, a specialist asking a question waits for the requester, and permission/resource blockers are paused. Completed tasks stop their working motion and persistent flow. These indicators describe recorded task state, not intermediate research claims.

New requests send a brief between desks. Clarification questions and completed results produce their own deliveries. Helpers display actual task states, including working, waiting for a reply, needs action, failed, cancelled, and interrupted. The main character’s label represents its manual or scheduled session; background collaboration tasks keep their own helper labels.

Results and failures become available immediately when the runtime records them. A moving envelope or report never delays a tool result. The view does not invent percentage progress or claim the caller resumed just because a delivery finished. An idle caller may need to retrieve its durable inbox; see [waiting semantics](collaboration.md#messages-waiting-and-results).

The latest-activity feed shows up to eight tasks and links to task details. When more are available, **View all** opens List with the full retained history, newest activity first, and clears agent, search, filter, and follow restrictions. Retention keeps the newest 25 finished unpinned tasks within 30 days; active tasks, pinned tasks, and tasks needed by active dependency trees are protected. Detailed provider errors and login recovery remain available in the inspector even when Office is closed.

## Accessibility and rendering

Office has keyboard-operable controls, visible focus, text status labels, a List alternative, and an **Animate** setting. System reduced-motion preferences disable decorative motion. Motion stops while Office is hidden or the document is not visible; returning shows current state without replaying the whole history.

The scene uses locally rendered HTML/CSS pixel characters and furniture, with bounded Web Animations for deliveries. It does not fetch external character assets or run a game engine. Up to six deliveries animate simultaneously; dense updates remain recorded in task history even when a cosmetic animation is skipped. There is no audio, economy, furniture editor, or pathfinding simulation.

## Validation

`npm run test:office` builds the app and runs an isolated Electron smoke test with synthetic agents and task events. `tests/office-scene.test.js` covers projection/layout behavior. The smoke fixture exercises configuration, Office and workspace Tasks navigation into the room, the Office attention badge, empty and completed-only states, active-versus-waiting flow, early result delivery, task inspection, failure visibility, List mode, reduced motion, room theme persistence across renderer reloads, invalid-theme fallback, customization scroll stability, and manual terminal preservation without sending model requests.

Visual checks should include narrow windows, long labels, multiple helpers, empty/error states, zoom, keyboard focus, and reduced motion. Mock scene validation is not evidence that a provider executed a real task. The office is only as current as its authoritative task snapshot; connection errors are shown instead of fabricated activity.
