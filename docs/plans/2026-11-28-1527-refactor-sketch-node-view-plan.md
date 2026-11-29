---
title: Sketch Node View Modules - Plan
type: refactor
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Sketch Node View Modules - Plan

## Goal Capsule

- **Objective:** Someone changing one part of a sketch (its preview, title or download) can do it without risking the others, and people editing a sketch notice no difference.
- **Means:** Move four parts of `buildSketchView` in `app/frontend/editor/sketch/node_view.ts` into modules beside it (KTD1).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for uncovered behaviour come first and must pass on the unchanged code.
- **Stop conditions:** Stop if a part cannot move without changing order or timing, or if the result is not clearly simpler.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

`buildSketchView` keeps the node-view lifecycle and opening. Elements, the preview, the title and the download button each get a module that owns its own variables and timers.

### Problem Frame

One 260-line function holds eleven shared `let` variables. The preview, title and open paths all rewrite the same two sketch values, so an edit to one can change when another draws or saves.

### Requirements

**Behaviour**

- R1. Exported names and `sketchControlsCtx` keep their names and signatures. DOM structure, class names and attributes stay the same.
- R2. The lightweight preview is drawn at once. The exact one is measured in a microtask and drawn only if the view still lives and its generation is current.
- R3. Title saves keep their 300 ms delay, blur behaviour and `enabled` gate. Download labels and the 1600 ms reset stay the same.
- R4. Which sketch is saved, opened, deleted and closed, and in what order, stays the same.
- R5. `stopEvent`, `ignoreMutation`, `update`, selection and `destroy` behave the same.

**Verification**

- R6. Each moved behaviour that no Node test covers gets a test that passes before the move and fails under a mutation. The browser checks are unchanged.

### Scope Boundaries

- Bugs found are reported, not fixed.
- `preview.ts`, `export.ts`, the insert and slash-command plugins, and the browser checks are not changed.

## Planning Contract

### Key Technical Decisions

- KTD1. **Split by state owner** (session-settled: user-directed — chosen over one large function with shared variables: it matches the cable provider split). Governs R2 to R5. The preview owns the generation, width, drawn scene, resize observer and the sketch as displayed. The title owns its timer and last drawn description. The download button owns its reset timer. The node view keeps the sketch as stored, and opening.
- KTD2. **Found bugs stay** (session-settled: user-directed — chosen over fixing them here: the diff must preserve behaviour). Tests do not pin a bug.
- KTD3. **The displayed sketch belongs to the preview,** because fitting is what makes it differ from the stored one. The title reads and replaces it through the node view.
- KTD4. **The title checks `canSave` before clearing its timer.** Today a refused blur leaves the timer running.
- KTD5. **Each part has its own `destroy`.** The node view calls them, then reports the close last, as today.

### High-Level Technical Design

```mermaid
flowchart TB
  N[buildSketchView: stored sketch, open, delete, lifecycle] --> E[elements: figure, interactivity, tape]
  N --> P[preview: generation, width, drawn scene, displayed sketch]
  N --> T[title: save timer, drawn description]
  N --> D[download: reset timer, label]
  P -->|which sketch is stored?| N
  T -->|canSave, edit, save| N
  D -->|which sketch is stored?| N
```

### Existing coverage

`script/browser_check.mjs` covers inserting, drawing, title sync, the exact preview, height and viewport stability. `script/export_check.mjs` covers failed download, retry and filename. No check covers generations, timers, gating, refused events, invalid nodes or cleanup.

## Implementation Units

### U1. Cover the behaviour nothing tests

- **Goal:** Pin what the move could change unnoticed.
- **Requirements:** R1 to R6
- **Dependencies:** none
- **Files:** `test/frontend/sketch_node_view.test.mjs`
- **Approach:** Drive the node view through `sketchNodeViewPlugins` with a small stand-in DOM, stubbed preview and export modules, and mocked timers. This seam catches order, timers and calls. It misses layout and real painting, which the browser checks cover.
- **Execution note:** Characterization first, run on the unchanged file.
- **Test scenarios:**
  - A new view has the same children, classes, labels and attributes in order.
  - The lightweight preview is present at once and the exact one is measured after a microtask.
  - A scene replaced before the microtask, or before the exact result, draws only the newer one.
  - A failed or empty exact preview leaves the lightweight one.
  - A width change redraws, and the same or zero width does not.
  - A fitted sketch is what opens, and is saved first when it differs from the stored one.
  - Typing saves once after 300 ms, blur saves at once and cancels the timer.
  - A view that is not enabled saves nothing.
  - A remote title does not replace the one being typed.
  - Clicks and keys on the title or editor mount, and clicks on a detached target, do not open.
  - Delete reports the id, only when enabled.
  - Download goes through its labels, ignores a second click, and resets after 1600 ms.
  - An invalid node shows its label and hides the download.
  - Destroy disconnects, cancels both timers, ignores late results and reports the close.
  - `update` refuses another node type, and `stopEvent` covers only targets inside.
- **Verification:** All pass on the unchanged code.

### U2. Move elements

- **Goal:** Building the figure, interactivity and tape variation live outside the node view.
- **Requirements:** R1
- **Dependencies:** U1
- **Files:** `app/frontend/editor/sketch/view_elements.ts`, `app/frontend/editor/sketch/node_view.ts`, `app/services/sketch_preview.rb` (comments only)
- **Approach:** Keep attribute and append order. Point the server preview's two references at the new file.
- **Test scenarios:** U1's structure and interactivity scenarios.
- **Verification:** U1 passes.

### U3. Move the preview

- **Goal:** One class owns everything about drawing and the displayed sketch.
- **Requirements:** R2, R4
- **Dependencies:** U2
- **Files:** `app/frontend/editor/sketch/view_preview.ts`, `app/frontend/editor/sketch/node_view.ts`
- **Approach:** Per KTD3. No added `await`.
- **Test scenarios:** U1's preview scenarios.
- **Verification:** Mutating the generation, microtask or width guard fails a test.

### U4. Move the title and the download button

- **Goal:** Each timer lives with the element it serves.
- **Requirements:** R3, R4, R5
- **Dependencies:** U3
- **Files:** `app/frontend/editor/sketch/view_title.ts`, `app/frontend/editor/sketch/view_download.ts`, `app/frontend/editor/sketch/node_view.ts`
- **Approach:** Per KTD4 and KTD5.
- **Test scenarios:** U1's title, download and destroy scenarios.
- **Verification:** Mutating a delay, gate or cleanup fails a test.

## Verification Contract

| Check | Proves |
|---|---|
| `node --test test/frontend/sketch_node_view.test.mjs`, on the original file and after the move | R1 to R6 |
| `npm run check` | Types and lint |
| One mutation per moved behaviour, each restored | R6 |
| `script/browser_check.mjs` and `script/export_check.mjs` on an isolated server | Real painting and download |

## Definition of Done

- Every requirement holds, and the browser checks have no diff.
- `node_view.ts` is clearly shorter, and no module reaches into another's private fields.
- No abandoned code or mutation is left in the diff.
