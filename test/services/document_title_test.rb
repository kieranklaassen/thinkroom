require "test_helper"

class DocumentTitleTest < ActiveSupport::TestCase
  test "extracts the first rendered Markdown H1" do
    title = DocumentTitle.call(
      format: "markdown",
      content: "# First **title**\n\n# Second title\n"
    )

    assert_equal "First title", title
  end

  test "extracts an HTML H1 while ignoring markup" do
    title = DocumentTitle.call(
      format: "html",
      content: "<h1>HTML <span data-provenance>title</span></h1><h1>Later</h1>"
    )

    assert_equal "HTML title", title
  end

  test "returns nil when the document has no nonblank H1" do
    assert_nil DocumentTitle.call(format: "markdown", content: "## Section\n\nBody")
    assert_nil DocumentTitle.call(format: "html", content: "<h1> </h1><p>Body</p>")
  end

  test "normalizes binary source to UTF-8" do
    assert_equal "bad � title", DocumentTitle.call(
      format: "markdown",
      content: "# bad \xFF title".b
    )
  end

  test "reads a Markdown title from its heading alone" do
    no_end_tags = "a  \nb\n\n---\n\n![image](a.png)\n\n- [ ] task\n\n"
    content = "Lead\n\n> # **First** [title](https://example.com) & `code`\n\n#{no_end_tags}#{"More *words*.\n\n" * 500}# Later"
    expected = DocumentTitle.in(DocumentPlainText.fragment(format: "markdown", content:))

    title, parsed = parsed_bytes { DocumentTitle.call(format: "markdown", content:) }

    assert_equal "First title & code", title
    assert_equal expected, title
    assert_operator parsed, :<, 200
  end

  test "a Markdown title reads as it does in the whole document" do
    fence = "```html\n<h1>shown</h1>\n```"
    [
      "# \n\n# Second", "- # In a list\n- b", "Setext\n===", "<h1>raw</h1>\n\n# Real", "<!-- <h1> -->\n\n# Real",
      "#{fence}\n\n# After", "`<h1>` first\n\n# Title", "![<h1>](a.png \"<h1>\")\n\n# Title", "# a <b>b</b> c", "# A\0B",
      "# ![alt](x.png)", "# &lt;h1&gt; &amp; &nbsp;x", "# [www.example.com](https://a.b)", "- [ ] task\n\n# T", "a  \nb\n\n---\n\n# T",
      "| a | b |\n|---|---|\n| # x | y |\n\n# T", "x[^1]\n\n[^1]: note\n\n# T", "", "words"
    ].each do |content|
      whole = DocumentTitle.in(DocumentPlainText.fragment(format: "markdown", content:))
      title = DocumentTitle.call(format: "markdown", content:)
      whole.nil? ? assert_nil(title, content) : assert_equal(whole, title, content)
    end
  end

  test "content too complex to parse is refused although its title comes first" do
    [ 1, 99, 100, 101, 200, 398, 399, 400, 401, 500 ].each do |depth|
      [ "#{">" * depth} words", "#{"~~a *" * (depth / 2)}words#{"*~~" * (depth / 2)}" ].each do |body|
        content = "# Title\n\n#{body}"
        assert_equal outcome { DocumentTitle.in(DocumentPlainText.fragment(format: "markdown", content:)) },
                     outcome { DocumentTitle.call(format: "markdown", content:) }, content.first(40)
      end
    end
    assert_raises(DocumentHtml::TooComplex) { DocumentTitle.call(format: "markdown", content: "# Title\n\n#{">" * 500} words") }
  end

  private

  def outcome
    yield
  rescue DocumentHtml::TooComplex => error
    error.class
  end

  def parsed_bytes
    bytes = 0
    original = DocumentHtml.method(:parse)
    DocumentHtml.define_singleton_method(:parse) { |html| original.call(html.tap { bytes += it.bytesize }) }
    [ yield, bytes ]
  ensure
    DocumentHtml.define_singleton_method(:parse, original)
  end
end
