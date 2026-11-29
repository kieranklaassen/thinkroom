---
title: Untested Frontend Modules - Plan
type: test
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Untested Frontend Modules - Plan

## Goal Capsule

- **Objective:** A change that would silently lose a writer's or reviewer's work in replacement, suggestion review, comment anchoring, or following a collaborator fails the test suite first.
- **Means:** Four Node test files beside the existing frontend tests (KTD1).
- **Authority:** The request, then this plan, then local test style.
- **Stop conditions:** A test needs a production change, or only passes by pinning a bug.
- **Execution profile:** One PR of tests. The caller runs the whole suite and decides on merging.

## Product Contract

### Summary

Add tests for `app/frontend/editor/replace_document.ts`, `app/frontend/editor/viewport_follow.ts`, `app/frontend/pages/documents/use_suggestion_review.ts`, and `app/frontend/pages/documents/use_comment_anchors.ts`.

### Problem Frame

No file in `test/frontend` loads these modules. The browser checks in `script/` walk their ordinary paths but not their failures, races, and limits.

### Requirements

- R1. Each test covers behavior whose silent loss a writer or reviewer would feel and that no browser check covers.
- R2. Each test passes on the present code and fails under a mutation of what it covers.
- R3. No test uses snapshots, real waiting, or details that a sound later change would alter.
- R4. Every test declaration is visible to the floor in `test/frontend/node_suite_test.rb`.
- R5. Production code and existing test files stay unchanged, and bugs found are reported.

### Scope Boundaries

- `use_text_targeting.ts` is out because `test/frontend/document_page_hooks.test.mjs` already loads it.
- `test/frontend/suggestions.test.mjs` is out because another open PR changes it.
- Paths the browser checks cover are out: accepting one or all suggestions, following end to end, tinting and jumping to a comment, missing or ambiguous quotes, and a linked quote that gains a duplicate.

## Planning Contract

### Key Technical Decisions

- KTD1. **One new file per module, with real ProseMirror, Yjs, and suggestion marks where they run without a DOM.** Stubs stand in only for React, the router, requests, layout, and highlights, and in U3 also for suggestion matching and merging, as existing files do.
- KTD2. **Tests drive public entry points.** They read results from the document, the requests, the published presence, and the returned values, so internal restructuring leaves them passing (R3).

## Implementation Units

### U1. Whole-document replacement

- **Goal:** Protect what a replacement must leave recoverable.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/replace_document.test.mjs`
- **Approach:** Real schema and transactions. The seam catches document results and misses the parser's own rules.
- **Patterns to follow:** `test/frontend/suggestions.test.mjs`
- **Test scenarios:**
  - Content with nothing to show (blank, only hard breaks) is refused and changes nothing.
  - A document holding only an image, a rule, or a code block is not empty.
  - A replacement over the size limit is refused and changes nothing.
  - Undo brings the old document back.
  - In Suggest mode the old text is really gone and no tracked change appears.
  - Tracked deletions in the new source become plain text.
- **Verification:** R2 holds for each test.

### U2. Following a collaborator

- **Goal:** Protect where the reader's window ends up.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/viewport_follow.test.mjs`
- **Approach:** Real awareness and relative positions with a layout described by the test. The seam misses real browser layout.
- **Patterns to follow:** `test/frontend/collab_positions.test.mjs`
- **Test scenarios:**
  - The follower scrolls so the leader's line sits at the leader's height, and an edit above it does not change which line.
  - Extreme remote lines are held to the visible range, and extreme remote offsets are limited rather than scrolling arbitrarily far.
  - A leader who left is reported and moves nothing; one with no viewport moves nothing and is not reported.
  - A wheel or touch stops a queued scroll and later updates.
  - Re-alignment continues while layout shifts, and stops when it never settles.
  - Broadcasting skips unchanged positions, stays quiet offscreen, and withdraws on unbind.
- **Verification:** R2 holds for each test.

### U3. Suggestion review

- **Goal:** Protect accepted text and pending suggestions when the server or the document disagrees.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/use_suggestion_review.test.mjs`
- **Approach:** A one-hook runtime, held requests, and stubbed merging. The seam misses matching, which other tests cover.
- **Patterns to follow:** `test/frontend/use_comments.test.mjs`
- **Test scenarios:**
  - A single accept merges only after the server confirms it.
  - A merge that no longer fits is reopened, and the notice says whether that worked.
  - A suggestion that cannot apply sends no request, and the notice distinguishes ambiguous, missing, and empty.
  - Accept all sends only what applies and merges only what the server granted.
  - One failed merge does not stop the rest; it is reopened and reported.
  - Accepted cards stay hidden until fresh data lands, and return when the request fails.
  - A placeholder without a server row is never sent or counted.
  - Suggestions still show when the editor is missing or torn down.
- **Verification:** R2 holds for each test.

### U4. Comment anchors

- **Goal:** Protect which words a comment points to.
- **Requirements:** R1-R5
- **Dependencies:** None
- **Files:** `test/frontend/use_comment_anchors.test.mjs`
- **Approach:** A one-hook runtime over a real shared document. The seam misses painting.
- **Patterns to follow:** `test/frontend/document_page_hooks.test.mjs`
- **Test scenarios:**
  - Nothing is claimed until the editor is there.
  - Resolved comments are not anchored.
  - A quote that arrives late is found.
  - Edited words orphan the comment even after they are typed back; a new editor looks again.
  - The hovered comment's highlight follows edits and goes when it is resolved.
  - A jump uses the quote's present place and respects reduced motion; resolved comments do not jump.
  - Leaving the page removes every highlight and pending pulse.
- **Verification:** R2 holds for each test.

## Verification Contract

- `node --test test/frontend/<file>.test.mjs` passes for each new file.
- Each file passes through `bin/rails test test/frontend/node_suite_test.rb -n /<file>/`.
- A mutation run over the four modules shows each test failing for at least one mutation of what it covers.

## Definition of Done

- R1-R5 hold, and the diff holds only the new tests and this plan.
- Mutations are reverted and no abandoned helper remains in the diff.
