---
title: Authoring Packets
description: Structure V1 proofsheet.json packets, typed blocks, questions, revisions, and explicit approvals.
---

Proofsheet renders schema-validated JSON packets (`proofsheet.json`, `schemaVersion: 1`) inside one consistent D7 editorial layout, while also accepting standalone HTML files as isolated previews.

## Packet anatomy

A V1 packet declares six top-level responsibilities:

| Field | Purpose |
| --- | --- |
| `key`, `project`, `title`, `summary`, `outcome` | Orient the reviewer immediately: what this review is for, what changed, and what decision is needed. |
| `changes[]` | Structured summary of material changes in this revision, each pointing to a current block ID for one-click jumping. |
| `documents[]` | Ordered sections containing typed `blocks[]` (`heading`, `prose`, `steps`, `decision`, `comparison`, `table`, `code`, `diff`, `diagram`, `slides`, `preview`). |
| `questions[]` | Separate reviewer decisions in the right rail — each with a stable `id`, `prompt`, `why`, `context` block ID, `required` flag, and explicit `kind`. |
| `assets[]` | Declared relative files (images, preview HTML, diagram fallbacks, scripts/styles for previews). Undeclared paths are never served. |
| `sources[]` | Primary evidence citations with stable IDs and HTTP(S) URIs. |

Always validate before opening or revising:

```sh
npx -y proofsheet-cli validate -- path/to/proofsheet.json
```

## Typed blocks & reading ergonomics

Proofsheet owns typography, reading width (a centered column that widens from `46rem` to `64rem`, with larger text, as space allows), contrast, and responsive rail-to-sheet layout so authors cannot accidentally break readability:

- **Prose & structure:** `heading`, `prose` (safe GFM Markdown including pipe tables, nested lists, code spans, blockquotes, and HTTP(S) links), `steps`, `decision`, `comparison`, and `table` (rectangular rows with stable row IDs for per-cell annotations).
- **Code & diffs:** `code` and `diff` blocks with explicit `language`; long lines scroll inside the block without creating horizontal page overflow.
- **Visuals & demos:** `diagram` (Mermaid → editable Excalidraw board + static fallback), `slides` (ordered cards with declared image assets), and `preview` (sandboxed interactive HTML/prototype).
- **Wide figures:** Wide diagrams automatically break out past the reading column on screens `>= 1141px` and constrain cleanly inside the column on narrower viewports.

## Questions vs. approvals

Every question in `questions[]` supports five explicit kinds:

| Kind | Use when |
| --- | --- |
| `single` | Choose one option (optional `custom: true` permits a free-text alternative). |
| `multiple` | Select one or more options with explicit bounds. |
| `text` | Free-form response with required guidance. |
| `dispositions` | Per-row triage across a table or list of findings. |
| `approval` | Explicit revision-bound scope acceptance covering named `covers[]` documents and `requires[]` prerequisite questions. |

Key decision invariants:

- **Recommendations never preselect answers.** Set `recommend` to highlight the agent's suggestion without silently recording an owner choice.
- **Closure is never approval.** Ending a review (`end` via the CLI or **End review…** in the Outbox) closes the epoch without accepting an `approval` scope.
- **Revisions stay clean.** Each `revise --base N` replaces the active reading view while keeping prior snapshots inspectable separately. Unchanged answered questions carry forward as settled even when you edit the referenced document section to apply the owner's decision; changing a question's prompt, options, bounds, or context block ID reopens it automatically, and approvals always bind to their exact revision and digest without carrying forward.

## Using built-in playbooks

Proofsheet embeds its D7 design guide and eight playbooks in the CLI:

```sh
npx -y proofsheet-cli design
npx -y proofsheet-cli playbook plan
```

Combine playbooks whenever a review spans multiple formats (for example `plan` + `comparison` + `diagram` + `input`). See the generated [Playbooks & Design Guide](../../generated/playbooks/) for the full verbatim rules.
