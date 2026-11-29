---
title: Comments Hook - Plan
type: refactor
date: 2026-11-29
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Comments Hook - Plan

## Goal Capsule

- **Objective:** Someone changing the anchored composer, how a failed comment is recovered, or how a comment is resolved can do it without reading the other two, and people commenting notice no difference.
- **Means:** Split `app/frontend/pages/documents/use_comments.ts` by responsibility (KTD1).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for uncovered behavior come first and pass on the unchanged code.
- **Stop conditions:** Open no PR if the result is not clearer, or if a part cannot move without changing what it does.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

The hook keeps its name, its options and what it returns. It composes three parts and holds only what spans them.

### Problem Frame

One 310-line hook mixes the anchored composer, posting with recovery of a failed comment, and resolving. Its state, refs and callbacks are interleaved, although the three share only a few things (KTD2). Existing tests cover network failures only.

### Requirements

- R1. `useComments`, `Comments` and `FailedComment` stay importable from the same file with the same shape.
- R2. Requests keep their order, URLs, bodies, visit options, optimistic updates and callbacks' return values. Messages stay the same.
- R3. Memoized callbacks keep identity and change on the same inputs as before.
- R4. State updates and effects keep their order, and the generation guard and posting guard act at the same moments.
- R5. Each moved behavior that no test covers gets a test that passes on the unchanged code and fails when the behavior is mutated.

### Scope Boundaries

- Bugs found are reported, not fixed (KTD3).
- No caller, dependency or style change.

## Planning Contract

### Key Technical Decisions

- KTD1. **Three hooks beside the hook:** `use_comment_composer.ts`, `use_comment_posting.ts` and `use_comment_resolution.ts`. The exported hook and its types stay in place (session-settled: user-directed — chosen over changing callers: the caller-facing shape must not move).
- KTD2. **`useComments` holds what spans the parts:** the latest comments, the guard that keeps the composer closed while a comment is posting or failed, the combined notice, and clearing it. The composer comes first, so posting can be given its existing close action.
- KTD3. **Known bugs stay** (session-settled: user-directed — chosen over fixing them here: the diff must preserve behavior). Tests do not pin a bug.
- KTD4. **The lost-connection test moves to its own small module**, since posting and resolving both use it. Its comment moves with it.
- KTD5. **The two callbacks that are new on every render stay so.** Memoizing them would change R3.

### Assumptions

- The import hook in `test/frontend/use_comments.test.mjs` names the one file it stubs for. It may be widened to the new files and resolve their extensionless imports. The test runtime may gain effects and dependency comparison. No existing assertion changes.

## Implementation Units

### U1. Pin the uncovered behavior

- **Goal:** Tests that would notice a wrong move.
- **Requirements:** R2 to R5
- **Dependencies:** none
- **Files:** `test/frontend/use_comments.test.mjs`
- **Approach:** Use the existing one-hook runtime through the public hook. It catches requests, notices, identities and effects, and misses rendering.
- **Execution note:** Characterization first, on the unchanged code. Then mutate each behavior.
- **Test scenarios:**
  - A post carries its exact body and visit options, adds an optimistic comment, clears earlier failure and notice, closes the composer, and is refused while another is posting, when commenting is not allowed, and when blank.
  - A refused, failed (422, 408, 500) or interrupted post keeps the draft with its own message and certainty.
  - An uncertain failure retries only after a check finds no saved copy; a certain one retries at once; neither retries without permission to comment.
  - A check finds a new matching comment by the same author and reports it as saved; an older row, a placeholder, another author, an agent, another body or another anchor does not count.
  - A check ignores its answer after dismissal or a new post, and only one runs at a time.
  - Resolving carries its exact URL, body and options, marks only that comment optimistically, and is refused for placeholders, missing, resolved or already resolving comments, and without permission.
  - A confirmed resolve clears its own error and does not reload; a refused, failed or cancelled one shows the notice and reloads with exact options.
  - The notice prefers an unconfirmed resolve, then a resolve in progress, then posting's own; clearing removes the first and last.
  - The composer binds the selected text, else the clicked paragraph, else the unique match; refuses to open while posting or after a failure; and loses its range for good once the text differs.
  - The draft highlight appears on desktop only, follows edits, and is cleared on close; a mode change closes the composer.
  - Closing and submitting the anchored comment return focus to the editor; cancelling does not.
  - Each callback keeps identity across an unchanged render and changes on exactly its own inputs.
- **Verification:** All pass on the unchanged hook.

### U2. Split the hook

- **Goal:** Each responsibility has one place.
- **Requirements:** R1 to R4
- **Dependencies:** U1
- **Files:** `app/frontend/pages/documents/use_comments.ts`, `app/frontend/pages/documents/use_comment_composer.ts`, `app/frontend/pages/documents/use_comment_posting.ts`, `app/frontend/pages/documents/use_comment_resolution.ts`, `app/frontend/pages/documents/comment_connection.ts`
- **Approach:** Per KTD1 to KTD5. Comments move with the code they explain.
- **Patterns to follow:** `app/frontend/pages/documents/use_suggestion_review.ts` and its parts.
- **Test scenarios:** U1 and the existing tests of the hook and the document page.
- **Verification:** No test line changes between U1 and U2 except the import hook.

## Verification Contract

| Check | Proves |
|---|---|
| `node --test test/frontend/use_comments.test.mjs` on the original and the result | R1 to R5 |
| Mutating each pinned behavior in the result | R5 |
| `node --test test/frontend/document_page_parts.test.mjs` | The page still reads the hook |
| `npm run check` | Types and lint |

## Definition of Done

- Every requirement holds, and no existing assertion has a diff.
- The hook reads as a composition of the three parts.
- No abandoned code is left in the diff.
