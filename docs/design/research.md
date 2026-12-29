# D4 · Evidence for the combined studies

The strongest evidence came from the owner’s use of G and A, supported by the [UX audit and source captures](#neon). The generating agent should never have to build its own question form or annotation editor. Keep the target and feedback controls in the same place across media.

| Observed issue | Applied change |
| --- | --- |
| G’s outline and revision lists consume space before the reader needs them. | Both use an on-demand Contents control and direct switches between material types. |
| Opening G’s Outbox hides the active question. | J reserves a fixed region below the editor. K takes a separate strip along the bottom. |
| A’s note editor can scroll away from what the note refers to. | Name the target in the editor. Make the target a way to get back to the passage, screenshot or modal. |
| A screenshot can contain very small controls. | Both use a full-size 1280 × 850 capture of H with zoom, real pin placement and draft notes. |
| The original Lavish editor sat behind a native dialog. | Each design uses a bounded HTML preview. The editor runs outside it. |

Opus inspected an [archived Craft interface](https://craft.do) for the contrast between a serif document and sans-serif controls, and an Inspo thumbnail of [Calendly](https://calendly.com) for action emphasis. The Awwwards [Premotio](https://premotio.com/) preview helped rule out floating decorative media over text. Those observations came from archive captures. No live behavior is inferred from them.

# D3 · What informed each direction

The three Opus authors inspected archive images from Inspo and Awwwards and real screenshots from the earlier Lavish tests. External references are screenshot evidence only. The authors did not exercise those third-party products. Prior research follows the new observations.

## G · Document

| Reference | Source and method | Observation | Application |
| --- | --- | --- |
| LocalCan docs | https://www.localcan.com/docs — Inspo `get_screen localcan-com--docs` (capture 2026-09-10), desktop hero + mobile thumbnail | Fixed left outline at ~25 %, single reading column, numbered step markers as small filled squares, inline code as light pills. Calm, technical, high legibility. | **Borrow** the persistent outline rail and numbered markers keyed to content. **Adapt** markers into ID balloons that carry state. **Avoid** the generic Inter-everywhere voice. |
| Gwern.net | https://gwern.net — Inspo `get_screen gwern-net--doc-ai-index` (capture 2026-05-14), mobile thumbnail | Serious long-document typography: serif reading text, restrained neutral palette, hairline rules, dense link annotation with small glyph suffixes. | **Borrow** reading-first serif measure and tiny glyph suffixes that tell you a link's destination. **Avoid** the all-grey palette; state needs color that does a job. |
| Wired article | https://wired.com — Inspo `search_screens` row, mobile thumbnail only | Centered long-form column with a strict kicker → headline → dek → byline order. | **Adapt** a fixed orientation order (project · revision · title · lede · what changed · what needs you). **Avoid** magazine scale; this is a tool. |
| Maggie Appleton | https://maggieappleton.com — Inspo row, mobile thumbnail only | Warm serif display + sans body, soft palette. | Avoid · lands near the warm-cream-serif default the Impeccable calibration warns about. |
| Sourcetree | https://sourcetreeapp.com — Inspo row, thumbnail of product screenshot | Dense desktop tool with commit table and diff pane. | **Borrow** that a diff is a first-class pane with line gutters, not a prose description. |

The product-award results from Awwwards were predominantly promotional pages. The author rejected them for a reading tool. A separate Mobbin request was unavailable.

## H · Changes

| Reference | Source and method | Observation | Application |
| --- | --- | --- |
| Nuxt docs — https://nuxt.com (Inspo `nuxt-com--docs-4-x-directory-structure-nuxtrc`, captured 2026-05-13) | Inspo mobile thumbnail + autopsy | Three-column dark docs: file-tree left with active item marked by colour + left border, sticky “On this page” right, 14 px body / 13 px code, near-black `#0C0C0C` ground with muted `#b4b4bc` text and one green accent. | **Adapt** the outline/TOC rhythm and code-block framing. **Avoid** the left-border active marker (reads as a side-stripe) and the low-contrast grey body. |
| E2B docs — https://e2b.dev (Inspo `e2b-dev--docs`) | Inspo mobile thumbnail | Code tabs with an icon row in the block header; orange used for a maintenance banner and section kicker only. | **Adapt** compact block headers with file label + action icons. **Avoid** the mono-everything heading voice. |
| Liveblocks — https://liveblocks.io (Inspo `liveblocks-io`) | Inspo mobile thumbnail | Product shot shows a dark canvas with small named comment flags pinned to nodes and a tab strip (Document / Workflow / Sheet / Dashboard). | **Adapt** small anchored flags attached to the exact target, numbered, rather than floating cards. |
| Builder.io — https://builder.io (Inspo `builder-io`) | Inspo mobile thumbnail | Editor chrome: Agent / Style / Layers / Comments tabs over a property panel; coloured cursor flags on the canvas. | **Borrow** a tabbed right inspector (one place for questions, notes, queue). |
| Graphite — https://graphite.dev (Inspo `graphite-dev`) | Inspo thumbnail + autopsy | Landing page; the only product evidence is a blurred dark PR list below the fold. Accent palette exists but “no accent actually lands”. | **Reject** as a layout source (marketing). Lesson: a dark tool without a working accent reads as grey. |

The author used archived documentation and developer-tool examples. The Awwwards searches returned limited evidence of actual review flows.

## I · Conversation

| Reference | Source and method | Observation | Application |
| --- | --- | --- |
| Gwern.net AI directory | https://gwern.net (Inspo slug `gwern-net--doc-ai-index`, captured 2026-05-14) | Long-document reading surface; every link carries a small directional glyph (↘ ↖) telling you whether it goes deeper or back up; hairline rules, restrained monochrome. | **Borrow** direction-aware link glyphs: passage links in the conversation show ↗ "go to passage" and the document shows ↘ "go to discussion". **Avoid** its centered single-column page shell, which has no room for a working pane. |
| CleanShot X docs, URL scheme API | https://cleanshot.com (slug `cleanshot-com--docs-api`, captured 2026-05-12) | Sidebar + wide reading column on desktop; on phone the sidebar becomes a single "Contents" chip above the title; inline code in light boxes inside the prose flow. | **Adapt** the phone "Contents" collapse into a scrollable document-tab strip; **borrow** in-flow monospace for keys and receipt IDs. |
| Frill feedback board | https://frill.co/ (slug `frill-co`, captured 2026-05-27) | The real product screenshot shows feedback items as rows with a count box at left, status chips at right and a dense list. | **Adapt** the status-at-right row grammar for batch entries and receipt items. **Avoid** the vote-count box and the pink pill CTA language: feedback here is decisions, not votes. |
| Loopsii (Awwwards, SOTD) | https://loopsii.com/ (Awwwards slug `loopsii`) | Grid with tiny edge labels ("EDITS", "INVOICES", "COMMUNICATION") and tick marks at the corners of the working area. | **Adapt** only the discipline of small labels hung on hairline edges for the rail; reject its colourful tile field. |

The useful Awwwards reference was a preview of Loopsii. A separate element search was unavailable. The functional conversation requirements came from the product brief.

## Earlier research


Inspected 21 December 2026. The first two observations come from isolated synthetic sessions on the owner’s private Lavish service. The [reference cases](../parity/audit.md) identify affected behaviors. The samples used Chromium, not a physical phone.

| Reference | Evidence and lesson | Design response |
| --- | --- | --- |
| [Lavish](https://www.npmjs.com/package/lavish-axi/v/0.1.101) at 1260 × 840 | A black conversation panel separates editable dashed bubbles from a white document. Queuing Q7 twice replaced the bubble. Its visible body repeated the answer and showed serialized context. | Keep the panel and editing affordance in A. Display the answer and note once in plain language. Keep machine data in the agent payload. |
| Lavish at 390 × 844 | After reload, the collapsed dock showed one queued item, and opening it let us send. The note box was empty on an early read even though the queue retained the text. Restoration timing remains unverified. | Keep an explicit count and one authoritative edit path. Show delivery history separately from drafts. |
| Lavish modal at 1260 × 840 | A selected line stayed outlined inside the dialog. The dark annotation card rendered behind it and focus stayed on the scroller. | Put the composer in the outer page. Keep the selected quote visible during edits. |
| [DigitalOcean](https://digitalocean.com) · [capture](https://0nme3pk5am3urwa9.public.blob.vercel-storage.com/captures/digitalocean-com--docs/hero.1440.webp?v=1778677209) | Title, freshness and feedback share the opening region. A strong hierarchy makes revision context easy to find. | Put revision and feedback near the title. Keep active questions distinct from generic feedback. |
| [Amie](https://amie.so) · [capture](https://0nme3pk5am3urwa9.public.blob.vercel-storage.com/captures/amie-so--documentation/hero.1440.webp?v=1778608205) | Short group introductions precede a quiet grid of destinations. | Use a one-sentence summary and direct labels. A repeated grid would fragment a long review. |
| [Gwern](https://gwern.net) · [capture](https://0nme3pk5am3urwa9.public.blob.vercel-storage.com/captures/gwern-net--doc-ai-index/hero.1440.webp?v=1778757012) | A dense serif directory gives each link one line, with visible hierarchy and restrained rules. | Adapt the index for C and the quieter reading rhythm for B. Make touch targets larger. |

The last three are Inspo screenshot observations only. Their links identify the archive captures. Only Lavish interactions were exercised. No accessibility conformance, broader customer demand or review-speed improvement has been established.
