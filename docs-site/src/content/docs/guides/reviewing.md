---
title: Review an Agent's Work
description: How to read a Proofsheet packet, answer blocking questions, annotate live modals, verify revisions, and submit one durable batch.
---

When a coding agent opens a Proofsheet review, it prints a private single-use URL. Opening that link starts a 12-hour live browser session in one consistent workspace across plans, diffs, diagrams, tables, and interactive prototypes — whether you are reviewing engineering architecture or shaping product UX.

<figure class="ps-capture-frame">
  <img src="../../screenshots/proofsheet-overview.png" alt="Full Proofsheet review workspace showing the plan document, floating Contents navigation, docked Annotate button, right-rail Questions card, and Outbox dock" width="1440" height="900" />
  <figcaption class="ps-diagram-caption">A live Proofsheet review: structured plan on the left, blocking questions and Outbox dock on the right, with floating Contents and docked Annotate controls.</figcaption>
</figure>

## 1. Read the plan and inspect blocking questions

Blocking questions appear at the top of the **Questions** rail with their context link, rationale, and options. A recommendation highlights the agent's preferred path, but it never counts as your answer until you choose an option and queue it. Clicking **Queue answer** automatically collapses the finished question and opens the next unanswered question so you can move through a list in one flow.

<div class="ps-two-up">
  <figure class="ps-capture-frame">
    <img src="../../screenshots/crop-doc-clean.png" alt="Field guide review document with comparison table and Q7 badge" width="760" height="545" loading="lazy" />
    <figcaption class="ps-diagram-caption">Structured plan with comparison table and inline <code>Q7</code> jump anchor.</figcaption>
  </figure>
  <figure class="ps-capture-frame">
    <img src="../../screenshots/crop-q7-card.png" alt="Q7 blocking question card in the right rail" width="376" height="538" loading="lazy" />
    <figcaption class="ps-diagram-caption">Blocking question card: choose <strong>Answer</strong>, <strong>Ask to clarify</strong>, or <strong>Defer</strong>.</figcaption>
  </figure>
</div>

## 2. Mark passages, diagrams, and open modals

Switch from **Explore** to **Annotate** using the docked speech-bubble button in the header whenever you spot something wrong:

- **Prose, tables, code, and diagrams:** Select a passage, table cell, or line to attach a targeted note directly to that anchor.
- **Interactive prototypes:** Open tabs, drawers, or native `<dialog>` modals first in Explore mode, then toggle **Annotate** and click any control. Proofsheet paints the note editor in the parent shell above top-layer modals without triggering the underlying button.
- **Attachments:** Attach screenshots or reference images right inside a question answer or note; they upload with the batch and stay scoped to the review.

## 3. Queue locally, send once

Unsent drafts and queued items persist in your browser's IndexedDB per origin and revision, so a reload or closed tab never discards work in progress.

When you are ready, open the **Outbox**. It stays at the bottom of every tab and opens part way, so you can still read what is above it. Add an optional message, then click **Send**:

- Durability starts at **Send**: the host commits the entire batch to local SQLite before returning a receipt.
- If the network drops mid-send, the browser looks up the receipt using the saved `batchId`. If it needs to resend, it reuses the same ID and unchanged batch to avoid duplicate items.
- Your coding agent does not need to stay running while you review. You can review or send from your phone over a private Tailscale Serve route.
- After you send, the **Messages** tab reads like a chat: what you sent is on the right, and the agent's replies are on the left. Progress shows under what you sent, and results show above each reply. New replies stay marked until you mark them as read, and older finished exchanges fold away at the top.
- If something is not finished, choose **Follow up** beside its result in Messages, then follow up or reopen it. It waits in the Outbox and reaches the agent when you send.

**Show in the review** scrolls to the section an item is about and highlights it for about two seconds.

## 4. Check revisions and grant explicit approval

When your agent publishes Revision 2 (`revise --base 1`), Proofsheet replaces the current view cleanly and highlights **What changed** while keeping Revision 1 inspectable separately. Unchanged questions you already answered stay settled across prose updates, while changed questions reopen automatically and approvals always require fresh sign-off on the new revision. Use **Reopen question** on the current open revision to change an answer before approving its scope. After approval, request a new revision.

An approval appears in the Questions rail only when you can give it. Until every question it depends on is answered and sent, and the agent has worked through what you sent, one line at the end of the rail names what comes first. If the agent publishes a new revision, the approval appears there. An approval holding your own unsent comment stays visible, with **Approve…** disabled.

**Confirm approval** also delivers the approval to the agent. A listening agent picks it up directly. Otherwise Proofsheet messages the original chat named in the confirmation, if automatic pickup is set up. Keep the page open until the status shows **Pickup requested**. Without automatic pickup, ask the agent to resume the review.

:::note[Closing never approves]
Clicking **End review…** closes the review epoch without approving a revision. Explicit approval lives in its own revision-bound `approval` question so sign-off is always deliberate and auditable.
:::
