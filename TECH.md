# Proofsheet · Technical specification S5

**Review today or tomorrow.** The review stays open until you end it. An interactive agent waits for feedback for at most five minutes. If you need a fresh sign-in link, the host can issue one without reopening the review. When you send feedback, the host saves it even when no agent is listening. You can then ask the original thread to pick it up.

**Decision record.** The owner accepted the S2 recommendations subject to a reasonable idle policy and a way to return later. S5 sets those bounds below. [R1](PRODUCT.md) remains the planning baseline and [D7](docs/design/floating.md) the approved design. The owner chose five minutes for every sign-in link, including the first one. T4 now covers the original Orca, Paseo or terminal conversation. This clarification is ready for review. No production code, deployment or automatic model launch is authorized.

## Returning to a review

| Time or event | What stays available | What stops |
| --- | --- | --- |
| Handoff | One stable review address and the last valid revision | The agent can finish its turn immediately for an asynchronous handoff. |
| Five minutes without a submission | The page, history and ability to submit | An interactive wait releases its lease. An orphaned lease expires within 45 seconds of its last heartbeat. |
| Tab hidden or ten minutes without interaction | Local drafts and durable host receipts | Background review refreshes, streams and idle file watchers stop when no other active client needs them. |
| Next day | Request a fresh sign-in link for the same review, pair and send. The receipt remains useful even after a lost response. | No automatic agent work. Reconnect only on request. |
| Explicit end | Submitted history and outstanding final work | No new submissions. Once all reviews have ended and clients have left, the service exits after 30 idle minutes. |

**If the host is down**, a browser button cannot restart it. Ask the original agent to run `proofsheet resume --review ID` on that machine and issue a fresh link. The same command also works in a replacement thread with the same local permissions. Never reopen an owner-ended review to drain feedback.

## Decisions

| Decision | S5 behavior | Basis | Status |
| --- | --- | --- | --- |
| T1 · Availability | One service per host with dormant reviews. No per-review background worker. | Support returns hours or days later without a long-running agent turn. | Accepted subject to M2 idle checks |
| T2 · Private access | Every sign-in link is single-use and expires five minutes after issuance. Signing in starts a separate session of up to twelve hours in that tab. | Ask for a fresh link if the first one expires. The review address and saved feedback stay the same. | Owner decided |
| T3 · History | Keep submitted work and referenced files until explicit removal. Expire unreferenced uploads after seven days. | Inactivity must not erase review evidence. | Accepted |

## Reconnect to the original source

**T4 · Owner requirement.** After saving feedback, show the original source and ask for confirmation before contacting it. If you started in Paseo, the request goes back to that Paseo chat even if you open the review on your phone. Proofsheet never picks whichever session happens to be active.

| Original source | What confirmation does |
| --- | --- |
| Orca Chat | Queue a pickup request in that same Orca session. |
| Paseo chat | Queue the request for the original agent on the owning Paseo daemon. Leave any active turn alone. |
| Terminal chat | Deliver to the verified agent mailbox or reserve pickup for that conversation’s next turn. Never type into a terminal. |

The confirmation names the source and delivery method, including whether it may start a model turn. A request can be queued before the agent reads it. A closed or unverifiable source leaves the receipt intact and offers **Copy resume message**. Nothing is forwarded automatically, and Proofsheet never falls through to another conversation. See the [source contract](docs/tech/interfaces.md) and [verification requirements](docs/tech/quality.md).

**Cost target.** After parking, no scheduled review polling, file scans, model calls or application network traffic for an unattended review. The shared service still holds a listening socket and uses some memory. [M2 checks](docs/tech/quality.md) define the measurement and stop conditions. These are engineering targets, not measured usage.

## What changed after the S1 review

| Concern | S5 rule | First proof |
| --- | --- | --- |
| F01 · Access recovery | Verify the persistent store, review and epoch before opening local drafts. A process restart preserves the store ID. A replacement store gets a new one. | M2b · [Browser protocol](docs/tech/interfaces.md) |
| F02 · Reconnecting after missing events | A fresh snapshot contains committed answers, delivery states and unread counts. Replaying the entire history is unnecessary. | M2c · [Recovery example](docs/tech/recovery.example.json) |
| F03 · Approval races | Missing answers and unresolved requests to clarify or defer a prerequisite block approval. Ordinary notes do not. Reading a message or running diagnostics cannot invalidate it. | M3c · [Approval rules](docs/tech/data.md) |
| F04 · Assets and boards | Bundle local dependencies before hiding paths. Return the exact digest of the saved drawing for feedback. | M3b and M4b · [Failure checks](docs/tech/quality.md) |

## System boundary

One reviewer, one agent host per independent store and no automatic model launch. A phone can review work on the Mac mini. A second agent machine has its own reviews.

```text
Reviewer device                         Agent host
┌───────────────────────────┐           ┌───────────────────────────┐
│ D7 shell and Outbox       │  HTTP     │ Proofsheet service        │
│ IndexedDB · drafts        │ ────────▶ │ validate and commit       │
│ pending retry snapshots   │ ◀──────── │ receipt and event stream  │
└────────────┬──────────────┘           └─────┬───────────────┬─────┘
             │ bounded targets                │               │ local IPC
┌────────────┴──────────────┐          ┌──────┴──────┐  ┌─────┴─────────┐
│ Opaque preview · no grant │          │ SQLite and  │  │ CLI and skill │
│ untrusted HTML or demo    │          │ attachments │  │ poll or resume│
└───────────────────────────┘          └─────────────┘  └───────────────┘
```

Remote HTTP goes through a private HTTPS route. The host never needs an agent to accept a batch. A preview can identify a target, but cannot authorize an action. A receipt means the host committed the batch. An acknowledgement means an agent received an item. Only a disposition explains what happened to it.

## Follow one interrupted send

1. The agent validates the packet and updates its stable review. A broken update leaves the last revision readable.
2. In Q7 the reviewer changes “three” to “five”, updates the queue, marks a control in an open dialog and adds one Outbox message. The message is distinct from the two notes.
3. Send freezes three items locally. The host commits once. Its response is lost. The reviewer sees **Pending on this device** until the browser reconciles the receipt. New typing belongs to the next batch.
4. If the tab closed, pair again and verify the same store first. Even if the review has advanced, retrying those same bytes returns the original receipt. A fresh submission against the old revision needs review.
5. A new listener resumes the outstanding IDs. It addresses Q7. The modal note and message remain visible until accounted for. No answer or reply implicitly approves a revision.

## Read by task

| S5 document | Open it to find |
| --- | --- |
| [Architecture](docs/tech/architecture.md) | Runtime, boundaries, package ownership and journey traces |
| [Interfaces](docs/tech/interfaces.md) and [OpenAPI](docs/tech/http.openapi.json) | CLI, browser API, events, actions and errors |
| [Packet schema](docs/tech/packet.schema.json) and [submission schema](docs/tech/batch.schema.json) | Exact V1 JSON shapes |
| [Example packet](docs/tech/packet.example.json), [example submission](docs/tech/batch.example.json) and [recovered state](docs/tech/recovery.example.json) | A concrete Q7 review with a modal and a separate message |
| [Data](docs/tech/data.md) | Identity, persistence, concurrency, replay, leases and revisions |
| [D7 style guide](DESIGN.md) and [components](docs/tech/components.md) | Design values, component contracts and gaps beyond the prototype |
| [Quality and safety](docs/tech/quality.md) | Failure matrix, resource ownership, checks and recovery |
| [Milestones](.pdlc/plan.md) | What ships together, dependencies and stop conditions |

## Scope and promise coverage

All seven promises have proposed checks. Zero have production evidence. The [78 baseline cases](docs/parity/audit.md) stay in scope through M5, including private sharing controls, diagnostics and editable diagrams. Internal slices do not replace Lavish.

| Promises | First proof | Remaining gate |
| --- | --- | --- |
| P1 reading, P2 answers, P3 annotations | M3 · packet, revision and preview | Dense real reviews, keyboard, phone and visual parity |
| P4 delivery | M2 · interrupt, restart and resume | Rehearse with actual harnesses in M5 |
| P5 replacement | M4 · complete F1–F8 | M5 · every row passed or explicitly excepted |
| P6 approval, P7 consistent shell | M3 · approval race and D7 replays | Real multi-document review and accepted revision |

## Open items and risks

- **M2** verifies the idle and recovery conditions. Verify each T4 adapter independently. Keep unverified delivery methods disabled on that host. Prove recovery with two tabs, an expired grant, a dropped receipt and a dead listener. Stop on any duplicate, lost submission or cross-review read. Never delete unresolved work to pass a limit.
- **M3** must prove preview isolation and compatibility against the actual HTML fixtures. Platform restrictions on embedded content and keyboard behavior can defeat a good-looking mockup. Confirm the production-only states and dark theme before claiming D7 parity.
- **M4** selects licensed whiteboard and export adapters against the fixtures. Hosted API terms, supported authentication and withdrawal are unverified. Keep external publishing disabled pending provider verification and explicit authorization for a disposable test. Missing parity blocks M5.
- **M5** retains a separate cutover decision. A second device can use the same host today in the proposed model. Moving sessions between hosts or adding teams would require new identity, ownership and merge policies. Do not build them into V1.

## Method

Use Elsie product delivery, engineering philosophy and frontend standards 0.21.5 for web, including mobile web. Preserve the approved D7 CSS foundation. The Node CLI, local database and agent integration use the project contracts here. Apply Agent Toolkit 1.26.0 pre-code, resource, delegation and review checks for each build slice. Work is outside a managed Elsie session. Check names in the plan are future build targets, not registered or passing suites.
