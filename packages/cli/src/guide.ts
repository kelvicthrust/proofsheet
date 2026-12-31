// F8.03: Authoritative design guide and eight playbooks for Proofsheet V1 packets.
import { fail } from '../../contracts/src/index.ts';

const playbooks: Record<string, string> = {
  plan: [
    '# Playbook: plan',
    '- Lead with one clear outcome and the exact decisions needed in this round.',
    '- Use `steps` blocks for ordered delivery milestones and `decision` blocks for settled vs proposed choices.',
    '- Declare every required decision as a typed question (`single`, `multiple`, `text`, or `dispositions`) linked to its context block.',
    '- Use a separate `approval` question covering explicit document IDs and prerequisite question IDs; never conflate sending feedback with approval.',
    '- Record material changes in `changes[]` pointing to current block IDs so the D7 "What changed" summary jumps straight to them.',
  ].join('\n'),
  comparison: [
    '# Playbook: comparison',
    '- Use a `comparison` block with identical criteria columns across options and stable row IDs.',
    '- State tradeoffs and consequences beside each option in the associated question.',
    '- Keep agent recommendations visible via `recommend`, never preselected as an answer.',
  ].join('\n'),
  explanation: [
    '# Playbook: explanation',
    '- Lead with the conclusion in `summary`, then place supporting prose, headings and evidence blocks in reading order.',
    '- Give detailed terms and invariants their own `heading` blocks so floating Contents navigation stays scannable.',
    '- Cite primary evidence in `sources[]` with stable IDs and HTTP(S) URIs.',
  ].join('\n'),
  diagram: [
    '# Playbook: diagram',
    '- Use a `diagram` block with Mermaid source (`flowchart`, `sequence`, `class`, `er`, `state`, `gantt`, `timeline`, or `quadrant` for editable boards; `xychart`, `c4`, `block`, `journey`, and `sankey` render as SVG/image fallbacks) and an accessible `alt` description.',
    '- Declare a static `fallback` image asset for offline exports.',
    '- Optional flowchart icons use `%% lavish-icon <node-id> <library-id>/<item name>` against local `.excalidrawlib` files (inspect via `proofsheet libraries`).',
    '- Wide diagrams automatically break out past the 46rem reading measure on screens >= 1141px and stay inside the column on narrower viewports.',
  ].join('\n'),
  table: [
    '# Playbook: table',
    '- Use a `table` block with a descriptive `caption`, explicit column labels, and a unique stable `id` on every row.',
    '- Keep row lengths rectangular (one cell per column) and units explicit in headers.',
    '- Reviewers can annotate individual table cells directly with Annotate mode.',
  ].join('\n'),
  code: [
    '# Playbook: code',
    '- Use `code` or `diff` blocks with an explicit `language` and verbatim context lines.',
    '- Wide code scrolls locally inside the block without overflowing the page.',
    '- Never embed runnable shell commands or author scripts inside structured blocks.',
  ].join('\n'),
  slides: [
    '# Playbook: slides',
    '- Use a `slides` block with stable page IDs, concise titles, declared image assets, and focused takeaways.',
    '- Place all reviewer decisions in the shared right-rail `questions[]` list so answers, notes and receipts stay unified.',
  ].join('\n'),
  input: [
    '# Playbook: input',
    '- Every reviewer decision needs a stable question `id`, `prompt`, `why`, `context` block ID, `required` boolean, and explicit `kind` (`single`, `multiple`, `text`, `dispositions`, or `approval`).',
    '- Provide clear `consequence` text for every option; leave selections unset.',
    '- Set `custom: true` on `single` questions when free-text alternatives should be permitted.',
    '- Use `dispositions` for per-row triage and `approval` for explicit revision-bound scope acceptance.',
  ].join('\n'),
};

const DESIGN_GUIDE = [
  '# Proofsheet Design & Authoring Guide (D7 / S5)',
  '- Author V1 JSON packets (`schemaVersion: 1`) with ordered `documents`, typed `blocks`, declared relative `assets`, and separate `questions`.',
  '- Proofsheet owns the approved D7 shell: floating Contents popover, docked speech-bubble Annotate button, Questions, Notes & Messages right rail, and bottom Outbox with optional two-line message.',
  '- Never style the shell or embed author scripts in structured blocks; use a `preview` block with declared local `resources` for interactive HTML/UI demos.',
  '- Validate every candidate with `proofsheet validate -- <source>` before `open` or `revise --base N`.',
  '- Keep one review per plan. Update it from any folder with `proofsheet revise --review ID --base N -- <source>`. Use `open --new` only for a separate review.',
  '- Combine playbooks when a review spans multiple formats (e.g., `plan` + `comparison` + `diagram` + `input`). Run `proofsheet playbook <id>` for each.',
].join('\n');

export function guide(name?: string) {
  if (name === 'design') return DESIGN_GUIDE;
  if (!name) return Object.keys(playbooks);
  if (!Object.hasOwn(playbooks, name))
    fail(400, 'playbook', 'Choose one of ' + Object.keys(playbooks).join(', '));
  return playbooks[name];
}
