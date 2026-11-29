require "test_helper"

class SnapshotTest < ActionDispatch::IntegrationTest
  include ActionCable::TestHelper

  PNG = Base64.decode64(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  ).freeze

  setup do
    @document = Document.create!(title: "Snap", content_markdown: "original")
  end

  test "snapshot with agent_name logs an agent updated_document activity" do
    ydoc = Y::Doc.new
    ydoc.get_text("t") << "agent text"
    state_vector = Base64.strict_encode64(ydoc.encode_state_vector)

    assert_difference -> { @document.activities.count }, 1 do
      post document_snapshot_path(@document.slug), params: {
        content: "# Rewritten\n\nagent text", spans: [], state_vector:, agent_name: "  Scout  "
      }, as: :json
    end
    assert_response :success
    assert_equal 0, response.parsed_body["auto_rejected_suggestions"]
    activity = @document.activities.order(:created_at).last
    assert_equal %w[Scout agent updated_document], [ activity.actor_name, activity.actor_kind, activity.action ]
    assert_equal "Rewritten", activity.detail
  end

  test "agent snapshot auto-rejects pending suggestions whose target text vanished" do
    stale = @document.suggestions.create!(author_name: "Gemini", author_kind: "ai", body: "x", replaces: "original")
    kept = @document.suggestions.create!(author_name: "Gemini", author_kind: "ai", body: "y", replaces: "agent text")
    ydoc = Y::Doc.new
    ydoc.get_text("t") << "agent text"
    state_vector = Base64.strict_encode64(ydoc.encode_state_vector)

    post document_snapshot_path(@document.slug), params: {
      content: "agent text", spans: [], state_vector:, agent_name: "Scout"
    }, as: :json
    assert_response :success
    assert_equal 1, response.parsed_body["auto_rejected_suggestions"]
    assert_equal "rejected", stale.reload.status
    assert_equal "pending", kept.reload.status
  end

  test "snapshot without agent_name logs no activity" do
    ydoc = Y::Doc.new
    ydoc.get_text("t") << "human text"
    state_vector = Base64.strict_encode64(ydoc.encode_state_vector)

    assert_no_difference -> { @document.activities.count } do
      post document_snapshot_path(@document.slug), params: { content: "human text", spans: [], state_vector:, agent_name: "   " }, as: :json
    end
    assert_response :success
    assert_nil response.parsed_body["auto_rejected_suggestions"]
  end

  test "locked non-owner cannot persist a snapshot or sync update" do
    @document.update!(
      owner_token: "someone-else",
      owner_name: "Owner",
      link_access: "view",
      content_snapshot: "original"
    )
    ydoc = Y::Doc.new
    ydoc.get_text("t") << "forbidden"
    update = Base64.strict_encode64(ydoc.encode_state_as_update)
    state_vector = Base64.strict_encode64(ydoc.encode_state_vector)

    post document_snapshot_path(@document.slug), params: {
      content: "changed", spans: [], state_vector:
    }, as: :json
    assert_response :locked
    assert_equal "original", @document.reload.content_snapshot

    post document_sync_update_path(@document.slug),
         params: { update:, generation: @document.content_generation },
         as: :json
    assert_response :locked
    assert_nil @document.reload.yjs_state
  end

  test "refused writes answer the page's request headers with 423, not a redirect" do
    suggestion = @document.suggestions.create!(author_name: "Gemini", author_kind: "ai", body: "x")
    @document.update!(
      owner_token: "someone-else",
      owner_name: "Owner",
      link_access: "view",
      content_snapshot: "original"
    )

    # Spelled out to match the page's requests: without Accept this is a redirect.
    headers = { "Content-Type" => "application/json", "Accept" => "application/json" }
    {
      document_snapshot_path(@document.slug) => [ :post, { content: "changed", spans: [] } ],
      document_sync_update_path(@document.slug) => [ :post, { update: "" } ],
      document_highlight_names_path(@document.slug) => [ :patch, { names: { yellow: "Changed" } } ],
      accept_all_document_suggestions_path(@document.slug) => [ :patch, { by: "Guest" } ],
      reopen_suggestion_path(suggestion) => [ :patch, { by: "Guest" } ]
    }.each do |path, (verb, body)|
      public_send(verb, path, params: body.to_json, headers:)
      assert_response :locked, path
      assert_equal "application/json", response.media_type, path
      assert response.parsed_body["error"].present?, path
    end

    @document.reload
    assert_equal "original", @document.content_snapshot
    assert_nil @document.yjs_state
    assert_equal "pending", suggestion.reload.status
  end

  test "locked requests are denied before snapshot and sync payload validation" do
    @document.update!(
      owner_token: "someone-else",
      owner_name: "Owner",
      link_access: "view"
    )

    post document_snapshot_path(@document.slug), params: {
      content: "changed", markdown: "conflict", spans: []
    }, as: :json
    assert_response :locked

    post document_sync_update_path(@document.slug), params: { update: "not-base64" }, as: :json
    assert_response :locked
  end

  test "persists markdown and sanitized spans" do
    assert_broadcast_on(
      DocumentMetaChannel.broadcasting_for(@document),
      event: "title", title: "Updated"
    ) do
      post document_snapshot_path(@document.slug), params: {
        markdown: "# Updated",
        spans: [
          { kind: "human", author: "A", state: "verbatim", chars: 9, text: "# Updated" },
          { kind: "ai", author: "Gemini", state: "pending", chars: 4, text: "tail", extra: "dropped" }
        ]
      }, as: :json
    end

    assert_response :ok
    @document.reload
    assert_equal "# Updated", @document.content_markdown
    assert_equal "Updated", @document.title
    assert_equal 2, @document.provenance_spans.length
    assert_not @document.provenance_spans.last.key?("extra"), "unpermitted keys must be stripped"
  end

  test "oversized markdown is rejected without mutating the document" do
    post document_snapshot_path(@document.slug), params: {
      markdown: "x" * (DocumentsController::MAX_SNAPSHOT_BYTES + 1),
      spans: []
    }, as: :json

    assert_response :content_too_large
    assert_equal "original", @document.reload.content_markdown
  end

  test "HTML snapshot is sanitized while valid review metadata survives" do
    document = Document.create!(
      title: "HTML",
      content_format: "html",
      content_snapshot: "<p>original</p>"
    )
    state_vector = Base64.strict_encode64(Y::Doc.new.encode_state_vector)

    post document_snapshot_path(document.slug), params: {
      content: '<p onclick="bad()">Safe ' \
               '<span data-provenance data-kind="ai" data-author="Scout" data-state="pending">draft</span>' \
               '<del data-suggestion-id="s1" data-author="Kieran">old</del>' \
               "<script>alert(1)</script></p>",
      spans: [],
      state_vector:
    }, as: :json

    assert_response :ok
    assert response.parsed_body["normalized"]
    content = document.reload.content_snapshot
    assert_includes content, "data-provenance"
    assert_includes content, 'data-suggestion-id="s1"'
    refute_match(/onclick|script/, content)
  end

  test "HTML snapshot preserves a valid sketch and exposes its semantics" do
    document = Document.create!(
      title: "HTML sketch",
      content_format: "html",
      content_snapshot: "<p>original</p>"
    )
    scene = {
      type: "excalidraw", version: 2,
      elements: [ { type: "text", text: "Review" }, { type: "rectangle" } ],
      appState: { viewBackgroundColor: "#ffffff" }, files: {}
    }.to_json
    figure = %(<figure data-thinkroom-sketch data-sketch-id="flow_1" data-format-version="1" data-description="Approval flow" data-scene="#{CGI.escapeHTML(scene)}"><figcaption>Approval flow</figcaption></figure>)

    post document_snapshot_path(document.slug), params: {
      content: "<p>Before</p>#{figure}<p>After</p>",
      spans: [],
      state_vector: Base64.strict_encode64(Y::Doc.new.encode_state_vector)
    }, as: :json

    assert_response :ok
    assert_includes document.reload.content_snapshot, "data-thinkroom-sketch"
    assert_equal "Before Sketch: Approval flow — Review After", document.plain_text
  end

  test "HTML snapshot claims an image uploaded by the browser API" do
    upload = Tempfile.new([ "snapshot-image", ".png" ])
    upload.binmode
    upload.write(PNG)
    upload.rewind
    post "/api/uploads",
         params: {
           file: Rack::Test::UploadedFile.new(
             upload.path,
             "image/png",
             original_filename: "snapshot.png"
           )
         },
         headers: { "X-Agent-Name" => "Quiet Falcon", "REMOTE_ADDR" => "192.0.2.240" }
    src = response.parsed_body.fetch("src")
    asset = DocumentAsset.last
    document = Document.create!(
      title: "HTML upload",
      content_format: "html",
      content_snapshot: "<p>original</p>"
    )

    post document_snapshot_path(document.slug), params: {
      content: %(<p><img src="#{src}" alt="Snapshot"></p>),
      spans: [],
      state_vector: Base64.strict_encode64(Y::Doc.new.encode_state_vector)
    }, as: :json

    assert_response :ok
    assert_equal document, asset.reload.document
  ensure
    upload&.close!
  end

  test "snapshot rejects conflicting generic and legacy source fields" do
    post document_snapshot_path(@document.slug),
         params: { content: "generic", markdown: "legacy" },
         as: :json

    assert_response :unprocessable_entity
    assert_equal "original", @document.reload.content_snapshot
  end

  test "HTML snapshot rejects the legacy markdown field" do
    document = Document.create!(
      title: "HTML",
      content_format: "html",
      content_snapshot: "<p>original</p>"
    )

    post document_snapshot_path(document.slug),
         params: {
           markdown: "<p>wrong field</p>",
           spans: [],
           state_vector: Base64.strict_encode64(Y::Doc.new.encode_state_vector)
         },
         as: :json

    assert_response :unprocessable_entity
    assert_equal "<p>original</p>", document.reload.content_snapshot
  end

  test "HTML snapshot requires a state vector" do
    document = Document.create!(
      title: "HTML",
      content_format: "html",
      content_snapshot: "<p>original</p>"
    )

    post document_snapshot_path(document.slug),
         params: { content: "<p>new</p>", spans: [] },
         as: :json

    assert_response :unprocessable_entity
    assert_equal "<p>original</p>", document.reload.content_snapshot
  end

  test "invalid and non-hash span entries are dropped" do
    post document_snapshot_path(@document.slug), params: {
      markdown: "ok",
      spans: [
        "not-a-span",
        { kind: "owner", state: "endorsed", chars: 2 },
        { kind: "human", state: "verbatim", chars: -1 },
        { kind: "human", state: "verbatim", chars: 2, text: "ok" }
      ]
    }, as: :json

    assert_response :ok
    assert_equal 1, @document.reload.provenance_spans.length
  end

  test "span fields are coerced the same with and without an unknown key beside them" do
    spans = [
      { text: "x" * 300, chars: "0x10", state: "endorsed", author: "  Scout  ", kind: "ai" },
      { kind: "human", state: "pending", chars: 2.9 },
      { kind: "human", state: "pending", chars: 3, author: nil, text: false },
      { kind: "human", state: "pending", chars: 4, author: 7, text: true },
      { kind: "human", state: "pending", chars: nil },
      {}
    ]
    stored = [ spans, spans.map { |span| span.merge("kind(1i)": "ai", extra: { a: [ 1 ] }) } ].map do |list|
      post document_snapshot_path(@document.slug), params: { markdown: "ok", spans: list }, as: :json
      assert_response :ok
      @document.reload.provenance_spans
    end

    assert_equal [
      { "kind" => "ai", "author" => "Scout", "state" => "endorsed", "chars" => 16, "text" => "x" * 280 },
      { "kind" => "human", "author" => "", "state" => "pending", "chars" => 2, "text" => "" },
      { "kind" => "human", "author" => "", "state" => "pending", "chars" => 3, "text" => "false" },
      { "kind" => "human", "author" => "7", "state" => "pending", "chars" => 4, "text" => "true" }
    ], stored.first
    assert_equal stored.first, stored.last
  end

  test "nested span values are dropped field by field" do
    plain = { kind: "human", author: "A", state: "pending", chars: 1, text: "t" }
    nested = [ [ "human" ], [], { a: 1 } ]
    spans = plain.keys.product(nested).map { |key, value| plain.merge(key => value) }
    post document_snapshot_path(@document.slug), params: { markdown: "ok", spans: }, as: :json

    assert_response :ok
    expected = %w[author text].flat_map { |key| [ plain.stringify_keys.merge(key => "") ] * nested.size }
    assert_equal expected, @document.reload.provenance_spans
  end

  test "unpermitted span names are still reported, and only those" do
    plain = { kind: "human", author: "A", state: "pending", chars: 1, text: "t" }
    previous = ActionController::Parameters.action_on_unpermitted_parameters
    ActionController::Parameters.action_on_unpermitted_parameters = :log
    reported = []
    collect = ->(*, payload) { reported << payload[:keys] }
    ActiveSupport::Notifications.subscribed(collect, "unpermitted_parameters.action_controller") do
      post document_snapshot_path(@document.slug), params: {
        markdown: "ok",
        spans: [ plain, plain.merge(extra: 1), plain.merge(text: [ 1 ]), plain.merge(action: "x"), plain.except(:text) ]
      }, as: :json
    end

    assert_response :ok
    assert_equal [ [ "extra" ], [ "text" ] ], reported
    assert_equal 5, @document.reload.provenance_spans.length
  ensure
    ActionController::Parameters.action_on_unpermitted_parameters = previous
  end

  test "durable sync update persists and broadcasts the Yjs diff" do
    ydoc = Y::Doc.new
    ydoc.get_text("task") << "checked"
    update = Base64.strict_encode64(ydoc.encode_state_as_update)
    state_vector = Base64.strict_encode64(ydoc.encode_state_vector)

    assert_broadcast_on(
      SyncChannel.broadcasting_for(@document),
      type: "update", update:, cid: "browser-1"
    ) do
      post document_sync_update_path(@document.slug),
           params: {
             update:, cid: "browser-1", generation: @document.content_generation,
             content: "* [x] checked", spans: [], state_vector:
           },
           as: :json
    end

    assert_response :no_content
    full_state, = YjsPersistence.state_b64(@document.reload)
    persisted = Y::Doc.new
    persisted.apply_update(Base64.strict_decode64(full_state))
    assert_equal "checked", persisted.get_text("task").to_s
    assert_equal "* [x] checked", @document.content_snapshot
  end

  test "durable sync update rejects a stale generation instead of resurrecting replaced content" do
    @document.update!(seed_content: "# Seed", content_snapshot: nil)
    stale_generation = @document.content_generation

    # A still-open tab's local Yjs doc predates an owner CLI replacement.
    @document.replace_content!(source: "# Replacement")
    assert_equal stale_generation + 1, @document.reload.content_generation

    ydoc = Y::Doc.new
    ydoc.get_text("t") << "resurrected stale content"
    update = Base64.strict_encode64(ydoc.encode_state_as_update)

    assert_no_broadcasts(SyncChannel.broadcasting_for(@document)) do
      post document_sync_update_path(@document.slug),
           params: { update:, generation: stale_generation },
           as: :json
    end

    assert_response :conflict
    assert_nil @document.reload.yjs_state,
               "a stale-generation keepalive request must never resurrect content a replacement reset"
  end

  test "durable sync update with the current generation persists normally" do
    @document.update!(seed_content: "# Seed", content_snapshot: nil)
    ydoc = Y::Doc.new
    ydoc.get_text("t") << "current content"
    update = Base64.strict_encode64(ydoc.encode_state_as_update)

    post document_sync_update_path(@document.slug),
         params: { update:, generation: @document.content_generation },
         as: :json

    assert_response :no_content
    assert @document.reload.yjs_document_updates.exists?
  end

  test "durable sync update rejects missing, nil, and malformed generation with 409 conflict" do
    ydoc = Y::Doc.new
    ydoc.get_text("t") << "legacy client, no generation field"
    update = Base64.strict_encode64(ydoc.encode_state_as_update)

    [
      { update: },
      { update:, generation: nil },
      { update:, generation: "not-an-int" }
    ].each do |params|
      assert_no_broadcasts(SyncChannel.broadcasting_for(@document)) do
        post document_sync_update_path(@document.slug), params:, as: :json
      end
      assert_response :conflict
    end

    assert_not @document.reload.yjs_document_updates.exists?
  end

  test "durable sync update rejects malformed and oversized payloads" do
    post document_sync_update_path(@document.slug),
         params: { update: "not-base64", generation: @document.content_generation },
         as: :json
    assert_response :unprocessable_entity
    assert_nil @document.reload.yjs_state

    # Invalid base64 past the pre-decode cap must return 413 (not 422), proving
    # the size firewall rejects before Base64.strict_decode64 allocates.
    pre_decode_oversized = "!" * (DocumentsController::MAX_SYNC_UPDATE_B64_BYTES + 1)
    post document_sync_update_path(@document.slug),
         params: { update: pre_decode_oversized, generation: @document.content_generation },
         as: :json
    assert_response :content_too_large
    assert_nil @document.reload.yjs_state

    oversized = Base64.strict_encode64("x" * (DocumentsController::MAX_SYNC_UPDATE_BYTES + 1))
    post document_sync_update_path(@document.slug),
         params: { update: oversized, generation: @document.content_generation },
         as: :json
    assert_response :content_too_large
    assert_nil @document.reload.yjs_state

    undecodable = Base64.strict_encode64("yrs-garbage-bytes")
    post document_sync_update_path(@document.slug),
         params: { update: undecodable, generation: @document.content_generation },
         as: :json
    assert_response :unprocessable_entity
    assert_not @document.reload.yjs_document_updates.exists?
  end

  test "a span with an unknown review state is dropped" do
    post document_snapshot_path(@document.slug), params: {
      markdown: "ok",
      spans: [
        { kind: "ai", state: "approved", chars: 2, text: "no" },
        { kind: "ai", state: "reviewed", chars: 2, text: "ok" }
      ]
    }, as: :json

    assert_response :ok
    assert_equal [ "reviewed" ], @document.reload.provenance_spans.pluck("state")
  end

  test "an oversized state vector leaves the stored snapshot alone" do
    post document_snapshot_path(@document.slug), params: {
      markdown: "replacement", spans: [], state_vector: "A" * (DocumentsController::MAX_STATE_VECTOR_BYTES + 1)
    }, as: :json

    assert_response :content_too_large
    assert_equal "original", @document.reload.content_snapshot
  end

  test "snapshots store valid diagram heights, merge later ones, and never lose them to an invalid report" do
    push_hints = lambda do |render_hints|
      post document_snapshot_path(@document.slug), params: { markdown: "ok", spans: [], render_hints: }, as: :json
      assert_response :ok
      @document.reload.render_hints
    end

    stored = push_hints.call({
      mermaid: { abc123: 300, def456: "450", "Not A Hash" => 300, small: 95, large: 2001, text: "tall" },
      other: { abc123: 300 }
    })
    assert_equal({ "mermaid" => { "abc123" => 300, "def456" => 450 } }, stored)

    stored = push_hints.call({ mermaid: { abc123: 320 } })
    assert_equal({ "mermaid" => { "def456" => 450, "abc123" => 320 } }, stored)

    [ { mermaid: { abc123: 1 } }, { mermaid: "tall" }, "tall" ].each do |invalid|
      assert_equal stored, push_hints.call(invalid)
    end
  end

  test "a sync update with a stale snapshot keeps the edit and the stored snapshot" do
    YjsPersistence.merge(@document, Base64.strict_encode64(update_with("first writer").first))
    update, state_vector = update_with("second writer")

    post_sync_update(update, content: "second writer", state_vector:)

    assert_response :conflict
    assert_includes response.parsed_body["error"], "stale"
    assert_edit_stored_without_snapshot "second writer"
  end

  test "a sync update whose snapshot has no state vector keeps the edit and the stored snapshot" do
    update, = update_with("the edit")

    post_sync_update(update, content: "the edit")

    assert_response :unprocessable_entity
    assert_includes response.parsed_body["error"], "state vector"
    assert_edit_stored_without_snapshot "the edit"
  end

  test "a sync update with an oversized snapshot keeps the edit and the stored snapshot" do
    update, state_vector = update_with("the edit")

    post_sync_update(update, content: "x" * (DocumentsController::MAX_SNAPSHOT_BYTES + 1), state_vector:)

    assert_response :content_too_large
    assert_edit_stored_without_snapshot "the edit"
  end

  test "a sync update with an oversized state vector keeps the edit and the stored snapshot" do
    update, = update_with("the edit")

    post_sync_update(update, content: "the edit", state_vector: "A" * (DocumentsController::MAX_STATE_VECTOR_BYTES + 1))

    assert_response :content_too_large
    assert_edit_stored_without_snapshot "the edit"
  end

  private

  def update_with(text)
    ydoc = Y::Doc.new
    ydoc.get_text("t") << text
    [ ydoc.encode_state_as_update, Base64.strict_encode64(ydoc.encode_state_vector) ]
  end

  def post_sync_update(update, **snapshot)
    post document_sync_update_path(@document.slug), params: {
      update: Base64.strict_encode64(update), generation: @document.content_generation, spans: [], **snapshot
    }, as: :json
  end

  def assert_edit_stored_without_snapshot(text)
    full_state, = YjsPersistence.state_b64(@document.reload)
    stored = Y::Doc.new
    stored.apply_update(Base64.strict_decode64(full_state))
    assert_includes stored.get_text("t").to_s, text
    assert_equal "original", @document.reload.content_snapshot
  end
end
