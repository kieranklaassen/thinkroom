---
title: Suggestion Review Hook - Plan
type: refactor
date: 2026-11-29
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Suggestion Review Hook - Plan

## Goal Capsule

- **Objective:** Someone changing how one suggestion is resolved, how Accept all recovers, or what a card shows can do it without reading the other two, and reviewers notice no difference.
- **Means:** Split `app/frontend/pages/documents/use_suggestion_review.ts` by responsibility (KTD1).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for uncovered behavior come first and pass on the unchanged code.
- **Stop conditions:** Open no PR if the result is not clearer, or if a part cannot move without changing what it does.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

The hook keeps its name, its options and what it returns. It holds the notice, composes three parts, and builds the item list.

### Problem Frame

One 401-line hook mixes resolving single suggestions, bulk accept with reopen recovery, and building card view models. Single accept also wraps its request in a promise for a bulk loop that no longer exists.

### Requirements

- R1. `useSuggestionReview` and the `SuggestionReview` type stay importable from the same file with the same shape.
- R2. Requests keep their order, URLs, bodies and visit options. Optimistic clearing, notices and console warnings stay the same. The one exception is the single accept's `onFinish` (KTD3).
- R3. `items` and `acceptAllSuggestions` change identity on the same renders as before.
- R4. An error thrown while a single accept starts stays a rejected promise, never a throw into the click handler.
- R5. Each moved behavior that no test covers gets one that passes on the unchanged code and fails when the behavior is mutated.

### Scope Boundaries

- Bugs found are reported, not fixed (KTD2).
- No caller, dependency or style change.

## Planning Contract

### Key Technical Decisions

- KTD1. **Three parts beside the hook:** resolving one suggestion (server row or tracked edit), Accept all, and pure view-model builders. Each notice lives with the flow that raises it.
- KTD2. **Known bugs stay** (session-settled: user-directed — chosen over fixing them here: the diff must preserve behavior). These are an accept lost when the editor goes away or the merge throws, and an unreadable Accept all reply. Tests do not pin a bug.
- KTD3. **The unused promise goes.** Nothing awaits a single accept, so its `onFinish` only resolved a discarded promise. An async function keeps R4.
- KTD4. **Reopening is a plain function** shared by both flows. The identity name is already a dependency of every callback that uses it, so R3 holds.
- KTD5. **Visible suggestions stay an unmemoized filter** while Accept all runs, because memoizing it would change R3.

### Assumptions

- The import hook in `test/frontend/use_suggestion_review.test.mjs` names the one file it stubs for. It may be widened to the new files and may resolve their extensionless imports. Two lines that call `onFinish` may tolerate its absence. No assertion changes.

## Implementation Units

### U1. Pin the uncovered behavior

- **Goal:** Tests that would notice a wrong move.
- **Requirements:** R2 to R5
- **Dependencies:** none
- **Files:** `test/frontend/use_suggestion_review.test.mjs`
- **Approach:** Use the existing one-hook runtime through the public hook. It catches requests, notices and identities, and misses rendering. The two `onFinish` calls tolerate its absence from this unit on.
- **Execution note:** Characterization first, on the unchanged code. Then mutate each behavior.
- **Test scenarios:**
  - Visit options and bodies of accept and reject are exact, apart from `onFinish`, and so are the reload options after a single reopen and after Accept all.
  - Every field of a machine row, a human row, a row without intent, and a tracked edit, with and without an author, is exact.
  - A merged range flashes after a single accept, after Accept all, and after an accepted pure insertion with its range clamped to the document. Deletions, mixed edits, rejections and edits that did nothing do not flash.
  - A tracked edit resolved after the editor is gone, or while it throws, does nothing.
  - `items` and `acceptAllSuggestions` keep identity across an unchanged render, and each change on exactly its own inputs. `items` is new on every render while Accept all runs.
  - Accept all sees suggestions that arrived after its callback was made, and clears the earlier notice when it starts.
  - Skipped and returned counts appear together, with plural wording.
  - A single accept that throws while starting does not throw out of the card's accept; it surfaces as an unhandled rejection.
  - Warnings for a refused or failed reopen, a failed merge, and a refused or failed Accept all carry the same arguments.
- **Verification:** All pass on the unchanged hook.

### U2. Split the hook

- **Goal:** Each responsibility has one place.
- **Requirements:** R1 to R4
- **Dependencies:** U1
- **Files:** `app/frontend/pages/documents/use_suggestion_review.ts`, `app/frontend/pages/documents/use_suggestion_resolution.ts`, `app/frontend/pages/documents/use_accept_all_suggestions.ts`, `app/frontend/pages/documents/suggestion_review_items.ts`
- **Approach:** Per KTD1 to KTD5. Comments move with the code they explain.
- **Patterns to follow:** The other hooks in `app/frontend/pages/documents`.
- **Test scenarios:** U1 and the existing tests of the hook and the document page.
- **Verification:** No test line changes between U1 and U2 except the import hook.

## Verification Contract

| Check | Proves |
|---|---|
| `node --test test/frontend/use_suggestion_review.test.mjs` on the original and the result | R1 to R5 |
| Mutating each pinned behavior in the result | R5 |
| `node --test test/frontend/*.test.mjs` | Nothing else moved |
| `npm run check` | Types and lint |

## Definition of Done

- Every requirement holds, and no existing assertion has a diff.
- The hook reads as a composition of the three parts.
- No abandoned code is left in the diff.
