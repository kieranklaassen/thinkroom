require "test_helper"

# Pins the order agents read the guide in; what each part says is covered by the
# integration tests and agent_guide_webmcp_test.rb.
class AgentGuideTest < ActiveSupport::TestCase
  BASE_URL = "https://thinkroom.test"

  setup do
    @markdown = Document.create!(title: "Plan", seed_markdown: "# Plan\n\nBody.")
    @html = Document.create!(title: "Page", content_format: "html", seed_markdown: "<h1>Page</h1><p>Body.</p>")
  end

  test "state keeps its key order for Markdown, open comments, and HTML" do
    shared = %i[slug title share_url content_format content plain_text ownership provenance pending_suggestions
                open_comments agents_present recent_activity content_contract api notes]

    assert_equal shared + %i[markdown plain_markdown], AgentGuide.state(@markdown, BASE_URL).keys
    assert_equal shared, AgentGuide.state(@html, BASE_URL).keys

    @markdown.comments.create!(author_name: "A", author_kind: "human", body: "Tighten this")
    assert_equal shared + %i[revision_workflow markdown plain_markdown],
                 AgentGuide.state(@markdown.reload, BASE_URL).keys
  end

  test "endpoints keep their order" do
    assert_equal %i[upload_image state propose_suggestion comment resolve_comment announce_presence poll_events
                    ack_events create_document update_document],
                 AgentGuide.endpoints(@markdown, BASE_URL).keys
  end

  test "every write endpoint publishes its burst and daily rate limits" do
    endpoints = AgentGuide.endpoints(@markdown, BASE_URL)
    limits = ->(burst, daily) do
      { by: "source_ip", response_status: 429,
        burst: { requests: burst, within_seconds: 600 }, daily: { requests: daily, within_seconds: 86_400 } }
    end
    contribution = limits.(WriteRateLimited::CONTRIBUTION_BURST_LIMIT, WriteRateLimited::CONTRIBUTION_DAILY_LIMIT)
    creation = limits.(WriteRateLimited::DOCUMENT_CREATION_BURST_LIMIT, WriteRateLimited::DOCUMENT_CREATION_DAILY_LIMIT)

    %i[propose_suggestion comment resolve_comment update_document].each do |key|
      assert_equal contribution, endpoints.dig(key, :rate_limits), key
    end
    assert_equal creation, endpoints.dig(:create_document, :rate_limits)
  end

  test "notes place the revision and HTML notes among the shared ones" do
    html_order = [
      "Identity:", "Source contract:", "All your writes", "Text you contribute", "Documents you create", "Updating:",
      "Revising a claimed document:", "Connected editors", "Reading state:", "HTML normalization:", "Sketches:",
      "Suggestion targeting:", "Tracked changes", "Review is human-gated", "Ownership:", "Link access:",
      "A claimed document can be deleted", "Document creation, suggestion, and comment writes", "WebMCP:"
    ]
    workflow = AgentGuide.revision_workflow(@html, BASE_URL)

    assert_starts_in_order html_order, AgentGuide.notes(@html, revision_workflow: workflow)
    assert_starts_in_order html_order - [ "Revising a claimed document:", "HTML normalization:" ],
                           AgentGuide.notes(@markdown)
  end

  test "the text guide keeps its section order for each format" do
    sections = [
      "# Plan — agent guide", "## Current document content", "## Identity", "## Source contract", "## Participate",
      "## Create your own HTML document", "## Revise a document you created", "## Ownership"
    ]
    assert_equal sections, headings(AgentGuide.text(@markdown, BASE_URL, include_content: true)) - [ "# Plan" ]

    html_sections = sections - [ "## Current document content" ]
    html_sections[0] = "# Page — agent guide"
    html_sections.insert(3, "## HTML, CSS, and images")
    assert_equal html_sections, headings(AgentGuide.text(@html, BASE_URL))
  end

  private

  def assert_starts_in_order(prefixes, notes)
    assert_equal prefixes.size, notes.size
    prefixes.zip(notes) { |prefix, note| assert note.start_with?(prefix), "expected #{prefix.inspect}, got #{note.inspect}" }
  end

  def headings(text)
    text.lines(chomp: true).grep(/\A##? /)
  end
end
