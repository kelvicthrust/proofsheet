# What Proofsheet must preserve

The audit found **78 cases in eight groups**. This is a reference inventory and a test plan. Proofsheet has no production implementation yet. No group has passed a parity gate.

## What happened in the browser

| Case | Observation | Design consequence |
| --- | --- | --- |
| F3.05 · Reproduced | In the 0.1.101 native dialog, clicking the ferry line created a card behind the dialog. Focusing the card’s textarea failed. Focus remained on the scroller. | Draw the editor outside the preview. Require typing with the dialog still open and no accidental action. |
| F4.04 · Observed | In a marked form we queued “Keep history” with three revisions, changed the note to five and queued again. One editable entry remained, including after a reload. | Reuse stable question identity and replacement. Provide the note field and update action in the product so the agent cannot omit them. |
| F2.08 and F7.05 · Observed | With no listener, Send on the phone layout produced a transcript entry. A later CLI poll retrieved one Q7 containing “five”. Reply succeeded. Both synthetic sessions then ended. | Retain delayed pickup. Add a host receipt and item-level acknowledgement so an interrupted agent can recover unfinished work. |
| F1.06 · Inconclusive | The form’s note field was blank on the first read after refresh, while the queued text survived. This check did not establish whether form restoration had finished. | Test field, queue and server receipt separately after restoration settles. Never infer lost delivery from an empty field alone. |

These tests used the Mac mini’s private HTTPS route in Chromium at 1260 × 840 and 390 × 844. They do not establish why every historical send failed. The native modal problem was reproducible. The precise intermittent delivery problem remains open.

## Version boundary

R1 pins [lavish-axi 0.1.100](https://www.npmjs.com/package/lavish-axi/v/0.1.100). The two case tables cite line numbers in that published archive. Its SHA-256 is `6334dd84dde5cb83bb4bf07908af0b6e76fd46b9e0d59e8f40c94059d2cef923`. The installed [0.1.101](https://www.npmjs.com/package/lavish-axi/v/0.1.101) served the live checks. Comparing dist showed changes to cli.mjs for help, version, string clipping and state serialization. The browser panel bundle and CSS matched.

Add a boundary case to F3.02 and F3.07. Put an emoji across the 80 and 240 code-unit excerpt boundaries and the 4,000-unit draft boundary. Check reload and JSON round trips for valid strings, preserved complete characters and intact submitted text. See 0.1.101 dist/cli.mjs lines 5794–5809 and 9534–9545. This proposed case is outside the 78-row baseline.

## Coverage and reuse

| Group | Cases | Recommended implementation |
| --- | --- | --- |
| F1 · Artifacts | 8 | Build a fixed renderer and preview wrapper. Reuse the relative asset pattern with declared file boundaries. |
| F2 · Conversation | 10 | Keep desktop and phone interaction conventions. Own local drafts, host receipts and resolution history. |
| F3 · Feedback | 10 | Evaluate extracting range and table targeting. Replace in-frame editing. |
| F4 · Questions | 8 | Keep keyed updates and adapt legacy prompts. Build one validated answer editor. |
| F5 · Diagnostics | 8 | Evaluate adapting the geometry checks and issue lifecycle against known failing fixtures. |
| F6 · Whiteboards | 8 | Evaluate the source conversion and scene helpers behind a separate adapter. Preserve third-party notices. |
| F7 · Sessions | 15 | Implement host lifetime and permissions independently. Preserve compatible CLI workflows, ownership and explicit end semantics. |
| F8 · Distribution | 11 | Evaluate exporter reuse. Keep optional discovery and authorized publishing separate from the private inbox. |

Reference limits are test inputs. They are not automatically Proofsheet limits. No package code was copied into the product. Before any reuse, inspect the source revision and relevant licenses, including the bundled whiteboard notices. Reject dependencies on Lavish’s private state file or running service.

## Decisions the build must keep visible

- One reply in Lavish can mark all seen work done. Proofsheet must identify the exact items addressed. Test an agent crash before acknowledgement and again after an acknowledgement with one open item.
- Keep manual private access independent of hosted snapshots. Apply the harness route and verify its origin. A hosting provider’s withdrawal operation may only lock a placeholder. Do not promise deletion.
- A legacy artifact can request immediate actions. Keep that content in the preview. Convert requests to visible drafts and require the owner to authorize sending or ending.
- Review command telemetry is separate from functional parity. Recommend no external reporting in the local workflow. This is a proposal for the technical spec.

## Reusable inputs

Open the [plan](fixtures/plan.html), [specification](fixtures/spec.html), [diff](fixtures/diff.html), [modal](fixtures/modal.html) and [diagram](fixtures/diagram.html) as synthetic test material. The diagram’s fixed SVG fallback and Mermaid source need to stay synchronized. The spec and diff assume Q7 changes three to five. The plan presents that choice before the change.

The [review cases](review.md) and [tool cases](tools.md) name the owning component, source, action and expected result. Use their IDs when recording candidate results. New behaviors are marked R1 or Change. For a release, record version, environment, actual result and evidence per case. No external publication, updater, hooks, live whiteboard conversion, physical phone or real failure injection was tested.
