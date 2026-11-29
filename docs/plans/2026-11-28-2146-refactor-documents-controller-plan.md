---
title: Documents Controller Presentation - Plan
type: refactor
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Documents Controller Presentation - Plan

## Goal Capsule

- **Objective:** Someone changing what a document page shows can do it without scrolling past who may claim, write or delete, and nobody using the pages notices a difference.
- **Means:** Move value building out of `app/controllers/documents_controller.rb` (KTD2 to KTD4).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for unpinned output come first and pass on the unchanged code.
- **Stop conditions:** Leave a part where it is if moving it would move or edit a line that R1 protects.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

The controller keeps every decision about access and the list of props each page receives. The values behind the document prop, the social cards and the home greeting get their own place.

### Problem Frame

The 722-line controller is the most often changed server file. Access checks, cookie reads and deletions sit between markup building, Base64 encoding and social copy.

### Requirements

- R1. Every callback, ownership, write or comment check, guest or rate limit, session, cookie and deletion line, and every line that decides or makes a claim, stays in the controller, unedited and in the same order. Lines that only output an already decided seed grant and claim, and the embedded-state size cap, may move.
- R2. Status, headers, bodies, prop keys, key order and lazy or optional props stay the same.
- R3. Statements, their order and count, log lines and event names stay the same.
- R4. Existing tests are unchanged and pass.
- R5. Moved output that no test pins gets a test that passes on the original code.

### Scope Boundaries

- Bugs found are reported, not fixed.
- No migration, dependency or frontend change.

## Planning Contract

### Key Technical Decisions

- KTD1. **The controller keeps access and the prop lists** (session-settled: user-directed — chosen over moving access checks with their callers: the lines that decide access must not move). Collaborators receive plain values and the controller keeps each proc, because procs given to the renderer run with the controller as `self`. `HomeDocuments` already works this way.
- KTD2. **`DocumentPage` builds the document as one page view shows it.** It takes the document and the two preview options, and owns the document prop, the preview fallback, the source text and the embedded editor state. The seed grant and claim arrive as arguments. `DocumentsController::MAX_EMBEDDED_STATE_BYTES` stays as an alias because a test reads it.
- KTD3. **The social cards become a controller concern.** They need the request's URL helpers, so a concern keeps their text unchanged. Considered and not built: a presenter with a view context, which adds an object to carry the same two hashes.
- KTD4. **`HomeDocuments` answers the date label and the part of day.** It already holds the viewer's clock and labels its rows from it. The cookie read that picks the zone stays.
- KTD5. **The rest stays.** `ui_prefs` is cookie reads. The request and user-agent predicates gate claims. `compound_writing_props` holds an account gate and a first-visit write. Snapshot handling is the write path.
- KTD6. **A recorder outside the repository compares old and new** (session-settled: user-directed — chosen over existing tests only: a refactor needs the same output shown, not assumed).

## Implementation Units

### U1. Pin what nothing tests

- **Goal:** Fix the moved output before moving it.
- **Requirements:** R5
- **Dependencies:** none
- **Files:** `test/integration/document_page_props_test.rb`
- **Approach:** Drive the pages by request, so the file runs on both versions. This catches keys, order and values, and misses internal structure.
- **Test scenarios:**
  - A document page sends its props, and the document prop its keys, in the current order.
  - The part of day changes at 05:00, 12:00 and 18:00.
- **Verification:** All pass on the unchanged controller.

### U2. Extract the document page

- **Goal:** Building the document prop has its own class.
- **Requirements:** R1, R2, R3
- **Dependencies:** U1
- **Files:** `app/services/document_page.rb`, `app/controllers/documents_controller.rb`
- **Approach:** Per KTD1 and KTD2. The preview renders before the state is encoded, and the whole prop stays inside its proc.
- **Test scenarios:** U1 and the existing seed-claim, page-cost and deep-nesting tests.
- **Verification:** The recorder shows no difference.

### U3. Extract the social cards and the home greeting

- **Goal:** Presentation copy and date wording leave the controller.
- **Requirements:** R1, R2
- **Dependencies:** U1
- **Files:** `app/controllers/concerns/open_graph_cards.rb`, `app/services/home_documents.rb`, `app/controllers/documents_controller.rb`
- **Approach:** Per KTD3 and KTD4.
- **Test scenarios:** U1 and the existing open-graph and index tests.
- **Verification:** The recorder shows no difference.

## Verification Contract

| Check | Proves |
|---|---|
| Recorder over both versions: status, headers, body, SQL, logs | R2, R3 |
| `bin/rails test` on the new file, original and result | R5 |
| `bin/rails test` on the document, index, snapshot, ownership, webmcp, cost and log tests in `test/integration` | R1 to R4 |
| `bin/rails zeitwerk:check`, `bin/rubocop`, `bin/brakeman` | Loading, style, scan |

## Definition of Done

- Every requirement holds, and existing test files have no diff.
- No line R1 protects has a diff.
- No abandoned code is left in the diff.
