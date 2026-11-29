---
title: Frontend Regression Tests - Plan
type: test
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Frontend Regression Tests - Plan

## Goal Capsule

- **Objective:** A change that would delete a writer's text, mark the wrong words, lose a recording whose upload failed, or misplace a reader's pointer fails the test suite first.
- **Means:** Five Node test files beside the existing frontend tests (KTD1).
- **Authority:** The request, then this plan, then local test style.
- **Stop conditions:** A test needs a production change, or only passes by pinning a bug.
- **Execution profile:** One PR of tests. The caller runs the whole suite and decides on merging.

## Product Contract

### Summary

Add tests for `app/frontend/editor/slash_menu.ts`, `app/frontend/pages/documents/use_finding_anchors.ts`, `app/frontend/components/feedback_button.tsx`, `app/frontend/editor/read_pointers.ts`, and `app/frontend/components/compound_panel.tsx`.

### Problem Frame

No file in `test/frontend` tests these modules directly. The browser checks in `script/` walk their ordinary paths: opening the slash menu and inserting a sketch, findings painting after a run, demoting on overlap and clearing on leaving the mode, the reviewers panel's counts and switches, the feedback button's presence, and a pointer appearing and clearing. Failures, races, and edited documents are unchecked.

### Requirements

- R1. Each test covers behavior whose silent loss a person would feel and that no browser check covers.
- R2. Each test passes on the present code and fails under a mutation of what it covers.
- R3. No test uses snapshots, real waiting, or details that a sound later change would alter.
- R4. Every test declaration is visible to the floor in `test/frontend/node_suite_test.rb`.
- R5. Production code and existing test files stay unchanged, and bugs found are reported.

### Scope Boundaries

- `rich_block_width.ts` is out because `script/rich_block_width_check.mjs` drives it in a real layout.
- `use_floating_chrome.ts` and `margin_annotations.tsx` are out: they are mostly placement, which `script/browser_check.mjs` measures in a real layout.
- `contents_row.tsx` is out because `script/browser_check.mjs` edits tags (accepted and refused), opens its menu, archives, and deletes.

## Planning Contract

### Key Technical Decisions

- KTD1. **One new file per module, with real ProseMirror, Yjs, and awareness where they run without a DOM.** Stubs stand in for React's hooks, requests, the recorder, floating placement, and highlights, as existing files do.
- KTD2. **Tests drive public entry points.** They read results from the document, the requests, the published presence, the rendered elements, and the returned values (R3).

## Implementation Units

### U1. Slash menu

- **Goal:** Protect the text around an insert command.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/slash_menu.test.mjs`
- **Approach:** Real document and commands, a small element stand-in, and the real provider with mocked timers. The seam misses placement.
- **Patterns to follow:** `test/frontend/sketch_node_view.test.mjs`
- **Test scenarios:**
  - Choosing a block removes only the command, and its neighbours keep their text.
  - In a top-level paragraph, each kind of block is produced with its own attributes (heading level, unchecked to-do, Mermaid language).
  - A divider leaves a paragraph to keep writing in.
  - The menu stays shut for text that merely contains a slash, a caret before the end, and a selection.
  - With no match, or while shut, Enter is left to the editor and text stays.
  - Arrow keys wrap, filtering keeps the highlighted choice, and the pointer chooses without taking focus.
  - Escape closes it and leaves the text.
  - A block type absent from the schema, or sketching when off, is not offered.
- **Verification:** R2 holds for each test.

### U2. Finding anchors

- **Goal:** Protect which words a finding marks.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/use_finding_anchors.test.mjs`
- **Approach:** A one-hook runtime over real documents. The seam misses painting.
- **Patterns to follow:** `test/frontend/use_comment_anchors.test.mjs`
- **Test scenarios:**
  - A quote after an emoji marks the right words, and a moved paragraph is followed.
  - A repeated paragraph resolves only at its stored index.
  - An edited paragraph re-anchors a quote that occurs once, and reports changed when it occurs twice or is gone; while the edited paragraph keeps its index, a copy of the quote elsewhere is not marked.
  - Nothing is called changed or grouped before the editor is there or outside the mode.
  - Hidden reviewers do not paint but stay anchored.
  - The likelier of two overlapping phrases fills, whatever their order.
  - Duplicate verdicts show once.
  - A jump scrolls to the words and ends its pulse; a changed finding does not jump.
- **Verification:** R2 holds for each test.

### U3. Feedback recording

- **Goal:** Protect a finished recording and the status of its run.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/feedback_button.test.mjs`
- **Approach:** A one-component runtime with held requests and fake timers.
- **Patterns to follow:** `test/frontend/use_sketch_editing.test.mjs`
- **Test scenarios:**
  - A failed upload keeps the recording for retry and download, and the retry sends the same recording.
  - A run that fails at once keeps the recording; one that starts lets it go.
  - Without automation nothing is sent and the recorder is told to download.
  - A remembered run is picked up after a reload; a missing one is forgotten; a malformed one is never asked for.
  - A failed status check is retried and then recovers; a finished run stops asking; leaving stops asking.
- **Verification:** R2 holds for each test.

### U4. Read pointers

- **Goal:** Protect where a reader appears and the writer's own selection.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/read_pointers.test.mjs`
- **Approach:** Two people with real awareness over one shared document and hand-run frames.
- **Patterns to follow:** `test/frontend/viewport_follow.test.mjs`
- **Test scenarios:**
  - A peer's pointer shows at its words and follows the writer's own edits; one's own never shows.
  - Unrelated presence changes dispatch nothing; a burst dispatches once.
  - An unreadable remote anchor hides only that pointer, and an unsafe colour is not used.
  - Broadcasting clears the caret, ignores touch, and skips an unchanged position.
  - Losing focus or unbinding withdraws the pointer, and leaving cancels a pending one.
- **Verification:** R2 holds for each test.

### U5. Reviewers panel

- **Goal:** Protect what a writer is told about findings and runs.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/compound_panel.test.mjs`
- **Approach:** Call the component in a one-component runtime and drive its elements.
- **Patterns to follow:** `test/frontend/document_page_parts.test.mjs`
- **Test scenarios:**
  - Only anchored, unchanged findings jump; changed ones say so; whole-text ones do not jump.
  - A reader cannot dismiss.
  - A failed reviewer shows its reason beside the others' findings.
  - While reviewing, the status line counts finished and failed runs; afterwards it says when text or findings changed.
  - Running is blocked, with the reason, when reviewers are not configured, the person cannot write, or none is on.
- **Verification:** R2 holds for each test.

## Verification Contract

- `node --test test/frontend/<file>.test.mjs` passes for each new file.
- Each file passes through `bin/rails test test/frontend/node_suite_test.rb -n /<file>/`.
- A mutation run over the five modules shows each test failing for at least one mutation of what it covers.

## Definition of Done

- R1-R5 hold, and the diff holds only the new tests and this plan.
- Mutations are reverted and no abandoned helper remains in the diff.
