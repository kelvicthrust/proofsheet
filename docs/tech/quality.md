# Safety, checks and recovery · S5 proposal

[Architecture](architecture.md) · [Delivery rules](data.md) · [Interfaces](interfaces.md)

## Before production code

The first proof is a restart with an uncertain send. Preserve the batch until the host can account for it. Treat the preview and model-produced input as untrusted. Keep the protected command socket off the network.

| Principal | Permitted action | Enforce or deny |
| --- | --- | --- |
| Owner browser | Read one review, stage files, submit, approve, manage diagnostics and close it | Service checks origin, session scope and expiry, request token, epoch and version. A remote grant never authorizes host paths, CLI commands, software update or publication. |
| Local author | Validate a workspace, open, revise, grant access, inspect and maintain the service | Owner-only socket and capability, exact source identity and observed base. Require a matching live lease when another listener owns the review. A process under the same OS account is inside this trust boundary. |
| Local listener | Poll, acknowledge and disposition items in the claimed review | Verify instance, review, epoch, generation, expiry and holder secret inside each write. Replacement cannot revive an old fence. |
| Preview or imported HTML | Suggest targets, geometry or draft text | Host shell validates the current bridge. No session credentials, privileged RPC, direct acceptance, sending or closure. |
| Original source adapter · T4 | Request pickup of one committed outstanding batch in the initiating Orca, Paseo or terminal conversation | Separate local opt-in and an authenticated owner confirmation. Check binding, epoch, target, eligibility and durable deduplication. Fail closed to copy. No user-defined destination or prompt. |
| Harness or publisher | Configure a private route, or upload a specifically authorized snapshot | Separate intent, owner permission for publication, exact identity and destination. No implicit publishing. |

### Failure matrix

| Operation | Normal and concurrent behavior | Crash or partial failure | External drift |
| --- | --- | --- | --- |
| Publish revision | Validate a snapshot then compare the head. One writer wins. | Preserve old head and stage for recovery. Never publish missing assets. | Source changed during read or watcher storm triggers a fresh scan. |
| Submit or end | One operation per batch, same receipt on replay. A different stale edit conflicts. | Before commit no batch. After commit recover receipt before retry. Final items and closure are atomic. | On grant loss re-pair, then reconcile before applying a new revision. |
| Claim and reply | One lease owner. Ack and disposition compare item versions. | Reclaim expired work, including acknowledged unfinished items. Verify external effects before repeating. | An old instance or displaced holder cannot write. |
| Approve | Serialize with revision and answer changes. Check scope and prerequisites again. | Repeat the same authenticated operation to return its recorded result. | Scope change, closure or stale head rejects new acceptance. |
| File or board | Reserve identity, verify bytes and version before linking. | Keep durable staging records. Failed uploads retain local bytes. Never link a partial scene. | Recheck digest and live references before reclamation. |
| Start or stop | Exclusive service lock and authenticated generation. | Recover from the intent ledger. A missing or incomplete proof disables cleanup. | Changed route, port owner or executable means stop and inspect. |

### Delayed review and confirmed pickup

T4 permits only a verified local source binding and an owner-confirmed pickup request (either via the Outbox auto-notify toggle pinned to the displayed binding and epoch at Send, or via the separate post-Send **Reconnect to original source** confirmation). The local harness and owner must authorize the binding. A missing or unsafe transport falls back to copy. The browser may ask the service for one fixed action. The adapter must use the configured local executable and local host only, with a bounded child handle and ten-second deadline. Stop and await only its own CLI process on timeout. Never terminate the source harness, terminal, chat or other workers. No shell, terminal keystrokes, provider token handling or unattended launch. A late result can reconcile a request but never prove item acknowledgement.

| Event | Required behavior |
| --- | --- |
| Reviewer returns after 26 hours | With a simulated clock, no model turn or active listener survives the delay. The host still serves the same revision. For initial, replacement and history links use separate grants to test acceptance at 1,799,999 ms and rejection at 1,800,000 ms. Reject a first visit after 26 hours. Request a fresh link and recover the same review and receipt. Reject replay and any earlier unused link after replacement. Session lifetime starts at successful exchange. |
| Last page hides or becomes idle | Stop review traffic and release watchers. A crashed client loses liveness within 90 seconds. After parking, observe no periodic review requests, streams, polling, scans or model calls for 30 minutes. A timer or network event cannot wake a model. |
| No listener at Send | Store the batch once, show the receipt and copy text. When auto-notify is unchecked or no source is bound, confirm exactly zero chat calls; when bound with auto-notify enabled, dispatch at most one fixed pickup request pinned to the displayed binding and epoch after receipt commit. Race a late send with lease expiry, reclaim after restart and verify outstanding work. Reopening a closed review requires separate authorization. |
| Two tabs request T4 | One durable attempt per eligible batch, one fixed message to a verified chat. Confirm no dispatch for a forged handle, foreign review, expired session, disabled feature, active listener, unidentified terminal, missing target or closed review. Reject any supplied model, chat identifier, command or prompt. |
| Crash or target drift | Inject failures before and after dispatch. No automatic retry. Preserve unknown until reconciled. A busy chat must keep its current turn. A cleared or reused chat fails the identity check. Never rebind to another thread by name. Validate with a fake adapter first and an explicitly authorized disposable Orca chat before enabling live use. |

**Idle budget to prove in M2.** On the Mac mini, compare one and 100 open, parked reviews after a five-minute settling period. Sample the service over 30 minutes with the test harness outside the process. Target under 0.5% of one CPU core on average, at most 25 MiB additional resident memory from the extra 99 parked reviews, no per-review workers or open file watchers and zero application traffic for parked reviews. Record process RSS, CPU time, sockets, application bytes and model requests. Exclude unrelated OS and Tailscale maintenance. Report misses and investigate before changing the budget. These are proposed targets, not performance results.

### T4 acceptance matrix · M2e

| Source | Positive case | Denied or interrupted case |
| --- | --- | --- |
| Orca Chat | Start from one chat, focus another and confirm. Exactly one queued request goes to the original. | Clear or replace the conversation, then replay the old confirmation. No message to the replacement. |
| Paseo chat | Bind the full ID and daemon. A busy agent receives the fixed queued message after its current turn. | Try a short ID, same name elsewhere, changed daemon or archived chat. Reject without steering or interruption. |
| Terminal mailbox | Send one addressed notification to the registered agent and verify the input buffer stays unchanged. | Reuse the pane, detach the agent or return to a shell. Do not write anything to the TTY. |
| Terminal next turn | Confirm while the agent is absent. Restart the host, then prove only that conversation can read and claim the same ticket. | Wrong capability, revoked binding, duplicate tab, competing claim and closed epoch never deliver to another agent or discard feedback. |

Run each case against fakes first. Require separately authorized, disposable live evidence for each enabled harness route. A copy-only result preserves the review but does not count as passing the corresponding direct integration. Test cancellation, ambiguous outcomes and the absence of automatic delivery. No routing decision may depend on model text or the most recently active window.

### Resource ownership

- Create the state root privately. Acquire an OS-backed exclusive lock for its lifetime. Before starting a service, binding a listener, creating files or changing a route, persist a unique operation, expected target, previous state, instance nonce and pending status. Startup intent precedes database availability in an atomically replaced, synced manifest. On success record the held lock, bound endpoint, PID and process start identity, authenticated handshake and exact route metadata where applicable. Keep unconfirmed operations inspectable.
- Bind loopback only, prefer an OS-assigned port on first start and persist it. Reuse the recorded port on restart so browser origins retain drafts. A conflict never silently moves the origin. Stop through authenticated IPC, recheck the lock and live instance in the process that closes its own handles, drain transactions and await exit. Never kill by PID, executable name or port alone.
- The harness inspects Serve and port shares on the Mac mini. Reuse a verified Proofsheet-only private route or allocate an unused dedicated HTTPS port. Never repoint the Lavish mapping. Verify private visibility, host allowlist, process identity and browser state through the external URL. Preserve pre-existing routes. Remove only a route whose recorded mapping and operation ownership can be verified at mutation time. If the provider cannot guarantee that comparison, leave the route for explicit operator cleanup. Never enable Funnel.
- Resolve workspace-relative paths component by component under the approved physical root. Deny absolute paths, traversal, device files, broken links, escaping symlinks and undecidable races. Use a confined descriptor-based reader, verify the opened regular file identity and root ancestry, snapshot from that handle and compare identity before committing. Do not validate a string and reopen it later. Keep state roots, private keys, environment files and repository metadata out of imports. Capture only explicitly declared bytes and verified legacy dependencies. Disable automatic remote fetching.
- Stage blobs exclusively, enforce type, decoded dimensions and digest, sync bytes and rename atomically within one volume before the database can reference them. Garbage collection marks candidates transactionally after checking all references, blocks new links while deleting and rechecks ownership at removal. Reconcile orphaned files by operation ID. Never follow a user-controlled link when deleting. Keep committed history if storage fills. Refuse new writes clearly.
- Check data version before opening for writes. For migration, quiesce the writer and take a consistent database backup plus a matching blob manifest and bytes with verified digests. Migrate a copy, check referential integrity and restore a fixture before activation. Refuse incompatible clients. Roll back the database and blobs together. Do not restore over later commits without a reviewed recovery plan.

### Adversarial cases to retain

Try an adjacent service on another port, reused grants, a forged preview message, stale revision and lease writes, two digest bodies for one ID, lost responses on both sides of commit, an interrupted final send, a replaced symlink and a reused port after restart. Include spaces, Unicode, leading dashes and two matching basenames from different workspaces. Demand denial with original work intact. Enforce authorization, state and cursor filters before LIMIT. No empty first page may conceal eligible work.

## Regression checks from the technical review

These checks are required of the future implementation. The JSON examples exercise wire shape only.

| Finding | Exercise | Pass condition |
| --- | --- | --- |
| F01 · M2b · P4 | Drop a Send response. Reload the same tab, close it, then open a clean tab in the same profile and pair again. Restart the process. Reset a disposable state root at the same origin using the same review ID. | Reload and verified re-pair recover one receipt. No credentials in IndexedDB. A replacement store receives no prior draft, upload or retry. Expired credentials fail closed. |
| F02 · M2c · P2, P4 | Commit Q7, acknowledge the answer and modal note, mark through the batch as read, then reply to Q7. Drop the local server projection, expire the event cursor and return 410. Send a new event during resnapshot. | The [recovery example](recovery.example.json) renders Q7 and its note, two distinct open states and one unread reply without replaying from zero. Apply the next event once. An older read position cannot lower the mark. |
| F03 · M3c · P6 | Attempt acceptance with a missing prerequisite and then with a clarification, deferral or an answer marked deferred. Verify an otherwise valid answer awaiting acknowledgement can be accepted. Resolve each explicitly. Race a valid approval with read and diagnostic writes and an ordinary annotation. Replay reopen requests with stale target versions. Try to reopen an already deferred item with matching versions. | Blockers return precise IDs. Background writes and informational notes do not prevent acceptance. Stale reopens conflict even if the supplied review version is fresh. The deferred item still blocks approval and retains its reason. A changed answer or head requires reconfirmation. |
| F04a · M3b · P1, P3 | Open an HTML fixture with nested CSS, a font and relative images. Disable network, hide paths and reopen from the stored entry. Repeat with a missing dependency, cycle and escaping path. | Preview renders with embedded dependencies and no path leakage. Bad candidates never replace the last valid review. |
| F04b · M4b · P5 | Save a scene whose accepted representation differs from the submitted JSON. Read it back, edit again, then submit feedback for the first version. Try a forged digest or wrong block. | PUT and GET agree on sceneDigest and edited for the saved version. Only a digest bound to the correct reviewed snapshot is accepted. A newer scene does not change the submitted one. |

## Eight parity gates

The reading, tool, and browser parity test suites under `tests/` verify this contract. Preserve the operation, result and negative case for each behavior, including Unicode excerpt boundaries and deliberate improvements over legacy workflows.

| Gate | Required production behavior |
| --- | --- |
| F1 · 8 | Open by real path, restore anchors, title, icon, change legend and outline. Debounce declared dependencies, validate a full candidate and keep the prior good head on failure. Support explicit legacy root reload. |
| F2 · 10 | Persistent drafts, transcript, safe Markdown, unread state, browser and listener indicators, item receipts and keyboard handling. Preserve dock, resize, collapse and restore behavior. D7 message Enter inserts a newline. |
| F3 · 10 | Target controls, ranges, tables, SVG, dialog and regions. Provide a redacted DOM outline on explicit request. Stage PNG, JPEG and WebP, up to four per item, 10 MiB each and 25 MiB per item total. Reject invalid MIME, bad decoding, dimensions above 40 megapixels and traversal. Start with four parallel uploads, 30 attempts per minute and a 256 MiB page budget. Reclaim only eligible staging under a 512 MiB staging budget. |
| F4 · 8 | Full typed question set, keyed replacement, clarification, batch dispositions, legacy marked forms, separate explicit approval and clipboard fallback. Verify that no legacy event can send a response on its own. |
| F5 · 8 | Background and layout checks at mobile ≤640, compact through 1024 and desktop above. Wait for stable samples and finite motion. Bypass via Show anyway, flag or query never implies a clean result. Flag clipping, overflow, overlap and unreachable controls. One-revision dismissal, no preselection, 50 per queued report, 200 tracked, 20 history entries and 10 in the summary. Overflow makes a run incomplete. Recurring issues remain open until absent in a newer complete run at that size. |
| F6 · 8 | Editable Mermaid flowchart, sequence, class, ER and state scenes with safe image fallback. Save per board, sync fullscreen and inline versions, preserve edited scenes on input change and let the reviewer keep or reconvert. Support local libraries, search and icon markers. Limit libraries to 10 MiB each, 25 MiB combined and 5,000 items. Freeze reviewed scene and PNG with their digest and summary for feedback. |
| F7 · 15 | Discover, watch, poll, take over, reply, reopen, restart, copy and upgrade using [local contracts](interfaces.md). Preserve aliases and help for supported options. Expose explicit private origin and port settings. Unsafe binds, cross-scope reads and unverified upgrades must fail closed. |
| F8 · 11 | Installable skill and optional hooks or plugins, CLI help, all playbooks, self-contained HTML, hosted snapshot create, protect, update and withdraw. No telemetry by default. Publishing and global installation are separate approvals. |

## Release safeguards

**Export.** Preview scope and destination. Require confirmation. Include the selected immutable artifact, local assets, editable board snapshots and a standalone copy action. Omit credentials, filesystem paths, inbox data, local drafts and privileged bridges. Block on missing local resources or unexpected external dependencies. Verify offline with all network requests rejected. Protect output with exclusive creation or explicit overwrite confirmation.

**Sharing.** A provider adapter exposes create(snapshot, mode), replace(site, snapshot, handle), changeProtection(site, mode) and withdraw(site, handle). Return the provider URL, site ID, protection state and a local credential handle. Modes are explicitly public or password protected. Accept secrets through protected prompts or OS secret storage. Keep update credentials out of browser responses, histories and process arguments. Before transfer require owner confirmation of provider, exact snapshot digest, action and audience. No automatic retry for unknown creation outcomes. Reconcile with the provider or report unknown. Distinguish inaccessible, placeholder and deleted. Reject unsupported operations and keep F8 open. A fake provider tests failures. A separately authorized live disposable example is required for parity.

## Proposed acceptance checks

Each planned command uses `pnpm check:promise -- Pn` with the ID below. It must run a real suite and fail on absent mandatory evidence. These commands are specified here for implementation. Nothing is installed or registered yet.

| Check | Build by | Evidence required |
| --- | --- | --- |
| P1 | M3 | Reopen a dense packet with spec, diff and HTML. Change only one section. Verify selection, scroll, unsent work and last valid head on bad update. |
| P2 | M3 | Q7 three → five, partial send, custom answer and stale queue. One Q7 contains five, the modal note remains open, and a separate message belongs to one receipt. |
| P3 | M3 | Pick a control inside both native and custom dialogs while scrolled. Type into the outer composer, verify no accidental click and re-anchor after target disappearance. |
| P4 | M2 | Include the delayed-review and idle checks above. Real CLI and SQLite, two tabs, agent killed before and after ack, service killed before and after commit, lost response and retry. One receipt per batch and all unfinished work recoverable. |
| P5 | M4–M5 | Versioned results for all 78 IDs plus Unicode boundaries. Include fixture, platform, log, evidence and any explicit exception. Gate cutover on real harness and private URL evidence. |
| P6 | M3 | Race acceptance against a new head, missing answer and stale session. Reject stale attempts. Confirm current scope once, close with final work and drain without reopening. |
| P7 | M3 | Compare the D7 shell across the base and candidate at 320, 390, 980 and 1440 px using the same synthetic packet. Find six blockers among nineteen questions, distinguish the reviewer’s choice from the agent’s recommendation and inspect R10–R12 without repeated old bodies. |

**Budgets to validate.** Target first usable question within 2 s on the local test host with 1 MiB of text and 100 questions, initial shell JS ≤300 KiB compressed excluding lazy preview and whiteboard tools, and local receipt p95 ≤500 ms across 100 text-only submissions. Record hardware, browser, fixture, build and raw timings. A miss requires investigation before changing a budget.

**Run and recover.** Future clean checkout sequence is frozen pnpm install, lint, formatting, strict typecheck, unit tests, build and affected browser suites in isolated state roots. Record revision, exact command and exit, browser captures and fault trace. Verify owned test descendants, ports and files are removed. On failure keep a redacted receipt, never raw tokens. Review local operation IDs, error code, time, byte counts and pending count. No analytics provider. Restart against the same state root, verify database and objects, resume and reconcile. Return to Lavish for new reviews if needed, preserving Proofsheet receipts.

### Explicit changes relative to the baseline

The stable shell supersedes the reference's author-defined chrome. D7's 760 px sheet breakpoint, normal interaction until Annotate is enabled, separate Answer and Send actions, and newline behavior in the general message are deliberate. Retain legacy shortcuts in their applicable editor contexts. Scope grants to the owner rather than allowing unsolicited network access. Propose private loopback plus verified harness routes in place of wildcard discovery, operator-controlled upgrades in place of silent replacement, and no external reporting. Exercise the corresponding denied cases. Record any remaining divergence by case ID for explicit owner review before claiming parity.
