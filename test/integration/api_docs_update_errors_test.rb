require "test_helper"

# Each request breaks more than one rule, so it shows which error wins.
class ApiDocsUpdateErrorsTest < ActionDispatch::IntegrationTest
  AGENT = { "X-Agent-Name" => "Scout" }.freeze
  CONTENT = "# Hello\n\nrepeat and repeat"

  setup { @document = Document.create!(title: "Draft", seed_content: CONTENT) }

  test "a conflict wins over a changed format, a missing target and oversized content" do
    @document.update!(owner_token: SecureRandom.hex(8), owner_name: "Owner")

    patch_document(format: "html", replaces: "absent", with: "x")
    assert_response :conflict

    patch_document(format: "html", content: oversized)
    assert_response :conflict
  end

  test "a changed format wins over a missing target, oversized content and an empty update" do
    [ { replaces: "absent", with: "x" }, { content: oversized }, {} ].each do |params|
      patch_document(format: "html", **params)

      assert_refused(
        "error" => "content_format is immutable; this document is markdown.",
        "content_format" => "markdown"
      )
    end
  end

  test "a missing target wins over an oversized replacement and leaves a new title unsaved" do
    patch_document(title: "Renamed", replaces: "absent", with: oversized)

    read_state = "http://www.example.com/api/docs/#{@document.slug}"
    assert_refused(
      "error" => "The replaces text was not found in the document's canonical source.",
      "next_action" => "GET #{read_state} and quote the target verbatim from its content field " \
                       "(the canonical source, including any markup) — a plain_text quote may not match the source.",
      "read_state" => read_state
    )
  end

  test "an ambiguous target wins over an oversized replacement and leaves a new title unsaved" do
    patch_document(title: "Renamed", replaces: "repeat", with: oversized)

    assert_refused(
      "error" => "The replaces text appears more than once in the document. " \
                 "Include more surrounding text so it matches exactly once."
    )
  end

  test "a replacement that empties the document leaves a new title unsaved" do
    patch_document(title: "Renamed", replaces: CONTENT, with: " \n")

    assert_refused(
      "error" => "This replacement would leave the document empty. Send full content to rewrite the document instead."
    )
  end

  private

  def patch_document(**params)
    patch api_doc_path(@document.slug), params:, headers: AGENT, as: :json
  end

  def oversized = "x" * (Document::MAX_CONTENT_BYTES + 1)

  # Compares the body as text, so the order of its keys counts.
  def assert_refused(body)
    assert_response :unprocessable_entity
    assert_equal body.to_json, response.body
    assert_equal [ "Draft", CONTENT ], @document.reload.values_at(:title, :seed_content)
    assert_empty @document.activities
  end
end
