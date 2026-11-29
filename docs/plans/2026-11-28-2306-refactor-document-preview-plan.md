---
title: Document Preview - Plan
type: refactor
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Document Preview - Plan

## Goal Capsule

- **Objective:** Someone fixing how one kind of block first paints (a diagram, a sketch, an image) can do it without reading the rest of the preview, and no reader sees a different first paint.
- **Means:** Split `app/services/document_preview_html.rb` by responsibility (KTD1 to KTD4).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for unpinned output come first and pass on the unchanged code.
- **Stop conditions:** Open no PR if the result is not clearer, or if R2 or R3 cannot be met.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

The preview class keeps its public surface, its cache and the steps from source to safe HTML. The DOM pass and each block's markup get their own files.

### Problem Frame

One 441-line file holds caching, block counting, the render steps, a DOM walk, and the markup of diagrams, sketches and images. The Mermaid rules sit in three places in it: marking fences, pairing the figure for block counts, and drawing the figure.

### Requirements

- R1. Every public method, its parameters and every public constant of `DocumentPreviewHtml` keep working. Cache keys and `CACHE_VERSION` stay. Nothing that is private becomes public.
- R2. Output and raised errors are the same, byte for byte, for every input and option. Nodes are visited and changed in the same order, with the same queries.
- R3. No render is slower or allocates more objects.
- R4. The `HtmlDocumentSanitizer.snapshot` call and its place after Markdown rendering and before the DOM pass are unedited.
- R5. Existing tests are unchanged and pass. Moved output that no test pins gets a test that passes on the original code.

### Scope Boundaries

- Bugs found are reported, not fixed.
- No migration, dependency or frontend change.

## Planning Contract

### Key Technical Decisions

- KTD1. **`DocumentPreviewHtml` keeps the cache, the constants and the render steps** (session-settled: user-directed — chosen over moving the render steps out: the sanitizer call must stay where it is). Constants a part uses stay reachable under their current names.
- KTD2. **Parts with no state are modules, not objects.** Mermaid, sketches, image dimensions and block counting take what they need as arguments, so the split adds no allocation (R3). Only the DOM pass holds state, as now.
- KTD3. **Mermaid is one part.** Marking fences, the source hash, the block-count pairing and the loading figure change together, because all of them mirror `app/frontend/editor/mermaid.ts`. `mermaid_source_hash` stays callable on the class.
- KTD4. **The DOM pass keeps one order and one walk.** Figures and code blocks get a method each, which removes the four repeated step-and-skip exits. The choice by element stays inside the loop: a method per element was measured and slowed the pass by 5 to 13% (R3).
- KTD5. **Parts are private constants**, as `Transformer` is today. Zeitwerk loads them from `app/services/document_preview_html/`.
- KTD6. **A runner outside the repository compares old and new** (session-settled: user-directed — chosen over existing tests only: a refactor needs the same output shown, not assumed).

## Implementation Units

### U1. Pin what nothing tests

- **Goal:** Fix unpinned moved output before moving it.
- **Requirements:** R5
- **Dependencies:** none
- **Files:** `test/services/document_preview_html_test.rb`
- **Approach:** Call the public methods only, so the file runs on both versions. This catches markup and counts, and misses internal structure.
- **Test scenarios:**
  - The whole Mermaid figure, editable and not, is exact markup, with the figure before the source.
  - Hints that are zero, negative, not an integer, or not a hash leave the figure without a size.
  - An image whose dimensions are unknown, or whose link does not verify, gets no width or height. A width written in the source is dropped by the sanitizer and the known dimensions take its place.
  - `block_count` of blank HTML is 0. Two editable diagrams in a row count as two plus the trailing paragraph.
- **Verification:** All pass on the unchanged class.

### U2. Split the parts

- **Goal:** Each responsibility has its own file.
- **Requirements:** R1, R2, R3, R4
- **Dependencies:** U1
- **Files:** `app/services/document_preview_html.rb`, `app/services/document_preview_html/transformer.rb`, `app/services/document_preview_html/mermaid.rb`, `app/services/document_preview_html/sketches.rb`, `app/services/document_preview_html/image_dimensions.rb`, `app/services/document_preview_html/block_count.rb`
- **Approach:** Per KTD1 to KTD5. Comments move with the code they explain.
- **Patterns to follow:** `app/services/agent_guide.rb` and its parts.
- **Test scenarios:** U1 and the existing preview, Markdown, document and page tests.
- **Verification:** The runner shows no difference and reports one when a change is introduced on purpose. Allocations are equal or lower on every case, and time is within noise.

## Verification Contract

| Check | Proves |
|---|---|
| Runner over both versions: output, errors, queries, block counts, cache keys | R1, R2, R4 |
| Alternating in-process timing and allocation counts | R3 |
| `bin/rails test` on the preview file, original and result | R5 |
| `bin/rails test` on the preview, Markdown, document and page tests | R5 |
| `bin/rails zeitwerk:check`, `bin/rubocop`, `bin/brakeman` | Loading, style, scan |

## Definition of Done

- Every requirement holds, and no existing test line has a diff.
- The sanitizer line has no diff.
- No abandoned code is left in the diff.
