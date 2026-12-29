---
title: Previews & Annotations
description: How Proofsheet isolates interactive HTML prototypes and keeps annotation editors reachable above native dialogs and popovers.
---

When reviewing a working UI prototype, an inline annotation card injected into the prototype's own DOM breaks as soon as the user opens a native `<dialog>` (`showModal()`) or a top-layer popover — the browser's top layer paints over every same-document `z-index`.

Proofsheet solves this architecturally by keeping the **preview** and the **annotation shell** in separate origins.

<div class="ps-two-up">
  <figure class="ps-capture-frame">
    <img src="../../screenshots/crop-dialog-only.png" alt="Open native dialog inside a styled North Ridge trail release preview with the Submit button highlighted" width="500" height="390" loading="lazy" />
    <figcaption class="ps-diagram-caption">Inside sandboxed preview: native <code>&lt;dialog&gt;</code> stays open while <code>Submit</code> is marked without firing.</figcaption>
  </figure>
  <figure class="ps-capture-frame">
    <img src="../../screenshots/crop-note-only.png" alt="Floating parent-layer note editor above the preview iframe" width="330" height="264" loading="lazy" />
    <figcaption class="ps-diagram-caption">Parent shell composer: painted above the preview iframe so top-layer modals can never cover it.</figcaption>
  </figure>
</div>

## Sandboxed preview origin

Every `preview` block (and every standalone HTML review) renders inside a sandboxed iframe served on an isolated opaque origin:

- **No access to owner credentials:** The preview cannot read the parent's bearer token, CSRF request token, IndexedDB drafts, or other reviews.
- **Strict declared-asset boundary:** Only files declared in the packet's `assets[]` and `resources[]` lists are served; path resolution happens at read time and rejects directory escapes or symlinks outside the source root.
- **No implicit approval or shell mutation:** Preview scripts cannot alter the D7 shell CSS, queue items, submit batches, or record approvals.
- **Multi-prototype switcher & sandboxed new tab:** Reviews with multiple prototypes show a count badge on the **Prototype** tab and a compact dropdown switcher, fill the available preview viewport, and offer **Open in new tab** (wrapped inside a script-free host page with an opaque `sandbox="allow-scripts"` iframe so untrusted HTML stays isolated).

## Explore mode vs. Annotate mode

1. **Explore mode (default):** Interact normally with the prototype — click tabs, open native `<dialog>` modals, trigger popovers, scroll nested panes, and test responsive states.
2. **Annotate mode:** Click the docked speech-bubble **Annotate** button in the document header. Inside Annotate mode, clicks and text selections inside the preview or document are intercepted cleanly without activating the underlying button or closing the open modal.
3. **Bounded target handoff:** The preview bridge sends only bounded target metadata (`revision`, `frame`, stable key/selector, excerpt, and normalized viewport geometry) to the parent via `postMessage`.
4. **Parent-layer composer:** The parent shell renders the note editor, attachment picker, queue controls, and keyboard actions in the parent layer — always painted above any native `<dialog>` inside the iframe.

## Supported target types & attachments

- **Structured document targets:** Prose passages, text ranges, individual table cells, code lines, SVG diagram nodes, and image regions.
- **Interactive preview targets:** Elements, buttons inside open `<dialog>` modals, portals, popovers, and scrolled containers.
- **Attachments:** Attach screenshots or supporting images directly to an answer or annotation. Uploads commit alongside the batch and stay scoped to the review.
- **Fallback pins across revisions:** When a revision edits or removes an annotated element, Proofsheet reattaches only on an unambiguous match; otherwise it preserves the note with its original excerpt and revision context so feedback is never silently lost or attached to the wrong section.
