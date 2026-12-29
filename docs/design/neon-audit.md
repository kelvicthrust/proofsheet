# Neon UX audit · Document and Margin

**Keep Margin’s two-column layout and bring G’s precise annotations into it.** The first change is to make feedback visible without covering the passage or prototype being reviewed. Gemini 4 Neon at high effort made this advisory recommendation after inspecting eight screenshots. The lead checked its findings against the working pages.

## The three most consequential changes

| Priority | Evidence | Change |
| --- | --- | --- |
| First | In G3, opening the Outbox hides the Q1 card and interrupts its connection to the selected sentence. A3 shows what is queued but hides the editor. | Reserve space for queued items. Keep the count, send action and current target visible while editing. |
| First | In A4 the editor’s target is above the visible part of the page. A note depends on a special button in the mockup. | Name the target on the editor. Make annotating an explicit mode. Let people mark an image, an arbitrary preview control or text without activating the thing they selected. |
| Next | G1 dedicates a full column to overlapping lists of headings, decisions, notes and revisions. G2 repeats the queue control. | Move the outline behind one control. Keep a single queue and status area on phones. Give those pixels back to the work. |

## How it should feel

On desktop, Neon recommends giving the work about 70% of the screen and keeping the editor and Outbox in the remaining column. On phones, show the current target with the editor and keep a single review-and-send control in reach. The editor must leave enough room to inspect the target.

A note should stay connected to the work as you move. For prose, keep the quote and section. For a screenshot, store a position relative to the image and the viewing scale. For a live prototype, retain the screen, control and modal state. Normal interaction should resume when the reviewer leaves pin mode.

## Checks for the two combined studies

1. Opening the Outbox should leave the work and active note readable.
2. Every editor names its target, even after scrolling.
3. Changing a queued entry makes the edit visible. Replace it or revert before sending.
4. Sending a partial batch leaves the required question open. Draft, queue, host receipt, agent acknowledgement and resolution remain distinct.
5. Marking an image or dialog does not activate a preview control.
6. A return from a queued item brings back its target, zoom or modal state.

## Where the evidence stops

The original G4 capture caught the transition between Q1 and a new note. The settled follow-up shows G correctly linking N1 to the selected dialog title. G also already supports editing, retry and acknowledgement. The screenshots alone could not establish these paths. The problem is keeping them easy to find across different kinds of work.

The audit covered two earlier studies, with different sample content. Neon did not operate the new designs, certify them or test persistence. The lead supplied the settled-state correction to both authors. The combined studies are still simulations.
