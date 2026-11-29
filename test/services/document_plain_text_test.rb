require "test_helper"

class DocumentPlainTextTest < ActiveSupport::TestCase
  test "extracts rendered text from markdown" do
    source = <<~MARKDOWN
      # Notes

      **Bold** and [linked](https://example.com).

      | A | B |
      | --- | --- |
      | 1 | 2 |
    MARKDOWN

    text = DocumentPlainText.call(format: "markdown", content: source)

    assert_equal "Notes Bold and linked. A B 1 2", text
  end

  test "extracts rendered text from html" do
    source = "<h1>Notes</h1><p><strong>Bold</strong> text.</p><ul><li>One</li><li>Two</li></ul>"

    assert_equal "Notes Bold text. One Two",
                 DocumentPlainText.call(format: "html", content: source)
  end

  test "normalizes blank and binary content to UTF-8" do
    assert_equal "", DocumentPlainText.call(format: "markdown", content: nil)
    assert_equal "ASCII", DocumentPlainText.call(
      format: "markdown",
      content: "ASCII".dup.force_encoding(Encoding::BINARY)
    )
    assert_equal "bad � byte", DocumentPlainText.call(
      format: "markdown",
      content: "bad \xFF byte".b
    )
  end

  test "markdown Thinkroom markup contributes content but not tags" do
    source = 'Before <span data-provenance data-kind="ai">robot</span> ' \
      'and <ins data-suggestion-id="x">new</ins>'

    assert_equal "Before robot and new",
                 DocumentPlainText.call(format: "markdown", content: source)
  end

  test "extracts sketch description and labels without exposing scene JSON" do
    scene = {
      type: "excalidraw", version: 2,
      elements: [
        { type: "rectangle" },
        { type: "text", text: "Draft" },
        { type: "text", text: "Review" }
      ],
      appState: {}, files: {}
    }
    markdown = <<~MARKDOWN
      Before

      ```excalidraw
      #{JSON.generate({ id: "approval_1", formatVersion: 1, description: "Approval flow", scene: })}
      ```

      After
    MARKDOWN
    html = %(<p>Before</p><figure data-thinkroom-sketch data-sketch-id="approval_1" data-format-version="1" data-description="Approval flow" data-scene="#{CGI.escapeHTML(scene.to_json)}"><figcaption>Approval flow</figcaption></figure><p>After</p>)

    assert_equal "Before Sketch: Approval flow — Draft, Review After",
                 DocumentPlainText.call(format: "markdown", content: markdown)
    assert_equal "Before Sketch: Approval flow — Draft, Review After",
                 DocumentPlainText.call(format: "html", content: html)
  end

  test "leaves an invalid-id excalidraw fence visible, matching the editor" do
    # normalizeSketchData keeps a fence without a valid id as a code block, so
    # the text projection must echo its raw JSON rather than claim a sketch.
    payload = { id: "bad id with spaces", formatVersion: 1, description: "Nope",
                scene: { type: "excalidraw", version: 2, elements: [] } }
    content = "```excalidraw\n#{JSON.generate(payload)}\n```"

    result = DocumentPlainText.call(format: "markdown", content:)

    refute_includes result, "Sketch:"
    assert_includes result, "bad id with spaces" # raw JSON stays visible
  end

  test "leaves a malformed excalidraw fence body visible instead of raising" do
    # Valid JSON but not a recognizable sketch: a bare array/number/string, and
    # a number that overflows to Infinity (unencodable). Previously these raised
    # TypeError/NoMethodError/JSON::GeneratorError and 500'd any request that
    # rendered the document (create response, state read).
    [
      "```excalidraw\n[1,2,3]\n```",
      "```excalidraw\n42\n```",
      %(```excalidraw\n"hi"\n```),
      %(```excalidraw\n{"formatVersion":1,"scene":{"type":"excalidraw","version":2,"elements":[],"x":1e309}}\n```)
    ].each do |content|
      result = assert_nothing_raised { DocumentPlainText.call(format: "markdown", content:) }
      refute_includes result, "Sketch:" # not recognized as a sketch
    end
  end

  test "a bounded read is a prefix of the full text at least as long as asked" do
    content = "# Title\n\n" + (1..40).map { |i| "Word#{i}   **bold** , then [link](https://example.com)." }.join("\n\n")
    full = DocumentPlainText.call(format: "markdown", content:)

    [ 1, 50, 400, full.length, full.length + 1_000 ].each do |at_least|
      fragment = DocumentPlainText.fragment(format: "markdown", content:)
      text = DocumentPlainText.text(fragment, format: "markdown", at_least:)
      assert full.start_with?(text)
      assert_operator text.length, :>=, [ at_least, full.length ].min
    end
    fragment = DocumentPlainText.fragment(format: "markdown", content:)
    assert_operator DocumentPlainText.text(fragment, format: "markdown", at_least: 50).length, :<, full.length
  end

  test "sketch fences are read at the top level and inside other blocks" do
    fence = "```excalidraw\n#{JSON.generate(id: "s1", formatVersion: 1, description: "Flow",
                                             scene: { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} })}\n```"
    content = [ fence, fence.gsub(/^/, "> "), "- item\n\n#{fence.gsub(/^/, "  ")}" ].join("\n\n")

    assert_equal "Sketch: Flow Sketch: Flow item Sketch: Flow", DocumentPlainText.call(format: "markdown", content:)
  end

  test "whitespace of every kind is collapsed as String#squish does" do
    nbsp, em_space, line_separator = "\u00A0", "\u2003", "\u2028"
    [ " a  b ", "a#{nbsp}b", "a #{em_space}b", "a\t\n b", "#{line_separator}a#{nbsp} #{nbsp}b#{nbsp}", "a b#{nbsp}" ].each do |text|
      assert_equal text.squish, DocumentPlainText.call(format: "html", content: "<p>#{text}</p>"), text.inspect
    end
    assert_equal "a, b. c!", DocumentPlainText.call(format: "html", content: "<p>a , b#{nbsp}. <b>c</b> !</p>")
  end

  test "HTML sketches read as their meaning at the top level and nested" do
    scene = %({"type":"excalidraw","version":2,"elements":[]})
    sketch = ->(description) { %(<figure data-thinkroom-sketch data-scene='#{scene}' data-description="#{description}" data-format-version="1">raw</figure>) }
    html = "#{sketch["One"]}<blockquote><p>between</p>#{sketch["Two"]}</blockquote><figure>plain</figure>"

    assert_equal "Sketch: One between Sketch: Two plain", DocumentPlainText.call(format: "html", content: html)
  end
end
