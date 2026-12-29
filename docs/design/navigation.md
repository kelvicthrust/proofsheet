# Two ways to navigate Side queue

**Start with Docked.** Open PDLC Workbench, queue D8 with a note and switch to Floating using the buttons at the bottom. You can compare the same draft and diagram without reloading. The layout switch is only for this study.

| Control | A · Docked | B · Floating |
| --- | --- | --- |
| Contents | A left column opens automatically at 1,280 px. Collapse it into section markers. On a narrower desktop, click the menu icon to see the full list. | The top-left button opens a list over the document. The diagram gets more width on wide screens. |
| Annotate | Stays in the document header. It always leaves the reading area clear. | Floats near the lower-right edge of the work. Easier to reach mid-page, but it can cover text. |
| Outbox | A third tab at the top of the rail. Switching to it replaces the question editor. | A full-width action beneath the queue. Opening the drawer covers part of the question editor until you dismiss it. |
| Phone | Open the bottom queue, then choose Outbox. | Tap Outbox directly beside the queue. |

## What the space buys you

Both right rails reach the top. Docked gives the question list **65 more vertical pixels** than Floating. Floating gives the Workbench diagram **176 more horizontal pixels** at a 1,440 px window. The diagram advantage shrinks to **18 px** at 980 px, where Docked folds the contents list automatically.

| Window width | D5 diagram | Docked diagram | Floating diagram |
| --- | ---: | ---: | ---: |
| 1,440 px | 982 px | 742 px | 918 px |
| 980 px | 562 px | 514 px | 532 px |
| 390 px | 352 px | 352 px | 352 px |

The measurements use Chromium at the study’s own width, excluding the surrounding Lavish panel. On desktop the comparison strip takes up about 43 px at the bottom. It would disappear once the layout is chosen.

## What I’d keep

Opus favors Docked for uninterrupted reading. Neon favors Floating for wider figures and a persistent Outbox. **I’d keep Docked on desktop and borrow Floating’s direct Outbox access on phones.** At typical embedded widths the extra diagram space is small, and the Workbench example shows the floating Annotate button covering part of the first finding. On mobile, being able to inspect the outgoing batch in one tap is a useful difference.

Try the Prototype demo too. Open Prototype, press Send in version A, switch layouts with the dialog open, then use Annotate on Save on host. This tests how easy the tool is to reach while you are working in a different interface.

## Work report

- Gemini 4 Neon high ran two read-only UX assessments through native Antigravity ACP. It reviewed six D5 screens, then nine captures of the two proposed layouts.
- Claude Opus 5.6 high authored both interactive layouts in one study. It used the D5 source, the owner’s feedback, the UX analysis, Elsie product design, frontend standards, engineering philosophy and Impeccable. It used Inspo for references. Awwwards returned no matching sites. The author rendered both options in Chromium and ran the Impeccable detector twice. The tool trace recorded both detector runs. A request to read the external render helper was denied. The allowed render command worked.
- Astra assembled the comparison, measured the layouts and tested interaction paths. The original D5 remains available under Details. The four historical reviews and separate prototype demo remain practice material.

The first automation pass expected a visible disabled Annotate button on an archived revision. Floating hides that disabled button. After correcting the check, the two paths passed. The final run covered the Contents jump and keyboard dismissal, switching with an unsent draft, editing a queued answer, simulated retry with the original batch ID, separate acknowledgement, diagram pins and marking a real dialog in the sandboxed prototype. Interaction tests ran in Chromium at 1,440, 980, 390 and 320 px and WebKit at 980 and 390 px. These are browser tests with simulated delivery.

No changes to the historical records or production delivery. The review runs in light mode. Practice feedback clears on reload. Jumping back to a previously visited review can shift the scroll position after the text reflows.
