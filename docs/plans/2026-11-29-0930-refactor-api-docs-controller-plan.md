---
title: API Docs Controller Sources - Plan
type: refactor
date: 2026-11-29
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# API Docs Controller Sources - Plan

## Goal Capsule

- **Objective:** Someone checking who may update a document, or which error a request gets, can follow the update action from top to bottom, and API callers notice no difference.
- **Means:** Move targeted replacement and source normalization out of `app/controllers/api/docs_controller.rb` (KTD2, KTD3).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for the order of errors come first and pass on the unchanged controller.
- **Stop conditions:** Leave a part where it is if moving it would move or edit a line that R1 protects.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

The controller keeps access, parameters, responses and the order of both. How a target is matched and how a submitted source is normalized get their own place.

### Problem Frame

The update action and its private methods mix ownership gates and JSON bodies with string matching and source parsing. The normalization step returns four positional values, and two of them travel through locals the action sets to nil first.

### Requirements

- R1. Every authorization decision stays in the controller, textually unedited and in the same order: the rate limits, `updatable_in_place?`, `owner_via_cli_token?`, `live_owner_replacement`, the conflict return, and `reject_oversized_content`.
- R2. JSON bodies, their key order, status codes and the order in which errors win stay the same.
- R3. SQL, writes, activity and broadcasts stay the same, in the same order.
- R4. Existing tests are unchanged and pass.
- R5. The order of update errors has a test that passes on the original code.
- R6. Comments that explain why stay with the code they explain.

### Scope Boundaries

- Bugs found are reported, not fixed.
- `app/models/document.rb` is not touched.
- No migration, dependency or frontend change.

## Planning Contract

### Key Technical Decisions

- KTD1. **The controller keeps access and the HTTP exchange** (session-settled: user-directed — chosen over moving checks with their callers: the lines that decide access must not move). Parameter-shape checks and every rendered error stay there.
- KTD2. **`TargetedReplacement` answers with a source or an error** (session-settled: user-directed — chosen over a controller method that renders and returns nil: matching text is not part of the HTTP exchange). It takes plain strings, and its error is a symbol, because the missing-target body needs the request's URL. The controller turns each symbol into its body.
- KTD3. **`SubmittedSource` holds the normalized source and its signal** (session-settled: user-directed — chosen over a four-value array: create and update both read it). It is a `Data` with `content`, `normalized`, `warning` and `parsed`, like `MarkdownSketchAudit::Result`.
- KTD4. **The immutable-format check becomes a private `reject_format_change`,** beside the other `reject_*` guards, called from the same position.
- KTD5. **The two write paths stay in the action.** They branch on `live_owner_replacement`, which R1 protects, and the order of their writes is easiest to check in one place. Considered and not built: a write object, which would need the ownership outcome, the document and the caller's identity.

## Implementation Units

### U1. Pin the order of update errors

- **Goal:** Fix which error wins before moving the code that produces it.
- **Requirements:** R2, R5
- **Dependencies:** none
- **Files:** `test/integration/api_docs_update_errors_test.rb`
- **Approach:** Drive the endpoint with requests that break two rules at once, so the file runs on both versions.
- **Test scenarios:**
  - A malformed targeted replacement wins over a conflict; the existing tests already cover this and are not repeated.
  - A conflict wins over a changed format.
  - A changed format wins over a missing target and over oversized content, and returns `error` and `content_format`.
  - A missing target sent with a new title leaves the title, the content and the activity feed alone.
  - A missing, ambiguous and emptying target each return exactly their keys: the missing one adds `next_action` and `read_state`, the others return `error` alone.
- **Verification:** All pass on the unchanged controller.

### U2. Extract targeted replacement

- **Goal:** Matching one verbatim target has its own class.
- **Requirements:** R1, R2, R6
- **Dependencies:** U1
- **Files:** `app/services/targeted_replacement.rb`, `app/controllers/api/docs_controller.rb`
- **Approach:** Per KTD2. Missing is decided before ambiguous, and ambiguous before empty.
- **Test scenarios:** U1 and the existing targeted replacement tests in `test/integration/agent_api_test.rb`.
- **Verification:** Both test files pass.

### U3. Extract the submitted source

- **Goal:** Create and update read one named value.
- **Requirements:** R1, R2, R3, R6
- **Dependencies:** U1
- **Files:** `app/services/submitted_source.rb`, `app/controllers/api/docs_controller.rb`
- **Approach:** Per KTD3. The source is still parsed once and handed to the document.
- **Test scenarios:** The existing create, update, sketch, deep-nesting and query-cost tests.
- **Verification:** Those tests pass.

## Verification Contract

| Check | Proves |
|---|---|
| `bin/rails test` on the new file, original and result | R5 |
| `bin/rails test` on the API, deep-nesting, rate-limit, ownership, CLI, cost and log tests in `test/integration` | R1 to R4 |
| `bin/rails zeitwerk:check`, `bin/rubocop`, `bin/brakeman` | Loading, style, scan |
| Diff reading of the lines R1 names | R1 |

## Definition of Done

- Every requirement holds, and existing test files have no diff.
- No line R1 protects has a diff.
- No abandoned code is left in the diff.
