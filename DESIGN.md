---
name: Proofsheet
description: D7 review shell for documents, diagrams and interactive work
colors:
  paper: "#fdfdfe"
  sheet: "#fff"
  side: "#eff2f6"
  stage: "#dfe4ea"
  ink: "#141a2b"
  ink-2: "#3e475a"
  ink-3: "#5a6478"
  rule: "#dde2ea"
  rule-2: "#c3cbd7"
  mark: "#2b40cf"
  mark-d: "#1f2f9f"
  wash: "#e7ebfd"
  hl: "#d9e0fd"
  ask: "#9a3a0c"
  ask-d: "#7c2d07"
  ask-w: "#fdeee3"
  ask-r: "#e0a27e"
  new: "#7a4a08"
  new-w: "#fbf0da"
  navy: "#171e3a"
  ok: "#1b6a45"
typography:
  display:
    fontFamily: 'Charter,"Bitstream Charter","Iowan Old Style","Sitka Text",Cambria,Georgia,serif'
    fontSize: "2.1rem"
    fontWeight: 700
    lineHeight: 1.13
    letterSpacing: "-0.018em"
  body:
    fontFamily: 'Charter,"Bitstream Charter","Iowan Old Style","Sitka Text",Cambria,Georgia,serif'
    fontSize: "17px"
    lineHeight: 1.6
  controls:
    fontFamily: 'system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif'
    fontSize: "14px"
    lineHeight: 1.45
rounded:
  tag: "5px"
  control: "8px"
  editor: "10px"
spacing:
  compact: "6px"
  standard: "10px"
  rail: "14px"
  phone: "18px"
components:
  button-primary:
    backgroundColor: "{colors.mark}"
    textColor: "{colors.sheet}"
    rounded: "{rounded.control}"
    height: "34px"
    padding: "0 13px"
  question-active:
    backgroundColor: "{colors.sheet}"
    rounded: "{rounded.editor}"
---
# Design System: Proofsheet

## Overview

Foundation: approved D7 CSS variables and native controls. [Floating](prototype/directions/floating.html) is the editable light-theme reference. The [approval record](docs/design/floating.md) identifies the exact source and evidence. This is a reference guide extracted from that design. It grants no approval to additional screens.

Keep reading, answering and sending within reach of one another. The document owns the main column. Only the active question draws attention to its target. Use the same frame around prose and working HTML.

## Colors

Use paper for reading, side for the rail and white for the active editor. Ink and its two quieter variants express hierarchy. Indigo marks actions, selection and notes. Rust identifies urgent questions. Green indicates a recorded answer. Pair these colors with words, shapes or counts.

## Typography

Use the display and body roles above. Section headings use the same serif at 1.36rem, weight 700 and 1.25 line height. The lead is 19px at 1.52. Use system sans for controls, with tabular numbers. Inline code uses ui-monospace, SF Mono, Menlo or Consolas at 0.85em. At phone widths, use a 1.75rem title, 18px lead and 16px form text.

## Layout

A centered 46rem reading measure includes 48px side padding on wide screens. Wide figures may extend beyond it. The right rail begins at the top of the viewport. Its editor list scrolls independently. The message and Send action remain together. On very short screens the entire drawer can scroll.

| Width | Reference behavior |
| --- | --- |
| 1280 px and wider | Contents expands its label near the top. Rail 392 px. |
| 1141–1279 px | Reserve 64 px left padding for Contents. Rail 392 px. |
| 761–1140 px | Rail 348 px. Keep figures inside the reading column. |
| 760 px and below | Replace the rail with a bottom dock and expandable sheet. Keep Outbox one tap away. Use 18 px reading insets. |
| 350 px and below | Shorten secondary labels. Preserve the Send and Annotate actions. |

## Elevation & Depth

Use hairlines between persistent regions and a soft shadow on the open question. Keep note editors and transient menus in the parent shell. Use D7 easing only when motion is allowed. Honor reduced motion and restore focus after dismissal.

## Shapes

Action buttons and inputs use 8px corners. Question tags are compact rounded rectangles. A note pin is a numbered 22px circle with additional coarse-pointer hit area. Keyboard focus uses a 2px mark outline with 2px offset, inset where a scrolling container would clip it.

## Components

Use the [interactive style reference](prototype/directions/floating.html) to inspect the following states. The review selector supplies examples for comparison and is not a requirement to share or publish them.

| Example | Inspect |
| --- | --- |
| Elsie R12 and R11 | Change summary, revision picker, read-only past edition and disabled annotation |
| Workbench D8 | Question urgency, context link, selected option, note, queue, update and retry |
| HQ and Toolkit | Inline zoom, chosen versus recommended options, settled questions and numbered pins |
| Prototype demo | A native dialog and a parent editor anchored to its button |

## Do's and Don'ts

Keep the speech-bubble Annotate control docked. Keep screenshots with their evidence. Show each revision on its own. Distinguish a message to the agent from a note about one answer. Never let an author change the shell, imply a receipt by color alone, or treat a preview click as approval.
