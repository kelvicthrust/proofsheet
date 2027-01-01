# Review shell · S5 proposal

[Architecture](architecture.md) · [Contracts](interfaces.md) · [State](data.md)

## Translation

Use typed React components and the shared CSS variables in the [D7 shell theme](../../packages/shell/src/d7.css). Keep typography, active editor shape, placement and interaction semantics. Reuse individually inspected styles and accessible SVG paths. Replace imperative DOM reconstruction, generated sample records, in-memory stores, demo toggles, simulated send timers and hardcoded versions with the contracts. Keep demo scripts out of production. Use the [browser parity test](../../tests/browser/m3-d7-parity.spec.ts) to check layout and interaction changes.

## Components and state

| Component and inputs | Output and interaction | Failure and recovery |
| --- | --- | --- |
| ReviewShell(snapshot, location, connection) | Routes to Header, Stage and Rail. Verify store, review and epoch before restoring drafts. Restore submitted answers, open-item status and unread count directly from State. Restore document, selection and scroll anchor after layout. | Pair again on missing tab credentials or expiry. Show offline and last confirmed time independently from listener presence. Keep pending edits. |
| Header(head, viewing, surfaces) | Revision choice, optional Prototype view, single speech-bubble Annotate toggle. Revision change stows editors first. | Keep the prior view on failure. Old revisions remain readable without mutating controls. |
| Contents(block outline, active ID) | Anchored popover with documents and section links. Scroll to the stable target and expose Back. | Escape returns focus. Missing target offers the original revision and closest surviving section. |
| Document(packet, changes, selection) | Render typed blocks, safe Markdown, changed markers, tables, steps, code, inline media and slides. Text selection offers a note. Only one question context marker is active. | No arbitrary HTML, embedded form, author CSS or script. Provide source text, alt text and visible scroll cues. Show import errors to the author. |
| Figure(asset, dimensions, zoom, pins) | Fit, zoom, pan, point or rectangle. Store normalized coordinates. Preserve anchor through resizing. | Failed asset keeps caption, original note and retry. Offer keyboard placement and nudge. |
| Rail(questions, notes, active, counts) | Separate Questions, Notes and Messages tabs, blockers first, later count, settled group and one expanded editor. The Outbox bar stays at the bottom of every tab. On a phone, Questions, Messages and Outbox buttons open the panel. | On conflict, preserve both edits. Restore focus on close. Never infer an answer from a recommendation. |
| AnswerEditor(question, version, draft, queued) | Constrained choice, text, disposition or explicit approval path. Optional note and attachments. Queue, Update, Revert and remove. | Explain invalid choices beside the control. Disable stale queue entry until updated. Clarify, defer and comment remain distinct. |
| Composer(anchor, draft, files) | Parent layer accepts text, screenshot and contextual follow-up. Reveal and return restore the target. | Escape preserves drafts. Re-anchor manually on ambiguity. Keep failed uploads retryable. |
| Outbox(selection, message, pending, receipts) | Persistent rail footer or phone shortcut. Two-row message, summary, selected-only Send, retry, receipt and agent state. Enter inserts a newline. | Keep text and cursor as selection changes. Prevent simultaneous sends. Retry only the frozen version. Return focus to the trigger. |
| PreviewFrame(bytes, generation, mode) | Mount a private sandbox. A valid target suggestion can open the parent composer. | Reject stale frames and excessive traffic. Use explicit area selection when inspection fails. |

During requests disable only conflicting controls on the next render. Report failures in accessible text and retain input. Use tablist arrows, labelled radio groups, keyboard navigation, Escape and visible focus. Ctrl/Cmd+I toggles Annotate outside text inputs. Ctrl/Cmd+Enter queues valid editor content, never accepts an approval. Use ordinary Enter for multiline fields. Run the browser and parity suites under `tests/` for other keyboard and compatibility contexts.

## Delayed pickup · T4

Keep browser reachability, listener presence and item delivery independent. When detached show the last confirmed time, never a live green indicator. Resume on visibility or interaction. Keep unsent input intact through a pairing request.

| Condition | Show or offer |
| --- | --- |
| Host unavailable | Pending on this device for persisted unsent work. Offer retry and copy recovery instructions. Disable host-dependent pickup. |
| Host reachable, listener absent | Allow Send. After receipt show “Waiting for the agent” in Messages and Copy resume message. No alert that a submission failed merely because the agent is absent. |
| Source eligible | In Outbox compose show the opt-out auto-notify checkbox pinned to the verified source label, delivery method and possible model usage (checked by default when bound); after Send (if unchecked or for a prior batch) show **Notify the original chat…** in Messages with confirmation. Cancel or unchecking has no side effects. No action on page load, timers, reopening or unchecked Send. |
| Request queued or uncertain | Show “The chat was notified”, “Waiting for next terminal turn” or “Could not confirm request” as appropriate. Keep the receipt. Offer copy and check status without resending. |
| Listener active or review ended | Hide the reconnect action. Show live presence or the final-work recovery path. Only a receipt, acknowledgement or disposition can change the corresponding item status. |

Without a valid session show only pairing instructions. Never reveal the target or offer pickup while unauthenticated. If binding, source or delivery method changes, invalidate the confirmation and refresh. A missing or ambiguous identity offers Copy resume message only. Preserve the D7 shell layout. These production states require a parity check during the build.

## Preview boundary

**Assembly happens at ingest.** The host snapshots the preview entry and its declared resources. Resolve each supported local reference relative to the file that contains it, including CSS imports and CSS image or font URLs. Use the confined source reader and a parser for each format. Require a unique declared asset at each resolved path. Detect cycles, missing assets, undeclared files, path escapes and unsupported runtime dependencies. Reject the candidate with a field and repair hint, keeping the old revision usable. No host network fetches or script execution.

Bundle dependencies into self-contained entry bytes before redacting local paths. An already self-contained entry can retain its bytes. Require a distinct entry ID for different dependency sets. Limit total expanded bytes to the revision budget. Commit the delivered digest in the asset map. The shell fetches the authorized entry by digest, verifies its bytes, adds the fixed policy and bridge, then assigns srcdoc. Never resolve an opaque key against the review URL or expose the host filesystem.

The parent creates a fresh sandboxed iframe with `allow-scripts` only. Supply a full HTML document via srcdoc after confined local asset resolution. Put restrictive policy before author bytes. Disable network by default, forms, base overrides, subframes, workers, plugins, navigation privileges, popups and downloads. Never supply bearer tokens, writable API handles, full host paths or shell DOM references. Local static resources become embedded bytes. Treat self-navigation as invalidating the helper. Sandboxing alone cannot promise that adversarial code has no outbound channels. Do not feed private host data to an untrusted artifact. If active content requires unsupported resources, explain which, preserve the source and offer static or region review. Unsupported fixture interactions remain open parity findings.

For each mount register the exact window, generation, a random channel and a disposable MessagePort. Hand off only the port and non-secret generation to the opaque origin. Validate source and generation at handshake, then port identity and generation on every event. Dispose on reload, revision switch or unmount. Enforce a 16 KiB JSON ceiling per target message and coalesce geometry at most once per animation frame. Reject unknown keys, out-of-bounds geometry and invalid IDs. See [sandbox guidance](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe) and [message validation](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage).

| Direction | V1 payload after channel, generation and type | Rule |
| --- | --- | --- |
| Parent → child | mode(active boolean), locate(anchor), track(ids), clear() | Only inspected anchors for this frame. Never send feedback text or privileged commands. |
| Child → parent | ready(), pick(anchor), geometry(id,bounds), missing(id) | Require active Annotate and current context for pick. Ignore unknown IDs. Geometry updates reposition only. |
| Legacy → parent | suggest(key, body, optional anchor), snapshot(nodes), request(action) | Bound suggestions to draft text. Convert legacy send/end requests to an owner-confirmed action. Never commit through this bridge. |

Capture clicks before activation in cooperating content. A child modal can never own the parent editor. When the helper is unavailable or uncooperative, offer an explicit parent overlay for region pins and an optional user-provided screenshot. No claim that script instrumentation can suppress every action of arbitrary HTML.

Anchor offsets are one-based Unicode scalar positions in normalized block text, with an exclusive end. Preserve exact selected quote and neighboring context. Table row ID plus one-based column must resolve unambiguously. For geometry use [x,y,width,height] fractions of the unscaled target surface, all within the unit rectangle. Zero dimensions together denote a point. Recompute on layout, zoom, scroll or dialog changes. Accept a stable key only in its original scope and with compatible quote. Otherwise require one matching contextual range or a manual choice. Never silently move a note.

## Required extensions beyond the demonstrated states

These are proposed production behaviors. Keep extensions consistent with the D7 shell. Confirm material visual departures before building them.

- Messages reads as a chat, newest last. What the owner sent is in blue bubbles on the right, with its progress beneath. The agent's replies run the full width on the left, each below its results for the items it covers. Several finished results fold to one line, and anything that needs more from the owner stays open. Only the newest result for an item offers a follow-up. The tab opens at the first new reply, or at the end, and a new turn never moves an owner who has scrolled up. New replies stay marked until the owner marks them as read. Older finished exchanges fold together at the top. Show a question's wording instead of its ID, and the ID only once that wording is gone. Reading happens there and sending happens only in the Outbox, which opens part way on any tab with its Send always visible. A finished item can be followed up or reopened, and either waits in the Outbox until the owner sends. A successful send closes the Outbox and shows Messages. **Show in the review** highlights the whole target section for about two seconds, without a fade under reduced motion. Retain separate personal notes. Collapsing or resizing the desktop rail keeps a visible count and a way back. On phones account for safe area, visual viewport and keyboard.
- Approval uses explicit owner confirmation with scope, revision, digest, missing prerequisites and conflicts. Sending feedback, ending a review (**End review…**, with atomic `batch.end` retained in the wire protocol) and acceptance each have distinct actions. No toast alone may represent a terminal receipt.
- Attachments offer paste, drop, picker, thumbnail, remove and retry. Diagnostics and whiteboard actions prepare normal typed items. See [quality](quality.md) for their independent gates.
- Add dark semantic tokens only after visual review. Check [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/), touch, both themes, keyboard, reduced motion, 200% zoom and 320–1440 px with identical content in the candidate and base revisions. Keep the light theme baseline unchanged during comparison.
