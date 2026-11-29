---
title: Suggestion Modules - Plan
type: refactor
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Suggestion Modules - Plan

## Goal Capsule

- **Objective:** Someone changing one part of how suggestions work can do it without risking the others, and people reviewing suggestions notice no difference.
- **Means:** Move each responsibility of `app/frontend/editor/suggestions.ts` into a module under `app/frontend/editor/suggestions/` (KTD1).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for uncovered behaviour come first and must pass on the unchanged code.
- **Stop conditions:** Stop if a part cannot move without changing what it does.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

`suggestions.ts` becomes the list of what the feature exports. Text search, structural search, the parse cache, quote matching, judging, applying and the flash each get a module.

### Problem Frame

One 417-line file finds quoted text, matches blocks and lists, caches parses, judges, merges and animates.

### Requirements

- R1. Every exported name, including the `SuggestionApplicability` type, stays importable from `app/frontend/editor/suggestions.ts` with the same signature.
- R2. Matching tries raw text, then whole blocks or list windows, then styled inline text. The first step that is not missing decides, so an ambiguous step ends the search.
- R3. The parse cache keeps 200 entries in insertion order, keyed by scope and text, shared by every editor on the page. A parse that failed stays cached.
- R4. Judging checks the body before the target and returns the same reasons.
- R5. Applying makes the same transaction in every branch: range, marks, metadata, selection, scrolling, size refusal and one dispatch.
- R6. The flash keeps its two highlight names and its 260 ms and 620 ms steps.
- R7. Each moved behaviour that no Node test covers gets one that passes on the unchanged code and fails when the behaviour is mutated. Browser checks are unchanged.

### Scope Boundaries

- Bugs found are reported, not fixed.
- `use_suggestion_review.ts`, where the notices are written, and `agent_cursors.ts` keep their imports.

## Planning Contract

### Key Technical Decisions

- KTD1. **Split by responsibility** (session-settled: user-directed — chosen over one mixed file: it matches the sketch view split). Governs R1 to R6.
- KTD2. **Found bugs stay** (session-settled: user-directed — chosen over fixing them here: the diff must preserve behaviour). Tests do not pin a bug.
- KTD3. **The parse cache has its own module,** because it is the only state here. It stays module-level, so its scope does not change.
- KTD4. **`listReplacementContent` lives with applying.** Judging imports it, since it asks whether applying would have content.
- KTD5. **`suggestions.ts` only re-exports.** Callers keep one path, and each module names its own dependencies.

### Assumptions

- The import hook in `test/frontend/suggestions.test.mjs` names the one file it stubs for. It may be widened to the new directory, and the harness may expose more, with no existing test or assertion changed.

### Existing coverage

- `test/frontend/suggestions.test.mjs` covers merging at an anchor, inline, as a section and across blocks, refused targets, credit and the size limit.
- The webmcp tests cover the tool call and its limits, not this module.
- `script/suggestion_list_replace_check.mjs` covers, in a browser, a partial list, duplicate lists and Accept all.
- Not covered in Node: text ranges, list windows, match order, the cache, judging, the transaction's selection and metadata, and the flash.

## Implementation Units

### U1. Pin the uncovered behaviour

- **Goal:** Tests that would notice a wrong move.
- **Requirements:** R1 to R7, KTD2
- **Dependencies:** none
- **Files:** `test/frontend/suggestions.test.mjs` (new tests, and its harness)
- **Approach:** Use the existing harness: the real parser and schema with a small view, through `suggestions.ts`. A stubbed schema covers the unusable list body, which no Markdown source produces.
- **Execution note:** Characterization first. Run on unchanged code, then mutate each behaviour.
- **Test scenarios:**
  - Text split by marks, repeated text in order, overlapping on and off, text after a hard break, text across two blocks, empty search.
  - An adjacent pair of list items, a whole list, two equal lists, a nested list, quotes with extra whitespace.
  - A raw match is used without parsing, a repeated raw match is not resolved by parsing, a block match comes before styled inline text.
  - One parse per scope and text, none shared between scopes, a thrown parse not retried, and the oldest of 200 entries dropped even when recently used.
  - Judging: applicable, empty, unparseable, ambiguous, missing, empty before missing, unusable list body.
  - Applying: returned range, metadata, selection, scroll and one dispatch for each branch, and the refusals.
  - The flash: names and steps in order, and none when the range has no DOM.
- **Verification:** All pass on the original file and each mutation fails at least one.

### U2. Split the module

- **Goal:** One module for each responsibility.
- **Requirements:** R1 to R6, KTD1, KTD3, KTD4, KTD5
- **Dependencies:** U1
- **Files:** `app/frontend/editor/suggestions.ts`, and under `app/frontend/editor/suggestions/`: `text_ranges.ts`, `structural_ranges.ts`, `parse_cache.ts`, `quote_match.ts`, `applicability.ts`, `apply.ts`, `merge_flash.ts`. Also the comment in `app/models/suggestion.rb` that names where the matcher is.
- **Approach:** Move code unchanged with its comments.
- **Patterns to follow:** `app/frontend/editor/sketch/view_preview.ts` and its siblings.
- **Test scenarios:** Those of U1, unchanged.
- **Verification:** The tests pass unchanged from U1, and mutations of the new modules still fail them.

## Verification Contract

- The Node tests, type checking and lint pass. The mutations in U1 fail on the old and the new code.
- The list replacement browser check passes on an isolated server.
- The caller runs the whole suite.

## Definition of Done

- R1 to R7 hold, no browser check is changed, no existing Node test is changed except its harness, and the PR is open and not merged.
