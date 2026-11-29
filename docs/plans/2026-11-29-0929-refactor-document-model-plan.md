---
title: Document Model - Plan
type: refactor
date: 2026-11-29
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Document Model - Plan

## Goal Capsule

- **Objective:** Someone changing how a document reads, who seeds it, how its authorship adds up, or what tags it allows can do so without reading the code that decides who may open, claim or overwrite it. Nothing a person or agent sees changes.
- **Means:** Move four self-contained parts out of `app/models/document.rb` (KTD1, KTD2).
- **Authority:** R-IDs win over KTDs, and KTDs win over units.
- **Execution profile:** One PR. The moves are verbatim.
- **Stop conditions:** Open no PR if the result is not easier to follow, or if R2 cannot be met.
- **Finishing:** The caller simplifies, reviews and opens the PR.

## Product Contract

### Summary

The model keeps its columns, associations, validations, access rules and live replacement. Rendering, seed claims, the provenance summary and tag rules each get a file.

### Problem Frame

One 513-line class holds access rules between rendering code and seed claims. Private helpers for tags and authorship sit hundreds of lines from the constants and methods that use them.

### Requirements

- R1. Every method, its parameters and visibility, every constant reachable as `Document::NAME`, and every error class stay. Callbacks and validations run in the same order.
- R2. SQL, locking, broadcasts, results and raised errors are the same.
- R3. Access and ownership checks, link access and editing lock methods, `claim!`, `ownership_props` and `replace_content!` have no diff.
- R4. Comments that explain why move with their code.
- R5. Existing tests are unchanged and pass.

### Scope Boundaries

- Bugs found are reported, not fixed.
- No migration, dependency or frontend change.
- No access module, and no change to callers of the model.

## Planning Contract

### Key Technical Decisions

- KTD1. **Four plain modules included in the model.** `Document::Rendering` (plain text, preview, format check, display title, Markdown export), `Document::SeedClaims` (timeout, token pattern, claim, token), `Document::ProvenanceSummary` (both summary methods) and `Document::Tags` (limits, normalizing, bounds). They call each other's public methods and share no state: the rendering memo is read only in `Document::Rendering`. Modules rather than objects keep every public name on the model without delegators. Constants inside an included module stay reachable through the model.
- KTD2. **Declarations stay in the model** (session-settled: user-directed — chosen over declaring them in each module: callback order must not change). `before_validation` and `validate` lines are not moved.
- KTD3. **Access code and `replace_content!` stay where they are** (session-settled: user-directed — chosen over an access module: code that guards or overwrites documents must be reviewable as unchanged).
- KTD4. **`seed_stage?`, `live_crdt?` and the content accessors stay.** They decide which content is current, and `replace_content!`, seeding and persistence all rest on them. `normalize_display_name` and `normalize_owner_name` stay beside `claim!`.
- KTD5. **Move, do not tidy** (session-settled: user-directed — chosen over improving code while moving it: a verbatim move can be checked line by line).

## Implementation Units

### U1. Move the four parts

- **Goal:** Each part has its own file and the model includes them.
- **Requirements:** R1, R2, R3, R4, R5 (KTD1 to KTD5)
- **Dependencies:** none
- **Files:** `app/models/document.rb`, `app/models/document/rendering.rb`, `app/models/document/seed_claims.rb`, `app/models/document/provenance_summary.rb`, `app/models/document/tags.rb`, `test/models/document_test.rb` (run only)
- **Approach:** Cut each method with its comments into its module. Private methods stay private. Include the modules at the top of the class.
- **Patterns to follow:** `app/services/yjs_decoding.rb` and `app/services/document_preview_html.rb` with its parts.
- **Test scenarios:** Test expectation: none -- a verbatim move. `test/models/document_test.rb` covers tags, provenance, Markdown export, titles and the claim token. `test/integration/document_seed_claim_test.rb` covers claims and takeover. `test/integration/deep_nesting_test.rb` and `test/integration/agent_api_cost_test.rb` cover the format check and the parsed-source memo.
- **Verification:** Every line removed from the model appears in a module, apart from indentation. A comparison of both versions finds the same instance methods with the same visibility and parameters, the same resolved constants, and the same callbacks in the same order.

## Verification Contract

| Check | Proves |
|---|---|
| Moved-line comparison and method bodies compared on both versions | R2, R3, R4 |
| Public surface, constants and callback order compared on both versions | R1 |
| `bin/rails test` on the model, seed claim, snapshot, agent API, cost, page, nesting, persistence and channel tests | R2, R5 |
| `bin/rails zeitwerk:check`, `bin/rubocop`, `bin/brakeman` | Loading, style, scan |

## Definition of Done

- Every requirement holds, and no existing test line has a diff.
- `app/models/document.rb` has removals plus the include line only.
- No abandoned code is left in the diff.
