---
title: Yjs Persistence Modules - Plan
type: refactor
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Yjs Persistence Modules - Plan

## Goal Capsule

- **Objective:** Someone changing how a document is served to a joining editor can do it without touching the code that stores or deletes edits, and people editing notice no difference.
- **Means:** Move byte decoding and handshake reads out of `app/services/yjs_persistence.rb` (KTD1, KTD2).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. Tests for uncovered behaviour come first and pass on the unchanged code.
- **Stop conditions:** Stop if a part cannot move without changing a query, a lock or a log line.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

`YjsPersistence` keeps its public surface and the locked writes. Decoding and handshake reads get a file each.

### Problem Frame

The 656-line class mixes lib0 byte parsing, handshake reads and locked writes that delete rows. The full and differential handshakes also repeat the same fold, read and heal steps.

### Requirements

- R1. Existing public methods, error classes, constants and return values of `YjsPersistence` stay the same, and `load_ydoc` becoming public (KTD4) is the only addition.
- R2. Locks, lock order, transactions, query order, event names, payload keys and log lines stay the same.
- R3. Write authorization, seed-claim rules, generation checks and every deletion stay where they are, with no edited lines.
- R4. Existing tests are unchanged and pass.
- R5. Moved behaviour that no test covers gets a test that passes on the original code.

### Scope Boundaries

- Bugs found are reported, not fixed.
- No migration, no change to `YjsRecovery`, callers or the frontend.

## Planning Contract

### Key Technical Decisions

- KTD1. **Decoding becomes a `module_function` module that `YjsPersistence` extends.** The seed-claim and snapshot call sites keep their exact text, because the extended methods stay private there (R3).
- KTD2. **`YjsHandshake` owns both reads and one shared fold, read and heal path.** Each kind supplies only its encoders and its `served_from` names. `YjsPersistence.state_b64` and `diff_b64` delegate to it, as `compact!` does to `YjsRecovery`.
- KTD3. **Merge, fold, snapshot and the lock table stay.** `merge_bytes` holds authorization and generation checks, and `perform_fold` deletes rows. Considered and not built: a separate fold class, because it would move deletions for a smaller file only.
- KTD4. **`load_ydoc` stays and joins the methods shared with collaborators.** Tests replace it on `YjsPersistence`, so a copy elsewhere would bypass them. Its visibility is the only change.

## Implementation Units

### U1. Cover what nothing tests

- **Goal:** Pin the moved behaviour before moving it.
- **Requirements:** R5
- **Dependencies:** none
- **Files:** `test/services/yjs_decoding_test.rb`, `test/services/yjs_handshake_test.rb`
- **Approach:** Drive decoding through `YjsPersistence.send` and handshakes through the public methods, so both files run on the original code. This catches results, payload order and queries, and misses true thread races.
- **Test scenarios:**
  - A multi-client state vector with multi-byte ids decodes to the same clocks in any entry order.
  - Truncated and overlong var-uints raise `ArgumentError` with their current messages.
  - A delete set with several clients and ranges decodes, and an update carrying structs is refused.
  - Each `served_from` value emits its payload keys in the current order.
  - The read and the fold paths issue their current statements in order.
  - An oversized state vector is answered with the full state.
  - A delta that yrs refuses is answered with the full state.
  - A handshake healed by another thread before the lock is served without a second heal.
- **Verification:** All pass on the unchanged class, and each fails under a mutation of what it covers.

### U2. Move decoding

- **Goal:** Byte parsing lives in one module.
- **Requirements:** R1, R3
- **Dependencies:** U1
- **Files:** `app/services/yjs_decoding.rb`, `app/services/yjs_persistence.rb`
- **Approach:** Per KTD1.
- **Test scenarios:** U1's decoding scenarios.
- **Verification:** Call sites outside the moved methods have no diff.

### U3. Move handshake reads

- **Goal:** Both handshakes share one read and heal path.
- **Requirements:** R1, R2
- **Dependencies:** U2
- **Files:** `app/services/yjs_handshake.rb`, `app/services/yjs_persistence.rb`
- **Approach:** Per KTD2 and KTD4. The fold path sets `served_from` before `blob_bytes`, and the read path sets them the other way round.
- **Test scenarios:** U1's handshake scenarios and the existing `state_b64` and `diff_b64` tests.
- **Verification:** A statement and event trace of the same scenarios matches the original.

## Verification Contract

| Check | Proves |
|---|---|
| `bin/rails test test/services/yjs_decoding_test.rb test/services/yjs_handshake_test.rb` on the original and on the result | R5 |
| `bin/rails test` on every existing test file that names Yjs persistence, `test/channels`, and the document tests in `test/integration`, `test/models` and `test/tasks` | R1 to R4 |
| `bin/rubocop` on changed files | Style |
| One mutation per moved behaviour, each restored | R5 |

## Definition of Done

- Every requirement holds, and existing test files have no diff.
- The kept methods of `YjsPersistence` have no changed lines besides the visibility in KTD4.
- No abandoned code or mutation is left in the diff.
