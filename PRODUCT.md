# Proofsheet

Proofsheet lets one person review agent work in a browser, annotate the exact passage or interface, and send a set of decisions back to the agent. A stable reading order and familiar controls should make reviewing a new project feel like continuing the last one.

## Platform

Web on desktop and phone. The local CLI, service and skill share the name `proofsheet`. The service runs on the agent’s computer. On a remote Mac mini, the harness and skill arrange private access through Tailscale Serve and verify the intended revision. Each computer owns its own reviews.

## Decisions and evidence

The owner accepted R1 sections 01–07 (recorded in [the delivery plan](.pdlc/plan.md) and [design acceptance](docs/design/acceptance.md)) for planning and approved [D7 · Floating with docked Annotate](docs/design/floating.md) on December 22, 2026. Use `prototype/directions/floating.html` as the visual and interaction reference for desktop and phone. Earlier layouts are historical alternatives. Implementation and cutover remain separate decisions.

The owner reported inconsistent readability, missing note or queue actions, unclear delivery and obscured annotations. These are observations from one frequent reviewer. They establish the problem for this product. The [audit](docs/parity/audit.md) separates reproduced behavior from reference code and unverified cases.

## Side queue requirements

The reviewer learns one set of controls across prose, diagrams, screenshots and interactive demos. Place figures beside the claim they support. A dedicated Prototype view may host a working UI. A top-left Contents button opens the section list. Keep the Annotate button with its speech-bubble icon in the document header. It can target content inside an open modal.

Use a full-height right rail for agent questions and personal notes, each with its own tab. Put blockers first. Keep the Outbox at the foot of the rail and directly accessible from the bottom bar on phones. Keep recommendations, recorded choices and unsent edits distinct.

The Outbox includes an optional two-line message field for the whole batch. Keep this message separate from answer notes and anchored comments. Preserve the message with the selected items through an interrupted send and show it with the resulting receipt.

Each revision replaces the current reading view. Say what changed and what still needs a decision. Keep earlier snapshots available separately. Preserve the revision of each draft and target so an old answer cannot silently approve new work.

## The review loop

1. The agent updates a single link containing all affected documents, evidence and changes. The reader can open a section directly and return to it.
2. The reader explores HTML, marks a target or selects text, and answers questions in familiar controls. Each answer can include a note and images. Recommendations never count as answers.
3. The reader edits the queue, sends some or all of it, and can continue reviewing. The host confirms storage. The agent separately acknowledges and addresses each item.
4. The reader revisits changes on the same page. An exact revision and scope need explicit approval. Closing the review grants no approval.

## Delayed review · P4

The owner may first return hours or a day later. Keep the review available independently of the agent turn. An idle browser, agent exit or missing listener must never end a review. Let a reviewer save feedback on the host, see it is waiting for pickup, and copy a request for the original thread. Keep an interrupted send on the device until a receipt is verified.

Every sign-in link expires five minutes after issuance and works once. If you return late, request a fresh link for the same review. Expiration leaves the review and saved feedback intact.

[T4](TECH.md) requires a confirmed pickup request to the original source, whether that is an Orca Chat, a Paseo chat or a terminal chat. Display the verified destination before confirmation. Keep a manual copy option for an unavailable conversation. Never select a different destination, interrupt a running turn or write to a shell. Opening a page, sending feedback or reaching a timeout must never start a model turn.

## Release checks

| ID | Observable promise | Check |
| --- | --- | --- |
| P1 | Read plans, specs, diffs and full HTML without losing position. | Open the long spec on desktop and phone, revise it and find the previous section and unsent draft. |
| P2 | Every decision offers the same note, queue, edit and recovery controls. | Queue Q7 twice with different notes. Send once and inspect one item with the latest note. |
| P3 | A preview cannot cover or disable the note editor. | Mark the crossing while the native dialog is open. Type without activating the preview button. |
| P4 | Know whether a batch is local, stored, acknowledged or addressed. | Return a day later without a waiting agent. Drop a send response, confirm pickup from each supported source and recover one stored batch with its open items. |
| P5 | Keep all existing review capabilities before switching. | Exercise all eight audit groups against both products and record any explicit exceptions. |
| P6 | Keep decisions separate from closure and delivery. | Reject stale approval. Finish one of two notes, close and resume without reopening an owner-ended review. |
| P7 | One shell handles dense technical and visual reviews. | Replay the [four historical reviews](docs/design/replays.md). Find six Step 1 decisions among nineteen, distinguish Critters from the agent recommendation and identify the superseded retention question without scanning earlier pages. |

## Boundaries

Submitted work belongs to the host. Unsent drafts stay on their originating device. The first release does not need team accounts, automatic agent launching or cloud synchronization. Publishing an exported copy requires a separate explicit request. Keep Lavish available through comparison and deliberate cutover.

## Voice and appearance

Use plain English and precise verbs. Say where work is saved, who needs to act and what happens on retry. Stable typography, readable line lengths and visible focus take precedence over per-document styling. The agent can still present a custom UI inside an isolated preview. Test both themes, 200% zoom, keyboard access and phone layouts before release.
