require "test_helper"

# What the document and home pages send, and in which order.
class DocumentPagePropsTest < ActionDispatch::IntegrationTest
  BROWSER = { "User-Agent" => "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36" }.freeze

  PAGE_KEYS = %w[ui document ownership suggestions comments activities presences highlight_names writing_available webmcp].freeze
  DOCUMENT_KEYS = %w[
    id slug title content_format content_generation seed_content seed_version seed_granted seed_claim
    seed_author_kind seed_author_name has_state yjs_state_b64 yjs_state_checksum content_html content_blocks
    render_hints display_title
  ].freeze

  def props(path)
    get path, headers: BROWSER.merge("X-Inertia" => "true", "X-Inertia-Version" => InertiaController.safe_vite_digest.to_s)
    assert_response :success
    response.parsed_body["props"]
  end

  test "a document page sends its props and the document's in order" do
    document = Document.create!(title: "Ordered", seed_content: "# Heading", seed_author_kind: "agent", seed_author_name: "Scout")

    page = props(document_page_path(document.slug))

    assert_equal PAGE_KEYS, page.keys & PAGE_KEYS
    assert_equal DOCUMENT_KEYS, page["document"].keys
    assert_equal [ "# Heading", true, "agent", "Scout", "Heading", {} ],
                 page["document"].values_at("seed_content", "seed_granted", "seed_author_kind", "seed_author_name", "display_title", "render_hints")
  end

  test "a document page sends the render hints stored with the document" do
    hints = { "mermaid" => { "1a2b3c" => 421, "9z8y7x" => 240 } }
    document = Document.create!(title: "Measured", render_hints: hints)

    assert_equal hints, props(document_page_path(document.slug)).dig("document", "render_hints")
  end

  { 4 => "evening", 5 => "morning", 11 => "morning", 12 => "afternoon", 17 => "afternoon", 18 => "evening" }.each do |hour, part|
    test "the home page greets hour #{hour} as #{part}" do
      cookies[:pruf_tz] = "UTC"
      travel_to Time.utc(2026, 9, 22, hour, 59) do
        assert_equal [ "Tuesday, 22 September", part ], props(root_path).values_at("today_label", "day_part")
      end
    end
  end
end
