# Side queue under real review loads

**The strongest test is PDLC.** Can you find the six decisions that block Step 1, queue one answer with a note and check exactly what you would send? The original review had nineteen decisions. Its transcript recorded a batch arriving as `[object Object]`. The agent asked for confirmation again. A green Send button alone would have hidden the problem.

## Four replays

These are excerpts from Kelvin’s previous Lavish reviews. Local demo actions leave the original records untouched. The status shown belongs to the captured round.

| Review | What the original asked | What a reviewer needs to see |
| --- | --- | --- |
| Elsie · Stage 6A | R10 covered disconnected work. R11 asked about evidence retention and writer authority. R12 incorporated those answers and requested planning approval. | The proposed cleanup schedule is still a decision. A file can become stale only after its last reference disappears. The writer can request a merge. The owner controls transfers and recovery. |
| PDLC · Workbench v1 | The architecture note mixed four prominent findings, a topology drawing, eleven tables and nineteen owner decisions. | D8, D10, D11, D12, D13 and D16 gate Step 1. The remaining thirteen can wait. The original batch failure gives no basis for prefilling answers. |
| Agent Productivity HQ · Round 2 | The author illustrated four sessions and five character sets. | The reviewer chose one room per session and **Critters**. Buddies was the agent’s recommendation. Show the drawings next to that choice. |
| Agent Toolkit · Three-model collaboration | Five decisions changed a proposed policy. | The recorded answers were A, A, A, **B**, A. D1 included the small visual changes exemption. The routing diagram belongs to that historical proposal. |

## How much really changed?

By R12, **126 of 159** substantial paragraphs and rows matched R11 exactly. Repeating a stable rule can be useful in a reference. Treating the entire reference as the next reading assignment makes changed decisions difficult to spot.

| Stage 6A snapshot | Static words | Tables | Paragraphs and rows carried over from the preceding snapshot |
| --- | ---: | ---: | ---: |
| R10 · Offline behavior | 8,427 | 10 | 116 of 132 |
| R11 · Shared evidence | 8,715 | 12 | 119 of 145 |
| R12 · Planning approval | 9,566 | 14 | 126 of 159 |

The static count includes hidden text, navigation and labels after stripping scripts, styles and tags. It measures source volume, not time spent reading. The overlap check compares exact whitespace-normalized paragraphs and table rows of at least eight words, excluding SVG. Each duplicate can match once. The baseline for R10 was R9. Earlier copies include R3, R4 and R8. No missing revisions were inferred.

## What would make the format dependable?

**The prototype demonstrates a convention. A shipping guarantee requires a renderer that Proofsheet controls.** Let the agent supply structured content, figures, captions, source references and decisions. Proofsheet should own typography, spacing, figure controls, urgency, annotations and delivery. Keep arbitrary interactive HTML inside the isolated preview. Validate content before replacing a review so a malformed update leaves the last readable version available.

Each new snapshot should open with the current recommendation and unresolved decisions. Let the reader expand the unchanged rationale or compare with an earlier snapshot. Missing evidence must remain discoverable. Carry a settled answer only while its question and scope still match. A changed question needs a fresh answer. A draft with an outdated target needs explicit reassignment.

## Source trail

Agent Memory supplied project context and led to a search of retained Lavish artifacts. The HTML supplied the wording, decision lists, tables and figures. Recorded review responses supplied the owner choices. Memory search alone did not recover every page. This study selectively reproduces those materials. It omits original scripts, live connections and unrelated sections.

| Lavish review | Retained file | SHA-256 prefix |
| --- | --- | --- |
| Elsie · 8fc9f045d2e22f48 | stage6a-r10.html, stage6a-r11.html, stage6a.html | cf5a2dfb4d15, 64516de1c787, 8375bb8aff47 |
| PDLC · 0f3ec59e79b433ed | architecture-review.html | 33d656798ed7 |
| HQ · 5e7b943511dd3b28 | index.html | cd131d74c9d5 |
| Toolkit · 9502ec9fa07f3f9d | multi-model-ui-design-plan.html | 429c0b3628f9 |
