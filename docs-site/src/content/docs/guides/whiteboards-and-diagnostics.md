---
title: Whiteboards & Diagnostics
description: Editable Mermaid-to-Excalidraw boards, local icon libraries, scene conflict handling, and layout diagnostic gates.
---

Proofsheet supports interactive diagram editing and automated layout diagnostics while keeping the preview trust boundary intact.

## Mermaid-to-Excalidraw whiteboards

Declare a `diagram` block in `proofsheet.json` with Mermaid source, an accessible `alt` description, and a static `fallback` image asset for offline exports:

- **Crisp Mermaid SVG by default, editable Excalidraw on demand:** `diagram` blocks render as crisp, non-clipped Mermaid SVG immediately and load an editable Excalidraw scene when you click **Edit board** (with automatic container fitting for Excalifont metrics, or directly when a saved edited board already exists).
- **Fullscreen & wide breakout:** Open any diagram or board fullscreen for detailed inspection or sketching. On screens `>= 1141px`, wide figures automatically expand beyond the `46rem` reading measure without pushing prose off-grid.

### Local `.excalidrawlib` icon libraries

Store reusable `.excalidrawlib` files locally and inspect available icons via the CLI or HTTP API (`GET /v1/reviews/{review}/libraries`):

```sh
node dist/cli/src/index.js libraries
node dist/cli/src/index.js libraries --library architecture --search database
```

Reference icons inside Mermaid flowcharts using an icon comment directive:

```text
%% lavish-icon db-node architecture/Database
```

### Canonical saved scenes & conflict resolution

When a reviewer edits a whiteboard and saves it, the host stores the canonical scene snapshot under optimistic version guards. If the agent later publishes a revision that modifies the underlying Mermaid source while local edits exist, Proofsheet detects the conflict and lets the reviewer explicitly choose whether to keep their edited board or adopt the updated source — never silently overwriting edits.

## Layout diagnostics & startup gate

Proofsheet runs automated viewport and layout checks across structured documents and previews to catch clipped elements, horizontal overflow, and broken layouts before a review stalls:

- **Viewport-specific issue inbox:** Issues are deduplicated per viewport width so a mobile-only overflow appears once and clears only when verified fixed at that width.
- **Startup gate & explicit bypass:** Diagnostics can gate `open` so broken layouts are caught early; pass `--no-gate` when intentionally inspecting a work-in-progress prototype.
- **No false wakeup:** Background layout findings wait quietly in the Layout Issues inbox until the reviewer chooses to queue them as ordinary feedback — they never wake a waiting `poll` or start an agent turn.
