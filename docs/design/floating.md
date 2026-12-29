# Floating with a docked Annotate button

**D7 approved on December 22, 2026.** Kelvin approved the desktop and phone design in Orca. The reference is `prototype/directions/floating.html` with its linked figures. The approval covers the layout and review interactions shown in D7. Production delivery, installation and cutover remain separate decisions.

The selected layout keeps Contents in a top-left popover, Questions and Your notes in a full-height rail, and Outbox at the bottom. The speech-bubble **Annotate** button stays in the document header, clear of the work. The previous layouts are under Details.

## Send a message with a review

1. In Workbench, select an answer for D8. Add a note about that decision and queue it.
2. Open **Outbox** and write a separate message in the two-line field. The note belongs to D8. The message applies to the whole batch.
3. Check the summary beside Send. The answer and your message count as two items. You can also send a message alone from an empty Outbox. Enter adds a line.
4. Try **Interrupt the next send**. The batch keeps the original message and ID. Retry sends that same batch. A new message typed in the meantime stays in the field for next time.

The prototype simulates delivery and keeps practice drafts in memory for each review and revision. Reloading clears them. Use the outer Feedback form or chat for real comments.

## What we checked

Opus 5.6 high authored D7 using the chosen D6 layout, Elsie product design and frontend guidance, Impeccable, and the earlier reference research. Gemini 4 Neon high assessed six desktop and mobile captures. Astra coordinated the work, compared the original review data and prototype frame, and checked the interactions in browsers.

Neon found the field readable at narrow widths. The closed Outbox gives little indication that a message can be sent on its own, and long review titles shorten on small screens. A very short window may require scrolling to Send. Physical phone keyboards remain untested.

Chromium checks passed at 1,440, 980, 390 and 320 px, and WebKit checks passed at 980 and 390 px. They covered docked annotation over an open dialog, message-only and combined sends, revision isolation, interruption and retry. Extra Chromium checks covered partial sends, cursor restoration and keeping a later draft through retry. No practice feedback was sent to an agent.

## Approved reference

The original review packet includes the prototype and all embedded figures. These SHA-256 digests identify the files as reviewed, before the approval text was added to the packet.

- D7 prototype HTML `9681600a539179ffff54f2f221cb0437866d7698be227c1979b6f17f0451f0fd`
- D7 review packet `1490627e5acfbd3d7b82d1484cfc2d44cdf570d6413e41dc608bef1371cd5e42`
