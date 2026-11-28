require "test_helper"

class SuggestionFlowTest < ActionDispatch::IntegrationTest
  include ActionCable::TestHelper

  setup do
    @document = Document.create!(title: "Doc")
    @suggestion = @document.suggestions.create!(
      author_name: "Gemini", author_kind: "ai", body: "New paragraph."
    )
  end

  test "accepting a pending suggestion marks it accepted and logs activity" do
    assert_difference -> { @document.activities.count }, 1 do
      patch accept_suggestion_path(@suggestion), params: { by: "Quiet Falcon" }
    end

    assert_redirected_to document_page_path(@document.slug)
    assert_equal "accepted", @suggestion.reload.status
    assert_equal "Quiet Falcon", @suggestion.resolved_by
    assert_equal "accepted_suggestion", @document.activities.last.action
  end

  test "accepting client can reopen its suggestion after a failed merge" do
    @suggestion.accept!(by: "Quiet Falcon")

    assert_difference -> { @document.activities.count }, 1 do
      patch reopen_suggestion_path(@suggestion),
            params: { by: "Quiet Falcon" },
            as: :json
    end

    assert_response :success
    assert_equal "pending", @suggestion.reload.status
    assert_nil @suggestion.resolved_by
    assert_equal "reopened_suggestion", @document.activities.last.action
  end

  test "a different resolver cannot reopen an accepted suggestion" do
    @suggestion.accept!(by: "First Window")

    patch reopen_suggestion_path(@suggestion),
          params: { by: "Second Window" },
          as: :json

    assert_response :conflict
    assert_equal "accepted", @suggestion.reload.status
    assert_equal "First Window", @suggestion.resolved_by
  end

  test "accept broadcasts a suggestions event to connected editors" do
    assert_broadcasts(DocumentMetaChannel.broadcasting_for(@document), 2) do
      # one :activities event from Activity.log!, one :suggestions event
      patch accept_suggestion_path(@suggestion)
    end
  end

  test "rejecting a pending suggestion discards it from the pending list" do
    patch reject_suggestion_path(@suggestion)
    assert_equal "rejected", @suggestion.reload.status
    assert_empty @document.suggestions.pending
  end

  test "locked non-owner cannot create or review suggestions" do
    @document.update!(
      owner_token: "someone-else",
      owner_name: "Owner",
      link_access: "view"
    )

    assert_no_difference -> { @document.suggestions.count } do
      post document_suggestions_path(@document.slug), params: {
        author_name: "Reader", body: "Forbidden"
      }
    end
    assert_response :redirect

    patch accept_suggestion_path(@suggestion), params: { by: "Reader" }, as: :json
    assert_response :locked
    assert_equal "pending", @suggestion.reload.status

    patch reject_suggestion_path(@suggestion), params: { by: "Reader" }, as: :json
    assert_response :locked
    assert_equal "pending", @suggestion.reload.status

    patch accept_all_document_suggestions_path(@document.slug),
          params: { by: "Reader" }, as: :json
    assert_response :locked
    assert_equal "pending", @suggestion.reload.status
  end

  test "locked owner keeps browser contribution access" do
    post claim_document_path(@document.slug), params: { name: "Owner" }
    patch document_editing_lock_path(@document.slug), params: { locked: true }

    assert_difference -> { @document.suggestions.count }, 1 do
      post document_suggestions_path(@document.slug), params: {
        author_name: "Owner", body: "Allowed"
      }
    end
    assert_response :see_other
  end

  test "resolving an already-resolved suggestion reports an error" do
    @suggestion.reject!
    patch accept_suggestion_path(@suggestion)
    assert_response :redirect
    assert_equal "rejected", @suggestion.reload.status
    # The errors bag must actually survive to the follow-up render — staging
    # is silently discarded by the middleware when the redirect is 303.
    assert_equal "is no longer pending", session[:inertia_errors][:suggestion]
  end

  test "rejecting an already-accepted suggestion keeps the acceptance and logs nothing" do
    @suggestion.accept!(by: "Quiet Falcon")

    assert_no_difference -> { @document.activities.count } do
      patch reject_suggestion_path(@suggestion), params: { by: "Late Heron" }
    end

    assert_response :redirect
    assert_equal "is no longer pending", session[:inertia_errors][:suggestion]
    assert_equal %w[accepted Quiet\ Falcon], @suggestion.reload.values_at(:status, :resolved_by)
  end

  test "accepting a suggestion that is gone redirects back with an error instead of 404ing" do
    @suggestion.destroy!

    patch accept_suggestion_path(@suggestion), params: { by: "Quiet Falcon" }

    assert_redirected_to root_path
    assert_equal "is no longer available", session[:inertia_errors][:suggestion]
  end

  test "reopening a suggestion that is gone answers the editor with JSON" do
    @suggestion.destroy!

    patch reopen_suggestion_path(@suggestion), params: { by: "Quiet Falcon" }, as: :json

    assert_response :not_found
    assert_equal "Suggestion is no longer available.", response.parsed_body["error"]
  end

  test "document show exposes pending suggestions as props" do
    get document_page_path(@document.slug), headers: { "User-Agent" => "Mozilla/5.0" }
    assert_response :success
    assert_inertia_component "documents/show"
    assert_inertia_props do |props|
      props[:suggestions].any? { |s| s[:body] == "New paragraph." }
    end
  end

  # --- U4: browser-facing suggest-a-change (Suggest mode) ---

  test "browser POST creates a pending human suggestion with activity and broadcast" do
    assert_difference -> { @document.suggestions.pending.count }, 1 do
      assert_broadcasts(DocumentMetaChannel.broadcasting_for(@document), 2) do
        # one :activities event from Activity.log!, one :suggestions event
        post document_suggestions_path(@document.slug), params: {
          author_name: "Quiet Falcon",
          body: "Tighter phrasing.",
          anchor_text: "Original sentence.",
          replaces: "Original sentence.",
          intent: "tighten"
        }
      end
    end

    assert_response :see_other
    suggestion = @document.suggestions.pending.last
    assert_equal "human", suggestion.author_kind
    assert_equal "Quiet Falcon", suggestion.author_name
    assert_equal "Tighter phrasing.", suggestion.body
    assert_equal "suggested", @document.activities.last.action
  end

  test "browser POST ignores a client-posted author_kind — always human" do
    post document_suggestions_path(@document.slug), params: {
      author_name: "Sneaky", author_kind: "agent", body: "text"
    }
    assert_equal "human", @document.suggestions.last.author_kind
  end

  test "session display name wins over a client-posted author name" do
    post identity_path, params: { name: "Session Name" }

    post document_suggestions_path(@document.slug), params: {
      author_name: "Posted Name", body: "text"
    }
    assert_equal "Session Name", @document.suggestions.last.author_name
  end

  test "missing author name falls back to Anonymous" do
    post document_suggestions_path(@document.slug), params: { body: "text" }
    assert_equal "Anonymous", @document.suggestions.last.author_name
  end

  test "oversized body is rejected with a validation error and no record" do
    assert_no_difference -> { @document.suggestions.count } do
      post document_suggestions_path(@document.slug), params: {
        body: "a" * (Suggestion::MAX_BODY_BYTES + 1)
      }
    end
    # 302, not 303: error-bag redirects carry no explicit status so the
    # InertiaRails middleware preserves the staged errors (it only keeps
    # them across 301/302 and upgrades Inertia non-GET redirects itself).
    assert_response :redirect
    assert_includes session[:inertia_errors][:suggestion], "Body is too long"
  end

  test "oversized replaces and anchor_text are rejected" do
    assert_no_difference -> { @document.suggestions.count } do
      post document_suggestions_path(@document.slug), params: {
        body: "ok", replaces: "a" * (Suggestion::MAX_BODY_BYTES + 1)
      }
      post document_suggestions_path(@document.slug), params: {
        body: "ok", anchor_text: "a" * (Suggestion::MAX_ANCHOR_BYTES + 1)
      }
    end
  end

  test "oversized intent is rejected" do
    assert_no_difference -> { @document.suggestions.count } do
      post document_suggestions_path(@document.slug), params: {
        body: "ok", intent: "a" * (Suggestion::MAX_INTENT_BYTES + 1)
      }
    end
  end

  test "empty body is rejected" do
    assert_no_difference -> { @document.suggestions.count } do
      post document_suggestions_path(@document.slug), params: { body: "" }
    end
    assert_response :redirect
  end

  test "browser POST to an unknown doc redirects home without a 500" do
    post document_suggestions_path("gone-doc"), params: { body: "text" }
    assert_redirected_to root_path
  end

  test "a human-authored suggestion flows through the same accept machinery" do
    suggestion = Suggestion.propose!(
      document: @document, author_name: "Quiet Falcon", author_kind: "human",
      body: "Better wording.", replaces: "Old wording."
    )

    patch accept_suggestion_path(suggestion), params: { by: "Reviewer" }
    assert_equal "accepted", suggestion.reload.status
    assert_includes @document.activities.last.detail, "Quiet Falcon"
  end

  # --- Bulk accept (Accept all) ---

  test "accept_all transitions every pending suggestion and returns winners in id order" do
    second = @document.suggestions.create!(author_name: "Scout", author_kind: "agent", body: "b")
    third = @document.suggestions.create!(author_name: "Scout", author_kind: "agent", body: "c")

    assert_difference -> { @document.activities.count }, 1 do
      patch accept_all_document_suggestions_path(@document.slug),
            params: { by: "Quiet Falcon" }, as: :json
    end

    assert_response :success
    accepted = response.parsed_body["accepted"]
    assert_equal [ @suggestion.id, second.id, third.id ], accepted.map { |s| s["id"] }
    assert_equal %w[accepted accepted accepted],
                 [ @suggestion, second, third ].map { |s| s.reload.status }
    assert_equal "Quiet Falcon", @suggestion.reload.resolved_by
    assert_equal "Quiet Falcon", @document.activities.last.actor_name
    assert_includes @document.activities.last.detail, "3 suggestions"
  end

  test "accept_all without a name uses one fallback for resolver and actor alike" do
    patch accept_all_document_suggestions_path(@document.slug), as: :json

    assert_equal "Someone", @suggestion.reload.resolved_by
    assert_equal "Someone", @document.activities.last.actor_name
  end

  test "transition! is compare-and-set: a stale in-memory record cannot double-accept" do
    fresh = Suggestion.find(@suggestion.id)
    stale = Suggestion.find(@suggestion.id)

    fresh.accept!(by: "First Window")
    # The stale copy still believes it is pending — the DB must be the arbiter,
    # or both windows would merge the same body into the shared document.
    assert_raises(ActiveRecord::RecordInvalid) { stale.accept!(by: "Second Window") }

    assert_equal "First Window", @suggestion.reload.resolved_by
    assert_equal "accepted", @suggestion.status
  end

  test "accept_all excludes suggestions already resolved before the call" do
    second = @document.suggestions.create!(author_name: "Scout", author_kind: "agent", body: "b")
    @suggestion.accept!(by: "Earlier Window")

    patch accept_all_document_suggestions_path(@document.slug), as: :json

    accepted = response.parsed_body["accepted"]
    assert_equal [ second.id ], accepted.map { |s| s["id"] }
    assert_equal "Earlier Window", @suggestion.reload.resolved_by
  end

  test "accept_all with ids transitions only the selected pending suggestions" do
    second = @document.suggestions.create!(author_name: "Scout", author_kind: "agent", body: "b")
    third = @document.suggestions.create!(author_name: "Scout", author_kind: "agent", body: "c")
    other_document = Document.create!(title: "Other")
    foreign = other_document.suggestions.create!(author_name: "Scout", author_kind: "agent", body: "d")

    patch accept_all_document_suggestions_path(@document.slug),
          params: { by: "Quiet Falcon", ids: [ second.id, third.id, foreign.id ] }, as: :json

    assert_response :success
    assert_equal [ second.id, third.id ], response.parsed_body["accepted"].map { |row| row["id"] }
    assert_equal "pending", @suggestion.reload.status
    assert_equal %w[accepted accepted], [ second, third ].map { |row| row.reload.status }
    assert_equal "pending", foreign.reload.status
    assert_includes @document.activities.last.detail, "2 suggestions"
  end

  test "accept_all with an explicit empty id list accepts nothing" do
    assert_no_difference -> { @document.activities.count } do
      patch accept_all_document_suggestions_path(@document.slug),
            params: { ids: [] }, as: :json
    end

    assert_response :success
    assert_empty response.parsed_body["accepted"]
    assert_equal "pending", @suggestion.reload.status
  end

  test "accept_all with nothing pending returns an empty list and logs no activity" do
    @suggestion.reject!

    assert_no_difference -> { @document.activities.count } do
      patch accept_all_document_suggestions_path(@document.slug), as: :json
    end

    assert_response :success
    assert_empty response.parsed_body["accepted"]
  end

  test "accept_all broadcasts one suggestions event for the whole batch" do
    @document.suggestions.create!(author_name: "Scout", author_kind: "agent", body: "b")

    # one :activities event from Activity.log!, one :suggestions event —
    # regardless of how many suggestions transitioned
    assert_broadcasts(DocumentMetaChannel.broadcasting_for(@document), 2) do
      patch accept_all_document_suggestions_path(@document.slug), as: :json
    end
  end

  test "accept_all on an unknown doc returns a JSON 404, not an HTML error page" do
    patch accept_all_document_suggestions_path("gone-doc"), as: :json
    assert_response :not_found
    assert_includes response.content_type, "application/json"
    assert_equal "No document with that slug.", response.parsed_body["error"]
  end
end
