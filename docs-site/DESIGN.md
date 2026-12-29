# Proofsheet Docs — Design System (`Second Ink · D7 Palette`)

Approved direction: **Second Ink** (`risograph-web-system`, `seed:4cc85c5c139e16f9`), refined to Editorial Red-Pencil's restrained hairline/typography system and paired with Proofsheet's main D7 color palette so embedded 1:1 product captures sit natively with zero visual seam.

## Two-Ink Semantic Grammar

- **Agent ink** (`--si-agent-ink`, solid `1px` line): everything the coding agent produced — stays untouched on its own plate. Maps to **D7 Rust** (`#9A3A0C` light / `#F0A47C` dark), matching D7's blocking `Q7` badge.
- **Your ink** (`--si-you-ink`, dashed `1.5px` line): your answers, modal marks, notes, focus rings, and primary actions. Maps to **D7 Cobalt Indigo** (`#2B40CF` light / `#9AA8FF` dark), matching D7's `Annotate` button, pencil badge, dashed target highlight, and `Send` CTA.
- **Saved on host** (`--si-saved-ink`): SQLite receipt confirmation. Maps to **D7 Green** (`#1B6A45` light / `#6FCF9F` dark).

## Light & Dark Tokens (WCAG 2.2 AA)

| Token | Light | Dark (and always-dark overnight band) |
| --- | --- | --- |
| `--si-ground` | `#F4F6F9` | `#0D1122` |
| `--si-band-alt` | `#EFF2F6` | `#151B30` |
| `--si-band-modal` | `#DFE4EA` | `#1A223B` |
| `--si-band-overnight` | `#171E3A` | `#090D1A` |
| `--si-sheet` | `#FFFFFF` | `#1A2138` |
| `--si-ink` | `#141A2B` | `#EEF1F8` |
| `--si-muted` | `#4A5568` | `#B4BDD2` |
| `--si-agent-ink` | `#9A3A0C` | `#F0A47C` |
| `--si-agent-wash` | `#FDEEE3` | `#3A1D12` |
| `--si-you-ink` | `#2B40CF` | `#9AA8FF` |
| `--si-you-btn-bg` | `#2B40CF` | `#4458E6` |
| `--si-you-btn-text` | `#FFFFFF` | `#FFFFFF` |
| `--si-you-wash` | `#E7EBFD` | `#1A2350` |
| `--si-saved-ink` | `#1B6A45` | `#6FCF9F` |
| `--si-saved-wash` | `#E6F4EC` | `#142F26` |
| `--si-mat` | `#E9EDF2` | `#1E2640` |
| `--si-rule` | `#DDE2EA` | `#283049` |
| `--si-rule-strong` | `#6E7A8C` | `#7A86A3` |

## Typography & Craft Rules

- **Display:** `Newsreader` (weight `500`, tracking `-0.018em`, `text-wrap: balance`), loaded via Google Fonts `display=swap` + preconnect (zero packaged fonts).
- **Body & UI:** `Libre Franklin` (weights `400`, `500`, `600`, `700`).
- **Code & Labels:** `IBM Plex Mono` (weights `400`, `500`, `600`).
- **Flat by default:** `1px` hairlines for containers; `1.5px` dashed border for reviewer marks; soft elevation only on overlapping elements (Q7 card overlapping the plan crop, parent-shell note editor breaking outside the dialog mat).
- **Captures:** Real 3× desktop surgical Proofsheet D7 sub-crops and 2× Retina phone capture rendered at 1:1 legibility with untouched pixels (never tinted or filtered).
- **Reading handoff:** Documentation articles keep Starlight's left navigation and Search while adopting Proofsheet's quieter reading surface and D7's floating **Contents** pill instead of a permanent 3rd right rail.
